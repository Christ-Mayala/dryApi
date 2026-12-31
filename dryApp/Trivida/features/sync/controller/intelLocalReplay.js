// Développement sur MongoDB local autonome uniquement. Ce journal permet une
// reprise après interruption, sans prétendre offrir l'isolation d'une transaction.
const {Types}=require('mongoose');
const lanes=new Map();
function check(ok){
  if(!ok) throw Error('Lot Intel incomplet, invalide ou en conflit.');
}
function localOnly(db){
  return process.env.NODE_ENV==='development' && ['127.0.0.1','localhost','::1'].includes(db.host || db.getClient()?.options?.hosts?.[0]?.host);
}
async function prepare({operations,userId,model,mode}){
  const plan=[];
  const deposits=new Map();
  for(const {entity,localId,operation,payload:p} of operations){
    const Model=model(entity);
    const filter={userId,localId:Number(localId)};
    const docs=await Model.find(filter).limit(2).lean();
    check(docs.length<=1);
    const old=docs[0];
    const step={entity,localId:String(localId),operation,serverId:old?._id};
    if(operation==='INSERT'){
      check(!old);
      const fields=entity==='debt'?['contactName','type','initialAmount','amount','status','deviceId']:['amount','category','description','date','type','linkedId','moduleType','expenseKind','deviceId'];
      const values=Object.fromEntries(fields.filter(k=>p[k]!=null).map(k=>[k,p[k]]));
      const doc=new Model({...values,...filter,_id:new Types.ObjectId()});
      await doc.validate();
      step.serverId=doc._id;
      step.doc=doc.toObject();
    } else if(entity==='savings_goal'){
      check(old && p.name===old.name && (mode==='DELETE'||old.status!=='archived'));
      step.before=old.currentAmount;
      step.after=p.currentAmount;
    } else if(old){
      check(!old.isBusiness && (entity!=='debt'||old.status==='pending'));
      step.version=old.updatedAt;
    }
    const tx=step.doc || old;
    if(entity==='transaction' && tx?.moduleType==='savings'){
      const id=Number(tx.linkedId);
      deposits.set(id,(deposits.get(id)||0)+tx.amount);
    }
    plan.push(step);
  }
  for(const step of plan.filter(s=>s.entity==='savings_goal')){
    const id=Number(step.localId),sum=deposits.get(id);
    check(sum>0 && Math.abs(step.before+(mode==='INSERT'?sum:-sum)-step.after)<0.001);
    deposits.delete(id);
  }
  check(!deposits.size);
  return plan;
}
async function execute({db,key,digest,model,userId,operations,mode}){
  const receipts=db.collection('trivida_intel_receipts');
  let record=await receipts.findOne({_id:key});
  if(!record){
    const plan=await prepare({operations,userId,model,mode});
    record={_id:key,digest,plan,createdAt:new Date()};
    try { await receipts.insertOne(record); }
    catch(e) {
      if(e.code!==11000) throw e;
      record=await receipts.findOne({_id:key});
    }
  }
  check(record?.digest===digest);
  if(record.results) return record.results;
  const results=[];
  for(const step of record.plan){
    const {entity,localId,operation,serverId}=step;
    const Model=model(entity);
    const identity={userId,localId:Number(localId)};
    const filter={...identity,_id:serverId};
    if(operation==='INSERT'){
      const existing=await Model.findOne(identity).lean();
      if(existing) check(String(existing._id)===String(serverId));
      else await Model.create(step.doc);
    } else if(operation==='UPDATE'){
      const changed=await Model.updateOne({...filter,currentAmount:step.before,deleted:{$ne:true}},{$set:{currentAmount:step.after}},{runValidators:true});
      if(!changed.modifiedCount) check(await Model.exists({...filter,currentAmount:step.after}));
    } else if(serverId){
      const guard=step.version?{updatedAt:step.version}:{};
      const changed=await Model.updateOne({...filter,...guard,deleted:{$ne:true}},{$set:{deleted:true,deletedAt:new Date()}});
      if(!changed.modifiedCount) check(await Model.collection.findOne({...filter,deleted:true}));
    }
    results.push({entity,localId,serverId,status:operation==='INSERT'?'created':operation==='UPDATE'?'updated':'deleted'});
  }
  const saved=await receipts.updateOne({_id:key,digest},{$set:{results,completedAt:new Date()},$unset:{plan:1}});
  check(saved.matchedCount===1);
  return results;
}
async function replayLocal(args){
  check(localOnly(args.db));
  const lane=String(args.userId);
  const previous=lanes.get(lane)||Promise.resolve();
  const job=previous.catch(()=>{}).then(()=>execute(args));
  lanes.set(lane,job);
  try {return await job;}
  finally { if(lanes.get(lane)===job) lanes.delete(lane); }
}
module.exports={localOnly,replayLocal};
