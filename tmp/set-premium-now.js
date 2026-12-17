require('dotenv').config();
const mongoose = require('mongoose');
const { connectCluster } = require('../dry/config/connection/dbConnection');
(async () => {
  await connectCluster();
  const db = mongoose.connection.useDb('TrividaDB', { useCache: true });
  const User = db.model('User', require('../dryApp/Trivida/features/auth/model/trividaUser.schema'));
  await User.updateOne({ email: 'premium.test@trivida.local' }, { $set: { isPremium: true, premiumPlan: 'premium', premiumUntil: new Date(Date.now() + 30*86400000) } });
  console.log('premium set');
  await mongoose.disconnect();
})().catch(e => { console.error(e); process.exit(1); });
