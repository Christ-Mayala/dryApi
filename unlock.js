const client = new (require('mongodb').MongoClient)('mongodb://127.0.0.1:27017');
client.connect().then(async () => {
  const db = client.db('TrividaDB');
  const users = db.collection('users');
  const result = await users.updateOne(
    { email: 'mayalachristgottlieb@gmail.com' },
    { $set: { loginAttempts: 0 }, $unset: { lockUntil: 1 } }
  );
  console.log('Update result:', JSON.stringify(result));
  const user = await users.findOne({ email: 'mayalachristgottlieb@gmail.com' }, { projection: { email: 1, loginAttempts: 1, lockUntil: 1, status: 1 } });
  console.log('User after unlock:', JSON.stringify(user));
  client.close();
}).catch(e => console.error(e));
