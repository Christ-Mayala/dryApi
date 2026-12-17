require('dotenv').config({ path: 'D:/Alvine/dryApi/.env' });
const mongoose = require('D:/Alvine/dryApi/node_modules/mongoose');
const { connectCluster } = require('D:/Alvine/dryApi/dry/config/connection/dbConnection');
const email = (process.argv[2] || '').toLowerCase();
const plan = process.argv[3] || 'premium';
(async () => {
  await connectCluster();
  const host = mongoose.connection.host;
  console.log('DB_HOST=' + host + ' DB_NAME=' + mongoose.connection.name);
  const db = mongoose.connection.useDb('TrividaDB', { useCache: true });
  const User = db.model('User', require('D:/Alvine/dryApi/dry/modules/user/user.schema'));
  const until = new Date(Date.now() + 30 * 864e5);
  const r = await User.updateOne({ email }, { $set: { premiumPlan: plan, premiumUntil: until, isPremium: true } });
  const after = await User.findOne({ email }).lean();
  console.log('matched=' + r.matchedCount + ' modified=' + r.modifiedCount);
  if (after) console.log(JSON.stringify({ email: after.email, premiumPlan: after.premiumPlan, premiumUntil: after.premiumUntil, isPremium: after.isPremium }));
  else console.log('USER_NOT_FOUND');
  await mongoose.disconnect();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
