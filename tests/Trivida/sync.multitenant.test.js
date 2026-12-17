'use strict';

/**
 * Tests — Sync Controller multi-tenant (Phase 6, Mission 6).
 *
 * Vérifie que la synchronisation respecte le workspace Business :
 *   - membre d'un workspace Business → entités Business partagées (ownerId + wsId) ;
 *   - entités personnelles → toujours privées au membre (jamais partagées) ;
 *   - membre Free d'un workspace Business → accès autorisé (payé par le propriétaire) ;
 *   - workspace expiré (propriétaire Free) → repli solo, gating PLAN_REQUIRED ;
 *   - pull/stats → filtre tenant (userId ∪ workspaceId) uniquement si collaboration ;
 *   - le payload client ne peut jamais usurper userId / workspaceId.
 */

jest.mock('express-async-handler', () => (fn) => fn);
jest.mock('../../dry/utils/http/response');

const sendResponse = require('../../dry/utils/http/response');
const syncController = require('../../dryApp/Trivida/features/sync/controller/sync.controller');

const OWNER = 'OWNER_1';
const MEMBER = 'MEMBER_1';
const STRANGER = 'STRANGER_1';
const WS_ID = 'WS_1';

function chain(value) {
  return { lean: () => Promise.resolve(value), select: () => chain(value) };
}

function makeUser(id, plan, deviceIds = []) {
  return {
    _id: id,
    premiumPlan: plan,
    premiumUntil: plan === 'free' ? null : new Date(Date.now() + 30 * 864e5),
    deviceIds,
  };
}

function makeWorkspace(overrides = {}) {
  return {
    _id: WS_ID,
    ownerId: OWNER,
    name: 'Boutique',
    members: [{ userId: MEMBER, role: 'member', joinedAt: new Date('2026-01-01') }],
    deleted: false,
    ...overrides,
  };
}

function emptyModel() {
  return {
    find: jest.fn(() => ({ lean: () => Promise.resolve([]), sort: () => ({ limit: () => ({ lean: () => Promise.resolve([]) }) }), setOptions: () => ({ sort: () => ({ limit: () => ({ lean: () => Promise.resolve([]) }) }) }) })),
    findOne: jest.fn(() => chain(null)),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn().mockResolvedValue(),
    countDocuments: jest.fn().mockResolvedValue(0),
  };
}

/**
 * Prépare un contexte de test.
 * @param {object} opts
 * @param {object} opts.user      utilisateur authentifié (req.user)
 * @param {object} [opts.workspace] workspace retourné par le modèle (null = solo)
 * @param {object[]} [opts.workspaces] liste complète de workspaces (multi-tenant)
 * @param {object} [opts.owner]   document propriétaire retourné par User.findById
 */
function setup({ user, workspace = null, workspaces = null, owner = null } = {}) {
  const list = workspaces || (workspace ? [workspace] : []);
  const workspaceModel = {
    findOne: jest.fn(() => chain(workspace)),
    find: jest.fn(() => ({ lean: () => Promise.resolve(list) })),
  };
  const userModel = {
    findById: jest.fn(() => chain(owner)),
    findByIdAndUpdate: jest.fn().mockResolvedValue({ _id: user._id }),
    findOne: jest.fn(() => chain(null)),
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };
  const models = {
    TrividaTransaction: emptyModel(),
    TrividaCustomer: emptyModel(),
    TrividaInvoice: emptyModel(),
  };

  const req = {
    body: { operations: [] },
    query: {},
    params: {},
    user,
    getModel: jest.fn((name) => {
      if (name === 'User') return userModel;
      if (name === 'TrividaWorkspace') return workspaceModel;
      return models[name] || emptyModel();
    }),
  };

  const res = { locals: {} };
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);

  sendResponse.mockImplementation((_res, data, _message, _success, _pagination, status = 200) => {
    _res.status(status);
    _res.json(data);
    return _res;
  });

  return { req, res, models, workspaceModel, userModel };
}

function payload(res) {
  return res.json.mock.calls[0][0];
}

describe('Sync multi-tenant — push', () => {
  beforeEach(() => jest.clearAllMocks());

  test('solo : un Premium sans workspace écrit chez lui, sans workspaceId', async () => {
    const { req, res, models } = setup({ user: makeUser(OWNER, 'premium'), workspace: null });
    models.TrividaInvoice.find.mockReturnValue({ lean: () => Promise.resolve([]) });
    models.TrividaInvoice.findOneAndUpdate.mockResolvedValue({ _id: 'INV1', userId: OWNER });

    req.body.operations = [{
      entity: 'invoice',
      localId: '1',
      operation: 'INSERT',
      payload: { localId: 1, invoiceNumber: 'FAC-1', amount: 1000, date: new Date() },
    }];

    await syncController.push(req, res);

    const [filter, update] = models.TrividaInvoice.findOneAndUpdate.mock.calls[0];
    expect(filter.userId).toBe(OWNER);
    expect(update.$set.userId).toBe(OWNER);
    expect(update.$set.workspaceId).toBeUndefined();
    expect(payload(res).errors).toHaveLength(0);
  });

  test('membre Business : entité Business partagée chez le propriétaire + workspaceId', async () => {
    const { req, res, models } = setup({
      user: makeUser(MEMBER, 'free'),
      workspace: makeWorkspace(),
      owner: makeUser(OWNER, 'business'),
    });
    models.TrividaCustomer.find.mockReturnValue({ lean: () => Promise.resolve([]) });
    models.TrividaCustomer.findOneAndUpdate.mockResolvedValue({ _id: 'C1' });

    req.body.operations = [{
      entity: 'customer',
      localId: '7',
      operation: 'INSERT',
      payload: { localId: 7, name: 'Client partagé' },
    }];

    await syncController.push(req, res);

    const [filter, update] = models.TrividaCustomer.findOneAndUpdate.mock.calls[0];
    expect(filter.userId).toBe(OWNER);
    expect(update.$set.userId).toBe(OWNER);
    expect(update.$set.workspaceId).toBe(WS_ID);
    expect(payload(res).errors).toHaveLength(0);
  });

  test('membre Business : une entité personnelle reste privée au membre', async () => {
    const { req, res, models } = setup({
      user: makeUser(MEMBER, 'premium'),
      workspace: makeWorkspace(),
      owner: makeUser(OWNER, 'business'),
    });
    models.TrividaTransaction.find.mockReturnValue({ lean: () => Promise.resolve([]) });
    models.TrividaTransaction.findOneAndUpdate.mockResolvedValue({ _id: 'T1' });

    req.body.operations = [{
      entity: 'transaction',
      localId: '9',
      operation: 'INSERT',
      payload: { localId: 9, amount: 500, type: 'depense', date: new Date() },
    }];

    await syncController.push(req, res);

    const [filter, update] = models.TrividaTransaction.findOneAndUpdate.mock.calls[0];
    expect(filter.userId).toBe(MEMBER);
    expect(update.$set.userId).toBe(MEMBER);
    expect(update.$set.workspaceId).toBeUndefined();
  });

  test('workspace expiré (propriétaire Free) : membre Free refusé (PLAN_REQUIRED)', async () => {
    const { req, res, models } = setup({
      user: makeUser(MEMBER, 'free'),
      workspace: makeWorkspace(),
      owner: makeUser(OWNER, 'free'),
    });

    req.body.operations = [{
      entity: 'customer',
      localId: '3',
      operation: 'INSERT',
      payload: { localId: 3, name: 'Interdit' },
    }];

    await syncController.push(req, res);

    expect(models.TrividaCustomer.findOneAndUpdate).not.toHaveBeenCalled();
    const body = payload(res);
    expect(body.results).toHaveLength(0);
    expect(body.errors[0].code).toBe('PLAN_REQUIRED');
  });

  test('le payload ne peut pas usurper userId / workspaceId', async () => {
    const { req, res, models } = setup({
      user: makeUser(MEMBER, 'free'),
      workspace: makeWorkspace(),
      owner: makeUser(OWNER, 'business'),
    });
    models.TrividaCustomer.find.mockReturnValue({ lean: () => Promise.resolve([]) });
    models.TrividaCustomer.findOneAndUpdate.mockResolvedValue({ _id: 'C1' });

    req.body.operations = [{
      entity: 'customer',
      localId: '4',
      operation: 'INSERT',
      payload: { localId: 4, name: 'X', userId: 'EVIL', workspaceId: 'EVIL_WS' },
    }];

    await syncController.push(req, res);

    const [, update] = models.TrividaCustomer.findOneAndUpdate.mock.calls[0];
    expect(update.$set.userId).toBe(OWNER);
    expect(update.$set.workspaceId).toBe(WS_ID);
  });
});

describe('Sync — limite d\'appareils (Mission 5 / A7)', () => {
  beforeEach(() => jest.clearAllMocks());

  test('Free avec 1 appareil : 2e appareil refusé (403) avant toute opération', async () => {
    const { req, res, models } = setup({
      user: makeUser(OWNER, 'free', ['D1']),
      workspace: null,
    });
    req.body.operations = [{
      entity: 'transaction',
      localId: '1',
      operation: 'INSERT',
      payload: { localId: 1, amount: 100, deviceId: 'D2' },
    }];

    await syncController.push(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(models.TrividaTransaction.findOneAndUpdate).not.toHaveBeenCalled();
    expect(payload(res).reason).toBe('device_limit_reached');
  });

  test('Free sans appareil : le premier appareil est enregistré automatiquement', async () => {
    const { req, res, models, userModel } = setup({
      user: makeUser(OWNER, 'free', []),
      workspace: null,
    });
    models.TrividaTransaction.find.mockReturnValue({ lean: () => Promise.resolve([]) });
    models.TrividaTransaction.findOneAndUpdate.mockResolvedValue({ _id: 'T1' });

    req.body.operations = [{
      entity: 'transaction',
      localId: '1',
      operation: 'INSERT',
      payload: { localId: 1, amount: 100, deviceId: 'D1' },
    }];

    await syncController.push(req, res);

    expect(res.status).not.toHaveBeenCalledWith(403);
    expect(userModel.updateOne).toHaveBeenCalledTimes(1);
    const [filter, update] = userModel.updateOne.mock.calls[0];
    expect(filter.deviceIds).toEqual({ $ne: 'D1' });
    expect(filter.$expr).toBeDefined();
    expect(update.$addToSet).toEqual({ deviceIds: 'D1' });
  });

  test('appareil déjà connu : aucun enregistrement supplémentaire', async () => {
    const { req, res, models, userModel } = setup({
      user: makeUser(OWNER, 'free', ['D1']),
      workspace: null,
    });
    models.TrividaTransaction.find.mockReturnValue({ lean: () => Promise.resolve([]) });
    models.TrividaTransaction.findOneAndUpdate.mockResolvedValue({ _id: 'T1' });

    req.body.operations = [{
      entity: 'transaction',
      localId: '1',
      operation: 'INSERT',
      payload: { localId: 1, amount: 100, deviceId: 'D1' },
    }];

    await syncController.push(req, res);

    expect(res.status).not.toHaveBeenCalledWith(403);
    expect(userModel.updateOne).not.toHaveBeenCalled();
  });

  test('client legacy sans deviceId : autorisé sans enregistrement', async () => {
    const { req, res, models, userModel } = setup({
      user: makeUser(OWNER, 'free', ['D1']),
      workspace: null,
    });
    models.TrividaTransaction.find.mockReturnValue({ lean: () => Promise.resolve([]) });
    models.TrividaTransaction.findOneAndUpdate.mockResolvedValue({ _id: 'T1' });

    req.body.operations = [{
      entity: 'transaction',
      localId: '1',
      operation: 'INSERT',
      payload: { localId: 1, amount: 100 },
    }];

    await syncController.push(req, res);

    expect(res.status).not.toHaveBeenCalledWith(403);
    expect(userModel.updateOne).not.toHaveBeenCalled();
  });

  test('Premium : 4e appareil refusé', async () => {
    const { req, res, models } = setup({
      user: makeUser(OWNER, 'premium', ['A', 'B', 'C']),
      workspace: null,
    });
    req.body.operations = [{
      entity: 'transaction',
      localId: '1',
      operation: 'INSERT',
      payload: { localId: 1, amount: 100, deviceId: 'D' },
    }];

    await syncController.push(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(models.TrividaTransaction.findOneAndUpdate).not.toHaveBeenCalled();
    expect(payload(res).limit).toBe(3);
  });
});

describe('Sync multi-tenant — pull', () => {
  beforeEach(() => jest.clearAllMocks());

  function wirePull({ workspace, workspaces, owner, user }) {
    const ctx = setup({ user, workspace, workspaces, owner });
    // Tous les modèles d'entités renvoient des listes vides.
    const findCalls = [];
    ctx.req.getModel.mockImplementation((name) => {
      if (name === 'User') return ctx.userModel;
      if (name === 'TrividaWorkspace') return ctx.workspaceModel;
      const model = emptyModel();
      model.find.mockImplementation((filter) => {
        findCalls.push({ name, filter });
        return {
          setOptions: () => ({ sort: () => ({ limit: () => ({ lean: () => Promise.resolve([]) }) }) }),
        };
      });
      return model;
    });
    return { ...ctx, findCalls };
  }

  test('membre Business : le pull inclut le workspace (userId ∪ workspaceId)', async () => {
    const ctx = wirePull({
      user: makeUser(MEMBER, 'free'),
      workspace: makeWorkspace(),
      owner: makeUser(OWNER, 'business'),
    });

    await syncController.pull(ctx.req, ctx.res);

    const tx = ctx.findCalls.find((c) => c.name === 'TrividaTransaction');
    const customer = ctx.findCalls.find((c) => c.name === 'TrividaCustomer');
    expect(tx.filter.$and[0].$or).toEqual([
      { userId: MEMBER },
      { workspaceId: { $in: [WS_ID] } },
    ]);
    expect(customer.filter.$and[0].$or).toEqual([
      { userId: MEMBER },
      { workspaceId: { $in: [WS_ID] } },
    ]);
  });

  test('appartenance multiple : le pull inclut TOUS les workspaces collaboratifs', async () => {
    const wsA = makeWorkspace({ _id: 'WS_A', ownerId: 'OWNER_A', members: [{ userId: MEMBER, role: 'member' }] });
    const wsB = makeWorkspace({ _id: 'WS_B', ownerId: 'OWNER_B', members: [{ userId: MEMBER, role: 'member' }] });
    const ctx = wirePull({
      user: makeUser(MEMBER, 'free'),
      workspaces: [wsA, wsB],
      owner: makeUser('OWNER_A', 'business'),
    });

    await syncController.pull(ctx.req, ctx.res);

    const tx = ctx.findCalls.find((c) => c.name === 'TrividaTransaction');
    expect(tx.filter.$and[0].$or).toEqual([
      { userId: MEMBER },
      { workspaceId: { $in: ['WS_A', 'WS_B'] } },
    ]);
  });

  test('utilisateur sans workspace : pull strictement solo', async () => {
    const ctx = wirePull({
      user: makeUser(STRANGER, 'premium'),
      workspace: null,
      owner: null,
    });

    await syncController.pull(ctx.req, ctx.res);

    const tx = ctx.findCalls.find((c) => c.name === 'TrividaTransaction');
    expect(tx.filter).toEqual({ userId: STRANGER, deleted: { $ne: true } });
  });

  test('workspace expiré : entités Business ignorées et pas de scope workspace', async () => {
    const ctx = wirePull({
      user: makeUser(MEMBER, 'free'),
      workspace: makeWorkspace(),
      owner: makeUser(OWNER, 'free'),
    });

    await syncController.pull(ctx.req, ctx.res);

    const customer = ctx.findCalls.find((c) => c.name === 'TrividaCustomer');
    expect(customer).toBeUndefined(); // jamais interrogé
    const body = ctx.res.json.mock.calls[0][0];
    expect(body.meta.entities.customer.skipped).toBe('plan_required');

    const tx = ctx.findCalls.find((c) => c.name === 'TrividaTransaction');
    expect(tx.filter).toEqual({ userId: MEMBER, deleted: { $ne: true } });
  });
});

describe('Sync multi-tenant — stats', () => {
  beforeEach(() => jest.clearAllMocks());

  test('les stats appliquent le même filtre tenant que le pull', async () => {
    const ctx = setup({
      user: makeUser(MEMBER, 'free'),
      workspace: makeWorkspace(),
      owner: makeUser(OWNER, 'business'),
    });
    const seen = [];
    ctx.req.getModel.mockImplementation((name) => {
      if (name === 'User') return ctx.userModel;
      if (name === 'TrividaWorkspace') return ctx.workspaceModel;
      const model = emptyModel();
      model.countDocuments.mockImplementation((filter) => {
        seen.push({ name, filter });
        return Promise.resolve(0);
      });
      return model;
    });

    await syncController.stats(ctx.req, ctx.res);

    const customer = seen.find((s) => s.name === 'TrividaCustomer');
    expect(customer.filter.$and[0].$or).toEqual([
      { userId: MEMBER },
      { workspaceId: { $in: [WS_ID] } },
    ]);
  });
});
