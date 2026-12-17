/* Affiche les utilisateurs Trivida triés par dernière mise à jour (non commité). */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');

(async () => {
  const uri = process.env.MONGO_URI;
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });
  const db = mongoose.connection.useDb('TrividaDB');
  const coll = db.collection('users');
  const docs = await coll
    .find({ email: /trivida\.local$/ })
    .project({ email: 1, name: 1, premiumPlan: 1, isPremium: 1, updatedAt: 1, 'devices.deviceId': 1 })
    .sort({ updatedAt: -1 })
    .toArray();
  for (const d of docs) {
    console.log(
      `${d.updatedAt ? d.updatedAt.toISOString() : 'n/a'} | ${d.email} | name="${d.name}" | plan=${d.premiumPlan} | premium=${d.isPremium}`
    );
  }
  await mongoose.disconnect();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
