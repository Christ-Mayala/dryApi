const { createHash } = require('node:crypto');
const ensure = ok => { if(!ok) throw Error('Lot Intel incomplet, invalide ou en conflit.'); };
const validId=id=>/^\d+$/.test(String(id)) && Number.isSafeInteger(Number(id)) && Number(id)>0;
const price=n=>typeof n==='number' && n>0 && n<=1e12;
function validate(operations,batchId){
  ensure(typeof batchId==='string' && /^[a-zA-Z0-9_-]{6,160}$/.test(batchId));
  ensure(Array.isArray(operations) && operations.length>0 && operations.length<=80);
  const tx=operations.filter(o=>o.entity==='transaction');
  ensure(tx.length && tx.length<=40);
  const mode=tx[0].operation;
  ensure(['INSERT','DELETE'].includes(mode));
  const seen=new Set();
  for(const {operation,entity,localId,payload:p} of operations){
    ensure(['transaction','debt','savings_goal'].includes(entity) && validId(localId) && p && typeof p==='object' && !Array.isArray(p));
    ensure(!p.userId && !p.workspaceId && !Number(p.isBusiness) && (!p.spaceId || p.spaceId==='personal'));
    const key=entity+':'+Number(localId);
    ensure(!seen.has(key));seen.add(key);
    if(entity==='savings_goal'){
      ensure(operation==='UPDATE' && typeof p.currentAmount==='number' && Number.isFinite(p.currentAmount) && p.currentAmount>=0);
      continue;
    }
    ensure(operation===mode);
    if(mode==='DELETE') continue;
    ensure(price(p.amount));
    if(entity==='debt'){
      ensure(['i_owe','owe_me'].includes(p.type) && p.initialAmount===p.amount && p.status==='pending' && typeof p.contactName==='string' && p.contactName.trim().length>=2);
      const matching=tx.filter(t=>t.payload.moduleType==='debt' && Number(t.payload.linkedId)===Number(localId));
      ensure(matching.length===1 && matching[0].payload.amount===p.amount && matching[0].payload.type===(p.type==='i_owe'?'loan_in':'loan_out'));
    }else{
      ensure(typeof p.description==='string' && p.description.trim() && p.description.length<=160 && typeof p.category==='string' && p.category.trim());
      ensure(Number.isFinite(p.date) && p.date>0 && p.date<=Date.now()+86400000);
      ensure(['personal','debt','savings'].includes(p.moduleType));
      // Un retrait libre n’est accepté ici que comme contrepartie exacte
      // d’un versement sur objectif, dans le même lot.
      if(p.type==='retrait_epargne'){
        const deposit=tx.find(t=>t.payload?.moduleType==='savings')?.payload;
        ensure(tx.length===2 && operations.length===3 && p.moduleType==='personal' &&
          p.linkedId==null && p.category==='Retrait Épargne' && deposit?.amount===p.amount &&
          deposit.type==='depense' && deposit.date===p.date);
        continue;
      }
      const loan=p.moduleType==='debt';
      ensure((loan?['loan_in','loan_out']:['depense','revenu']).includes(p.type));
      if(p.moduleType==='personal') ensure(p.linkedId==null);
      else {
        ensure(validId(p.linkedId) && operations.some(o=>o.entity===(loan?'debt':'savings_goal') && Number(o.localId)===Number(p.linkedId)));
        ensure(loan?p.category==='Dette':p.type==='depense' && p.category==='Épargne');
      }
    }
  }
  return mode;
}
async function atomicPush({operations,batchId,userId,model}) {
  const mode=validate(operations,batchId);
  const db=model('transaction').db;
  const digest=createHash('sha256').update(JSON.stringify(operations)).digest('hex');
  const key=String(userId)+':'+batchId;
  const {localOnly,replayLocal}=require('./intelLocalReplay');
  if(localOnly(db)){
    const hello=await db.db.admin().command({hello:1});
    if(!hello.setName && hello.msg!=='isdbgrid'){
      return replayLocal({db,key,digest,model,userId,operations,mode});
    }
  }
  // Le reçu et les écritures partagent la même session, même après reprise du pilote.
  return db.transaction(async session=>{
    const receipts=db.collection('trivida_intel_receipts');
    const prior=await receipts.findOne({_id:key},{session});
    if(prior){ensure(prior.digest===digest && Array.isArray(prior.results));return prior.results;}
    const results=[];
    const goals=new Map(), deposits=new Map();
    for(const {entity,operation,localId,payload:p} of operations){
      const Model=model(entity);
      const filter={userId,localId:Number(localId)};
      const existing=await Model.find(filter).session(session).lean();
      ensure(existing.length<=1);
      const old=existing[0];
      if(entity==='savings_goal'){
        ensure(old && p.name===old.name && (mode==='DELETE'||old.status!=='archived'));
        goals.set(Number(localId),{Model,old,p,filter});
        continue;
      }
      let doc;
      if(operation==='DELETE'){
        if(old){
          ensure(!old.isBusiness && (entity!=='debt'||old.status==='pending'));
          const changed=await Model.updateOne({...filter,_id:old._id,deleted:{$ne:true}},{$set:{deleted:true,deletedAt:new Date()}},{session});
          ensure(changed.modifiedCount===1);
        }
        doc=old;
      }else{
        ensure(!old);
        const fields=entity==='debt'?['contactName','type','initialAmount','amount','status','deviceId']:['amount','category','description','date','type','linkedId','moduleType','expenseKind','deviceId'];
        const data=Object.fromEntries(fields.map(k=>[k,p[k]]));
        [doc]=await Model.create([{...data,...filter}],{session});
      }
      if(entity==='transaction' && doc?.moduleType==='savings'){
        const id=Number(doc.linkedId);
        const target=operations.find(o=>o.entity==='savings_goal' && Number(o.localId)===id);
        ensure(target);
        deposits.set(id,(deposits.get(id)||0)+doc.amount);
      }
      results.push({entity,localId,serverId:doc?._id,status:operation==='DELETE'?'deleted':'created'});
    }
    for(const [id,{Model,old,p,filter}] of goals){
      const amount=deposits.get(id);
      ensure(amount>0 && Math.abs(old.currentAmount+(mode==='INSERT'?amount:-amount)-p.currentAmount)<0.001);
      const changed=await Model.updateOne({...filter,_id:old._id,currentAmount:old.currentAmount},{$set:{currentAmount:p.currentAmount}},{session,runValidators:true});
      ensure(changed.modifiedCount===1);
      results.push({entity:'savings_goal',localId:String(id),serverId:old._id,status:'updated'});
    }
    ensure(results.length===operations.length);
    await receipts.insertOne({_id:key,digest,results,createdAt:new Date()},{session});
    return results;
  });
}
module.exports={atomicPush,validate};
