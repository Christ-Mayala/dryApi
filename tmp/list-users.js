require('dotenv').config({ path: 'D:/Alvine/dryApi/.env' });
const mongoose = require('D:/Alvine/dryApi/node_modules/mongoose');
const { connectCluster } = require('D:/Alvine/dryApi/dry/config/connection/dbConnection');

(async () => {
  await connectCluster();
  const db = mongoose.connection.useDb('TrividaDB', { useCache: true });
  const User = db.model('User', require('D:/Alvine/dryApi/dry/modules/user/user.schema'));
  const Workspace = db.model('TrividaWorkspace', require('D:/Alvine/dryApi/dryApp/Trivida/features/workspace/model/workspace.schema'));

  const users = await User.find({}).select('name email premiumPlan premiumUntil isPremium role createdAt deviceIds').lean();
  console.log('USERS=' + users.length);
  for (const u of users) {
    console.log(JSON.stringify({
      email: u.email,
      name: u.name,
      plan: u.premiumPlan,
      until: u.premiumUntil,
      isPremium: u.isPremium,
      role: u.role,
      devices: (u.deviceIds || []).length,
    }));
  }

  const ws = await Workspace.find({}).lean();
  console.log('WORKSPACES=' + ws.length);
  for (const w of ws) {
    console.log(JSON.stringify({
      id: String(w._id),
      name: w.name,
      ownerId: String(w.ownerId),
      deleted: w.deleted,
      members: (w.members || []).map((m) => ({ userId: String(m.userId), status: m.status, role: m.role })),
      invitations: (w.invitations || []).length,
    }));
  }
  await mongoose.disconnect();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
