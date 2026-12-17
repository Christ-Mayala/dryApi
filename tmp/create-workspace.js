require('dotenv').config({ path: 'D:/Alvine/dryApi/.env' });
const mongoose = require('D:/Alvine/dryApi/node_modules/mongoose');
const { connectCluster } = require('D:/Alvine/dryApi/dry/config/connection/dbConnection');

const OWNER_EMAIL = 'business.e2e@trivida.local';
const MEMBER_EMAIL = 'member.test@trivida.local';

(async () => {
  await connectCluster();
  const db = mongoose.connection.useDb('TrividaDB', { useCache: true });
  const User = db.model('User', require('D:/Alvine/dryApi/dry/modules/user/user.schema'));
  const Workspace = db.model('TrividaWorkspace', require('D:/Alvine/dryApi/dryApp/Trivida/features/workspace/model/workspace.schema'));

  const owner = await User.findOne({ email: OWNER_EMAIL }).lean();
  const member = await User.findOne({ email: MEMBER_EMAIL }).lean();
  if (!owner) { console.log('NO_OWNER'); process.exit(1); }
  if (!member) { console.log('NO_MEMBER'); process.exit(1); }

  // Un seul workspace actif par propriétaire : on nettoie un éventuel doublon.
  await Workspace.updateMany({ ownerId: owner._id, deleted: { $ne: true } }, { $set: { deleted: true, deletedAt: new Date() } });

  const ws = await Workspace.create({
    ownerId: owner._id,
    name: 'Équipe Trivida',
    members: [
      { userId: member._id, role: 'member', status: 'accepted', invitedBy: owner._id },
    ],
  });

  console.log('WORKSPACE_CREATED=' + String(ws._id));
  console.log('OWNER=' + owner.email + ' MEMBER=' + member.email);
  await mongoose.disconnect();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
