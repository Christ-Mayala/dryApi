'use strict';

/**
 * Tests unitaires — logique multi-tenant Business (Phase 6, Mission 6).
 *
 * Couvre le domaine pur (sans DB) :
 *   - rôles et permissions (owner / admin / member)
 *   - limites de sièges par plan (Business = 3 collaborateurs inclus)
 *   - ajout / retrait / changement de rôle d'un membre
 *   - accès collaboration réservé au plan Business
 *   - résolution de la propriété lors d'un push de sync
 *   - construction du filtre de tenant pour le pull de sync
 */

const svc = require('../../dryApp/Trivida/features/workspace/workspace.service');

const OWNER = 'OWNER_1';
const ADMIN = 'ADMIN_1';
const MEMBER = 'MEMBER_1';
const STRANGER = 'STRANGER_1';

function makeWorkspace(overrides = {}) {
  return {
    _id: 'WS_1',
    ownerId: OWNER,
    name: 'Boutique A',
    members: [
      { userId: ADMIN, role: 'admin', joinedAt: new Date('2026-01-01'), invitedBy: OWNER },
      { userId: MEMBER, role: 'member', joinedAt: new Date('2026-01-02'), invitedBy: OWNER },
    ],
    deleted: false,
    ...overrides,
  };
}

describe('normalizeWorkspaceRole', () => {
  test('accepte owner / admin / member (insensible à la casse)', () => {
    expect(svc.normalizeWorkspaceRole('OWNER')).toBe('owner');
    expect(svc.normalizeWorkspaceRole('Admin')).toBe('admin');
    expect(svc.normalizeWorkspaceRole('member')).toBe('member');
  });

  test('retombe sur member pour une valeur inconnue / vide', () => {
    expect(svc.normalizeWorkspaceRole('root')).toBe('member');
    expect(svc.normalizeWorkspaceRole(null)).toBe('member');
    expect(svc.normalizeWorkspaceRole(undefined)).toBe('member');
  });
});

describe('getMemberRole / isWorkspaceMember', () => {
  const ws = makeWorkspace();

  test('le propriétaire est toujours owner, même absent de members[]', () => {
    expect(svc.getMemberRole(ws, OWNER)).toBe('owner');
    expect(svc.isWorkspaceMember(ws, OWNER)).toBe(true);
  });

  test('un membre déclaré retourne son rôle', () => {
    expect(svc.getMemberRole(ws, ADMIN)).toBe('admin');
    expect(svc.getMemberRole(ws, MEMBER)).toBe('member');
  });

  test('un étranger n’est pas membre', () => {
    expect(svc.getMemberRole(ws, STRANGER)).toBeNull();
    expect(svc.isWorkspaceMember(ws, STRANGER)).toBe(false);
  });

  test('tolère un workspace vide / undefined', () => {
    expect(svc.getMemberRole(null, OWNER)).toBeNull();
    expect(svc.getMemberRole({}, OWNER)).toBeNull();
  });
});

describe('permissions', () => {
  const ws = makeWorkspace();

  test('canManageMembers : owner et admin uniquement', () => {
    expect(svc.canManageMembers(ws, OWNER)).toBe(true);
    expect(svc.canManageMembers(ws, ADMIN)).toBe(true);
    expect(svc.canManageMembers(ws, MEMBER)).toBe(false);
    expect(svc.canManageMembers(ws, STRANGER)).toBe(false);
  });

  test('canChangeRoles : owner uniquement', () => {
    expect(svc.canChangeRoles(ws, OWNER)).toBe(true);
    expect(svc.canChangeRoles(ws, ADMIN)).toBe(false);
    expect(svc.canChangeRoles(ws, MEMBER)).toBe(false);
  });

  test('canDeleteWorkspace : owner uniquement', () => {
    expect(svc.canDeleteWorkspace(ws, OWNER)).toBe(true);
    expect(svc.canDeleteWorkspace(ws, ADMIN)).toBe(false);
  });
});

describe('plans et collaboration', () => {
  test('seule l’offre Business autorise la collaboration', () => {
    expect(svc.canUseCollaboration('business')).toBe(true);
    expect(svc.canUseCollaboration('premium')).toBe(false);
    expect(svc.canUseCollaboration('free')).toBe(false);
    expect(svc.canUseCollaboration('standard')).toBe(false);
  });

  test('sièges collaborateurs : Business = 3, sinon 0', () => {
    expect(svc.maxWorkspaceMembers('business')).toBe(3);
    expect(svc.maxWorkspaceMembers('premium')).toBe(0);
    expect(svc.maxWorkspaceMembers('free')).toBe(0);
    expect(svc.maxWorkspaceMembers('unknown')).toBe(0);
  });
});

describe('addMember', () => {
  test('ajoute un collaborateur valide', () => {
    const ws = makeWorkspace({ members: [] });
    const res = svc.addMember(ws, { userId: MEMBER, role: 'member', invitedBy: OWNER, ownerPlan: 'business' });

    expect(res.ok).toBe(true);
    expect(res.workspace.members).toHaveLength(1);
    expect(res.workspace.members[0]).toEqual(
      expect.objectContaining({ userId: MEMBER, role: 'member', invitedBy: OWNER })
    );
    // immutabilité : le workspace d'origine ne doit pas être muté
    expect(ws.members).toHaveLength(0);
  });

  test('refuse le propriétaire', () => {
    const res = svc.addMember(makeWorkspace(), { userId: OWNER, ownerPlan: 'business' });
    expect(res).toEqual({ ok: false, reason: 'already_owner' });
  });

  test('refuse un membre déjà présent', () => {
    const res = svc.addMember(makeWorkspace(), { userId: MEMBER, ownerPlan: 'business' });
    expect(res).toEqual({ ok: false, reason: 'already_member' });
  });

  test('refuse au-delà de 3 collaborateurs (Business)', () => {
    const ws = makeWorkspace({
      members: [
        { userId: 'A', role: 'member' },
        { userId: 'B', role: 'member' },
        { userId: 'C', role: 'member' },
      ],
    });
    const res = svc.addMember(ws, { userId: 'D', ownerPlan: 'business' });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('member_limit_reached');
    expect(res.limit).toBe(3);
  });

  test('refuse un plan non Business', () => {
    const res = svc.addMember(makeWorkspace({ members: [] }), { userId: MEMBER, ownerPlan: 'premium' });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('business_plan_required');
  });

  test('normalise un rôle invalide en member et refuse owner explicite', () => {
    const okRes = svc.addMember(makeWorkspace({ members: [] }), { userId: MEMBER, role: 'root', ownerPlan: 'business' });
    expect(okRes.ok).toBe(true);
    expect(okRes.workspace.members[0].role).toBe('member');

    const ownerRes = svc.addMember(makeWorkspace({ members: [] }), { userId: MEMBER, role: 'owner', ownerPlan: 'business' });
    expect(ownerRes).toEqual({ ok: false, reason: 'cannot_assign_owner' });
  });

  test('refuse un userId manquant', () => {
    const res = svc.addMember(makeWorkspace(), { userId: null, ownerPlan: 'business' });
    expect(res).toEqual({ ok: false, reason: 'user_required' });
  });
});

describe('removeMember', () => {
  test('retire un collaborateur', () => {
    const res = svc.removeMember(makeWorkspace(), MEMBER);
    expect(res.ok).toBe(true);
    expect(res.workspace.members.map(m => m.userId)).toEqual([ADMIN]);
  });

  test('refuse de retirer le propriétaire', () => {
    const res = svc.removeMember(makeWorkspace(), OWNER);
    expect(res).toEqual({ ok: false, reason: 'cannot_remove_owner' });
  });

  test('refuse un non-membre', () => {
    const res = svc.removeMember(makeWorkspace(), STRANGER);
    expect(res).toEqual({ ok: false, reason: 'not_a_member' });
  });
});

describe('changeMemberRole', () => {
  test('le propriétaire peut changer un rôle admin <-> member', () => {
    const res = svc.changeMemberRole(makeWorkspace(), { actorId: OWNER, targetUserId: MEMBER, role: 'admin' });
    expect(res.ok).toBe(true);
    const member = res.workspace.members.find(m => m.userId === MEMBER);
    expect(member.role).toBe('admin');
  });

  test('seul le propriétaire peut changer un rôle', () => {
    const res = svc.changeMemberRole(makeWorkspace(), { actorId: ADMIN, targetUserId: MEMBER, role: 'admin' });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('forbidden');
  });

  test('refuse de modifier le rôle du propriétaire', () => {
    const res = svc.changeMemberRole(makeWorkspace(), { actorId: OWNER, targetUserId: OWNER, role: 'member' });
    expect(res).toEqual({ ok: false, reason: 'cannot_change_owner' });
  });

  test('refuse d’attribuer le rôle owner', () => {
    const res = svc.changeMemberRole(makeWorkspace(), { actorId: OWNER, targetUserId: MEMBER, role: 'owner' });
    expect(res).toEqual({ ok: false, reason: 'cannot_assign_owner' });
  });

  test('refuse un non-membre', () => {
    const res = svc.changeMemberRole(makeWorkspace(), { actorId: OWNER, targetUserId: STRANGER, role: 'admin' });
    expect(res).toEqual({ ok: false, reason: 'not_a_member' });
  });
});

describe('describeWorkspace', () => {
  test('retourne rôle et permissions pour le propriétaire', () => {
    const d = svc.describeWorkspace(makeWorkspace(), OWNER, { ownerPlan: 'business' });
    expect(d).toEqual(expect.objectContaining({
      id: 'WS_1',
      name: 'Boutique A',
      role: 'owner',
      isOwner: true,
      canManageMembers: true,
      canChangeRoles: true,
      canDelete: true,
      collaborators: 2,
      seatLimit: 3,
    }));
  });

  test('retourne les permissions d’un admin', () => {
    const d = svc.describeWorkspace(makeWorkspace(), ADMIN, { ownerPlan: 'business' });
    expect(d).toEqual(expect.objectContaining({
      role: 'admin',
      isOwner: false,
      canManageMembers: true,
      canChangeRoles: false,
      canDelete: false,
    }));
  });

  test('retourne null pour un étranger', () => {
    expect(svc.describeWorkspace(makeWorkspace(), STRANGER, { ownerPlan: 'business' })).toBeNull();
  });
});

describe('resolvePushOwnership', () => {
  const ws = makeWorkspace();

  test('push solo : propriété = utilisateur, sans workspace', () => {
    expect(svc.resolvePushOwnership({ userId: OWNER, workspace: null, ownerPlan: null }))
      .toEqual({ ok: true, ownerId: OWNER, workspaceId: null });
  });

  test('push partagé : propriété = propriétaire du workspace', () => {
    expect(svc.resolvePushOwnership({ userId: MEMBER, workspace: ws, ownerPlan: 'business' }))
      .toEqual({ ok: true, ownerId: OWNER, workspaceId: 'WS_1' });
  });

  test('refuse un non-membre du workspace', () => {
    const res = svc.resolvePushOwnership({ userId: STRANGER, workspace: ws, ownerPlan: 'business' });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('not_a_member');
  });

  test('refuse si le propriétaire n’a plus l’offre Business', () => {
    const res = svc.resolvePushOwnership({ userId: MEMBER, workspace: ws, ownerPlan: 'premium' });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('business_plan_required');
  });
});

describe('buildTenantFilter', () => {
  const since = new Date('2026-03-01T00:00:00Z');

  test('solo, pull complet : { userId, deleted != true }', () => {
    expect(svc.buildTenantFilter({ userId: OWNER, workspaceIds: [] }))
      .toEqual({ userId: OWNER, deleted: { $ne: true } });
  });

  test('solo, pull incrémental : $and(userId, timestamps)', () => {
    const f = svc.buildTenantFilter({ userId: OWNER, workspaceIds: [], incremental: true, since });
    expect(f).toEqual({
      $and: [
        { userId: OWNER },
        { $or: [
          { updatedAt: { $gte: since } },
          { createdAt: { $gte: since } },
          { deletedAt: { $gte: since } },
        ] },
      ],
    });
  });

  test('workspace, pull complet : union userId / workspaceId + deleted', () => {
    const f = svc.buildTenantFilter({ userId: MEMBER, workspaceIds: ['WS_1', 'WS_2'] });
    expect(f).toEqual({
      $and: [
        { $or: [ { userId: MEMBER }, { workspaceId: { $in: ['WS_1', 'WS_2'] } } ] },
        { deleted: { $ne: true } },
      ],
    });
  });

  test('workspace, pull incrémental : union tenant + timestamps', () => {
    const f = svc.buildTenantFilter({ userId: MEMBER, workspaceIds: ['WS_1'], incremental: true, since });
    expect(f).toEqual({
      $and: [
        { $or: [ { userId: MEMBER }, { workspaceId: { $in: ['WS_1'] } } ] },
        { $or: [
          { updatedAt: { $gte: since } },
          { createdAt: { $gte: since } },
          { deletedAt: { $gte: since } },
        ] },
      ],
    });
  });
});

describe('rôle Viewer (alias de member)', () => {
  test('normalizeWorkspaceRole("viewer") -> member', () => {
    expect(svc.normalizeWorkspaceRole('viewer')).toBe('member');
    expect(svc.normalizeWorkspaceRole('VIEWER')).toBe('member');
  });

  test('addMember avec role viewer stocke member', () => {
    const res = svc.addMember(makeWorkspace({ members: [] }), {
      userId: MEMBER, role: 'viewer', ownerPlan: 'business',
    });
    expect(res.ok).toBe(true);
    expect(res.workspace.members[0].role).toBe('member');
  });
});

describe('isolation entre deux workspaces', () => {
  test('le filtre tenant d’un membre WS_A n’inclut jamais WS_B', () => {
    const f = svc.buildTenantFilter({ userId: MEMBER, workspaceIds: ['WS_A'] });
    const clause = f.$and[0].$or;
    expect(clause).toEqual([
      { userId: MEMBER },
      { workspaceId: { $in: ['WS_A'] } },
    ]);
    // Aucune référence à WS_B
    expect(JSON.stringify(f)).not.toContain('WS_B');
  });

  test('resolvePushOwnership cible le propriétaire du workspace courant uniquement', () => {
    const wsA = makeWorkspace({ _id: 'WS_A', ownerId: 'OWNER_A' });
    const r = svc.resolvePushOwnership({ userId: MEMBER, workspace: wsA, ownerPlan: 'business' });
    expect(r.ownerId).toBe('OWNER_A');
    expect(r.workspaceId).toBe('WS_A');
  });

  test('un membre ne peut pas pousser dans un workspace dont il est absent', () => {
    const wsB = makeWorkspace({ _id: 'WS_B', ownerId: 'OWNER_B', members: [] });
    const r = svc.resolvePushOwnership({ userId: MEMBER, workspace: wsB, ownerPlan: 'business' });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('not_a_member');
  });
});

describe('invitations différées (A-BIZ-1)', () => {
  test('createInvitation crée un membre en attente avec TTL', () => {
    const now = new Date('2026-06-01T10:00:00Z');
    const res = svc.createInvitation(makeWorkspace({ members: [] }), {
      userId: MEMBER, role: 'member', invitedBy: OWNER, ownerPlan: 'business', now,
    });

    expect(res.ok).toBe(true);
    expect(res.invitation.status).toBe('pending');
    expect(res.workspace.members[0]).toEqual(expect.objectContaining({
      userId: MEMBER, role: 'member', status: 'pending', joinedAt: null,
    }));
    const expires = new Date(res.workspace.members[0].expiresAt);
    expect(expires.getTime()).toBe(now.getTime() + svc.DEFAULT_INVITATION_TTL_MS);
  });

  test('une invitation en attente ne confère aucun rôle mais occupe un siège', () => {
    const res = svc.createInvitation(makeWorkspace({ members: [] }), { userId: MEMBER, ownerPlan: 'business' });

    expect(svc.getMemberRole(res.workspace, MEMBER)).toBeNull();
    expect(svc.isWorkspaceMember(res.workspace, MEMBER)).toBe(false);
    expect(svc.countSeats(res.workspace)).toBe(1);
  });

  test('createInvitation refuse un plan non Business', () => {
    const res = svc.createInvitation(makeWorkspace({ members: [] }), { userId: MEMBER, ownerPlan: 'premium' });
    expect(res).toEqual({ ok: false, reason: 'business_plan_required' });
  });

  test('createInvitation refuse un membre déjà actif', () => {
    const res = svc.createInvitation(makeWorkspace(), { userId: MEMBER, ownerPlan: 'business' });
    expect(res).toEqual({ ok: false, reason: 'already_member' });
  });

  test('createInvitation peut ré-inviter un membre ayant décliné', () => {
    const base = makeWorkspace({ members: [{ userId: MEMBER, role: 'member', status: 'declined' }] });
    const res = svc.createInvitation(base, { userId: MEMBER, ownerPlan: 'business' });

    expect(res.ok).toBe(true);
    expect(res.workspace.members).toHaveLength(1);
    expect(res.workspace.members[0].status).toBe('pending');
  });

  test('getPendingInvitation retourne la valide et ignore l’expirée', () => {
    const now = new Date('2026-06-10T00:00:00Z');
    const pending = { userId: MEMBER, role: 'member', status: 'pending', invitedAt: new Date('2026-06-01T00:00:00Z'), expiresAt: new Date('2026-06-15T00:00:00Z') };
    const expired = { userId: MEMBER, role: 'member', status: 'pending', invitedAt: new Date('2026-05-01T00:00:00Z'), expiresAt: new Date('2026-05-15T00:00:00Z') };

    expect(svc.getPendingInvitation(makeWorkspace({ members: [pending] }), MEMBER, { now })).toEqual(pending);
    expect(svc.getPendingInvitation(makeWorkspace({ members: [expired] }), MEMBER, { now })).toBeNull();
    expect(svc.getPendingInvitation(makeWorkspace(), MEMBER)).toBeNull();
  });

  test('acceptInvitation active le membre', () => {
    const now = new Date('2026-06-10T00:00:00Z');
    const ws = makeWorkspace({ members: [{ userId: MEMBER, role: 'admin', status: 'pending', expiresAt: new Date('2026-06-15T00:00:00Z') }] });

    const res = svc.acceptInvitation(ws, MEMBER, { now });

    expect(res.ok).toBe(true);
    const m = res.workspace.members.find((x) => x.userId === MEMBER);
    expect(m.status).toBe('accepted');
    expect(m.expiresAt).toBeNull();
    expect(svc.getMemberRole(res.workspace, MEMBER)).toBe('admin');
  });

  test('acceptInvitation refuse une invitation expirée', () => {
    const now = new Date('2026-06-20T00:00:00Z');
    const ws = makeWorkspace({ members: [{ userId: MEMBER, role: 'member', status: 'pending', expiresAt: new Date('2026-06-15T00:00:00Z') }] });
    expect(svc.acceptInvitation(ws, MEMBER, { now })).toEqual({ ok: false, reason: 'invitation_expired' });
  });

  test('acceptInvitation refuse une invitation absente', () => {
    expect(svc.acceptInvitation(makeWorkspace(), STRANGER)).toEqual({ ok: false, reason: 'invitation_not_found' });
  });

  test('declineInvitation marque l’invitation refusée et libère le siège', () => {
    const ws = makeWorkspace({ members: [{ userId: MEMBER, role: 'member', status: 'pending' }] });
    const res = svc.declineInvitation(ws, MEMBER);

    expect(res.ok).toBe(true);
    expect(res.workspace.members.find((m) => m.userId === MEMBER).status).toBe('declined');
    expect(svc.isWorkspaceMember(res.workspace, MEMBER)).toBe(false);
    expect(svc.countSeats(res.workspace)).toBe(0);
  });

  test('declineInvitation refuse une invitation absente', () => {
    expect(svc.declineInvitation(makeWorkspace(), STRANGER)).toEqual({ ok: false, reason: 'invitation_not_found' });
  });

  test('describeWorkspace ne compte que les membres actifs et expose les invitations aux gestionnaires', () => {
    const ws = makeWorkspace({
      members: [
        { userId: ADMIN, role: 'admin', status: 'accepted' },
        { userId: MEMBER, role: 'member', status: 'pending', expiresAt: new Date(Date.now() + 864e5) },
      ],
    });

    const asOwner = svc.describeWorkspace(ws, OWNER, { ownerPlan: 'business' });
    expect(asOwner.collaborators).toBe(1);
    expect(asOwner.pendingInvitations).toHaveLength(1);
    expect(asOwner.pendingInvitations[0].userId).toBe(MEMBER);
  });

  test('removeMember annule aussi une invitation en attente', () => {
    const ws = makeWorkspace({ members: [{ userId: MEMBER, role: 'member', status: 'pending' }] });
    const res = svc.removeMember(ws, MEMBER);
    expect(res.ok).toBe(true);
    expect(res.workspace.members).toHaveLength(0);
  });
});
