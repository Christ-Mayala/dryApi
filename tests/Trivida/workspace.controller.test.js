'use strict';

/**
 * Tests unitaires — Workspace Controller (Phase 6, Mission 6).
 *
 * Vérifie la couche HTTP (gating plan, autorisations, mapping d'erreurs)
 * au-dessus du service pur déjà testé. Les modèles Mongoose sont remplacés
 * par des doubles en mémoire.
 */

jest.mock('express-async-handler', () => (fn) => fn);
jest.mock('../../dry/utils/http/response');
jest.mock('../../dry/utils/http/httpError', () => ({
  httpError: (message, statusCode = 400, apiCode) => {
    const err = new Error(message);
    err.statusCode = statusCode;
    if (apiCode) err.apiCode = apiCode;
    return err;
  },
}));

const sendResponse = require('../../dry/utils/http/response');
const ctrl = require('../../dryApp/Trivida/features/workspace/controller/workspace.controller');

sendResponse.mockImplementation((res, data, message, success = true, pagination, status = 200) => {
  res.statusCode = status;
  res.body = data;
  res.success = success;
  res.message = message;
  return res;
});

const OWNER = 'OWNER_1';
const ADMIN = 'ADMIN_1';
const MEMBER = 'MEMBER_1';
const STRANGER = 'STRANGER_1';

function q(value) {
  return { lean: () => Promise.resolve(value) };
}

function makeWorkspace(overrides = {}) {
  return {
    _id: 'WS_1',
    ownerId: OWNER,
    name: 'Boutique A',
    members: [
      { userId: ADMIN, role: 'admin', joinedAt: new Date('2026-01-01') },
      { userId: MEMBER, role: 'member', joinedAt: new Date('2026-01-02') },
    ],
    deleted: false,
    ...overrides,
  };
}

function makeUser(id, plan) {
  return {
    _id: id,
    premiumPlan: plan,
    premiumUntil: plan === 'free' ? null : new Date(Date.now() + 30 * 864e5),
  };
}

function makeModels({ workspace = null, workspaces = null, owner = null, targetUser = null, created = null, updated = null } = {}) {
  const list = workspaces || (workspace ? [workspace] : []);
  return {
    User: {
      findById: jest.fn(() => q(owner)),
      findOne: jest.fn(() => q(targetUser)),
    },
    Workspace: {
      findOne: jest.fn(() => q(workspace)),
      findById: jest.fn(() => q(workspace)),
      findByIdAndUpdate: jest.fn(() => q(updated)),
      find: jest.fn(() => q(list)),
      create: jest.fn(async (data) => ({ ...data, _id: created?._id || 'WS_NEW' })),
    },
  };
}

// Le controller demande le modèle sous son nom de tenant (`TrividaWorkspace`),
// conformément aux autres features Trivida. Le double le remappe sur Workspace.
const MODEL_ALIASES = { TrividaWorkspace: 'Workspace' };

function makeReq({ user, body = {}, params = {}, models }) {
  return {
    user,
    body,
    params,
    query: {},
    getModel: (name) => models[MODEL_ALIASES[name] || name],
  };
}

function makeRes() {
  return { statusCode: 200, body: undefined, locals: {} };
}

// ─── Création ────────────────────────────────────────────────────────────────

describe('createWorkspace', () => {
  test('refuse un plan non Business', async () => {
    const models = makeModels();
    const req = makeReq({ user: makeUser(OWNER, 'premium'), body: { name: 'X' }, models });

    await expect(ctrl.createWorkspace(req, makeRes())).rejects.toMatchObject({
      statusCode: 403,
      apiCode: 'BUSINESS_PLAN_REQUIRED',
    });
    expect(models.Workspace.create).not.toHaveBeenCalled();
  });

  test('crée le workspace du propriétaire Business', async () => {
    const models = makeModels({ workspace: null });
    const req = makeReq({ user: makeUser(OWNER, 'business'), body: { name: '  Boutique A  ' }, models });
    const res = makeRes();

    await ctrl.createWorkspace(req, res);

    expect(models.Workspace.create).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: OWNER, name: 'Boutique A' })
    );
    expect(sendResponse).toHaveBeenCalled();
    expect(res.body).toEqual(expect.objectContaining({ role: 'owner', seatLimit: 3 }));
  });

  test('refuse un second workspace actif pour le même propriétaire', async () => {
    const models = makeModels({ workspace: makeWorkspace() });
    const req = makeReq({ user: makeUser(OWNER, 'business'), body: {}, models });

    await expect(ctrl.createWorkspace(req, makeRes())).rejects.toMatchObject({
      statusCode: 409,
      apiCode: 'WORKSPACE_ALREADY_EXISTS',
    });
  });
});

// ─── Lecture ─────────────────────────────────────────────────────────────────

describe('getMyWorkspace', () => {
  test('404 si aucun workspace', async () => {
    const models = makeModels({ workspace: null });
    const req = makeReq({ user: makeUser(MEMBER, 'premium'), models });

    await expect(ctrl.getMyWorkspace(req, makeRes())).rejects.toMatchObject({
      statusCode: 404,
      apiCode: 'WORKSPACE_NOT_FOUND',
    });
  });

  test('retourne le workspace pour le propriétaire', async () => {
    const models = makeModels({ workspace: makeWorkspace(), owner: makeUser(OWNER, 'business') });
    const req = makeReq({ user: makeUser(OWNER, 'business'), models });
    const res = makeRes();

    await ctrl.getMyWorkspace(req, res);

    expect(res.body).toEqual(expect.objectContaining({
      role: 'owner', isOwner: true, collaborators: 2, seatLimit: 3,
    }));
  });

  test('retourne le workspace pour un collaborateur (rôle member)', async () => {
    const models = makeModels({ workspace: makeWorkspace(), owner: makeUser(OWNER, 'business') });
    const req = makeReq({ user: makeUser(MEMBER, 'premium'), models });
    const res = makeRes();

    await ctrl.getMyWorkspace(req, res);

    expect(res.body).toEqual(expect.objectContaining({ role: 'member', isOwner: false }));
  });
});

describe('getWorkspace (par id)', () => {
  test('un non-membre reçoit 403 sans aucune fuite de données', async () => {
    const models = makeModels({ workspace: makeWorkspace(), owner: makeUser(OWNER, 'business') });
    const req = makeReq({ user: makeUser(STRANGER, 'business'), params: { id: 'WS_1' }, models });
    sendResponse.mockClear();

    await expect(ctrl.getWorkspace(req, makeRes())).rejects.toMatchObject({
      statusCode: 403,
      apiCode: 'FORBIDDEN',
    });
    expect(sendResponse).not.toHaveBeenCalled();
  });

  test('le propriétaire lit son workspace par id', async () => {
    const models = makeModels({ workspace: makeWorkspace(), owner: makeUser(OWNER, 'business') });
    const req = makeReq({ user: makeUser(OWNER, 'business'), params: { id: 'WS_1' }, models });
    const res = makeRes();

    await ctrl.getWorkspace(req, res);

    expect(res.body).toEqual(expect.objectContaining({ role: 'owner', isOwner: true }));
  });

  test('404 si le workspace est introuvable', async () => {
    const models = makeModels({ workspace: null });
    const req = makeReq({ user: makeUser(OWNER, 'business'), params: { id: 'MISSING' }, models });

    await expect(ctrl.getWorkspace(req, makeRes())).rejects.toMatchObject({
      statusCode: 404,
      apiCode: 'WORKSPACE_NOT_FOUND',
    });
  });
});

// ─── Invitations ─────────────────────────────────────────────────────────────

describe('inviteMember', () => {
  test('refuse un acteur non-membre', async () => {
    const models = makeModels({ workspace: makeWorkspace() });
    const req = makeReq({
      user: makeUser(STRANGER, 'business'), params: { id: 'WS_1' }, body: { email: 'x@y.z' }, models,
    });

    await expect(ctrl.inviteMember(req, makeRes())).rejects.toMatchObject({ statusCode: 403 });
  });

  test('refuse un simple membre (non admin)', async () => {
    const models = makeModels({ workspace: makeWorkspace() });
    const req = makeReq({
      user: makeUser(MEMBER, 'business'), params: { id: 'WS_1' }, body: { email: 'x@y.z' }, models,
    });

    await expect(ctrl.inviteMember(req, makeRes())).rejects.toMatchObject({ statusCode: 403 });
  });

  test('un admin invite un nouvel utilisateur (invitation en attente)', async () => {
    const ws = makeWorkspace({ members: [{ userId: ADMIN, role: 'admin' }] });
    const updatedWs = {
      ...ws,
      members: [...ws.members, { userId: 'NEW_1', role: 'member', status: 'pending', expiresAt: new Date(Date.now() + 864e5) }],
    };
    const models = makeModels({
      workspace: ws,
      owner: makeUser(OWNER, 'business'),
      targetUser: makeUser('NEW_1', 'free'),
      updated: updatedWs,
    });
    const req = makeReq({
      user: makeUser(ADMIN, 'business'), params: { id: 'WS_1' }, body: { email: 'new@x.z' }, models,
    });
    const res = makeRes();

    await ctrl.inviteMember(req, res);

    expect(models.Workspace.findByIdAndUpdate).toHaveBeenCalled();
    // L'invité n'est pas encore membre : 1 collaborateur actif + 1 invitation en attente.
    expect(res.body).toEqual(expect.objectContaining({ collaborators: 1 }));
    expect(res.body.pendingInvitations).toHaveLength(1);
  });

  test('refuse un doublon', async () => {
    const models = makeModels({
      workspace: makeWorkspace(),
      owner: makeUser(OWNER, 'business'),
      targetUser: makeUser(MEMBER, 'free'),
    });
    const req = makeReq({
      user: makeUser(OWNER, 'business'), params: { id: 'WS_1' }, body: { email: 'm@x.z' }, models,
    });

    await expect(ctrl.inviteMember(req, makeRes())).rejects.toMatchObject({
      statusCode: 409,
      apiCode: 'ALREADY_MEMBER',
    });
  });

  test('refuse au-delà de la limite de sièges', async () => {
    const full = makeWorkspace({
      members: [
        { userId: 'A', role: 'member' },
        { userId: 'B', role: 'member' },
        { userId: 'C', role: 'member' },
      ],
    });
    const models = makeModels({
      workspace: full,
      owner: makeUser(OWNER, 'business'),
      targetUser: makeUser('NEW_1', 'free'),
    });
    const req = makeReq({
      user: makeUser(OWNER, 'business'), params: { id: 'WS_1' }, body: { email: 'new@x.z' }, models,
    });

    await expect(ctrl.inviteMember(req, makeRes())).rejects.toMatchObject({
      statusCode: 409,
      apiCode: 'MEMBER_LIMIT_REACHED',
    });
  });

  test('refuse si le propriétaire n’a plus l’offre Business', async () => {
    const models = makeModels({
      workspace: makeWorkspace(),
      owner: makeUser(OWNER, 'premium'),
      targetUser: makeUser('NEW_1', 'free'),
    });
    const req = makeReq({
      user: makeUser(OWNER, 'premium'), params: { id: 'WS_1' }, body: { email: 'new@x.z' }, models,
    });

    await expect(ctrl.inviteMember(req, makeRes())).rejects.toMatchObject({
      statusCode: 403,
      apiCode: 'BUSINESS_PLAN_REQUIRED',
    });
  });

  test('404 si l’invité est introuvable', async () => {
    const models = makeModels({
      workspace: makeWorkspace(),
      owner: makeUser(OWNER, 'business'),
      targetUser: null,
    });
    const req = makeReq({
      user: makeUser(OWNER, 'business'), params: { id: 'WS_1' }, body: { email: 'ghost@x.z' }, models,
    });

    await expect(ctrl.inviteMember(req, makeRes())).rejects.toMatchObject({
      statusCode: 404,
      apiCode: 'USER_NOT_FOUND',
    });
  });
});

// ─── Retrait / rôles / suppression ──────────────────────────────────────────

describe('removeMember', () => {
  test('le propriétaire retire un collaborateur', async () => {
    const ws = makeWorkspace();
    const models = makeModels({ workspace: ws, updated: { ...ws, members: [ws.members[0]] } });
    const req = makeReq({ user: makeUser(OWNER, 'business'), params: { id: 'WS_1', userId: MEMBER }, models });
    const res = makeRes();

    await ctrl.removeMember(req, res);

    expect(models.Workspace.findByIdAndUpdate).toHaveBeenCalled();
    expect(sendResponse).toHaveBeenCalled();
  });

  test('refuse de retirer le propriétaire', async () => {
    const models = makeModels({ workspace: makeWorkspace() });
    const req = makeReq({ user: makeUser(OWNER, 'business'), params: { id: 'WS_1', userId: OWNER }, models });

    await expect(ctrl.removeMember(req, makeRes())).rejects.toMatchObject({
      statusCode: 400,
      apiCode: 'CANNOT_REMOVE_OWNER',
    });
  });
});

describe('changeMemberRole', () => {
  test('un admin ne peut pas changer les rôles', async () => {
    const models = makeModels({ workspace: makeWorkspace() });
    const req = makeReq({
      user: makeUser(ADMIN, 'business'), params: { id: 'WS_1', userId: MEMBER }, body: { role: 'admin' }, models,
    });

    await expect(ctrl.changeMemberRole(req, makeRes())).rejects.toMatchObject({ statusCode: 403 });
  });

  test('le propriétaire change un rôle', async () => {
    const ws = makeWorkspace();
    const updated = { ...ws, members: ws.members.map(m => m.userId === MEMBER ? { ...m, role: 'admin' } : m) };
    const models = makeModels({ workspace: ws, updated });
    const req = makeReq({
      user: makeUser(OWNER, 'business'), params: { id: 'WS_1', userId: MEMBER }, body: { role: 'admin' }, models,
    });
    const res = makeRes();

    await ctrl.changeMemberRole(req, res);

    expect(models.Workspace.findByIdAndUpdate).toHaveBeenCalled();
    expect(sendResponse).toHaveBeenCalled();
  });
});

describe('deleteWorkspace', () => {
  test('le propriétaire supprime le workspace (soft delete)', async () => {
    const ws = makeWorkspace();
    const models = makeModels({ workspace: ws, updated: { ...ws, deleted: true } });
    const req = makeReq({ user: makeUser(OWNER, 'business'), params: { id: 'WS_1' }, models });
    const res = makeRes();

    await ctrl.deleteWorkspace(req, res);

    const updateArg = models.Workspace.findByIdAndUpdate.mock.calls[0][1];
    expect(updateArg.$set).toEqual(expect.objectContaining({ deleted: true }));
    expect(sendResponse).toHaveBeenCalled();
  });

  test('un admin ne peut pas supprimer', async () => {
    const models = makeModels({ workspace: makeWorkspace() });
    const req = makeReq({ user: makeUser(ADMIN, 'business'), params: { id: 'WS_1' }, models });

    await expect(ctrl.deleteWorkspace(req, makeRes())).rejects.toMatchObject({ statusCode: 403 });
  });
});

// ─── Invitations différées (A-BIZ-1) ────────────────────────────────────────

describe('listMyInvitations', () => {
  test('retourne les invitations en attente de l’utilisateur', async () => {
    const ws = makeWorkspace({
      members: [{ userId: MEMBER, role: 'member', status: 'pending', expiresAt: new Date(Date.now() + 864e5) }],
    });
    const models = makeModels({ workspaces: [ws], owner: makeUser(OWNER, 'business') });
    const req = makeReq({ user: makeUser(MEMBER, 'free'), models });
    const res = makeRes();

    await ctrl.listMyInvitations(req, res);

    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toEqual(expect.objectContaining({ workspaceId: 'WS_1', workspaceName: 'Boutique A', role: 'member' }));
  });

  test('ignore une invitation expirée', async () => {
    const ws = makeWorkspace({
      members: [{ userId: MEMBER, role: 'member', status: 'pending', expiresAt: new Date(Date.now() - 864e5) }],
    });
    const models = makeModels({ workspaces: [ws], owner: makeUser(OWNER, 'business') });
    const req = makeReq({ user: makeUser(MEMBER, 'free'), models });
    const res = makeRes();

    await ctrl.listMyInvitations(req, res);

    expect(res.body).toHaveLength(0);
  });
});

describe('acceptInvitation', () => {
  test('l’invité accepte et devient membre actif', async () => {
    const ws = makeWorkspace({
      members: [{ userId: MEMBER, role: 'member', status: 'pending', expiresAt: new Date(Date.now() + 864e5) }],
    });
    const updated = { ...ws, members: [{ userId: MEMBER, role: 'member', status: 'accepted' }] };
    const models = makeModels({ workspace: ws, owner: makeUser(OWNER, 'business'), updated });
    const req = makeReq({ user: makeUser(MEMBER, 'free'), params: { id: 'WS_1' }, models });
    const res = makeRes();

    await ctrl.acceptInvitation(req, res);

    expect(models.Workspace.findByIdAndUpdate).toHaveBeenCalled();
    expect(res.body).toEqual(expect.objectContaining({ role: 'member', isOwner: false }));
  });

  test('404 si aucune invitation en attente', async () => {
    const models = makeModels({ workspace: makeWorkspace(), owner: makeUser(OWNER, 'business') });
    const req = makeReq({ user: makeUser(STRANGER, 'free'), params: { id: 'WS_1' }, models });

    await expect(ctrl.acceptInvitation(req, makeRes())).rejects.toMatchObject({
      statusCode: 404, apiCode: 'INVITATION_NOT_FOUND',
    });
  });
});

describe('declineInvitation', () => {
  test('l’invité refuse : le statut passe à declined', async () => {
    const ws = makeWorkspace({ members: [{ userId: MEMBER, role: 'member', status: 'pending' }] });
    const models = makeModels({ workspace: ws, updated: ws });
    const req = makeReq({ user: makeUser(MEMBER, 'free'), params: { id: 'WS_1' }, models });
    const res = makeRes();

    await ctrl.declineInvitation(req, res);

    const updateArg = models.Workspace.findByIdAndUpdate.mock.calls[0][1];
    expect(updateArg.$set.members[0].status).toBe('declined');
    expect(res.body).toEqual(expect.objectContaining({ workspaceId: 'WS_1' }));
  });

  test('404 si aucune invitation en attente', async () => {
    const models = makeModels({ workspace: makeWorkspace() });
    const req = makeReq({ user: makeUser(STRANGER, 'free'), params: { id: 'WS_1' }, models });

    await expect(ctrl.declineInvitation(req, makeRes())).rejects.toMatchObject({
      statusCode: 404, apiCode: 'INVITATION_NOT_FOUND',
    });
  });
});
