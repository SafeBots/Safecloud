'use strict';
// Per-user documents and content-addressed objects on an explicitly granted
// private Client. There is no arbitrary SQL, path or key interface.
const {check,exact,own,object,name,hex,root,cid,isCid,canonical}=require('./Values');
const S=require('../DB/Signed'),P=require('./Policy');
const requestSubject='safecloud:vault:request:v1',responseSubject='safecloud:vault:reply:v1';
const fields=['activity','audience','package','actor','device','operation','inputRoot','nonce'];
const mutations=['commit','put','delete'];
const maxBytes=49152;
function checkPolicy(p) {
    check(p.role==='client' && p.environment==='device' && p.trust==='owner' && p.visibility==='private' &&
        object(p.vault) && Object.keys(p.vault).length>0,'Vault needs a local private Client');
    for(const [actor,g] of Object.entries(p.vault))
        check(own(p.grants,actor)&&p.grants[actor].read && p.grants[actor].key===p.issuer &&
            exact(g,['collections','objects']) && Array.isArray(g.collections)&&g.collections.length<=16&&
            g.collections.every(name) && new Set(g.collections).size===g.collections.length &&
            typeof g.objects==='boolean' && (g.objects||g.collections.length>0),'Invalid vault grant');
}
function initialize(db) {
    check(db._io?.protected,'Protected storage required');
    db.exec(`CREATE TABLE vault_docs (ref TEXT PRIMARY KEY, bucket TEXT NOT NULL, label TEXT NOT NULL,
        revision INT NOT NULL, doc TEXT NOT NULL);
        CREATE TABLE vault_objects (ref TEXT PRIMARY KEY, ownerid TEXT NOT NULL, data TEXT NOT NULL);
        CREATE TABLE vault_writes (opid TEXT PRIMARY KEY, ownerid TEXT NOT NULL, expires INT NOT NULL,
        requestid TEXT NOT NULL, result TEXT NOT NULL);`);
}
const id=value=>typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value);
const decode=row=>({id:row.label,revision:row.revision,value:row.doc?JSON.parse(row.doc):null});
class Vault {
    constructor({policy,db,signer}) {
        checkPolicy(policy);
        check(db._io?.protected && S.publicKey(signer)===policy.issuer);
        this.db=db;this.policy=policy;this.signer=signer;
        this.audience=P.audience(policy);
    }
    execute(req) {
        check(exact(req,['input','claim','device'])&&object(req.input),'Bad vault request');
        const {claim,device,input}=req,now=S.seconds(),p=this.policy;
        const g=S.verify(device,{sub:P.deviceSubject,fields:[...P.deviceFields,'vault'],issuer:p.issuer,now,maxAge:86400});
        const m=S.verify(claim,{sub:requestSubject,fields,issuer:g.key,now});
        const {actor,operation,nonce}=m;
        check(g.read===true && g.actor===actor && own(p.vault,actor) && g.id===m.device && hex(nonce) &&
            m.activity===p.activity && m.audience===this.audience && g.audience===m.audience &&
            m.package===p.package && g.package===m.package && claim.exp<=device.exp && claim.nbf>=device.nbf &&
            m.inputRoot===root('vault.args',input,maxBytes) && ['read','write'].includes(g.vault),'Invalid vault scope');
        const owner=root('vault.owner',[this.audience,actor]);
        const grants=p.vault[actor];
        const run=()=>{
            if(operation==='get'||operation==='list')return this.documents(owner,grants,operation,input);
            if(operation==='commit')return this.commit(owner,grants,input);
            check(grants.objects,'Object capability denied');
            return this.blobs(owner,operation,input);
        };
        let value;
        if(mutations.includes(operation)) {
            check(g.vault==='write','Write capability denied');
            const opid=root('vault.op',[g.id,nonce]),reqid=cid(JSON.stringify(claim));
            value=this.db.transaction(()=>{
                const db=this.db;
                db.prepare('DELETE FROM vault_writes WHERE expires<=?').run(now);
                const saved=db.prepare('SELECT * FROM vault_writes WHERE opid=?').get(opid);
                if(saved) {
                    check(saved.requestid===reqid,'Vault nonce conflict',409);
                    return JSON.parse(saved.result);
                }
                check(db.prepare('SELECT COUNT(*) AS n FROM vault_writes WHERE ownerid=?').get(owner).n<512,
                    'Write rate limit',429);
                const result=run();
                db.prepare('INSERT INTO vault_writes VALUES (?,?,?,?,?)').run(opid,owner,claim.exp,reqid,canonical(result));
                return result;
            })();
        } else value=run();
        const resultRoot=root('vault.result',value,98304);
        return {value,receipt:S.sign(this.signer,responseSubject,{audience:this.audience,actor,operation,nonce,resultRoot})};
    }
    bucket(owner,grants,label) {
        check(grants.collections.includes(label),'Collection denied');
        return root('vault.bucket',[owner,label]);
    }
    documents(owner,g,op,input) {
        const bucket=this.bucket(owner,g,input.collection);
        if(op==='get') {
            check(exact(input,['collection','id'])&&id(input.id),'Invalid document id',400);
            const row=this.db.prepare('SELECT * FROM vault_docs WHERE ref=?').get(root('vault.doc',[bucket,input.id]));
            return row?decode(row):{id:input.id,revision:0,value:null};
        }
        check(exact(input,['collection','after','limit']) && (input.after===''||id(input.after)) &&
            Number.isSafeInteger(input.limit)&&input.limit>=1&&input.limit<=8,'Invalid cursor',400);
        const rows=this.db.prepare(`SELECT label,revision,doc FROM vault_docs
            WHERE bucket=? AND label>? AND doc<>'' ORDER BY label LIMIT ?`).all(bucket,input.after,input.limit);
        return rows.map(decode);
    }
    commit(owner,g,input) {
        check(exact(input,['writes'])&&Array.isArray(input.writes)&&input.writes.length>0&&input.writes.length<=8);
        const seen=new Set(),db=this.db;
        return input.writes.map(w=>{
            check(exact(w,['collection','id','expected','value']) && id(w.id) &&
                Number.isSafeInteger(w.expected)&&w.expected>=0 && (w.value===null||object(w.value)),'Invalid write',400);
            const bucket=this.bucket(owner,g,w.collection),ref=root('vault.doc',[bucket,w.id]);
            check(!seen.has(ref),'Repeated document',400);seen.add(ref);
            const before=db.prepare('SELECT revision FROM vault_docs WHERE ref=?').get(ref);
            check((before?.revision??0)===w.expected,'Document conflict',409);
            const revision=w.expected+1,doc=w.value===null?'':canonical(w.value,8192);
            if(before)db.prepare('UPDATE vault_docs SET revision=?,doc=? WHERE ref=?').run(revision,doc,ref);
            else {
                check(doc && db.prepare('SELECT COUNT(*) AS n FROM vault_docs WHERE bucket=?').get(bucket).n<128,
                    'Missing document or collection full',409);
                db.prepare('INSERT INTO vault_docs VALUES (?,?,?,?,?)').run(ref,bucket,w.id,revision,doc);
            }
            return {collection:w.collection,id:w.id,revision};
        });
    }
    blobs(owner,operation,input) {
        const db=this.db;
        if(operation==='put') {
            check(exact(input,['data']) && typeof input.data==='string','Invalid object',400);
            const buf=Buffer.from(input.data,'base64');
            check(buf.length<=32768 && buf.toString('base64')===input.data,'Invalid or large object',413);
            const digest=cid(buf),ref=root('vault.blob',[owner,digest]);
            if(!db.prepare('SELECT ref FROM vault_objects WHERE ref=?').get(ref)) {
                check(db.prepare('SELECT COUNT(*) AS n FROM vault_objects WHERE ownerid=?').get(owner).n<64,'Object limit',429);
                db.prepare('INSERT INTO vault_objects VALUES (?,?,?)').run(ref,owner,input.data);
            }
            return {cid:digest,bytes:buf.length};
        }
        check(exact(input,['cid'])&&isCid(input.cid)&&['fetch','delete'].includes(operation),'Unknown object operation');
        const ref=root('vault.blob',[owner,input.cid]);
        if(operation==='delete')
            return {deleted:db.prepare('DELETE FROM vault_objects WHERE ref=?').run(ref).changes===1};
        const blob=db.prepare('SELECT data FROM vault_objects WHERE ref=?').get(ref);
        check(blob,'Missing object',404);
        check(cid(Buffer.from(blob.data,'base64'))===input.cid,'Object integrity failure');
        return {data:blob.data};
    }
}
module.exports={checkPolicy,initialize,Vault};
