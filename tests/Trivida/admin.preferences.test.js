'use strict';

/**
 * Tests — préférences compte (sync multi-téléphone), chiffrement clé API,
 * manifeste de mise à jour et protection des routes admin.
 */
jest.mock('express-async-handler', () => (fn) => fn);
jest.mock('../../dry/utils/http/response');
jest.mock('../../dry/utils/http/httpError', () => ({
  httpError: (message, statusCode = 400) => {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
  },
}));

const sendResponse = require('../../dry/utils/http/response');
const requireSuperAdmin = require('../../dryApp/Trivida/features/admin/middleware/requireSuperAdmin');
const { encryptSecret, decryptSecret } = require('../../dryApp/Trivida/features/intel/utils/preferencesCrypto');
const intel = require('../../dryApp/Trivida/features/intel/controller/intel.controller');
const admin = require('../../dryApp/Trivida/features/admin/controller/admin.controller');

sendResponse.mockImplementation((res, data, message, success = true, pagination, status = 200) => {
  res.statusCode = status;
  res.body = data;
  res.success = success;
  res.message = message;
  return res;
});

function makeRes() {
  return { locals: {} };
}

// ─── Chiffrement de la clé API ──────────────────────────────────────────────

describe('preferencesCrypto', () => {
  test('chiffre puis déchiffre la clé API', () => {
    const stored = encryptSecret('sk-test-123');
    expect(stored).toMatch(/^v1:/);
    expect(stored).not.toContain('sk-test-123');
    expect(decryptSecret(stored)).toBe('sk-test-123');
  });

  test('renvoie null pour une valeur corrompue', () => {
    expect(decryptSecret('v1:bad:data')).toBeNull();
    expect(decryptSecret(null)).toBeNull();
  });
});

// ─── Préférences utilisateur ────────────────────────────────────────────────

function makePreferencesModels(initial = {}) {
  const state = {
    _id: 'U1',
    preferences: initial.preferences || { country: null, currency: 'XAF', monthlyBudget: 0 },
    badges: initial.badges || [],
    intelProfile: initial.intelProfile || { streak: 0, healthScore: 0, lastStreakMilestone: 0 },
    apiKeyEnc: initial.apiKeyEnc || null,
  };
  const applyUpdate = (update) => {
    const set = update.$set || {};
    const unset = update.$unset || {};
    for (const [key, value] of Object.entries(set)) {
      if (key.startsWith('preferences.')) state.preferences[key.split('.')[1]] = value;
      else if (key.startsWith('intelProfile.')) state.intelProfile[key.split('.')[1]] = value;
      else state[key] = value;
    }
    for (const key of Object.keys(unset)) state[key] = null;
  };
  const User = {
    findById: jest.fn(() => ({
      select: () => ({ lean: async () => ({ ...state, preferences: { ...state.preferences } }) }),
      lean: async () => ({ ...state }),
    })),
    findByIdAndUpdate: jest.fn(async (_id, update) => {
      applyUpdate(update);
      return { ...state };
    }),
  };
  return { User, state };
}

describe('intel preferences (sync compte)', () => {
  test('GET renvoie pays, budget, badges, stats et clé API déchiffrée', async () => {
    const { User } = makePreferencesModels({
      preferences: { country: 'CG', currency: 'XAF', monthlyBudget: 150000 },
      badges: [{ id: 'streak_1', earnedAt: 10 }],
      intelProfile: { streak: 7, healthScore: 62, lastStreakMilestone: 7 },
      apiKeyEnc: encryptSecret('sk-perso'),
    });
    const req = { user: { _id: 'U1' }, getModel: () => User };
    const res = makeRes();

    await intel.getPreferences(req, res);

    expect(res.body).toEqual(expect.objectContaining({
      country: 'CG',
      monthlyBudget: 150000,
      hasApiKey: true,
      apiKey: 'sk-perso',
      badges: [{ id: 'streak_1', earnedAt: 10 }],
    }));
    expect(res.body.stats).toEqual(expect.objectContaining({ streak: 7, healthScore: 62, lastStreakMilestone: 7 }));
  });

  test('POST enregistre pays, budget, badges fusionnés, stats et clé API chiffrée', async () => {
    const { User, state } = makePreferencesModels({
      badges: [{ id: 'streak_1', earnedAt: 10 }],
    });
    const req = {
      user: { _id: 'U1' },
      body: {
        country: 'CM',
        monthlyBudget: 100000,
        badges: [{ id: 'tracker_1', earnedAt: 20 }, { id: 'streak_1', earnedAt: 10 }],
        stats: { streak: 5, healthScore: 48 },
        apiKey: 'sk-new',
      },
      getModel: () => User,
    };
    const res = makeRes();

    await intel.upsertPreferences(req, res);

    expect(state.preferences.country).toBe('CM');
    expect(state.preferences.monthlyBudget).toBe(100000);
    expect(state.badges.map((b) => b.id).sort()).toEqual(['streak_1', 'tracker_1']);
    expect(state.intelProfile.streak).toBe(5);
    expect(state.intelProfile.healthScore).toBe(48);
    expect(state.apiKeyEnc).toMatch(/^v1:/);
    expect(res.body.apiKey).toBe('sk-new');
    expect(res.body.hasApiKey).toBe(true);
  });

  test('POST clé vide efface la clé API du compte', async () => {
    const { User, state } = makePreferencesModels({ apiKeyEnc: encryptSecret('sk-old') });
    const req = { user: { _id: 'U1' }, body: { apiKey: '' }, getModel: () => User };
    const res = makeRes();

    await intel.upsertPreferences(req, res);

    expect(state.apiKeyEnc).toBeNull();
    expect(res.body.hasApiKey).toBe(false);
  });
});

// ─── Protection admin ───────────────────────────────────────────────────────

describe('requireSuperAdmin', () => {
  const run = (role, superOnly = false) => {
    let nextCalled = false;
    const res = makeRes();
    requireSuperAdmin(superOnly)(
      { user: { role } },
      res,
      () => { nextCalled = true; }
    );
    return { nextCalled, res };
  };

  test('refuse un utilisateur normal', () => {
    const { nextCalled, res } = run('user');
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(403);
  });

  test('refuse un admin sur une route superadmin uniquement', () => {
    const { nextCalled, res } = run('admin', true);
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(403);
  });

  test('autorise admin/superadmin sur les routes de lecture', () => {
    expect(run('admin').nextCalled).toBe(true);
    expect(run('superadmin').nextCalled).toBe(true);
  });
});

// ─── Manifeste de mise à jour ───────────────────────────────────────────────

describe('manifeste app update', () => {
  test('GET expose latest, minimum, message et lien Play Store', async () => {
    const req = {};
    const res = makeRes();
    await admin.getAppUpdate(req, res);
    expect(res.body).toEqual(expect.objectContaining({
      latest: expect.any(String),
      minimum: expect.any(String),
      playStoreUrl: expect.stringContaining('play.google.com'),
    }));
    expect(typeof res.body.message).toBe('string');
  });

  test('PATCH refuse un lien Play Store non https', async () => {
    const req = { body: { playStoreUrl: 'javascript:alert(1)' }, user: { _id: 'A1', email: 'a@b.c' }, ip: '127.0.0.1' };
    const res = makeRes();
    await expect(admin.updateAppManifest(req, res)).rejects.toMatchObject({ statusCode: 400 });
  });

  test('PATCH refuse une version minimum supérieure à latest', async () => {
    const req = { body: { latest: '1.0.0', minimum: '2.0.0' }, user: { _id: 'A1', email: 'a@b.c' }, ip: '127.0.0.1' };
    const res = makeRes();
    await expect(admin.updateAppManifest(req, res)).rejects.toMatchObject({ statusCode: 400 });
  });
});
