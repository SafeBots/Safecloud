'use strict';

const path=require('node:path'),fs=require('node:fs');
const DB=require('../DB/Database'),Durable=require('../DB/DurableFile');
const {DBReplicator,verify}=require('../DB/DBReplicator');
const S=require('../DB/Signed'),Policy=require('./Policy'),H=require('./History');
const {Journal}=require('./Journal'),Package=require('./Package');
const {check,exact}=require('./Values');
const sub='safecloud:activity:checkpoint:v1';
const fields=['activity','authority','package','version','root','stateRoot','checkpoint'];
function metadata(policy,current,pin) {
    return {activity:policy.activity,authority:Policy.audience(policy),package:current.package,
        version:current.version,root:current.root,stateRoot:current.stateRoot,checkpoint:pin.head};
}

async function publish(host,id,replicator) {
    return host.scheduler.schedule(id,async()=>{
        const item=host.instance(id);
        check(replicator.db===item.db && replicator.authority,'Certified Activity publisher required');
        const receipt=await replicator.publish();
        verify(receipt.head,replicator.authority.pin());
        const t=S.seconds(),stm=metadata(item.policy,item.journal.current,receipt.pin);
        return {head:receipt.head,decision:S.sign(host.key,sub,stm,{nbf:t,exp:t+1})};
    });
}

// The database proof controls writer succession. The application signing
// identity remains independently pinned by the deployment. Verify every
// transition before promoting the recovered directory into service.
async function recover({dest,checkpoint,policy,key,packages,stores,authority,scheduler,expected}) {
    check(authority && exact(checkpoint,['head','decision']) && expected,'Missing certified Activity recovery inputs');
    const {head,decision}=checkpoint;
    const pin=authority.pin(),{tenant}=verify(head,pin);
    const m=S.verify(decision,{sub,issuer:policy.issuer,fields,now:decision.nbf,maxAge:1});
    check(m.authority===Policy.audience(policy) && m.activity===policy.activity && m.root===expected.root &&
        m.version===expected.version && m.checkpoint===pin.head,'Stale Activity checkpoint');
    const output=path.resolve(dest);
    check(!fs.existsSync(output),'Existing recovery destination');
    Durable.mkdir(path.dirname(output));
    const staging=fs.mkdtempSync(path.join(path.dirname(output),'.activity-'));
    const temporary=path.join(staging,'replay');
    const pins=new Map();
    for(const p of packages)pins.set(p.cid,Package.verify(p,p.cid));
    try {
        const result=await DBReplicator.recover({dest:temporary,key,stores,head,authority});
        const db=new DB(temporary,{key,tenant,requireOSWriterLock:true});
        let current;
        try {
            const log=new Journal(db,policy,pins,{expected});
            current=await H.replay({policy,packages:[...pins.values()],records:log.history(),expected,scheduler});
            check(H.same(metadata(policy,current,pin),m),'Recovered Activity metadata mismatch');
        } finally {db.close();}
        verify(head,authority.pin());
        check(!fs.existsSync(output),'Recovery destination changed');
        fs.renameSync(temporary,output);
        Durable.syncDir(path.dirname(output));
        return {...result,current};
    } finally {fs.rmSync(staging,{recursive:true,force:true});}
}
module.exports={publish,recover};
