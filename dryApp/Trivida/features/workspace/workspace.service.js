'use strict';

/**
 * Logique pure du multi-tenant Business (Phase 6, Mission 6).
 *
 * Aucune dépendance à Mongoose/Express : toutes les fonctions prennent un
 * workspace déjà chargé (objet plain) et retournent de nouvelles valeurs
 * (immutabilité — le workspace reçu n'est jamais muté).
 *
 * Source de vérité des plans : entitlements.registry (aucune duplication).
 */

const { PLANS, normalizePlan } = require('../auth/entitlements.registry');

const ROLES = Object.freeze(['owner', 'admin', 'member']);
const DEFAULT_ROLE = 'member';

/** Rôles collaborateurs attribuables (owner réservé au propriétaire). */
const ASSIGNABLE_ROLES = Object.freeze(['admin', 'member']);

/** Statuts d'un enregistrement membre (invitation différée — A-BIZ-1). */
const MEMBER_STATUSES = Object.freeze(['pending', 'accepted', 'declined']);
const ACTIVE_STATUS = 'accepted';
const PENDING_STATUS = 'pending';
const DECLINED_STATUS = 'declined';
/** Durée de validité par défaut d'une invitation (14 jours). */
const DEFAULT_INVITATION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

function normalizeWorkspaceRole(raw) {
  if (raw == null) return DEFAULT_ROLE;
  const v = String(raw).toLowerCase();
  // "viewer" est un alias de "member" (lecture seule, pas de gestion) :
  // le contrat expose Owner/Admin/Viewer, le stockage reste admin|member.
  if (v === 'viewer') return 'member';
  return ROLES.includes(v) ? v : DEFAULT_ROLE;
}

function getMembers(workspace) {
  return Array.isArray(workspace?.members) ? workspace.members : [];
}

/** Enregistrement membre brut (accepté, en attente ou refusé) pour un utilisateur. */
function findMemberEntry(workspace, userId) {
  if (!workspace || userId == null) return null;
  return getMembers(workspace).find(
    (m) => m && m.userId != null && String(m.userId) === String(userId)
  ) || null;
}

/** Statut d'un enregistrement membre (données historiques sans `status` = accepté). */
function memberStatus(member) {
  const s = member?.status;
  return MEMBER_STATUSES.includes(s) ? s : ACTIVE_STATUS;
}

function isActiveMember(member) {
  return !!member && memberStatus(member) === ACTIVE_STATUS;
}

/** Nombre de sièges occupés (exclut les invitations refusées). */
function countSeats(workspace) {
  return getMembers(workspace).filter((m) => memberStatus(m) !== DECLINED_STATUS).length;
}

/**
 * Rôle d'un utilisateur dans un workspace.
 * Le propriétaire est toujours 'owner', même absent de members[].
 * Une invitation en attente ou refusée ne confère aucun rôle (null).
 * Retourne null si l'utilisateur n'appartient pas au workspace.
 */
function getMemberRole(workspace, userId) {
  if (!workspace || userId == null) return null;

  if (workspace.ownerId != null && String(workspace.ownerId) === String(userId)) {
    return 'owner';
  }

  const member = findMemberEntry(workspace, userId);
  if (!isActiveMember(member)) return null;

  return normalizeWorkspaceRole(member.role);
}

function isWorkspaceMember(workspace, userId) {
  return getMemberRole(workspace, userId) !== null;
}

// --- Permissions -----------------------------------------------------------

function canManageMembers(workspace, userId) {
  const role = getMemberRole(workspace, userId);
  return role === 'owner' || role === 'admin';
}

function canChangeRoles(workspace, userId) {
  return getMemberRole(workspace, userId) === 'owner';
}

function canDeleteWorkspace(workspace, userId) {
  return getMemberRole(workspace, userId) === 'owner';
}

// --- Plans / sièges --------------------------------------------------------

function canUseCollaboration(plan) {
  const key = normalizePlan(plan);
  return PLANS[key].collaboration === true;
}

function maxWorkspaceMembers(plan) {
  const key = normalizePlan(plan);
  const included = PLANS[key].includedMembers;
  return Number.isFinite(included) ? included : 0;
}

// --- Mutations (retournent un nouveau workspace) ---------------------------

function cloneWorkspace(workspace, overrides = {}) {
  return {
    ...workspace,
    members: getMembers(workspace).map((m) => ({ ...m })),
    ...overrides,
  };
}

function addMember(workspace, { userId, role, invitedBy, ownerPlan } = {}) {
  const check = validateMemberAddition(workspace, { userId, role, ownerPlan });
  if (!check.ok) return check;

  const at = new Date();
  const newMember = {
    userId,
    role: normalizeWorkspaceRole(role),
    status: ACTIVE_STATUS,
    joinedAt: at,
    invitedBy: invitedBy != null ? invitedBy : workspace.ownerId,
    invitedAt: at,
    expiresAt: null,
  };

  // Remplace un éventuel enregistrement antérieur (invitation refusée).
  const members = getMembers(workspace).filter((m) => !(m && String(m.userId) === String(userId)));

  return {
    ok: true,
    workspace: cloneWorkspace(workspace, {
      members: [...members.map((m) => ({ ...m })), newMember],
    }),
  };
}

/**
 * Crée une invitation EN ATTENTE (A-BIZ-1) : l'invité n'intègre l'espace qu'après
 * acceptation. `expiresAt` borne la validité (TTL applicatif, défaut 14 jours).
 */
function createInvitation(workspace, { userId, role, invitedBy, ownerPlan, ttlMs, now } = {}) {
  const check = validateMemberAddition(workspace, { userId, role, ownerPlan });
  if (!check.ok) return check;

  const at = now ? new Date(now) : new Date();
  const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : DEFAULT_INVITATION_TTL_MS;

  const invitation = {
    userId,
    role: normalizeWorkspaceRole(role),
    status: PENDING_STATUS,
    invitedBy: invitedBy != null ? invitedBy : workspace.ownerId,
    invitedAt: at,
    expiresAt: new Date(at.getTime() + ttl),
    joinedAt: null,
  };

  // Remplace un enregistrement antérieur (invitation refusée/expirée).
  const members = getMembers(workspace).filter((m) => !(m && String(m.userId) === String(userId)));

  return {
    ok: true,
    invitation,
    workspace: cloneWorkspace(workspace, {
      members: [...members.map((m) => ({ ...m })), invitation],
    }),
  };
}

/** Invitation en attente et non expirée pour un utilisateur (sinon null). */
function getPendingInvitation(workspace, userId, { now } = {}) {
  const entry = findMemberEntry(workspace, userId);
  if (!entry || memberStatus(entry) !== PENDING_STATUS) return null;
  const at = now ? new Date(now) : new Date();
  if (entry.expiresAt && new Date(entry.expiresAt) <= at) return null;
  return entry;
}

/** L'invité accepte : l'enregistrement devient actif. */
function acceptInvitation(workspace, userId, { now } = {}) {
  if (!workspace) return { ok: false, reason: 'workspace_required' };
  if (userId == null) return { ok: false, reason: 'user_required' };

  const entry = findMemberEntry(workspace, userId);
  if (!entry || memberStatus(entry) !== PENDING_STATUS) {
    return { ok: false, reason: 'invitation_not_found' };
  }

  const at = now ? new Date(now) : new Date();
  if (entry.expiresAt && new Date(entry.expiresAt) <= at) {
    return { ok: false, reason: 'invitation_expired' };
  }

  return {
    ok: true,
    workspace: cloneWorkspace(workspace, {
      members: getMembers(workspace).map((m) =>
        m && String(m.userId) === String(userId)
          ? { ...m, status: ACTIVE_STATUS, joinedAt: at, expiresAt: null }
          : { ...m }
      ),
    }),
  };
}

/** L'invité refuse : l'enregistrement passe à 'declined' (conservé pour l'audit). */
function declineInvitation(workspace, userId) {
  if (!workspace) return { ok: false, reason: 'workspace_required' };
  if (userId == null) return { ok: false, reason: 'user_required' };

  const entry = findMemberEntry(workspace, userId);
  if (!entry || memberStatus(entry) !== PENDING_STATUS) {
    return { ok: false, reason: 'invitation_not_found' };
  }

  return {
    ok: true,
    workspace: cloneWorkspace(workspace, {
      members: getMembers(workspace).map((m) =>
        m && String(m.userId) === String(userId) ? { ...m, status: DECLINED_STATUS } : { ...m }
      ),
    }),
  };
}

/**
 * Validation commune d'un ajout de membre (immédiat ou invité).
 * Retourne { ok: true } ou { ok: false, reason, limit? }.
 */
function validateMemberAddition(workspace, { userId, role, ownerPlan } = {}) {
  if (userId == null) return { ok: false, reason: 'user_required' };
  if (!workspace) return { ok: false, reason: 'workspace_required' };

  if (workspace.ownerId != null && String(workspace.ownerId) === String(userId)) {
    return { ok: false, reason: 'already_owner' };
  }

  if (!canUseCollaboration(ownerPlan)) {
    return { ok: false, reason: 'business_plan_required' };
  }

  if (isActiveMember(findMemberEntry(workspace, userId))) {
    return { ok: false, reason: 'already_member' };
  }

  if (role != null && String(role).toLowerCase() === 'owner') {
    return { ok: false, reason: 'cannot_assign_owner' };
  }

  const limit = maxWorkspaceMembers(ownerPlan);
  if (countSeats(workspace) >= limit) {
    return { ok: false, reason: 'member_limit_reached', limit };
  }

  return { ok: true };
}

function removeMember(workspace, userId) {
  if (!workspace) return { ok: false, reason: 'workspace_required' };
  if (userId == null) return { ok: false, reason: 'user_required' };

  if (workspace.ownerId != null && String(workspace.ownerId) === String(userId)) {
    return { ok: false, reason: 'cannot_remove_owner' };
  }

  // Retire toute trace de l'utilisateur : membre actif, invitation en attente
  // (annulation) ou refusée.
  if (!findMemberEntry(workspace, userId)) {
    return { ok: false, reason: 'not_a_member' };
  }

  return {
    ok: true,
    workspace: cloneWorkspace(workspace, {
      members: getMembers(workspace)
        .filter((m) => m && String(m.userId) !== String(userId))
        .map((m) => ({ ...m })),
    }),
  };
}

function changeMemberRole(workspace, { actorId, targetUserId, role } = {}) {
  if (!workspace) return { ok: false, reason: 'workspace_required' };
  if (targetUserId == null) return { ok: false, reason: 'user_required' };

  if (getMemberRole(workspace, actorId) !== 'owner') {
    return { ok: false, reason: 'forbidden' };
  }

  if (workspace.ownerId != null && String(workspace.ownerId) === String(targetUserId)) {
    return { ok: false, reason: 'cannot_change_owner' };
  }

  if (role != null && String(role).toLowerCase() === 'owner') {
    return { ok: false, reason: 'cannot_assign_owner' };
  }

  if (!isWorkspaceMember(workspace, targetUserId)) {
    return { ok: false, reason: 'not_a_member' };
  }

  const nextRole = normalizeWorkspaceRole(role);

  return {
    ok: true,
    workspace: cloneWorkspace(workspace, {
      members: getMembers(workspace).map((m) =>
        m && String(m.userId) === String(targetUserId) ? { ...m, role: nextRole } : { ...m }
      ),
    }),
  };
}

// --- Vues ------------------------------------------------------------------

function describeWorkspace(workspace, userId, { ownerPlan, now } = {}) {
  const role = getMemberRole(workspace, userId);
  if (!role) return null;

  const at = now ? new Date(now) : new Date();
  const manager = canManageMembers(workspace, userId);
  const activeMembers = getMembers(workspace).filter(isActiveMember);
  const pending = getMembers(workspace).filter(
    (m) => memberStatus(m) === PENDING_STATUS && !(m.expiresAt && new Date(m.expiresAt) <= at)
  );

  const view = {
    id: workspace._id != null ? workspace._id : workspace.id,
    name: workspace.name,
    ownerId: workspace.ownerId != null ? String(workspace.ownerId) : null,
    ownerPlan: ownerPlan || null,
    collaboration: canUseCollaboration(ownerPlan),
    role,
    isOwner: role === 'owner',
    canManageMembers: manager,
    canChangeRoles: canChangeRoles(workspace, userId),
    canDelete: canDeleteWorkspace(workspace, userId),
    collaborators: activeMembers.length,
    seatLimit: maxWorkspaceMembers(ownerPlan),
    members: activeMembers.map((m) => ({
      userId: m.userId != null ? String(m.userId) : null,
      role: normalizeWorkspaceRole(m.role),
      status: memberStatus(m),
      joinedAt: m.joinedAt || null,
    })),
  };

  // Les invitations en attente ne sont visibles que des gestionnaires.
  if (manager) {
    view.pendingInvitations = pending.map((m) => ({
      userId: m.userId != null ? String(m.userId) : null,
      role: normalizeWorkspaceRole(m.role),
      status: PENDING_STATUS,
      invitedAt: m.invitedAt || null,
      expiresAt: m.expiresAt || null,
    }));
  }

  return view;
}

// --- Sync multi-tenant -----------------------------------------------------

/**
 * Détermine à qui appartiennent les données poussées par un utilisateur.
 * - Sans workspace : mode solo, propriétaire = l'utilisateur.
 * - Avec workspace : propriétaire = ownerId du workspace, données partagées.
 */
function resolvePushOwnership({ userId, workspace, ownerPlan } = {}) {
  if (!workspace) {
    return { ok: true, ownerId: userId, workspaceId: null };
  }

  if (!canUseCollaboration(ownerPlan)) {
    return { ok: false, reason: 'business_plan_required' };
  }

  if (!isWorkspaceMember(workspace, userId)) {
    return { ok: false, reason: 'not_a_member' };
  }

  return {
    ok: true,
    ownerId: workspace.ownerId,
    workspaceId: workspace._id != null ? workspace._id : workspace.id,
  };
}

/**
 * Construit le filtre Mongo de pull pour un tenant.
 * - Solo : { userId, deleted != true }
 * - Workspace : union (userId OU workspaceId ∈ ids), plus filtre deleted.
 * - Incrémental : ajoute une fenêtre temporelle (updatedAt/createdAt/deletedAt).
 * - `includeDeleted` (sync par curseur keyset) : n'exclut pas les tombstones,
 *   pour que les suppressions survenues après le curseur soient propagées.
 */
function buildTenantFilter({ userId, workspaceIds = [], incremental = false, since, includeDeleted = false } = {}) {
  const hasWorkspaces = Array.isArray(workspaceIds) && workspaceIds.length > 0;

  const tenantClause = hasWorkspaces
    ? {
        $or: [
          { userId },
          { workspaceId: { $in: workspaceIds } },
        ],
      }
    : { userId };

  if (!incremental) {
    if (includeDeleted) {
      return hasWorkspaces ? { $and: [tenantClause] } : { userId };
    }
    if (hasWorkspaces) {
      return {
        $and: [tenantClause, { deleted: { $ne: true } }],
      };
    }
    return { userId, deleted: { $ne: true } };
  }

  const timeClause = {
    $or: [
      { updatedAt: { $gte: since } },
      { createdAt: { $gte: since } },
      { deletedAt: { $gte: since } },
    ],
  };

  return {
    $and: [tenantClause, timeClause],
  };
}

module.exports = {
  ROLES,
  ASSIGNABLE_ROLES,
  MEMBER_STATUSES,
  ACTIVE_STATUS,
  PENDING_STATUS,
  DECLINED_STATUS,
  DEFAULT_INVITATION_TTL_MS,
  normalizeWorkspaceRole,
  findMemberEntry,
  memberStatus,
  isActiveMember,
  countSeats,
  getMemberRole,
  isWorkspaceMember,
  canManageMembers,
  canChangeRoles,
  canDeleteWorkspace,
  canUseCollaboration,
  maxWorkspaceMembers,
  addMember,
  createInvitation,
  getPendingInvitation,
  acceptInvitation,
  declineInvitation,
  removeMember,
  changeMemberRole,
  describeWorkspace,
  resolvePushOwnership,
  buildTenantFilter,
};
