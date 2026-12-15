'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const S=require('../../classes/Safecloud/DB/Signed');
const {Host,Package,Policy,Scheduler}=require('../../classes/Safecloud/Activities');
const DB=require('../../classes/Safecloud/DB');
const key=()=>crypto.generateKeyPairSync('ed25519').privateKey;
const counter=()=>Package.loadDirectory(path.resolve(__dirname,'../../examples/activities/counter'));
const phase=(body,needs=[])=>'/**\n * @safescript 2.1\n'+needs.map(k=>' * @needs '+k+': '+k[0].toUpperCase()+k.slice(1)+'\n').join('')+' */\n'+body+'\n';
function method(propose,{when=phase('return true;'),validate=phase('return true;'),
    requireRule=phase('return true;'),emit=phase('return [];')}={}) {
    return {WHEN:when,VALIDATE:validate,PROPOSE:propose,REQUIRE:requireRule,EMIT:emit};
}
function replace(pack,op,changes,type='counter') {
    const p=structuredClone(pack);
    const handlers=Object.fromEntries(Object.entries(p.manifest.types[type].methods[op])
        .map(([phase,id])=>[phase,p.objects[id]]));
    return Package.build({name:p.manifest.name,types:{[type]:{initial:p.manifest.types[type].initial,
        methods:{[op]:{...handlers,...changes}}}}});
}
function spec(pack,owner,id='one',extra={}) {
    return {activity:id,package:pack.cid,type:'counter',role:'jet',environment:'server',
        trust:'replay',visibility:'public',grants:{alice:{key:S.publicKey(owner),
            methods:['add'],read:true,subscribe:true,migrate:true}},...extra};
}
function createFixture(t,settings={}) {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc5-activities-'));
    const owner=key(),issuer=key(),vault=crypto.randomBytes(32);
    const scheduler=new Scheduler(settings);
    let host;const dbs=[];
    function database(id) {
        const db=new DB(path.join(dir,id),{tenant:id,key:vault,requireOSWriterLock:process.platform==='linux'});
        dbs.push(db);return db;
    }
    const open=()=>host=new Host({key:issuer,scheduler});
    const stop=async()=>{
        await host?.close();
        for(const db of dbs.splice(0))db.close();
    };
    const close=async()=>{
        await stop();await scheduler.close();vault.fill(0);
        fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
    };
    const call=(policy,expectedVersion,delta=1,extra={})=>
        Policy.request(owner,policy,{method:'add',actor:'alice',expectedVersion,input:{delta},...extra});
    if(t)t.after(close);
    open();return {dir,database,owner,issuer,vault,open,stop,close,scheduler,call,get host(){return host;}};
}
module.exports={key,spec,method,phase,counter,replace,createFixture};
