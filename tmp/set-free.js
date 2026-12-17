require('dotenv').config({ path: 'D:/Alvine/dryApi/.env' });
const mongoose = require('D:/Alvine/dryApi/node_modules/mongoose');
const { connectCluster } = require('D:/Alvine/dryApi/dry/config/connection/dbConnection');
const email = 'premium.test@trivida.local';
(async () => {
  await connectCluster();
  const db = mongoose.connection.useDb('TrividaDB', { useCache: true });
  const User = db.model('User', require('D:/Alvine/dryApi/dry/modules/user/user.schema'));
  const r = await User.updateOne({ email }, { $set: { premiumPlan: 'free', premiumUntil: null, isPremium: false } });
  const u = await User.findOne({ email }).lean();
  console.log('matched=' + r.matchedCount + ' modified=' + r.modifiedCount);
  console.log(JSON.stringify({ email: u.email, premiumPlan: u.premiumPlan, premiumUntil: u.premiumUntil, isPremium: u.isPremium }));
  await mongoose.disconnect();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
