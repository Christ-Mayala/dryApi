#!/usr/bin/env node
/**
 * Scénarios d'attaque Trivida vérifiés contre un MongoDB réel (en mémoire).
 *
 * Pourquoi un runner autonome et pas Jest : sous Jest, le driver MongoDB lève
 * `MongooseServerSelectionError: Missing required sub-document 'driver'` au
 * handshake (conflit d'environnement de test), alors que le même code
 * fonctionne en Node pur. Ce fichier n'est donc pas nommé `*.test.js` pour que
 * Jest ne le ramasse pas ; il s'exécute via `npm run test:security`.
 *
 * Chaque scénario écrit réellement en base et vérifie l'état relu, pas une
 * valeur mockée :
 *   1.  Mass assignment à l'inscription (role/isPremium/quota/status)
 *   2.  Aucun hash de mot de passe ni refresh token dans la réponse
 *   3.  Register du kernel : même garantie
 *   4.  Email en double → 409
 *   5.  Isolation pull : A ne voit jamais les données de B
 *   6.  Isolation update : A ne peut pas modifier l'enregistrement de B
 *   7.  Isolation delete : A ne peut pas supprimer l'enregistrement de B
 *   8.  Sync : userId/_id/createdAt du client ignorés
 *   9.  Quota IA : 12 requêtes concurrentes → exactement 5 acceptées
 *  10.  JWT : absent, expiré, refresh token → 401 ; valide → passe
 *  11.  Compte banni → 403
 *  12.  Suppression de compte : seules les données du demandeur sont touchées
 *
 * Usage : node tests/security/trivida.security.check.js
 */

// Environnement hermétique, comme jest.setup.js : ce runner doit produire le
// même résultat sur toute machine, sans dépendre d'un .env local.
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
const jwt = require('jsonwebtoken');

// Contrôleurs appelés directement (mêmes chemins que les routes réelles).
// `express-async-handler` prend le DERNIER argument comme `next` : en appelant
// (req, res), les erreurs `httpError` remontent comme un rejet de promesse.
const getModel = require('../../dry/core/factories/modelFactory');
const config = require('../../config/database');
const authController = require('../../dryApp/Trivida/features/auth/controller/trividaAuth.controller');
const kernelAuth = require('../../dry/modules/user/auth.controller');
const syncController = require('../../dryApp/Trivida/features/sync/controller/sync.controller');
const aiController = require('../../dryApp/Trivida/features/ai/controller/ai.controller');
const analyticsController = require('../../dryApp/Trivida/features/analytics/controller/analytics.controller');
const AnalyticsEventSchema = require('../../dryApp/Trivida/features/analytics/model/analyticsEvent.schema');
const { hashToken } = require('../../dry/utils/auth/jwt.util');
const { protect } = require('../../dry/middlewares/protection/auth.middleware');
const { startMongoMemoryServer } = require('../_helpers/mongoMemory');
const TransactionSchema = require('../../dryApp/Trivida/features/transaction/model/transaction.schema');

const APP = 'Trivida';
const reqGetModel = (name, schema) => getModel(APP, name, schema);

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

const baseTx = {
  type: 'depense',
  category: 'alimentation',
  amount: 5000,
  date: new Date('2026-02-01T10:00:00.000Z'),
  description: 'test',
};

const Tx = () => reqGetModel('TrividaTransaction', TransactionSchema);
const User = () => reqGetModel('User');

const createUser = (overrides = {}) =>
  User().create({
    name: 'User Test',
    email: `u-${Date.now()}-${Math.random().toString(36).slice(2)}@test.local`,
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

async function resetDb() {
  await mongoose.connection.useDb(`${APP}DB`, { useCache: true }).dropDatabase();
}

async function main() {
  // Bruit applicatif masqué : ces scénarios exercent des chemins d'erreur.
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

  console.log(`\n🔐 Trivida — scénarios de sécurité (MongoDB ${mongoose.version} / driver réel)\n`);

  try {
    // 1 — Mass assignment à l'inscription
    await check("inscription : champs privilégiés injectés ignorés", async () => {
      const res = buildRes();
      await authController.register(
        buildReq({
          body: {
            name: 'Attaquant',
            email: 'attacker@test.local',
            password: 'MotDePasse123!',
            role: 'superadmin',
            status: 'active',
            isPremium: true,
            premiumPlan: 'business',
            premiumUntil: new Date('2099-01-01'),
            aiBonusRequests: 999999,
            refreshTokens: ['token-forge'],
          },
        }),
        res
      );
      const user = await User().findOne({ email: 'attacker@test.local' }).select('+refreshTokens');
      assert.equal(res.statusCode, 200);
      assert.equal(user.role, 'user');
      assert.equal(user.isPremium, false);
      assert.equal(user.premiumPlan, 'free');
      assert.equal(user.premiumUntil, null);
      assert.equal(user.aiBonusRequests, 0);
      assert.equal(user.refreshTokens.length, 1);
      assert.notEqual(user.refreshTokens[0], 'token-forge');
    });

    // 2 — Pas de secret dans la réponse Trivida
    await check("inscription : ni hash de mot de passe ni refresh token renvoyés", async () => {
      const res = buildRes();
      await authController.register(
        buildReq({ body: { name: 'Alice', email: 'alice@test.local', password: 'MotDePasse123!' } }),
        res
      );
      const serialized = JSON.stringify(res.body);
      assert.ok(!serialized.includes('MotDePasse123!'), 'mot de passe en clair dans la réponse');
      assert.ok(!/\$2[aby]\$\d\d\$/.test(serialized), 'hash bcrypt dans la réponse');
      assert.equal(res.body.data.refreshTokens, undefined);
      assert.equal(res.body.data.password, undefined);
      assert.equal(res.body.data.user.password, undefined);
      assert.equal(typeof res.body.data.token, 'string');
      assert.equal(typeof res.body.data.refreshToken, 'string');
    });

    // 3 — Même garantie côté kernel
    await check("register kernel : aucun hash bcrypt renvoyé", async () => {
      const res = buildRes();
      await kernelAuth.register(
        buildReq({ body: { name: 'Kernel', email: 'kernel@test.local', password: 'MotDePasse123!' } }),
        res
      );
      const serialized = JSON.stringify(res.body);
      assert.ok(!/\$2[aby]\$\d\d\$/.test(serialized), 'hash bcrypt dans la réponse kernel');
      assert.equal(res.body.data.password, undefined);
      assert.equal(res.body.data.refreshTokens, undefined);
    });

    // 4 — Email dupliqué
    await check('inscription : email déjà utilisé → 409', async () => {
      const body = { name: 'Bob', email: 'bob@test.local', password: 'MotDePasse123!' };
      await authController.register(buildReq({ body }), buildRes());
      await assert.rejects(
        () => authController.register(buildReq({ body }), buildRes()),
        (err) => err.statusCode === 409
      );
    });

    // 5 — Isolation pull
    await check('sync pull : A ne voit jamais les données de B', async () => {
      const userA = await createUser();
      const userB = await createUser();
      const pushRes = buildRes();
      await syncController.push(
        buildReq({
          user: userB,
          body: { operations: [{ entity: 'transaction', localId: 1, operation: 'INSERT', payload: { ...baseTx } }] },
        }),
        pushRes
      );
      assert.equal(pushRes.body.data.results.length, 1);

      const pullRes = buildRes();
      await syncController.pull(buildReq({ user: userA, query: {} }), pullRes);
      const changes = pullRes.body.data.changes;
      assert.equal(changes.filter((c) => c.entity === 'transaction').length, 0);
      assert.ok(!JSON.stringify(changes).includes(String(userB._id)));
      assert.equal(await Tx().countDocuments({ userId: userB._id }), 1);
    });

    // 6 — Isolation update via serverId
    await check("sync update : A ne peut pas modifier l'enregistrement de B", async () => {
      const userA = await createUser();
      const userB = await createUser();
      const bDoc = await Tx().create({ ...baseTx, userId: userB._id, localId: 42, amount: 5000 });

      await syncController.push(
        buildReq({
          user: userA,
          body: {
            operations: [
              {
                entity: 'transaction',
                localId: 99,
                operation: 'UPDATE',
                payload: { serverId: String(bDoc._id), ...baseTx, amount: 1 },
              },
            ],
          },
        }),
        buildRes()
      );

      const bAfter = await Tx().findById(bDoc._id);
      assert.equal(bAfter.amount, 5000, "le montant de B a été modifié");
      assert.equal(String(bAfter.userId), String(userB._id));
    });

    // 7 — Isolation delete via serverId
    await check("sync delete : A ne peut pas supprimer l'enregistrement de B", async () => {
      const userA = await createUser();
      const userB = await createUser();
      const bDoc = await Tx().create({ ...baseTx, userId: userB._id, localId: 7 });

      await syncController.push(
        buildReq({
          user: userA,
          body: {
            operations: [
              { entity: 'transaction', localId: 7, operation: 'DELETE', payload: { serverId: String(bDoc._id) } },
            ],
          },
        }),
        buildRes()
      );

      const bAfter = await Tx().findById(bDoc._id);
      assert.ok(bAfter, "l'enregistrement de B a été supprimé");
      assert.notEqual(bAfter.deleted, true);
    });

    // 8 — Mass assignment sur la sync
    await check('sync : userId/_id/createdAt fournis par le client ignorés', async () => {
      const userA = await createUser();
      const userB = await createUser();
      const forgedId = new mongoose.Types.ObjectId();

      await syncController.push(
        buildReq({
          user: userA,
          body: {
            operations: [
              {
                entity: 'transaction',
                localId: 1000,
                operation: 'INSERT',
                payload: {
                  ...baseTx,
                  _id: String(forgedId),
                  userId: String(userB._id),
                  createdAt: new Date('2000-01-01T00:00:00.000Z'),
                },
              },
            ],
          },
        }),
        buildRes()
      );

      const created = await Tx().findOne({ localId: 1000 });
      assert.ok(created, 'transaction non créée');
      assert.equal(String(created.userId), String(userA._id));
      assert.notEqual(String(created._id), String(forgedId));
      assert.ok(new Date(created.createdAt).getFullYear() > 2000);
    });

    // 9 — Quota IA concurrent (Free = 3 requêtes/jour selon décision phase 6)
    await check('quota IA : 3 acceptées sur 12 requêtes simultanées', async () => {
      const user = await createUser();
      process.env.FREELLM_API_KEY = 'test-key';
      const realFetch = global.fetch;
      let calls = 0;
      global.fetch = async () => {
        calls += 1;
        return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [] }) };
      };

      try {
        const codes = [];
        await Promise.all(
          Array.from({ length: 12 }, async () => {
            const res = buildRes();
            await aiController.chat(
              buildReq({ user, body: { messages: [{ role: 'user', content: 'Bonjour' }] } }),
              res
            );
            codes.push(res.statusCode);
          })
        );

        assert.equal(codes.filter((c) => c === 200).length, 3);
        assert.equal(codes.filter((c) => c === 429).length, 9);
        const after = await User().findById(user._id);
        assert.equal(after.aiRequestsToday, 3);
        assert.equal(calls, 3, 'des appels FreeLLM ont eu lieu au-delà du quota');
      } finally {
        global.fetch = realFetch;
        delete process.env.FREELLM_API_KEY;
      }
    });

    // 10 — JWT
    await check('JWT : absent / expiré / refresh token refusés, valide accepté', async () => {
      const user = await createUser();

      const res1 = buildRes();
      await protect(buildReq({ headers: {} }), res1, () => {});
      assert.equal(res1.statusCode, 401);

      const expired = jwt.sign({ id: String(user._id) }, config.JWT_SECRET, { expiresIn: '-10s' });
      const res2 = buildRes();
      await protect(buildReq({ headers: { authorization: `Bearer ${expired}` } }), res2, () => {});
      assert.equal(res2.statusCode, 401);

      const refresh = jwt.sign({ id: String(user._id), type: 'refresh' }, config.JWT_REFRESH_SECRET, {
        expiresIn: '30d',
      });
      const res3 = buildRes();
      await protect(buildReq({ headers: { authorization: `Bearer ${refresh}` } }), res3, () => {});
      assert.equal(res3.statusCode, 401);

      let passed = false;
      const valid = jwt.sign({ id: String(user._id) }, config.JWT_SECRET, { expiresIn: '1h' });
      const res4 = buildRes();
      await protect(buildReq({ headers: { authorization: `Bearer ${valid}` } }), res4, () => {
        passed = true;
      });
      assert.ok(passed, 'un token valide a été refusé');
      assert.equal(res4.statusCode, undefined);
    });

    // 11 — Compte banni
    await check('compte banni → 403', async () => {
      const user = await createUser();
      await User().findByIdAndUpdate(user._id, { status: 'banned' });
      const token = jwt.sign({ id: String(user._id) }, config.JWT_SECRET, { expiresIn: '1h' });
      const res = buildRes();
      await protect(buildReq({ headers: { authorization: `Bearer ${token}` } }), res, () => {});
      assert.equal(res.statusCode, 403);
    });

    // 12 — Suppression de compte
    await check('suppression de compte : données des autres comptes intactes', async () => {
      const userA = await createUser();
      const userB = await createUser();
      await Tx().create({ ...baseTx, userId: userA._id, localId: 1 });
      await Tx().create({ ...baseTx, userId: userB._id, localId: 2 });

      await authController.deleteMe(buildReq({ user: userA }), buildRes());

      assert.equal(await Tx().countDocuments({ userId: userA._id }), 0);
      assert.equal(await Tx().countDocuments({ userId: userB._id }), 1);
      assert.equal(await User().findById(userA._id), null);
      assert.ok(await User().findById(userB._id));
    });

    // 13 — Modification de profil : mass assignment
    await check('profil : role/isPremium/quota injectés ignorés, nom appliqué', async () => {
      const user = await createUser({ name: 'Avant' });
      const res = buildRes();
      await authController.updateMe(
        buildReq({
          user,
          body: {
            name: 'Après',
            role: 'superadmin',
            isPremium: true,
            premiumPlan: 'business',
            aiBonusRequests: 999999,
            status: 'banned',
          },
        }),
        res
      );

      const after = await User().findById(user._id);
      assert.equal(res.statusCode, 200);
      assert.equal(after.name, 'Après');
      assert.equal(after.role, 'user');
      assert.equal(after.isPremium, false);
      // Le schéma a `default: 'community'` : l'important est qu'aucune valeur
      // privilégiée injectée (`business`) ne soit retenue.
      assert.notEqual(after.premiumPlan, 'business');
      assert.equal(after.aiBonusRequests, 0);
      assert.notEqual(after.status, 'banned');
      assert.equal(res.body.data.password, undefined);
    });

    // 14 — Modification de profil : email d'un autre compte
    await check("profil : impossible de prendre l'email d'un autre compte", async () => {
      const userA = await createUser();
      const userB = await createUser();

      await assert.rejects(
        () =>
          authController.updateMe(
            buildReq({ user: userA, body: { email: userB.email } }),
            buildRes()
          ),
        (err) => err.statusCode === 409
      );

      const after = await User().findById(userA._id);
      assert.notEqual(after.email, userB.email);
    });

    // 15 — Le mot de passe ne change pas via une simple mise à jour de profil
    await check('profil : le mot de passe ne peut pas être changé sans vérification', async () => {
      const user = await createUser({ password: 'AncienMotDePasse123!' });
      await authController.updateMe(
        buildReq({ user, body: { password: 'NouveauMotDePasse123!' } }),
        buildRes()
      );

      const reloaded = await User().findById(user._id).select('+password');
      assert.ok(await reloaded.matchPassword('AncienMotDePasse123!'), 'mot de passe modifié sans contrôle');
      assert.ok(!(await reloaded.matchPassword('NouveauMotDePasse123!')));
    });

    // 16 — Réinitialisation : pas de fuite, code vérifié, ancien mot de passe invalidé
    await check('réinitialisation : code non divulgué, invalide/expiré refusés, mot de passe remplacé', async () => {
      const user = await createUser({ password: 'MotDePasseInitial123!' });

      const reqRes = buildRes();
      await authController.requestPasswordReset(buildReq({ body: { email: user.email } }), reqRes);
      const serialized = JSON.stringify(reqRes.body);
      assert.ok(!serialized.includes('resetCode'), 'le code de reset fuit dans la réponse');

      const withCode = await User().findById(user._id).select('+resetCode +resetCodeExpires');
      assert.ok(withCode.resetCode, 'code de reset non généré');

      await assert.rejects(
        () =>
          authController.verifyResetCode(
            buildReq({ body: { email: user.email, code: '000000' } }),
            buildRes()
          ),
        (err) => err.statusCode === 400
      );

      // Code expiré
      await User().updateOne({ _id: user._id }, { $set: { resetCodeExpires: Date.now() - 1000 } });
      await assert.rejects(
        () =>
          authController.resetPassword(
            buildReq({ body: { email: user.email, code: withCode.resetCode, password: 'NouveauMotDePasse123!' } }),
            buildRes()
          ),
        (err) => err.statusCode === 400
      );

      // Code valide
      await User().updateOne(
        { _id: user._id },
        { $set: { resetCode: withCode.resetCode, resetCodeExpires: Date.now() + 60000 } }
      );
      const okRes = buildRes();
      await authController.resetPassword(
        buildReq({ body: { email: user.email, code: withCode.resetCode, password: 'NouveauMotDePasse123!' } }),
        okRes
      );
      assert.equal(okRes.statusCode, 200);

      const reloaded = await User().findById(user._id).select('+password +resetCode +resetCodeExpires');
      assert.ok(!reloaded.resetCode, 'le code de reset est resté stocké');
      assert.ok(await reloaded.matchPassword('NouveauMotDePasse123!'));
      assert.ok(!(await reloaded.matchPassword('MotDePasseInitial123!')));
    });

    // 17 — Changement de mot de passe : ancien mot de passe exigé
    await check('mot de passe : ancien mot de passe exigé, nouveau appliqué', async () => {
      const user = await createUser({ password: 'MotDePasseActuel123!' });

      await assert.rejects(
        () =>
          authController.changePassword(
            buildReq({ user, body: { currentPassword: 'FauxMotDePasse123!', newPassword: 'Nouveau123!' } }),
            buildRes()
          ),
        (err) => err.statusCode === 401
      );

      const res = buildRes();
      await authController.changePassword(
        buildReq({ user, body: { currentPassword: 'MotDePasseActuel123!', newPassword: 'Nouveau123!' } }),
        res
      );
      assert.equal(res.statusCode, 200);

      const reloaded = await User().findById(user._id).select('+password');
      assert.ok(await reloaded.matchPassword('Nouveau123!'));
    });

    // 18 — Sessions : rotation et révocation des refresh tokens
    await check('sessions : rotation du refresh token, ancien rejoué refusé, logout révoque tout', async () => {
      const user = await createUser();
      const rt = jwt.sign({ id: String(user._id), type: 'refresh' }, config.JWT_REFRESH_SECRET, {
        expiresIn: '30d',
      });
      await User().updateOne({ _id: user._id }, { $set: { refreshTokens: [hashToken(rt)] } });

      const first = buildRes();
      await authController.refresh(buildReq({ body: { refreshToken: rt } }), first);
      assert.equal(first.statusCode, 200);
      const rotated = first.body.data.refreshToken;
      assert.ok(rotated && rotated !== rt, 'le refresh token n\'a pas tourné');

      // Rejeu de l'ancien token → refusé (il a été retiré de la liste)
      await assert.rejects(
        () => authController.refresh(buildReq({ body: { refreshToken: rt } }), buildRes()),
        (err) => err.statusCode === 401
      );

      // Le nouveau token fonctionne
      const second = buildRes();
      await authController.refresh(buildReq({ body: { refreshToken: rotated } }), second);
      assert.equal(second.statusCode, 200);

      // Logout → tous les refresh tokens révoqués
      await authController.logout(buildReq({ user }), buildRes());
      await assert.rejects(
        () =>
          authController.refresh(
            buildReq({ body: { refreshToken: second.body.data.refreshToken } }),
            buildRes()
          ),
        (err) => err.statusCode === 401,
        'logout aurait dû révoquer les refresh tokens'
      );
    });

    // 19 — Refresh token forgé avec le bon secret mais absent de la liste
    await check('sessions : refresh token forgé (bon secret, hors liste) refusé', async () => {
      const user = await createUser();
      await User().updateOne({ _id: user._id }, { $set: { refreshTokens: [] } });
      const forged = jwt.sign({ id: String(user._id), type: 'refresh' }, config.JWT_REFRESH_SECRET, {
        expiresIn: '30d',
      });

      const res = buildRes();
      await assert.rejects(
        () => authController.refresh(buildReq({ body: { refreshToken: forged } }), res),
        (err) => err.statusCode === 401
      );
    });

    // 20 — Conflit multi-appareils : même localId, contenus différents
    await check('sync multi-appareils : même localId, deux contenus → aucun écrasement', async () => {
      const user = await createUser({ premiumPlan: 'premium', premiumUntil: new Date(Date.now() + 86400000) });

      await syncController.push(
        buildReq({
          user,
          body: {
            operations: [
              { entity: 'transaction', localId: 500, operation: 'INSERT', payload: { ...baseTx, amount: 100, deviceId: 'devA' } },
            ],
          },
        }),
        buildRes()
      );
      await syncController.push(
        buildReq({
          user,
          body: {
            operations: [
              { entity: 'transaction', localId: 500, operation: 'INSERT', payload: { ...baseTx, amount: 200, deviceId: 'devB' } },
            ],
          },
        }),
        buildRes()
      );

      const docs = await Tx().find({ userId: user._id, deleted: { $ne: true } }).lean();
      const amounts = docs.map((d) => d.amount).sort((a, b) => a - b);
      assert.equal(docs.length, 2, 'une écriture a écrasé l\'autre');
      assert.deepEqual(amounts, [100, 200]);
    });

    // 21 — Analytics : isolation entre comptes
    await check("analytics : A ne peut pas lire les événements de B (query userId ignorée)", async () => {
      const EventModel = reqGetModel('TrividaAnalyticsEvent', AnalyticsEventSchema);
      const userA = await createUser();
      const userB = await createUser();
      await EventModel.create({ userId: userA._id, event: 'app_open', date: new Date() });
      await EventModel.create({ userId: userB._id, event: 'register_completed', date: new Date() });

      const res = buildRes();
      await analyticsController.getEvents(
        buildReq({ user: userA, query: { userId: String(userB._id) } }),
        res
      );
      const returned = res.body.data;
      assert.ok(returned.length >= 1);
      assert.ok(returned.every((e) => String(e.userId) === String(userA._id)));
      assert.ok(!JSON.stringify(returned).includes(String(userB._id)));
    });

    // 22 — Analytics : les agrégats inter-utilisateurs sont réservés aux admins
    await check('analytics : funnel/rétention/métier interdits à un utilisateur normal', async () => {
      const user = await createUser();
      for (const handler of ['getFunnel', 'getRetention', 'getBusinessMetrics']) {
        await assert.rejects(
          () => analyticsController[handler](buildReq({ user, query: {} }), buildRes()),
          (err) => err.statusCode === 403
        );
      }
    });

    // 23 — Analytics : revalidation serveur des événements entrants
    await check('analytics : événement inconnu rejeté, montant exact et objet imbriqué supprimés', async () => {
      const EventModel = reqGetModel('TrividaAnalyticsEvent', AnalyticsEventSchema);
      const user = await createUser();

      const res = buildRes();
      await analyticsController.trackEvents(
        buildReq({
          user,
          headers: { 'x-platform': 'android' },
          body: {
            events: [
              { event: 'evil_event', props: { anything: 'x' } },
              {
                event: 'transaction_created',
                props: {
                  type: 'depense',
                  amount: 12345,
                  description: 'Achat privé chez un tiers',
                  nested: { secret: 'x' },
                },
              },
            ],
          },
        }),
        res
      );

      assert.equal(res.body.data.inserted, 1);
      assert.equal(res.body.data.rejected, 1);

      const stored = await EventModel.find({ userId: user._id }).lean();
      assert.equal(stored.length, 1);
      assert.equal(stored[0].props.amountBracket, '5k-25k');
      assert.equal(stored[0].props.amount, undefined);
      assert.equal(stored[0].props.description, undefined);
      assert.equal(stored[0].props.nested, undefined);
      assert.equal(stored[0].platform, 'android');
    });

    // 24 — Analytics : lot surdimensionné refusé
    await check('analytics : lot de plus de 200 événements refusé (413)', async () => {
      const user = await createUser();
      const events = Array.from({ length: 201 }, () => ({ event: 'app_open' }));
      await assert.rejects(
        () => analyticsController.trackEvents(buildReq({ user, body: { events } }), buildRes()),
        (err) => err.statusCode === 413
      );
    });

    // 25 — Compte supprimé : ni accès ni refresh possibles
    await check('compte supprimé : token d\'accès et refresh refusés', async () => {
      const user = await createUser();
      const rt = jwt.sign({ id: String(user._id), type: 'refresh' }, config.JWT_REFRESH_SECRET, {
        expiresIn: '30d',
      });
      await User().updateOne({ _id: user._id }, { $set: { refreshTokens: [hashToken(rt)] } });

      const EventModel = reqGetModel('TrividaAnalyticsEvent', AnalyticsEventSchema);
      await EventModel.create({ userId: user._id, event: 'app_open', date: new Date() });

      await authController.deleteMe(buildReq({ user }), buildRes());

      assert.equal(
        await EventModel.countDocuments({ userId: user._id }),
        0,
        'les événements analytics du compte supprimé sont restés stockés'
      );

      const access = jwt.sign({ id: String(user._id) }, config.JWT_SECRET, { expiresIn: '1h' });
      const accessRes = buildRes();
      await protect(buildReq({ headers: { authorization: `Bearer ${access}` } }), accessRes, () => {});
      assert.equal(accessRes.statusCode, 401);

      const refreshRes = buildRes();
      await assert.rejects(
        () => authController.refresh(buildReq({ body: { refreshToken: rt } }), refreshRes),
        (err) => err.statusCode === 404 || err.statusCode === 401
      );
    });
  } finally {
    await resetDb().catch(() => {});
    await mongoose.disconnect();
    await server.stop();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} scénarios réussis\n`);
  if (failed.length) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('\n❌ Runner de sécurité interrompu :', error);
  process.exitCode = 1;
});
