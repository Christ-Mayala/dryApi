'use strict';

/**
 * Workspace Controller — multi-tenant Business (Phase 6, Mission 6).
 *
 * L'identité vient TOUJOURS de req.user (token), jamais du body.
 * Les autorisations et limites délèguent à workspace.service (testé à part).
 * Les plans proviennent de entitlements.registry (source unique de vérité).
 */

const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const { httpError } = require('../../../../../dry/utils/http/httpError');
const { getEffectivePlan, hasMinPlan } = require('../../auth/entitlements.registry');
const WorkspaceSchema = require('../model/workspace.schema');
const svc = require('../workspace.service');
const emailService = require('../../../../../dry/services/auth/email.service');

// ─── Helpers ────────────────────────────────────────────────────────────────

function getModels(req) {
  return {
    Workspace: req.getModel('TrividaWorkspace', WorkspaceSchema),
    User: req.getModel('User'),
  };
}

function plain(doc) {
  return doc && typeof doc.toObject === 'function' ? doc.toObject() : doc;
}

const REASON_ERRORS = {
  user_required: [400, 'USER_REQUIRED', 'Utilisateur requis'],
  already_owner: [409, 'ALREADY_OWNER', 'Le propriétaire est déjà membre'],
  already_member: [409, 'ALREADY_MEMBER', 'Cet utilisateur est déjà collaborateur'],
  business_plan_required: [403, 'BUSINESS_PLAN_REQUIRED', 'Collaboration réservée à l’offre Business'],
  cannot_assign_owner: [400, 'CANNOT_ASSIGN_OWNER', 'Le rôle propriétaire ne peut pas être attribué'],
  member_limit_reached: [409, 'MEMBER_LIMIT_REACHED', 'Limite de collaborateurs atteinte'],
  not_a_member: [404, 'NOT_A_MEMBER', 'Utilisateur non membre du workspace'],
  forbidden: [403, 'FORBIDDEN', 'Action non autorisée'],
  cannot_remove_owner: [400, 'CANNOT_REMOVE_OWNER', 'Le propriétaire ne peut pas être retiré'],
  cannot_change_owner: [400, 'CANNOT_CHANGE_OWNER', 'Le rôle du propriétaire ne peut pas être modifié'],
  workspace_required: [404, 'WORKSPACE_NOT_FOUND', 'Workspace introuvable'],
  invitation_not_found: [404, 'INVITATION_NOT_FOUND', 'Invitation introuvable ou déjà traitée'],
  invitation_expired: [410, 'INVITATION_EXPIRED', 'Invitation expirée'],
};

function fail(reason, fallback = 'Action impossible') {
  const [status, code, message] = REASON_ERRORS[reason] || [400, 'WORKSPACE_ERROR', fallback];
  throw httpError(message, status, code);
}

async function resolveOwnerPlan(User, workspace) {
  if (!workspace?.ownerId) return 'free';
  const owner = await User.findById(workspace.ownerId).lean();
  return getEffectivePlan(owner);
}

async function resolveTargetUser(User, body = {}) {
  if (body.userId) {
    return (await User.findById(body.userId).lean()) || null;
  }
  const email = body.email ? String(body.email).trim().toLowerCase() : null;
  if (!email) throw httpError('Email ou userId requis', 400, 'USER_REQUIRED');
  return (await User.findOne({ email }).lean()) || null;
}

async function loadWorkspace(Workspace, id) {
  const ws = await Workspace.findById(id).lean();
  if (!ws) fail('workspace_required');
  return ws;
}

async function enrichDescribed(described, User, workspace) {
  if (!described || !workspace) return described;
  const ids = new Set();
  if (workspace.ownerId != null) ids.add(String(workspace.ownerId));
  (workspace.members || []).forEach((m) => {
    if (m && m.userId != null) ids.add(String(m.userId));
  });
  let byId = {};
  if (ids.size > 0) {
    try {
      const users = await User.find({ _id: { $in: [...ids] } }).select('name email').lean();
      users.forEach((u) => { byId[String(u._id)] = u; });
    } catch (_) { /* silencieux */ }
  }
  const owner = workspace.ownerId != null ? byId[String(workspace.ownerId)] : null;
  described.ownerId = workspace.ownerId != null ? String(workspace.ownerId) : null;
  described.ownerName = owner ? owner.name : null;
  described.ownerEmail = owner ? owner.email : null;
  described.members = (described.members || []).map((m) => {
    const u = m.userId ? byId[m.userId] : null;
    return { ...m, name: u ? u.name : null, email: u ? u.email : null };
  });
  // Invitations en attente (visibles des gestionnaires) : même enrichissement
  // afin que l'UI puisse afficher un libellé lisible plutôt qu'un identifiant.
  if (Array.isArray(described.pendingInvitations)) {
    described.pendingInvitations = described.pendingInvitations.map((m) => {
      const u = m.userId ? byId[m.userId] : null;
      return { ...m, name: u ? u.name : null, email: u ? u.email : null };
    });
  }
  return described;
}

// ─── Création ───────────────────────────────────────────────────────────────

exports.createWorkspace = asyncHandler(async (req, res) => {
  const { Workspace, User } = getModels(req);
  const userId = req.user._id;

  if (!hasMinPlan(req.user, 'business')) {
    throw httpError('La collaboration est réservée à l’offre Business', 403, 'BUSINESS_PLAN_REQUIRED');
  }

  const existing = await Workspace.findOne({ ownerId: userId }).lean();
  if (existing) {
    throw httpError('Un workspace existe déjà pour ce propriétaire', 409, 'WORKSPACE_ALREADY_EXISTS');
  }

  const name = String(req.body?.name ?? '').trim().slice(0, 80) || 'Mon entreprise';
  const created = plain(await Workspace.create({ ownerId: userId, name, members: [] }));

  const described = await enrichDescribed(
    svc.describeWorkspace(created, userId, { ownerPlan: 'business' }),
    User,
    created
  );

  return sendResponse(res, described, 'Workspace créé');
});

// ─── Lecture ────────────────────────────────────────────────────────────────

exports.getMyWorkspace = asyncHandler(async (req, res) => {
  const { Workspace, User } = getModels(req);
  const userId = req.user._id;

  const ws = await Workspace.findOne({
    $or: [{ ownerId: userId }, { 'members.userId': userId }],
  }).lean();

  if (!ws) throw httpError('Workspace introuvable', 404, 'WORKSPACE_NOT_FOUND');

  const ownerPlan = await resolveOwnerPlan(User, ws);
  const described = svc.describeWorkspace(ws, userId, { ownerPlan });
  if (!described) throw httpError('Accès refusé', 403, 'FORBIDDEN');

  await enrichDescribed(described, User, ws);

  return sendResponse(res, described, 'Workspace');
});

exports.getWorkspace = asyncHandler(async (req, res) => {
  const { Workspace, User } = getModels(req);
  const userId = req.user._id;

  const ws = await loadWorkspace(Workspace, req.params.id);
  const ownerPlan = await resolveOwnerPlan(User, ws);
  const described = svc.describeWorkspace(ws, userId, { ownerPlan });
  if (!described) throw httpError('Accès refusé', 403, 'FORBIDDEN');

  await enrichDescribed(described, User, ws);

  return sendResponse(res, described, 'Workspace');
});

// ─── Collaborateurs ─────────────────────────────────────────────────────────

exports.inviteMember = asyncHandler(async (req, res) => {
  const { Workspace, User } = getModels(req);
  const actorId = req.user._id;

  const ws = await loadWorkspace(Workspace, req.params.id);
  if (!svc.canManageMembers(ws, actorId)) {
    throw httpError('Action non autorisée', 403, 'FORBIDDEN');
  }

  const ownerPlan = await resolveOwnerPlan(User, ws);
  const target = await resolveTargetUser(User, req.body);
  if (!target) throw httpError('Utilisateur introuvable', 404, 'USER_NOT_FOUND');

  // Invitation différée (A-BIZ-1) : l'invité doit accepter pour devenir membre.
  const result = svc.createInvitation(ws, {
    userId: target._id,
    role: req.body?.role,
    invitedBy: actorId,
    ownerPlan,
  });
  if (!result.ok) fail(result.reason);

  const updated = await Workspace.findByIdAndUpdate(
    ws._id,
    { $set: { members: result.workspace.members } },
    { new: true }
  ).lean();

  const described = svc.describeWorkspace(updated, actorId, { ownerPlan });
  await enrichDescribed(described, User, updated);

  // Notification de l'invité par e-mail (best-effort : ne bloque jamais l'invitation).
  try {
    const inviterName = req.user?.name || 'Un membre';
    const roleLabel = svc.normalizeWorkspaceRole(req.body?.role) === 'admin' ? 'administrateur' : 'membre';
    const html = emailService.generateNotificationTemplate(
      `Bonjour ${target.name || 'cher collaborateur'},<br><br>` +
      `<strong>${inviterName}</strong> vous invite à rejoindre l'espace Business « <strong>${ws.name}</strong> » sur Trivida, en tant que <strong>${roleLabel}</strong>.<br><br>` +
      `Ouvrez l'application Trivida puis allez dans <strong>Réglages → Mes invitations</strong> (ou l'onglet Business → Équipe) pour accepter ou refuser.<br><br>` +
      `Cette invitation expire dans 14 jours.`,
      'Trivida'
    );
    emailService.sendGenericEmail({
      email: target.email,
      subject: `Invitation à rejoindre « ${ws.name} » sur Trivida`,
      html,
      text: `${inviterName} vous invite à rejoindre l'espace « ${ws.name} » sur Trivida en tant que ${roleLabel}. Ouvrez Trivida → Réglages → Mes invitations pour accepter ou refuser (expire dans 14 jours).`,
    }).catch(() => {});
  } catch (_) { /* la notification ne doit jamais bloquer l'invitation */ }

  return sendResponse(res, described, 'Invitation envoyée');
});

// ─── Cycle de vie d'une invitation (acceptation / refus par l'invité) ────────

exports.listMyInvitations = asyncHandler(async (req, res) => {
  const { Workspace, User } = getModels(req);
  const userId = req.user._id;

  const workspaces = await Workspace.find({ 'members.userId': userId }).lean();
  const invitations = [];

  for (const ws of workspaces || []) {
    const invitation = svc.getPendingInvitation(ws, userId);
    if (!invitation) continue;
    const ownerPlan = await resolveOwnerPlan(User, ws);
    invitations.push({
      workspaceId: ws._id != null ? ws._id : ws.id,
      workspaceName: ws.name,
      role: svc.normalizeWorkspaceRole(invitation.role),
      invitedBy: invitation.invitedBy != null ? String(invitation.invitedBy) : null,
      invitedAt: invitation.invitedAt || null,
      expiresAt: invitation.expiresAt || null,
      ownerPlan,
    });
  }

  return sendResponse(res, invitations, 'Invitations en attente');
});

exports.acceptInvitation = asyncHandler(async (req, res) => {
  const { Workspace, User } = getModels(req);
  const userId = req.user._id;

  const ws = await loadWorkspace(Workspace, req.params.id);
  const ownerPlan = await resolveOwnerPlan(User, ws);

  const result = svc.acceptInvitation(ws, userId);
  if (!result.ok) fail(result.reason);

  const updated = await Workspace.findByIdAndUpdate(
    ws._id,
    { $set: { members: result.workspace.members } },
    { new: true }
  ).lean();

  const described = svc.describeWorkspace(updated, userId, { ownerPlan });
  await enrichDescribed(described, User, updated);

  return sendResponse(res, described, 'Invitation acceptée');
});

exports.declineInvitation = asyncHandler(async (req, res) => {
  const { Workspace, User } = getModels(req);
  const userId = req.user._id;

  const ws = await loadWorkspace(Workspace, req.params.id);

  const result = svc.declineInvitation(ws, userId);
  if (!result.ok) fail(result.reason);

  const updated = await Workspace.findByIdAndUpdate(
    ws._id,
    { $set: { members: result.workspace.members } },
    { new: true }
  ).lean();

  return sendResponse(res, { workspaceId: ws._id != null ? ws._id : ws.id }, 'Invitation refusée');
});

exports.removeMember = asyncHandler(async (req, res) => {
  const { Workspace, User } = getModels(req);
  const actorId = req.user._id;

  const ws = await loadWorkspace(Workspace, req.params.id);
  const isSelf = String(req.params.userId) === String(actorId);
  // Un membre peut quitter l'espace par lui-même, même sans droit de gestion.
  // Le propriétaire ne peut pas se retirer (il doit supprimer le workspace).
  if (!isSelf && !svc.canManageMembers(ws, actorId)) {
    throw httpError('Action non autorisée', 403, 'FORBIDDEN');
  }
  if (isSelf && String(ws.ownerId) === String(actorId)) {
    throw httpError("Le propriétaire ne peut pas quitter : supprimez l'espace.", 400, 'CANNOT_REMOVE_OWNER');
  }

  const result = svc.removeMember(ws, req.params.userId);
  if (!result.ok) fail(result.reason);

  const ownerPlan = await resolveOwnerPlan(User, ws);
  const updated = await Workspace.findByIdAndUpdate(
    ws._id,
    { $set: { members: result.workspace.members } },
    { new: true }
  ).lean();

  const described2 = svc.describeWorkspace(updated, actorId, { ownerPlan });
  await enrichDescribed(described2, User, updated);

  return sendResponse(res, described2, 'Collaborateur retiré');
});

exports.changeMemberRole = asyncHandler(async (req, res) => {
  const { Workspace, User } = getModels(req);
  const actorId = req.user._id;

  const ws = await loadWorkspace(Workspace, req.params.id);

  const result = svc.changeMemberRole(ws, {
    actorId,
    targetUserId: req.params.userId,
    role: req.body?.role,
  });
  if (!result.ok) fail(result.reason);

  const ownerPlan = await resolveOwnerPlan(User, ws);
  const updated = await Workspace.findByIdAndUpdate(
    ws._id,
    { $set: { members: result.workspace.members } },
    { new: true }
  ).lean();

  const described3 = svc.describeWorkspace(updated, actorId, { ownerPlan });
  await enrichDescribed(described3, User, updated);

  return sendResponse(res, described3, 'Rôle mis à jour');
});

// ─── Suppression ────────────────────────────────────────────────────────────

exports.deleteWorkspace = asyncHandler(async (req, res) => {
  const { Workspace } = getModels(req);
  const actorId = req.user._id;

  const ws = await loadWorkspace(Workspace, req.params.id);
  if (!svc.canDeleteWorkspace(ws, actorId)) {
    throw httpError('Action non autorisée', 403, 'FORBIDDEN');
  }

  await Workspace.findByIdAndUpdate(
    ws._id,
    { $set: { deleted: true, deletedAt: new Date() } },
    { new: true }
  ).lean();

  return sendResponse(res, null, 'Workspace supprimé');
});
