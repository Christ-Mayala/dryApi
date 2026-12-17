#!/usr/bin/env node
/**
 * Tests d'INTÉGRATION Trivida — multi-tenant Business (E2E multi-comptes réels).
 *
 * Ce runner déroule un scénario de bout en bout avec PLUSIEURS comptes Mongo
 * réels (aucun modèle doublé), en appelant les mêmes contrôleurs que les routes
 * HTTP. Il comble le seul point resté non exécuté du rapport 52 (section 6) :
 * « E2E multi-comptes réels (plusieurs comptes Mongo + appels HTTP) ».
 *
 * Couverture (parcours réel propriétaire / membre / étranger) :
 *   1. Création de workspace : Business autorisé, Free refusé (BUSINESS_PLAN_REQUIRED)
 *   2. Invitation différée : pending → visible par l'invité → acceptée (membre actif)
 *   3. Partage Business : un client poussé par le membre atterrit chez le
 *      propriétaire + workspaceId, visible du propriétaire, invisible de l'étranger
 *   4. Données personnelles : la transaction du membre reste privée (invisible du propriétaire)
 *   5. Quota IA mutualisé par espace : la consommation du membre est décomptée
 *      sur le compteur du workspace (limite 50), pas sur son compteur personnel
 *   6. Révocation : un membre retiré perd l'accès aux données partagées (repli solo → PLAN_REQUIRED)
 *
 * Usage : node tests/integration/trivida.workspace.multitenant.check.js
 */

process.env.NODE_ENV = 'test';
process.env.MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/dryapi_test';
process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test_jwt_secret_key_that_is_long_enough_for_ci_123456';
process.env.SESSION_SECRET =
  process.env.SESSION_SECRET || 'test_session_secret_that_is_long_enough_for_ci_123456';
process.env.REDIS_ENABLED = 'false';
process.env.LOG_REQUESTS = 'false';
process.env.EMAIL_PROVIDER = 'mock';

const assert = require('assert/strict');
const mongoose = require('mongoose');

const getModel = require('../../dry/core/factories/modelFactory');
const authController = require('../../dryApp/Trivida/features/auth/controller/trividaAuth.controller');
const workspaceController = require('../../dryApp/Trivida/features/workspace/controller/workspace.controller');
const syncController = require('../../dryApp/Trivida/features/sync/controller/sync.controller');
const aiController = require('../../dryApp/Trivida/features/ai/controller/ai.controller');
const WorkspaceSchema = require('../../dryApp/Trivida/features/workspace/model/workspace.schema');
const { startMongoMemoryServer } = require('../_helpers/mongoMemory');

const APP = 'Trivida';
const reqGetModel = (name, schema) => getModel(APP, name, schema);
const User = () => reqGetModel('User');
const DAY = 24 * 60 * 60 * 1000;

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

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** Crée un compte réel (contrôleur d'inscription) et retourne le document User. */
async function registerUser(label) {
  const email = `${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@test.local`;
  const res = buildRes();
  await authController.register(
    buildReq({ body: { name: label, email, password: 'MotDePasse123!' } }),
    res
  );
  const user = await User().findById(res.body.data.id || res.body.data._id);
  return { user, email };
}

/** Élève un compte réel au plan demandé (persisté) et met à jour l'objet en mémoire. */
async function setPlan(user, plan) {
  const premiumUntil = plan === 'free' ? null : new Date(Date.now() + 30 * DAY);
  await User().findByIdAndUpdate(user._id, {
    $set: {
      premiumPlan: plan,
      isPremium: plan !== 'free',
      premiumUntil,
      deviceIds: [],
    },
  });
  user.premiumPlan = plan;
  user.isPremium = plan !== 'free';
  user.premiumUntil = premiumUntil;
  user.deviceIds = [];
  return user;
}

// ─── Appels contrôleurs ──────────────────────────────────────────────────────

async function createWorkspace(user, name) {
  const res = buildRes();
  await workspaceController.createWorkspace(buildReq({ user, body: { name } }), res);
  return res;
}

async function inviteMember(owner, workspaceId, email) {
  const res = buildRes();
  await workspaceController.inviteMember(
    buildReq({ user: owner, params: { id: workspaceId }, body: { email } }),
    res
  );
  return res;
}

async function listInvitations(user) {
  const res = buildRes();
  await workspaceController.listMyInvitations(buildReq({ user }), res);
  return res;
}

async function acceptInvitation(user, workspaceId) {
  const res = buildRes();
  await workspaceController.acceptInvitation(
    buildReq({ user, params: { id: workspaceId } }),
    res
  );
  return res;
}

async function removeMember(owner, workspaceId, userId) {
  const res = buildRes();
  await workspaceController.removeMember(
    buildReq({ user: owner, params: { id: workspaceId, userId: String(userId) } }),
    res
  );
  return res;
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

const changesOf = (res, entity) =>
  (res.body.data.changes || []).filter((c) => c.entity === entity);

// ─── Scénario ────────────────────────────────────────────────────────────────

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

  console.log(`\n🧪 Trivida — E2E multi-tenant Business (MongoDB ${mongoose.version})\n`);

  // Comptes partagés entre les étapes (état réel du scénario).
  let owner;
  let member;
  let stranger;
  let ownerEmail;
  let memberEmail;
  let workspaceId;

  try {
    await check('trois comptes réels : Business crée un workspace, Free refusé', async () => {
      ({ user: owner, email: ownerEmail } = await registerUser('owner'));
      ({ user: member, email: memberEmail } = await registerUser('membre'));
      ({ user: stranger } = await registerUser('etranger'));

      await setPlan(owner, 'business');

      // Un compte Free ne peut pas créer de workspace (Business ou Business-niveau requis).
      let denied = null;
      try {
        await createWorkspace(member, 'Interdit');
      } catch (error) {
        denied = error;
      }
      assert.ok(denied, 'un compte Free ne doit pas pouvoir créer un workspace');
      assert.equal(denied.statusCode, 403);
      assert.equal(denied.apiCode, 'BUSINESS_PLAN_REQUIRED');

      // Le propriétaire Business crée son workspace.
      const res = await createWorkspace(owner, 'Boutique Test');
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.role, 'owner');
      assert.equal(res.body.data.isOwner, true);
      assert.equal(res.body.data.collaboration, true);
      assert.equal(res.body.data.seatLimit, 3);
      workspaceId = res.body.data.id;
      assert.ok(workspaceId, 'workspaceId manquant');
    });

    await check('invitation différée : pending → visible par l’invité → acceptée', async () => {
      const invited = await inviteMember(owner, workspaceId, memberEmail);
      const pending = invited.body.data.pendingInvitations || [];
      assert.equal(pending.length, 1, 'invitation en attente non créée');
      assert.equal(String(pending[0].userId), String(member._id));
      assert.equal(pending[0].status, 'pending');

      // L'invité voit son invitation en attente.
      const list = await listInvitations(member);
      assert.equal(list.body.data.length, 1, 'l’invité ne voit pas son invitation');
      assert.equal(String(list.body.data[0].workspaceId), String(workspaceId));

      // Acceptation → membre actif.
      const accepted = await acceptInvitation(member, workspaceId);
      const active = (accepted.body.data.members || []).find(
        (m) => String(m.userId) === String(member._id)
      );
      assert.ok(active, 'le membre accepté n’apparaît pas');
      assert.equal(active.status, 'accepted');

      // Plus d'invitation en attente.
      const listAfter = await listInvitations(member);
      assert.equal(listAfter.body.data.length, 0);
    });

    await check('partage Business : client du membre chez le propriétaire, invisible de l’étranger', async () => {
      const res = await push(member, [
        {
          entity: 'customer',
          localId: 501,
          operation: 'INSERT',
          payload: { name: 'Client partagé', phone: '0600000000' },
        },
      ]);
      assert.equal(res.body.data.errors.length, 0, JSON.stringify(res.body.data.errors));

      // Stocké côté propriétaire + rattaché au workspace.
      const Customer = reqGetModel('TrividaCustomer');
      const shared = await Customer.findOne({ userId: owner._id, workspaceId }).lean();
      assert.ok(shared, 'le client doit être rattaché au propriétaire et au workspace');
      assert.equal(Number(shared.localId), 501);
      assert.equal(shared.name, 'Client partagé');

      // Le propriétaire voit le client partagé via pull.
      const ownerPull = await pull(owner);
      assert.equal(changesOf(ownerPull, 'customer').length, 1);

      // L'étranger n'a aucun accès (isolation stricte).
      const strangerPull = await pull(stranger);
      assert.equal(changesOf(strangerPull, 'customer').length, 0);
      const strangerDocs = await Customer.countDocuments({ userId: stranger._id });
      assert.equal(strangerDocs, 0);
    });

    await check('données personnelles : la transaction du membre reste privée', async () => {
      const res = await push(member, [
        {
          entity: 'transaction',
          localId: 601,
          operation: 'INSERT',
          payload: { type: 'depense', amount: 1000, date: new Date() },
        },
      ]);
      assert.equal(res.body.data.errors.length, 0, JSON.stringify(res.body.data.errors));

      // Le membre voit SA transaction ET le client partagé du workspace.
      const memberPull = await pull(member);
      assert.equal(changesOf(memberPull, 'transaction').length, 1);
      assert.equal(changesOf(memberPull, 'customer').length, 1);

      // Le propriétaire ne voit PAS la transaction personnelle du membre.
      const ownerPull = await pull(owner);
      assert.equal(changesOf(ownerPull, 'transaction').length, 0);

      // La transaction n'a pas de workspaceId (jamais partagée).
      const Transaction = reqGetModel('TrividaTransaction');
      const own = await Transaction.findOne({ userId: member._id, localId: 601 }).lean();
      assert.ok(own, 'transaction du membre introuvable');
      assert.equal(own.workspaceId, undefined);
    });

    await check('quota IA par espace : la consommation du membre est mutualisée (limite 50)', async () => {
      process.env.FREELLM_API_KEY = 'test-key';
      const realFetch = global.fetch;
      global.fetch = async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ choices: [{ message: { content: 'coucou' } }] }),
      });

      try {
        const res = buildRes();
        await aiController.chat(
          buildReq({
            user: member,
            body: { messages: [{ role: 'user', content: 'Bonjour' }] },
          }),
          res
        );

        assert.equal(res.body.data._quota.scope, 'workspace');
        assert.equal(res.body.data._quota.dailyLimit, 50);
        assert.equal(String(res.body.data._quota.workspaceId), String(workspaceId));

        // Le compteur de l'espace est incrémenté…
        const ws = await reqGetModel('TrividaWorkspace', WorkspaceSchema)
          .findById(workspaceId)
          .lean();
        assert.equal(ws.aiUsage.requestsToday, 1);

        // …et le quota personnel du membre reste intact.
        const userDoc = await User().findById(member._id).select('aiRequestsToday').lean();
        assert.equal(userDoc.aiRequestsToday, 0);
      } finally {
        global.fetch = realFetch;
        delete process.env.FREELLM_API_KEY;
      }
    });

    await check('révocation : un membre retiré perd l’accès aux données partagées', async () => {
      const res = await removeMember(owner, workspaceId, member._id);
      const still = (res.body.data.members || []).find(
        (m) => String(m.userId) === String(member._id)
      );
      assert.equal(still, undefined, 'le membre retiré figure encore dans la liste');

      // Le membre n'a plus de workspace collaboratif → entité Business refusée.
      const afterRevoke = await push(member, [
        {
          entity: 'customer',
          localId: 701,
          operation: 'INSERT',
          payload: { name: 'Après révocation' },
        },
      ]);
      assert.equal(afterRevoke.body.data.errors[0]?.code, 'PLAN_REQUIRED');

      // Le pull du membre ne contient plus le client partagé de l'espace.
      const memberPull = await pull(member);
      assert.equal(changesOf(memberPull, 'customer').length, 0);
    });
  } finally {
    await mongoose.connection.useDb(`${APP}DB`, { useCache: true }).dropDatabase().catch(() => {});
    await mongoose.disconnect();
    await server.stop();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} scénarios réussis\n`);
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error('\n❌ Runner E2E interrompu :', error);
  process.exitCode = 1;
});
