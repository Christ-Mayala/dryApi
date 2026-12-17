// reset_premium.js — remet à zéro le plan premium d'un utilisateur pour retester le paiement
// Usage : node reset_premium.js mayalachristgottlieb@gmail.com
require('dotenv').config();
const mongoose = require('mongoose');
const { connectCluster } = require('./dry/config/connection/dbConnection');

const email = process.argv[2] || 'mayalachristgottlieb@gmail.com';

(async () => {
  await connectCluster();
  const db = mongoose.connection.useDb('TrividaDB', { useCache: true });
  const User = db.model('User', require('./dry/modules/user/user.schema'));
  const user = await User.findOne({ email: email.toLowerCase() });
  if (!user) {
    console.log('Utilisateur non trouvé :', email);
    await mongoose.disconnect();
    process.exit(1);
  }
  console.log('Avant :', { email: user.email, isPremium: user.isPremium, premiumPlan: user.premiumPlan, premiumUntil: user.premiumUntil });
  await User.updateOne(
    { _id: user._id },
    { $set: { isPremium: false, premiumPlan: 'free', premiumUntil: null, aiRequestsToday: 0 } }
  );
  const after = await User.findOne({ _id: user._id }).lean();
  console.log('Après :', { email: after.email, isPremium: after.isPremium, premiumPlan: after.premiumPlan, premiumUntil: after.premiumUntil });
  await mongoose.disconnect();
  console.log('✅ Terminé');
})().catch(err => { console.error(err); process.exit(1); });
