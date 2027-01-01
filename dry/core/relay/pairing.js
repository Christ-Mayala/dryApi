const express = require('express');
const crypto = require('crypto');
const schema = new (require('mongoose').Schema)({
    digest: { type: String, required: true },
    expiresAt: { type: Date, expires: 0 },
    attempts: { type: Number, default: 0 }
});
const access = new (require('mongoose').Schema)({
    digest: { type: String, required: true, unique: true },
    createdAt: { type: Date, default: Date.now }
});
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

function mount(app, projects, model, protect) {
    const router = express.Router({mergeParams:true});
    router.use((req,res,next)=>{
        const name=projects.find(p=>p.toLowerCase()===req.params.project);
        if(!name) return res.sendStatus(404);
        req.appName=name;
        req.getModel=(id,definition)=>model(name,id,definition);
        res.set('Cache-Control','no-store');
        next();
    });
    const codes=req=>req.getModel('RelayCode',schema);
    const devices=req=>req.getModel('RelayDevice',access);
    const admin=[protect,(req,res,next)=>{
        if(!['admin','superadmin'].includes(req.user?.role)) return res.sendStatus(403);
        next();
    }];
    router.post('/admin/code',...admin,async(req,res,next)=>{
        try {
            const code=String(crypto.randomInt(1000000)).padStart(6,'0');
            const expiresAt=new Date(Date.now()+300000);
            await codes(req).findOneAndUpdate({_id:'000000000000000000000001'},
                {$set:{digest:hash(req.appName+code),expiresAt,attempts:0}},{upsert:true});
            res.json({success:true,project:req.appName,code,expiresAt});
        }catch(e){next(e);}
    });
    router.post('/admin/revoke',...admin,async(req,res,next)=>{
        try {
            await codes(req).deleteMany({});
            await devices(req).deleteMany({});
            res.json({success:true});
        }catch(e){next(e);}
    });
    router.post('/pair',async(req,res,next)=>{
        try {
            const code=req.body?.code;
            if(typeof code!=='string'|| !/^[0-9]{6}$/.test(code)) return res.sendStatus(400);
            const filter={expiresAt:{$gt:new Date()},attempts:{$lt:5}};
            const used=await codes(req).findOneAndDelete({...filter,digest:hash(req.appName+code)});
            if(!used){
                await codes(req).updateOne(filter,{$inc:{attempts:1}});
                return res.sendStatus(401);
            }
            const token=crypto.randomBytes(32).toString('hex');
            await devices(req).create({digest:hash(token)});
            res.json({success:true,project:req.appName,token});
        }catch(e){next(e);}
    });
    app.use('/api/v1/relay/:project/sms-gateway',router);
}
module.exports={mount,access,hash};
