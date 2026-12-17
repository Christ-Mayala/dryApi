/* Test fonctionnel : préférences de profil (pays, devise, budget, badges).
 * Utilise la base Mongo LOCALE (trivida_prefs_test), jamais la production.
 * Appelle le vrai contrôleur Intel avec une requête simulée.
 */
process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/trivida_prefs_test';
process.env.NODE_ENV = 'development';

require('dotenv').config({ quiet: true });
process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/trivida_prefs_test';

const mongoose = require('mongoose');
const schema = require('../dryApp/Trivida/features/auth/model/trividaUser.schema.js');
const controller = require('../dryApp/Trivida/features/intel/controller/intel.controller.js');

const Model = mongoose.model('TrividaPrefsTest', schema);

const makeRes = () => {
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    setHeader() {},
    getHeader() {},
  };
  return res;
};

const run = async () => {
  await mongoose.connect(process.env.MONGO_URI);
  await Model.deleteMany({ email: 'prefs-test@example.com' });

  const user = await Model.create({
    name: 'Test Prefs',
    email: 'prefs-test@example.com',
    password: 'motdepasse-solide-123',
  });

  const req = (body) => ({ getModel: () => Model, user: { _id: user._id }, body });

  // 1) Rien enregistré au départ
  let res = makeRes();
  await controller.getPreferences(req({}), res);
  const initial = res.body.data;
  console.log('1. Initial  -> country:', initial.country, '| currency:', initial.currency, '| budget:', initial.monthlyBudget, '| badges:', initial.badges.length);

  // 2) Première configuration
  res = makeRes();
  await controller.upsertPreferences(req({ country: 'CG', currency: 'XAF', monthlyBudget: 150000, badges: [{ id: 'streak_1', earnedAt: 111 }] }), res);
  console.log('2. Après 1er envoi ->', JSON.stringify(res.body.data));

  // 3) Second appareil : envoie d'autres badges, ne doit pas effacer les précédents
  res = makeRes();
  await controller.upsertPreferences(req({ badges: [{ id: 'tracker_10', earnedAt: 222 }] }), res);
  const afterMerge = res.body.data;
  console.log('3. Fusion badges ->', afterMerge.badges.map((b) => b.id).join(', '));

  // 4) Mise à jour partielle du budget uniquement
  res = makeRes();
  await controller.upsertPreferences(req({ monthlyBudget: 90000 }), res);
  console.log('4. Budget seul -> budget:', res.body.data.monthlyBudget, '| pays conservé:', res.body.data.country, '| devise conservée:', res.body.data.currency);

  // 5) Relecture (simule une nouvelle installation sur un autre téléphone)
  res = makeRes();
  await controller.getPreferences(req({}), res);
  const restored = res.body.data;
  console.log('5. Restauration ->', JSON.stringify(restored));

  const ok =
    initial.country === null &&
    restored.country === 'CG' &&
    restored.currency === 'XAF' &&
    restored.monthlyBudget === 90000 &&
    restored.badges.length === 2 &&
    restored.badges.some((b) => b.id === 'streak_1') &&
    restored.badges.some((b) => b.id === 'tracker_10');

  console.log(ok ? 'RESULTAT: REUSSI' : 'RESULTAT: ECHOUE');

  await Model.deleteMany({ email: 'prefs-test@example.com' });
  await mongoose.disconnect();
  process.exit(ok ? 0 : 1);
};

run().catch((error) => {
  console.error('RESULTAT: ECHOUE -', error.message);
  process.exit(1);
});
