#!/usr/bin/env node
/**
 * Scénarios d'isolation multi-utilisateur / multi-tenant.
 *
 * Vérifie qu'un utilisateur A ne peut ni consulter, ni modifier, ni supprimer
 * les données d'un utilisateur B, même en connaissant son identifiant MongoDB.
 *
 * Usage : node tests/security/multitenant.isolation.check.js
 */
process.env.NODE_ENV = 'test';
process.env.MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/dryapi_test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_key_that_is_long_enough_for_ci_123456';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret_key_that_is_long_enough_ci_123456';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test_session_secret_that_is_long_enough_for_ci_123456';
process.env.REDIS_ENABLED = 'false';
process.env.LOG_REQUESTS = 'false';
process.env.EMAIL_PROVIDER = 'mock';

const assert = require('assert/strict');
const mongoose = require('mongoose');

const { startMongoMemoryServer } = require('../_helpers/mongoMemory');
const getModel = require('../../dry/core/factories/modelFactory');
const kernelAuth = require('../../dry/modules/user/auth.controller');
const ConversationsSchema = require('../../dryApp/FreeLLM/features/conversations/model/conversations.schema');
const ApiKeysSchema = require('../../dryApp/FreeLLM/features/apiKeys/model/apiKeys.schema');
const conversationsCtrl = {
  getAll: require('../../dryApp/FreeLLM/features/conversations/controller/conversations.getAll.controller'),
  getById: require('../../dryApp/FreeLLM/features/conversations/controller/conversations.getById.controller'),
  update: require('../../dryApp/FreeLLM/features/conversations/controller/conversations.update.controller'),
  remove: require('../../dryApp/FreeLLM/features/conversations/controller/conversations.delete.controller'),
};
const apiKeysCtrl = {
  getAll: require('../../dryApp/FreeLLM/features/apiKeys/controller/apiKeys.getAll.controller'),
  getById: require('../../dryApp/FreeLLM/features/apiKeys/controller/apiKeys.getById.controller'),
  update: require('../../dryApp/FreeLLM/features/apiKeys/controller/apiKeys.update.controller'),
  remove: require('../../dryApp/FreeLLM/features/apiKeys/controller/apiKeys.delete.controller'),
};

const APP = 'FreeLLM';
const buildRes = () => {
  const res = { locals: {} };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (payload) => { res.body = payload; return res; };
  return res;
};
const buildReq = (overrides = {}) => ({
  body: {},
  params: {},
  query: {},
  headers: {},
  cookies: {},
  getModel: (name, schema) => getModel(APP, name, schema),
  ...overrides,
});

async function main() {
  const server = await startMongoMemoryServer();
  await mongoose.connect(server.getUri());

  const results = [];
  async function check(name, fn) {
    try {
      await fn();
      results.push({ name, ok: true });
      console.log(`  ✓ ${name}`);
    } catch (error) {
      results.push({ name, ok: false, error });
      console.log(`  ✗ ${name}`);
      console.log(`      ${error.message}`);
    }
  }

  const User = () => getModel(APP, 'User');
  const Conv = () => getModel(APP, 'Conversations', ConversationsSchema);
  const Key = () => getModel(APP, 'ApiKeys', ApiKeysSchema);

  const userA = await User().create({ name: 'User A', email: 'a@test.local', password: 'Pass1234!', role: 'user' });
  const userB = await User().create({ name: 'User B', email: 'b@test.local', password: 'Pass1234!', role: 'user' });

  const convB = await Conv().create({ userId: userB._id, title: 'secret B' });
  const keyB = await Key().create({ userId: userB._id, platform: 'openai', encryptedKey: 'secret', iv: 'iv', authTag: 'tag' });

  await check('kernel register ignore role superadmin', async () => {
    const res = buildRes();
    await kernelAuth.register(
      buildReq({ body: { name: 'Kernel', email: 'kernel@test.local', password: 'Pass1234!', role: 'superadmin', isPremium: false } }),
      res
    );
    const u = await User().findOne({ email: 'kernel@test.local' });
    assert.equal(u.role, 'user');
  });

  await check('conversations: B absent de la liste de A', async () => {
    const res = buildRes();
    await conversationsCtrl.getAll(buildReq({ user: { id: userA._id, role: 'user' }, query: {} }), res);
    const ids = (res.body.data || []).map((x) => String(x._id));
    assert.ok(!ids.includes(String(convB._id)));
  });

  await check('conversations: A ne lit pas B par id', async () => {
    const res = buildRes();
    await assert.rejects(
      () => conversationsCtrl.getById(buildReq({ user: { id: userA._id, role: 'user' }, params: { id: String(convB._id) } }), res),
      (err) => err.statusCode === 404 || res.statusCode === 404
    );
  });

  await check('conversations: A ne modifie pas B', async () => {
    const res = buildRes();
    await assert.rejects(
      () => conversationsCtrl.update(buildReq({ user: { id: userA._id, role: 'user' }, params: { id: String(convB._id) }, body: { title: 'hacked' } }), res),
      (err) => res.statusCode === 404
    );
    const fresh = await Conv().findById(convB._id);
    assert.equal(fresh.title, 'secret B');
  });

  await check('conversations: A ne supprime pas B', async () => {
    const res = buildRes();
    await assert.rejects(
      () => conversationsCtrl.remove(buildReq({ user: { id: userA._id, role: 'user' }, params: { id: String(convB._id) } }), res),
      (err) => res.statusCode === 404
    );
    const fresh = await Conv().findById(convB._id);
    assert.ok(fresh && !fresh.deletedAt);
  });

  await check('apiKeys: B absent de la liste de A', async () => {
    const res = buildRes();
    await apiKeysCtrl.getAll(buildReq({ user: { id: userA._id, role: 'user' }, query: {} }), res);
    const ids = (res.body.data || []).map((x) => String(x._id));
    assert.ok(!ids.includes(String(keyB._id)));
  });

  await check('apiKeys: A ne lit pas B par id', async () => {
    const res = buildRes();
    await assert.rejects(
      () => apiKeysCtrl.getById(buildReq({ user: { id: userA._id, role: 'user' }, params: { id: String(keyB._id) } }), res),
      (err) => res.statusCode === 404
    );
  });

  await check('apiKeys: A ne modifie pas B', async () => {
    const res = buildRes();
    await assert.rejects(
      () => apiKeysCtrl.update(buildReq({ user: { id: userA._id, role: 'user' }, params: { id: String(keyB._id) }, body: { label: 'hacked' } }), res),
      (err) => res.statusCode === 404
    );
    const fresh = await Key().findById(keyB._id);
    assert.notEqual(fresh.label, 'hacked');
  });

  await check('apiKeys: A ne supprime pas B', async () => {
    const res = buildRes();
    await assert.rejects(
      () => apiKeysCtrl.remove(buildReq({ user: { id: userA._id, role: 'user' }, params: { id: String(keyB._id) } }), res),
      (err) => res.statusCode === 404
    );
    const fresh = await Key().findById(keyB._id);
    assert.ok(fresh && !fresh.deletedAt);
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  await mongoose.disconnect();
  await server.stop();
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
