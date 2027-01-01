'use strict';

jest.mock('express-async-handler', () => (fn) => fn);
jest.mock('../../dry/utils/http/response', () => jest.fn((res, data, message, success = true, pagination, status = 200) => {
  res.body = data;
  res.message = message;
  res.success = success;
  res.statusCode = status;
  return res;
}));

const aiController = require('../../dryApp/Trivida/features/ai/controller/ai.controller');
const { encryptSecret } = require('../../dryApp/Trivida/features/intel/utils/preferencesCrypto');

describe('A113 — clé IA personnelle au chat', () => {
  const originalFetch = global.fetch;
  const originalServerKey = process.env.FREELLM_API_KEY;
  const personalKey = 'personal-key-test-only';

  beforeEach(() => {
    process.env.FREELLM_API_KEY = 'global-key-test-only';
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Bonjour.' } }] }),
    });
  });

  afterAll(() => {
    global.fetch = originalFetch;
    if (originalServerKey === undefined) delete process.env.FREELLM_API_KEY;
    else process.env.FREELLM_API_KEY = originalServerKey;
  });

  function makeRequest({ apiKey, storedKey } = {}) {
    const User = {
      findById: jest.fn(() => ({
        select: () => ({ lean: async () => ({ apiKeyEnc: storedKey }) }),
      })),
      findOneAndUpdate: jest.fn(),
    };
    const req = {
      user: { _id: 'A113_USER', premiumPlan: 'free' },
      body: { messages: [{ role: 'user', content: 'Salut' }], ...(apiKey === undefined ? {} : { apiKey }) },
      getModel: jest.fn(() => User),
    };
    return { req, User, res: {} };
  }

  test('la clé envoyée dans la requête est utilisée sans consommer le quota', async () => {
    const { req, User, res } = makeRequest({ apiKey: `  ${personalKey}  `, storedKey: encryptSecret('older-personal-key') });

    await aiController.chat(req, res);

    expect(global.fetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      headers: expect.objectContaining({ Authorization: `Bearer ${personalKey}` }),
    }));
    expect(User.findById).not.toHaveBeenCalled();
    expect(User.findOneAndUpdate).not.toHaveBeenCalled();
    expect(res.body._quota).toEqual(expect.objectContaining({ unlimited: true, scope: 'personal_key' }));
    expect(JSON.stringify(res.body)).not.toContain(personalKey);
  });

  test('la clé chiffrée du compte est déchiffrée pour le fournisseur sans quota', async () => {
    const storedKey = encryptSecret(personalKey);
    const { req, User, res } = makeRequest({ storedKey });
    req.body.apiKey = undefined;

    await aiController.chat(req, res);

    expect(global.fetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      headers: expect.objectContaining({ Authorization: `Bearer ${personalKey}` }),
    }));
    expect(User.findById).toHaveBeenCalledWith('A113_USER');
    expect(User.findOneAndUpdate).not.toHaveBeenCalled();
    expect(res.body._quota).toEqual(expect.objectContaining({ unlimited: true, scope: 'personal_key' }));
    expect(JSON.stringify(res.body)).not.toContain(personalKey);
  });

  test('un refus du fournisseur ne déclenche pas une reprise silencieuse sur la clé globale', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ error: { message: 'Invalid API key' } }),
    });
    const { req, User, res } = makeRequest({ apiKey: personalKey });

    try {
      await aiController.chat(req, res);
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(global.fetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Bearer ${personalKey}` }),
      }));
      expect(User.findOneAndUpdate).not.toHaveBeenCalled();
      expect(res.success).toBe(false);
      expect(JSON.stringify(res.body)).not.toContain(personalKey);
      expect(log.mock.calls.flat().join(' ')).not.toContain(personalKey);
    } finally {
      log.mockRestore();
    }
  });
});
