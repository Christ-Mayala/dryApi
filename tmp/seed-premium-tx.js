require('dotenv').config({ path: 'D:/Alvine/dryApi/.env' });
const mongoose = require('D:/Alvine/dryApi/node_modules/mongoose');
const { connectCluster } = require('D:/Alvine/dryApi/dry/config/connection/dbConnection');
const email = 'premium.test@trivida.local';
(async () => {
  await connectCluster();
  const db = mongoose.connection.useDb('TrividaDB', { useCache: true });
  const User = db.model('User', require('D:/Alvine/dryApi/dry/modules/user/user.schema'));
  const Tx = db.model('TrividaTransaction', require('D:/Alvine/dryApi/dryApp/Trivida/features/transaction/model/transaction.schema'));
  const u = await User.findOne({ email }).lean();
  if (!u) { console.log('NO_USER'); process.exit(1); }
  const now = new Date();
  const date = (d) => new Date(now.getFullYear(), now.getMonth(), d, 12, 0, 0);
  const rows = [
    { type: 'revenu', category: 'Salaire', amount: 150000, date: date(2), description: 'Salaire décembre' },
    { type: 'depense', category: 'Transport', amount: 12500, date: date(4), description: 'Taxi Pointe-Noire' },
    { type: 'depense', category: 'Alimentation', amount: 8000, date: date(5), description: 'Marché Total' },
    { type: 'revenu', category: 'Vente café', amount: 35000, date: date(6), description: 'Vente à Brazzaville' },
  ];
  const docs = rows.map(r => ({ ...r, userId: u._id, deleted: false }));
  const created = await Tx.insertMany(docs);
  console.log('INSERTED=' + created.length + ' userId=' + String(u._id));
  await mongoose.disconnect();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
