#!/usr/bin/env node
/**
 * Tests d'INTÉGRATION Trivida — parcours utilisateurs réels.
 *
 * Ce runner se distingue des tests unitaires (Jest, fonctions isolées) et des
 * tests de sécurité (attaques ciblées) : il déroule des parcours complets
 * contre un MongoDB réel en mémoire, en appelant les mêmes contrôleurs que les
 * routes HTTP.
 *
 * Couverture :
 *   1. Inscription → connexion → profil
 *   2. Transaction : création, lecture, modification, suppression (tombstone)
 *   3. Objectif d'épargne, dette, client, facture, stock
 *   4. Idempotence d'un push rejoué (mode hors ligne)
 *   5. Quota IA consommé puis refusé
 *   6. Déconnexion → refresh refusé
 *   7. Suppression de compte → toutes les entités Trivida purgées
 *
 * Usage : node tests/integration/trivida.journeys.check.js
 */

process.env.NODE_ENV = 'test';
process.env.MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/dryapi_test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_key_that_is_long_enough_for_ci_123456';
process.env.SESSION_SECRET =
  process.env.SESSION_SECRET || 'test_session_secret_that_is_long_enough_for_ci_123456';
process.env.REDIS_ENABLED = 'false';
process.env.LOG_REQUESTS = 'false';
process.env.EMAIL_PROVIDER = 'mock';

const assert = require('assert/strict');
const mongoose = require('mongoose');

const getModel = require('../../dry/core/factories/modelFactory');
const authController = require('../../dryApp/Trivida/features/auth/controller/trividaAuth.controller');
const syncController = require('../../dryApp/Trivida/features/sync/controller/sync.controller');
const aiQuota = require('../../dry/modules/user/aiQuota.controller');
const { startMongoMemoryServer } = require('../_helpers/mongoMemory');

const APP = 'Trivida';
const reqGetModel = (name, schema) => getModel(APP, name, schema);
const User = () => reqGetModel('User');

const buildRes = () => {
  const res = { locals: {} };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (payload) => {
    res.body = payload;
    return res;
  };
  return res;
};

const buildReq = (overrides = {}) => ({
  body: {},
  params: {},
  query: {},
  headers: {},
  cookies: {},
  getModel: reqGetModel,
  ...overrides,
});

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

async function registerUser(label) {
  const email = `${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@test.local`;
  const res = buildRes();
  await authController.register(
    buildReq({ body: { name: label, email, password: 'MotDePasse123!' } }),
    res
  );
  const user = await User().findById(res.body.data.id || res.body.data._id).select('+password');
  return { user, res, email };
}

async function push(user, operations) {
  const res = buildRes();
  await syncController.push(buildReq({ user, body: { operations } }), res);
  return res;
}

async function pull(user, query = {}) {
  const res = buildRes();
  await syncController.pull(buildReq({ user, query }), res);
  return res;
}

async function main() {
  const realLog = console.log;
  const realWarn = console.warn;
  const realError = console.error;
  console.log = () => {};
  console.warn = () => {};
  console.error = () => {};

  const server = await startMongoMemoryServer();
  await mongoose.connect(server.getUri());

  console.log = realLog;
  console.warn = realWarn;
  console.error = realError;

  console.log(`\n🧪 Trivida — parcours d'intégration (MongoDB ${mongoose.version})\n`);

  try {
    await check('inscription → connexion → profil', async () => {
      const { user, email, res } = await registerUser('parcours');
      assert.ok(user, 'utilisateur non créé');
      assert.equal(res.body.data.password, undefined);
      assert.ok(user.password, 'le mot de passe n\'a pas été haché');

      const loginRes = buildRes();
      await authController.login(buildReq({ body: { email, password: 'MotDePasse123!' } }), loginRes);
      assert.equal(loginRes.statusCode, 200);
      assert.equal(typeof loginRes.body.data.token, 'string');

      const meRes = buildRes();
      await authController.getMe(buildReq({ user }), meRes);
      assert.equal(meRes.body.data.email, email);
    });

    await check('transaction : création, lecture, modification, suppression', async () => {
      const { user } = await registerUser('tx');
      const tx = {
        type: 'depense',
        category: 'alimentation',
        amount: 7500,
        date: new Date('2026-03-01T09:00:00.000Z'),
        description: 'Courses',
      };

      const created = await push(user, [
        { entity: 'transaction', localId: 1, operation: 'INSERT', payload: tx },
      ]);
      assert.equal(created.body.data.errors.length, 0);
      const serverId = created.body.data.results[0].serverId;

      const afterCreate = await pull(user);
      const txChanges = afterCreate.body.data.changes.filter((c) => c.entity === 'transaction');
      assert.equal(txChanges.length, 1);
      assert.equal(txChanges[0].data.amount, 7500);

      await push(user, [
        {
          entity: 'transaction',
          localId: 1,
          operation: 'UPDATE',
          payload: { serverId, ...tx, amount: 9000 },
        },
      ]);
      const afterUpdate = await pull(user);
      const updated = afterUpdate.body.data.changes.find((c) => c.entity === 'transaction');
      assert.equal(updated.data.amount, 9000);

      await push(user, [
        { entity: 'transaction', localId: 1, operation: 'DELETE', payload: { serverId } },
      ]);
      // Un pull complet ne renvoie pas les tombstones (comportement voulu) :
      // c'est le pull incrémental qui propage les suppressions aux appareils.
      const afterDelete = await pull(user, { since: String(Date.now() - 5000) });
      const deleted = afterDelete.body.data.changes.find(
        (c) => c.entity === 'transaction' && c.operation === 'DELETE'
      );
      assert.ok(deleted, 'la suppression n\'a pas été propagée en incrémental');
      assert.equal(deleted.data.deleted, true);

      const live = await pull(user);
      assert.equal(
        live.body.data.changes.filter((c) => c.entity === 'transaction' && c.operation === 'INSERT').length,
        0
      );
    });

    await check('épargne, dette, client, facture, stock : persistés et relus', async () => {
      const { user } = await registerUser('metier');
      const denied = await push(user, [{
        entity: 'customer', localId: 9, operation: 'INSERT', payload: { name: 'Exemple' },
      }]);
      assert.equal(denied.body.data.errors[0].code, 'PLAN_REQUIRED');
      user.premiumPlan = 'business';
      user.isPremium = true;
      user.premiumUntil = new Date(Date.now() + 86400000);
      await user.save();

      const res = await push(user, [
        {
          entity: 'savings_goal',
          localId: 10,
          operation: 'INSERT',
          payload: { name: 'Fond d\'urgence', targetAmount: 100000, currentAmount: 25000 },
        },
        {
          entity: 'debt',
          localId: 11,
          operation: 'INSERT',
          payload: { personName: 'Ami', amount: 20000, type: 'j_dois', remainingAmount: 20000 },
        },
        {
          entity: 'customer',
          localId: 12,
          operation: 'INSERT',
          payload: { name: 'Client Test', telephone: '0600000000' },
        },
        {
          entity: 'invoice',
          localId: 13,
          operation: 'INSERT',
          payload: { invoiceNumber: 'FAC-001', total: 50000, status: 'impayee' },
        },
        {
          entity: 'stock',
          localId: 14,
          operation: 'INSERT',
          payload: { name: 'Article', quantity: 12, unitPrice: 1500 },
        },
      ]);
      assert.equal(res.body.data.errors.length, 0, JSON.stringify(res.body.data.errors));

      const read = await pull(user);
      const byEntity = (name) => read.body.data.changes.filter((c) => c.entity === name);
      assert.equal(byEntity('savings_goal').length, 1);
      assert.equal(byEntity('debt').length, 1);
      assert.equal(byEntity('customer').length, 1);
      assert.equal(byEntity('invoice').length, 1);
      assert.equal(byEntity('stock')[0].data.quantity, 12);
    });

    await check('hors ligne : un push rejoué ne crée pas de doublon', async () => {
      const { user } = await registerUser('offline');
      const op = {
        entity: 'transaction',
        localId: 77,
        operation: 'INSERT',
        payload: { type: 'revenu', category: 'salaire', amount: 100000, date: new Date() },
      };

      await push(user, [op]);
      await push(user, [op]);
      await pull(user);

      const docs = await reqGetModel('TrividaTransaction').find({ userId: user._id }).lean();
      assert.equal(docs.length, 1, 'le rejeu a dupliqué la transaction');
      assert.equal(docs[0].amount, 100000);
    });

    await check('Compte gratuit, pagination, conversations et analytics Android', async () => {
      const { user } = await registerUser('mobile');
      const features = '../../dryApp/Trivida/features/';
      const call = async (handler, body = {}, params = {}) => {
        const res = buildRes();
        await handler(buildReq({ user, body, params, headers: { 'x-platform': 'android', 'x-app-version': '2.0.3' } }), res);
        return res.body.data;
      };
      const { requirePlan } = require(features + 'auth/middleware/entitlement.middleware');
      const denied = buildRes();
      requirePlan('business')(buildReq({ user }), denied, () => assert.fail('Accès Business'));
      assert.equal(denied.statusCode, 403);
      const ops = [1,2,3].map(localId => ({ entity:'transaction', localId, operation:'INSERT',
        payload:{ type:'depense', category:'Transport', amount:500*localId, date:new Date(), description:'Taxi' } }));
      assert.deepEqual((await push(user, ops)).body.data.errors, []);
      const first = (await pull(user, { limit:'2' })).body.data;
      assert.equal(first.meta.hasMore, true);
      const last = (await pull(user, { limit:'2', cursor:first.meta.nextCursor })).body.data;
      assert.equal(last.meta.hasMore, false);
      assert.deepEqual([...first.changes,...last.changes].filter(c=>c.entity==='transaction').map(c=>c.data.amount).sort((a,b)=>a-b), [500,1000,1500]);
      const chat = require(features + 'ai/controller/aiConversation.controller');
      await call(chat.saveConversation, { id:'qa', title:'QA', messages:[{ id:'1', text:'Bonjour' }] });
      assert.equal((await call(chat.listConversations)).conversations[0].messages[0].text, 'Bonjour');
      await call(chat.deleteConversation, {}, { threadId:'qa' });
      assert.equal((await call(chat.listConversations)).conversations.length, 0);
      const analytics = require(features + 'analytics/controller/analytics.controller');
      const result = await call(analytics.trackEvents, { events:[{ event:'app_open', timestamp:Date.now(), props:{ amount:123 } },{ event:'unknown_event' }] });
      assert.equal(result.inserted, 1);
      const event = await reqGetModel('TrividaAnalyticsEvent').findOne({ userId:user._id }).lean();
      assert.equal(event.appVersion, '2.0.3');
      assert.equal(event.props?.amount, undefined);
    });

    await check('Clé fraîche puis enregistrée et quota gratuit sur le même compte', async () => {
      const { user } = await registerUser('personal');
      const { chat } = require('../../dryApp/Trivida/features/ai/controller/ai.controller');
      const { encryptSecret } = require('../../dryApp/Trivida/features/intel/utils/preferencesCrypto');
      const previous = global.fetch;
      const key = require('crypto').randomUUID();
      let calls = 0;
      try {
        global.fetch = async (_, options) => {
          if (options.headers.Authorization !== 'Bearer ' + key) throw Error('Clé inattendue');
          calls++;
          return new Response(JSON.stringify({choices:[{message:{content:'OK'}}]}));
        };
        for (const apiKey of [key, undefined]) {
          if (!apiKey) await User().updateOne({_id:user._id}, {$set:{apiKeyEnc:encryptSecret(key)}});
          const res = buildRes();
          await chat(buildReq({user,body:{apiKey,messages:[{role:'user',content:'Bonjour'}]}}), res);
          assert.equal(res.body.data._quota.scope, 'personal_key');
          assert.equal(JSON.stringify(res.body).includes(key), false);
        }
        assert.equal(calls, 2);
        assert.equal((await User().findById(user._id)).aiRequestsToday || 0, 0);
      } finally { global.fetch = previous; }
    });

    await check('quota IA : consommé puis refusé au-delà de la limite', async () => {
      const { user } = await registerUser('quota');
      const codes = [];
      for (let i = 0; i < 6; i += 1) {
        const res = buildRes();
        await aiQuota.consumeAiRequest(buildReq({ user }), res);
        codes.push(res.statusCode);
      }
      assert.deepEqual(codes, [200, 200, 200, 429, 429, 429]);
    });

    await check('déconnexion → refresh refusé', async () => {
      const { user, email } = await registerUser('logout');
      const loginRes = buildRes();
      await authController.login(buildReq({ body: { email, password: 'MotDePasse123!' } }), loginRes);
      const refreshToken = loginRes.body.data.refreshToken;

      await authController.logout(buildReq({ user }), buildRes());
      await assert.rejects(
        () => authController.refresh(buildReq({ body: { refreshToken } }), buildRes()),
        (err) => err.statusCode === 401
      );
    });

    await check('suppression de compte : toutes les entités Trivida purgées', async () => {
      const { user } = await registerUser('delete');
      const other = await registerUser('keep');

      await push(user, [
        { entity: 'transaction', localId: 1, operation: 'INSERT', payload: { type: 'depense', amount: 1000, date: new Date() } },
        { entity: 'savings_goal', localId: 2, operation: 'INSERT', payload: { name: 'Obj', targetAmount: 5000 } },
        { entity: 'debt', localId: 3, operation: 'INSERT', payload: { personName: 'X', amount: 1000 } },
      ]);
      await push(other.user, [
        { entity: 'transaction', localId: 1, operation: 'INSERT', payload: { type: 'depense', amount: 2000, date: new Date() } },
      ]);

      await authController.deleteMe(buildReq({ user }), buildRes());

      for (const [entity, { modelName, schema }] of Object.entries(syncController.SCHEMA_MAP || {})) {
        const Model = reqGetModel(modelName, schema);
        assert.equal(
          await Model.countDocuments({ userId: user._id }),
          0,
          `entité non purgée : ${entity}`
        );
      }
      assert.equal(await User().findById(user._id), null);
      assert.equal(
        await reqGetModel('TrividaTransaction').countDocuments({ userId: other.user._id }),
        1
      );
    });
  } finally {
    await mongoose.connection.useDb(`${APP}DB`, { useCache: true }).dropDatabase().catch(() => {});
    await mongoose.disconnect();
    await server.stop();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} parcours réussis\n`);
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error('\n❌ Runner d\'intégration interrompu :', error);
  process.exitCode = 1;
});
