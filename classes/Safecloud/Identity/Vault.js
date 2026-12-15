'use strict';
// Only opaque AES-GCM wrappings of a per-user, per-stream random data key
// are durable. The Jet never asks for PRF results or either private key.
const crypto=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {exact,hex}=require('../DB/Signed');
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const bad=(status=400)=>{throw Object.assign(Error('Invalid account vault request'),{status});};
const match=(text,n)=>typeof text==='string' && text.length<=128 &&
    Buffer.from(text,'base64url').length===n && Buffer.from(text,'base64url').toString('base64url')===text;
const wrap=b=>exact(b,['iv','sealed'])&&match(b.iv,12)&&match(b.sealed,48);
const point=s=>match(s,65)&&Buffer.from(s,'base64url')[0]===4;

function create(appDir,active) {
    if (!appDir) throw Error('Account vault requires a persistent Jet data directory');
    const base=path.join(appDir,'local','account-vault');
    fs.mkdirSync(base,{mode:0o700,recursive:true});
    const file=path.join(base,'envelopes.sqlite');
    if (!fs.existsSync(file)) fs.closeSync(fs.openSync(file,'wx',0o600));
    for (const [target,type] of [[base,'isDirectory'],[file,'isFile']]) {
        const st=fs.lstatSync(target);
        if(!st[type]() || (process.platform!=='win32' && st.mode&0o077)) throw Error('Expected private account vault storage');
    }
    const db=new DatabaseSync(file);
    db.exec(`PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS vaults(scope TEXT PRIMARY KEY, keyId TEXT UNIQUE NOT NULL);
        CREATE TABLE IF NOT EXISTS envelopes(scope TEXT NOT NULL REFERENCES vaults(scope),
            binding TEXT NOT NULL, iv TEXT NOT NULL, sealed TEXT NOT NULL, PRIMARY KEY(scope,binding));`);
    const pending=new Map();
    const info=db.prepare('SELECT keyId FROM vaults WHERE scope=?');
    const get=db.prepare('SELECT iv,sealed FROM envelopes WHERE scope=? AND binding=?');
    const put=db.prepare('INSERT INTO envelopes(scope,binding,iv,sealed) VALUES(?,?,?,?)');
    function handle(s,body) {
        if (!active(s) || s.scope.publisherId!==s.userId || !s.scope.operations.includes('stream.read')) bad(403);
        if (!body || typeof body!=='object')bad();
        const scope=hash(['safecloud:vault:v1',s.userId,s.scope.publisherId,s.scope.streamName]);
        const binding=hash([s.origin,s.credentialId]);
        const keyId=info.get(scope)?.keyId || null;
        const envelope=get.get(scope,binding)||null;
        const now=Date.now();
        for(const [k,v] of pending) {
            if (v.exp<=now || !active(v.target) || v.sender && !active(v.sender)) pending.delete(k);
        }
        switch(body.op) {
            case 'read':
                if(!exact(body,['op'])) bad();
                return {scope,binding,keyId,envelope};
            case 'create':
                if(!exact(body,['op','keyId','envelope']) || !hex(body.keyId) || !wrap(body.envelope))bad();
                if(keyId) bad(409);
                db.exec('BEGIN IMMEDIATE');
                try {
                    db.prepare('INSERT INTO vaults(scope,keyId) VALUES(?,?)').run(scope,body.keyId);
                    put.run(scope,binding,body.envelope.iv,body.envelope.sealed);
                    db.exec('COMMIT');
                } catch(e) {db.exec('ROLLBACK');throw e;}
                return {linked:true};
            case 'request': {
                if(!exact(body,['op','pub']) || !point(body.pub) || !keyId || envelope)bad();
                for (const [k,v] of pending) if (v.scope===scope && v.binding===binding) pending.delete(k);
                if (pending.size>=128) bad(429);
                const exp=Math.min(now+300000,s.exp*1000);
                const link=['safecloud:pair:v1',scope,keyId,binding,s.origin,body.pub,exp];
                const code=hash(link).slice(0,24);
                pending.set(code,{target:s,exp,link,scope,binding});
                return {code,link};
            }
        }
        const p=pending.get(body.code);
        if (!p || p.scope!==scope || p.link[2]!==keyId) bad(403);
        if (body.op==='describe' || body.op==='approve') {
            if (!envelope || p.sender || binding===p.binding) bad(403);
            if (body.op==='describe' && exact(body,['op','code'])) return {link:p.link};
            if (body.op!=='approve'||!exact(body,['op','code','pub','envelope'])||!point(body.pub)||!wrap(body.envelope))bad();
            p.sender=s;
            p.reply={pub:body.pub,envelope:body.envelope,origin:s.origin};
            return {sent:true};
        }
        if (s!==p.target || binding!==p.binding || envelope || !p.sender)bad(403);
        if (body.op==='receive' && exact(body,['op','code']))return p.reply;
        if (body.op==='finish' && exact(body,['op','code','envelope']) && wrap(body.envelope)) {
            put.run(scope,binding,body.envelope.iv,body.envelope.sealed);
            pending.delete(body.code);
            return {linked:true};
        }
        bad();
    }
    return {handle,close(){pending.clear();db.close();}};
}
module.exports={create};
