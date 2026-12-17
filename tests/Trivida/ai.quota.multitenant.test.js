'use strict';

/**
 * Tests unitaires — Quota IA multi-tenant (A-BIZ-3).
 *
 * Vérifie que la consommation IA est décomptée sur le compteur MUTUALISÉ de
 * l'espace (limite du plan du propriétaire) lorsqu'un membre actif appartient
 * à un workspace Business (`aiPerSpace`), et sur le compteur PERSONNEL sinon.
 *
 * Les modèles Mongoose et l'appel réseau FreeLLM sont remplacés par des doubles.
 */

jest.mock('express-async-handler', () => (fn) => fn);
jest.mock('../../dry/utils/http/response');

const sendResponse = require('../../dry/utils/http/response');
const aiController = require('../../dryApp/Trivida/features/ai/controller/ai.controller');

const OWNER = 'OWNER_1';
const MEMBER = 'MEMBER_1';
const WS_ID = 'WS_1';
const DAY = 24 * 60 * 60 * 1000;

function query(doc) {
  return {
    lean: () => Promise.resolve(doc),
    select: () => ({ lean: () => Promise.resolve(doc) }),
  };
}

function makeUser(id, plan, extra = {}) {
  return {
    _id: id,
    premiumPlan: plan,
    premiumUntil: plan === 'free' ? null : new Date(Date.now() + 30 * DAY),
    aiRequestsToday: 0,
    aiRequestsResetAt: null,
    aiBonusRequests: 0,
    ...extra,
  };
}

function makeWorkspace(overrides = {}) {
  return {
    _id: WS_ID,
    ownerId: OWNER,
    name: 'Boutique',
    members: [{ userId: MEMBER, role: 'member', status: 'accepted' }],
    aiUsage: { requestsToday: 0, resetAt: null },
    deleted: false,
    ...overrides,
  };
}

/**
 * @param {object} opts
 * @param {object} opts.user        utilisateur authentifié (req.user)
 * @param {object[]} [opts.workspaces] workspaces de l'utilisateur
 * @param {object} [opts.ownerById]  plan du propriétaire par id
 * @param {object} [opts.userConsume] résultat du $inc personnel (null = quota épuisé)
 * @param {object} [opts.wsConsume]   résultat du $inc d'espace (null = quota épuisé)
 */
function setup({ user, workspaces = [], ownerById = {}, userConsume = null, wsConsume = null } = {}) {
  const usersById = { [user._id]: user, ...ownerById };

  const userModel = {
    findOneAndUpdate: jest.fn()
      .mockResolvedValueOnce({ _id: user._id })          // reset
      .mockResolvedValueOnce(userConsume || null),       // consommation
    findById: jest.fn((id) => query(usersById[id] || null)),
  };

  const workspaceList = workspaces;
  const workspaceModel = {
    find: jest.fn(() => ({ lean: () => Promise.resolve(workspaceList) })),
    findOneAndUpdate: jest.fn()
      .mockResolvedValueOnce({ _id: WS_ID })             // reset
      .mockResolvedValueOnce(wsConsume || null),         // consommation
    findById: jest.fn(() => query(workspaceList[0] || null)),
  };

  const req = {
    body: { messages: [{ role: 'user', content: 'Bonjour' }] },
    user,
    getModel: jest.fn((name) => {
      if (name === 'User') return userModel;
      if (name === 'TrividaWorkspace') return workspaceModel;
      return undefined;
    }),
  };

  const res = { locals: {}, statusCode: 200 };
  sendResponse.mockImplementation((_res, data, _message, _success, _pagination, status = 200) => {
    _res.statusCode = status;
    _res.body = data;
    return _res;
  });

  return { req, res, userModel, workspaceModel };
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.FREELLM_API_KEY = 'test-key';
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ choices: [{ message: { content: 'coucou' } }] }),
  });
});

afterAll(() => {
  delete process.env.FREELLM_API_KEY;
});

describe('Quota IA — membre d’un espace Business', () => {
  test('la consommation est décomptée sur le compteur de l’espace (limite 50)', async () => {
    const ws = makeWorkspace();
    const { req, res, userModel, workspaceModel } = setup({
      user: makeUser(MEMBER, 'free'),
      workspaces: [ws],
      ownerById: { [OWNER]: makeUser(OWNER, 'business') },
      wsConsume: { aiUsage: { requestsToday: 1, resetAt: new Date(Date.now() + DAY) } },
    });

    await aiController.chat(req, res);

    // Aucune consommation personnelle.
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    // Reset + consommation sur l'espace.
    expect(workspaceModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(res.body._quota.scope).toBe('workspace');
    expect(res.body._quota.workspaceId).toBe(WS_ID);
    expect(res.body._quota.dailyLimit).toBe(50);
    expect(res.body._quota.remaining).toBe(49);
  });

  test('quota d’espace épuisé → 429 (scope workspace)', async () => {
    const ws = makeWorkspace({ aiUsage: { requestsToday: 50, resetAt: new Date(Date.now() + DAY) } });
    const { req, res } = setup({
      user: makeUser(MEMBER, 'free'),
      workspaces: [ws],
      ownerById: { [OWNER]: makeUser(OWNER, 'business') },
      wsConsume: null,
    });

    await aiController.chat(req, res);

    expect(res.statusCode).toBe(429);
    expect(res.body.quotaExceeded).toBe(true);
    expect(res.body.scope).toBe('workspace');
    expect(res.body.dailyLimit).toBe(50);
  });
});

describe('Quota IA — repli sur le compteur personnel', () => {
  test('utilisateur sans workspace → quota personnel', async () => {
    const { req, res, userModel, workspaceModel } = setup({
      user: makeUser(MEMBER, 'premium'),
      workspaces: [],
      userConsume: { premiumPlan: 'premium', aiRequestsToday: 1, aiRequestsResetAt: new Date(Date.now() + DAY), aiBonusRequests: 0 },
    });

    await aiController.chat(req, res);

    expect(workspaceModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(userModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(res.body._quota.scope).toBe('user');
    expect(res.body._quota.dailyLimit).toBe(20);
    expect(res.body._quota.remaining).toBe(19);
  });

  test('invitation non acceptée → quota personnel (pas d’accès à l’espace)', async () => {
    const ws = makeWorkspace({ members: [{ userId: MEMBER, role: 'member', status: 'pending' }] });
    const { req, res, userModel, workspaceModel } = setup({
      user: makeUser(MEMBER, 'free'),
      workspaces: [ws],
      ownerById: { [OWNER]: makeUser(OWNER, 'business') },
      userConsume: { premiumPlan: 'free', aiRequestsToday: 1, aiRequestsResetAt: new Date(Date.now() + DAY), aiBonusRequests: 0 },
    });

    await aiController.chat(req, res);

    expect(workspaceModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(res.body._quota.scope).toBe('user');
    expect(res.body._quota.dailyLimit).toBe(3);
  });

  test('propriétaire du workspace sans offre Business → quota personnel', async () => {
    const ws = makeWorkspace({ ownerId: MEMBER, members: [] });
    const { req, res, userModel } = setup({
      user: makeUser(MEMBER, 'premium'),
      workspaces: [ws],
      ownerById: { [MEMBER]: makeUser(MEMBER, 'premium') },
      userConsume: { premiumPlan: 'premium', aiRequestsToday: 1, aiRequestsResetAt: new Date(Date.now() + DAY), aiBonusRequests: 0 },
    });

    await aiController.chat(req, res);

    expect(userModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(res.body._quota.scope).toBe('user');
  });
});
