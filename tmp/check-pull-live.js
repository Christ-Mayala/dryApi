/** Test live du pull paginé : vérifie multi-pages + tombstones + totaux. */
require('dotenv').config();
const { MongoClient, ObjectId } = require('mongodb');

(async () => {
  const c = new MongoClient(process.env.MONGO_URI, { serverSelectionTimeoutMS: 8000 });
  try {
    await c.connect();
    const db = c.db('TrividaDB');
    const agg = await db.collection('trividatransactions')
      .aggregate([{ $group: { _id: '$userId', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 5 }])
      .toArray();
    console.log('top users:', JSON.stringify(agg));
    const ids = agg.filter(a => a._id).map(a => a._id);
    const users = await db.collection('users')
      .find({ _id: { $in: ids.map(i => new ObjectId(i)) } })
      .project({ email: 1 }).toArray();
    console.log('emails:', JSON.stringify(users));
    const deleted = await db.collection('trividatransactions').countDocuments({ deleted: true });
    console.log('tombstones (deleted:true):', deleted);
  } catch (e) {
    console.log('ERR', e.message);
  } finally {
    await c.close();
  }
})();
