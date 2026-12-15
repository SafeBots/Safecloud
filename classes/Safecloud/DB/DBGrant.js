'use strict';

// Recipient Clients receive only the selected slot keys and a random key
// for the projected manifest. The P-256 wrapping primitive provides no
// attestation by itself. Its contents are bound to an Ed25519 OCP claim.
const crypto = require('node:crypto');
const fs = require('node:fs');
const Wrap = require('../Keys/SafeBoxDelegate');
const S = require('./Signed');
const B = require('./RemoteBlocks');
const C = require('./PageCodec');
const {nameOK} = require('./DatabaseManager');
const {pageIdentity} = require('./Snapshot');
const {identifier} = require('./DBReplicator');
const {json,check,hash} = B;

const rights = ['id','tenant','epoch','keyEpoch','writer','recipient','box','primaryBox',
    'table','slots','operation','head','commit','revision','manifest','binding'];
const intentFields = ['grant','audience','tenant','epoch','keyEpoch','nonce','version','row','patch'];
const maxLife = 31*86400;
const layer = 'safecloud.db.grant.v1';
const writeLayer = 'safecloud.db.update.v1';
const slotId = n => Number.isSafeInteger(n) && n>=1;
const safeName = s => typeof s === 'string' && /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(s) && !/^__sc_internal_/i.test(s);
function quote(name) {
    check(safeName(name),'Unsupported shared identifier');
    return '\x60' + name + '\x60';
}
function boxKey(box) {
    const key = Buffer.isBuffer(box) ? box : box.getPublicKey();
    check(key.length===65 && key[0]===4,'Invalid P-256 recipient');
    return key.toString('hex');
}
function wrap(value, keyHex, scope, seconds) {
    const data = json(value);
    check(data.length<=256*1024,'Envelope size limit');
    return Wrap.delegate(data,Buffer.from(keyHex,'hex'),{scope,expiryHours:seconds/3600}).delegation.toString('base64url');
}
function unwrap(encoded, box,scope) {
    check(typeof encoded==='string' && encoded.length<768*1024 && /^[\w-]+$/.test(encoded),'Invalid envelope');
    const opened = Wrap.verify(Buffer.from(encoded,'base64url'),box);
    try {
        check(opened.scope===scope,'Wrong encrypted resource');
        return JSON.parse(opened.key);
    } finally { opened.key.fill(0); }
}
function authority(claim,writer) {
    const g = S.verify(claim,{sub:layer,issuer:writer,fields:rights,maxAge:maxLife});
    check(S.hex(g.id) && g.writer===writer && S.hex(g.recipient) && S.hex(g.tenant) &&
        S.hex(g.head) && S.hex(g.binding) && /^[0-9a-f]{32}$/.test(g.table) &&
        ['read','update'].includes(g.operation) && B.refOK(g.manifest) &&
        Array.isArray(g.slots) && g.slots.length>0 && g.slots.every(slotId) &&
        new Set(g.slots).size===g.slots.length,'Invalid shared scope');
    return g;
}
function version(row,columns) {
    return hash(C.encode(columns.map(c=>row[c.name])));
}
function dbType(t) {
    const type = String(t).split('(')[0].toUpperCase();
    if (['INT','INTEGER','BIGINT','SMALLINT','TINYINT'].includes(type)) return 'INTEGER';
    if (['REAL','FLOAT','DOUBLE','DECIMAL','NUMERIC'].includes(type)) return 'REAL';
    if (['TEXT','CHAR','VARCHAR','CLOB','STRING'].includes(type)) return 'TEXT';
    if (type==='BLOB') return 'BLOB';
    throw Error('Unsupported shared type');
}

async function issue(publisher, {table,columns='*',recipient,box,primaryBox,operation='read',ttl=3600}) {
    publisher.assertCurrent();
    check(!publisher.busy && !publisher.state.pending && S.hex(recipient) && safeName(table) &&
        Number.isSafeInteger(ttl) && ttl>=1 && ttl<=maxLife && ['read','update'].includes(operation),
        'Invalid database grant request');
    const {state,tenant,epoch,writer}=publisher;
    check(state.head && state.head.stm.epoch===epoch && state.head.stm.keyEpoch===state.keyEpoch &&
        state.head.stm.commit===publisher.db.stats().checkpoint &&
        state.head.stm.revision===publisher.db._catalog._revision,'Publish a current checkpoint before sharing');
    const id = Object.keys(state.views).find(k=>state.views[k].name===table);
    const view = state.views[id];
    check(view,'Unknown table');
    if (columns==='*') columns=view.columns.map(c=>c.name);
    check(Array.isArray(columns) && columns.length && columns.length<=512 &&
        columns.every(safeName) && new Set(columns).size===columns.length,'Invalid shared columns');
    const selected=columns.map(name=>view.columns.find(c=>c.name===name));
    check(selected.every(Boolean),'Unknown column');
    const primary = view.primary.every(s=>columns.includes(s)) ? view.primary : [];
    check(operation==='read' || (primary.length && primaryBox),'Writing requires the primary key and the primary encryption key');
    const slots=selected.map(c=>c.slot);
    const root=B.domain(publisher.key,tenant,state.keyEpoch);
    const idGrant=S.randomId(), key=crypto.randomBytes(32);
    const secrets={view:key.toString('hex'),keys:slots.map(slot=>
        B.pageKey(root,pageIdentity(id,slot,0)).toString('hex'))};
    root.fill(0);
    const data = json({name:table,primary,columns:selected,length:view.length,positions:view.positions});
    const context={tenant,epoch:state.keyEpoch,key,identity:['projection',idGrant]};
    const chunks=B.seal(context,data);
    key.fill(0);
    const objects=new Map(chunks.map(c=>[hash(c),c]));
    const nbf=S.seconds(), exp=nbf+ttl;
    const statement={id:idGrant,tenant,epoch,keyEpoch:state.keyEpoch,writer,recipient,box:boxKey(box),
        primaryBox:operation==='update'?boxKey(primaryBox):null,table:id,slots,operation,head:identifier(state.head),
        commit:state.head.stm.commit,revision:state.head.stm.revision,manifest:[...objects.keys()],binding:hash(json(secrets))};
    publisher.busy=true;
    try {
        await B.copy(publisher.stores,publisher.required,[...objects.keys()],cid=>objects.get(cid));
        publisher.assertCurrent();
        check(exp>S.seconds() && Object.keys(state.grants||{}).length<4096,'Expired grant or grant capacity exceeded');
        const claim=S.sign(publisher.signer,layer,statement,{nbf,exp});
        const envelope=wrap({claim,secrets},statement.box,layer,ttl);
        publisher._save({...state,grants:{...state.grants,[idGrant]:{exp,digest:hash(json(claim))}}});
        return {id:idGrant,expires:exp,envelope};
    } finally { publisher.busy=false; }
}
const material = new WeakMap();
class SharedView {
    constructor(data) { material.set(this,data); Object.freeze(this); }
    _check() {
        const v=material.get(this);
        check(v && v.claim.exp>S.seconds(),'Expired shared view');
        if (v.current) {
            const p=v.current();
            check(p.tenant===v.g.tenant && p.writer===v.g.writer && p.epoch===v.g.epoch &&
                p.keyEpoch===v.g.keyEpoch,'Revoked shared epoch');
        }
    }
    describe() {
        this._check();
        const {doc,claim,g}=material.get(this);
        return {name:doc.name,columns:doc.columns.map(({name,type})=>({name,type})),
            primary:doc.primary.slice(),operation:g.operation,expires:claim.exp,commit:g.commit};
    }
    async *rows({from=0,limit=Infinity}={}) {
        this._check();
        const {doc,g,keys,get,mask}=material.get(this);
        check(Number.isSafeInteger(from) && from>=0 && (limit===Infinity || Number.isSafeInteger(limit)&&limit>=0));
        const end=Math.ceil(doc.length/C.PAGE_SIZE);
        for (let n=Math.floor(from/C.PAGE_SIZE); n<end && limit>0; n++) {
            this._check();
            const cells=[];
            for (let i=0;i<doc.columns.length;i++) {
                const col=doc.columns[i];
                const bytes=await B.open({tenant:g.tenant,epoch:g.keyEpoch,key:keys[i],
                    identity:pageIdentity(g.table,col.slot,n)},col.pages[n],get);
                cells.push(C.unpack(bytes));
            }
            for (let p=Math.max(from,n*C.PAGE_SIZE);p<Math.min(doc.length,(n+1)*C.PAGE_SIZE)&&limit>0;p++) {
                if (!(mask[p>>3] & (1<<(p&7)))) continue;
                this._check();
                const row=Object.create(null);
                for (let i=0;i<doc.columns.length;i++) row[doc.columns[i].name]=cells[i][p%C.PAGE_SIZE]??null;
                limit--;
                yield row;
            }
        }
    }
    update(signer,row,patch) {
        this._check();
        const {g,doc,claim}=material.get(this);
        check(g.operation==='update' && S.publicKey(signer)===g.recipient,'Read-only or wrong recipient');
        const assignments=Object.entries(patch).map(([name,value])=>{
            const c=doc.columns.find(x=>x.name===name);
            check(c && !doc.primary.includes(name) && C.scalar(value),'Unauthorized write column');
            return [c.slot,value];
        });
        check(assignments.length>0 && doc.columns.every(c=>Object.hasOwn(row,c.name)),'Expected a full shared row');
        const nbf=S.seconds(), exp=Math.min(nbf+60,claim.exp);
        const intent=S.sign(signer,writeLayer,{grant:hash(json(claim)),audience:g.writer,tenant:g.tenant,
            epoch:g.epoch,keyEpoch:g.keyEpoch,nonce:S.randomId(),version:version(row,doc.columns),
            row:C.encode(doc.primary.map(k=>row[k])).toString('base64'),patch:C.encode(assignments).toString('base64')},{nbf,exp});
        return wrap({claim,intent},g.primaryBox,writeLayer,exp-nbf);
    }
    async register(manager,alias) {
        // Register an encrypted, read-only materialization. PHP uses a scoped
        // token against this alias and never receives a key or a grant link.
        this._check();
        check(nameOK(alias) && !manager.state.tenants.some(t=>t.name===alias) &&
            manager.state.tenants.length<manager.maxTenants,'Shared alias unavailable');
        const {doc,g,claim}=material.get(this);
        const t={name:alias,id:S.randomId(),key:S.randomId(),limits:manager.limits,view:{grant:g.id,expires:claim.exp}};
        const db=manager._open(t);
        let saved=false;
        try {
            const cols=doc.columns.map(c=>quote(c.name)+' '+dbType(c.type));
            if (doc.primary.length) cols.push('PRIMARY KEY ('+doc.primary.map(quote).join(',')+')');
            db.exec('CREATE TABLE '+quote(doc.name)+' ('+cols.join(',')+')');
            const ins=db.prepare('INSERT INTO '+quote(doc.name)+' VALUES ('+doc.columns.map(()=>'?').join(',')+')');
            const batch=[];
            const flush=db.transaction(()=>{ for (const row of batch) ins.run(...doc.columns.map(c=>row[c.name])); batch.length=0; });
            for await (const row of this.rows()) { batch.push(row); if (batch.length>=256) flush(); }
            if (batch.length) flush();
            db.flush();
            this._check();
            check(!manager.state.tenants.some(x=>x.name===alias) && manager.state.tenants.length<manager.maxTenants);
            manager._save({...manager.state,tenants:[...manager.state.tenants,t]});
            saved=true;
            manager.databases.set(t.id,db);
            return t.id;
        } finally {
            if (!saved) {
                db.close();
                if (!manager.poisoned) fs.rmSync(manager._directory(t),{recursive:true,force:true});
            }
        }
    }
    close() {
        const m=material.get(this);
        if (m) for (const k of m.keys) k.fill(0);
        material.delete(this);
    }
}
async function receive({envelope,box,recipient,pin,stores,current}) {
    const {claim,secrets}=unwrap(envelope,box,layer);
    const g=authority(claim,pin.writer);
    check(S.hex(recipient) && g.recipient===recipient && boxKey(box)===g.box && pin.tenant===g.tenant &&
        pin.epoch===g.epoch && pin.keyEpoch===g.keyEpoch && pin.head===g.head &&
        hash(json(secrets))===g.binding && S.hex(secrets.view) && Array.isArray(secrets.keys) &&
        secrets.keys.length===g.slots.length && secrets.keys.every(S.hex),'Mismatched grant');
    const get=cid=>B.fetchChunk(stores,cid);
    const key=Buffer.from(secrets.view,'hex');
    const doc=JSON.parse(await B.open({tenant:g.tenant,epoch:g.keyEpoch,key,identity:['projection',g.id]},g.manifest,get));
    key.fill(0);
    const mask=Buffer.from(doc.positions,'base64');
    check(safeName(doc.name) && Number.isSafeInteger(doc.length) && doc.length>=0 &&
        doc.length<=2**28 && mask.length===Math.ceil(doc.length/8) && Array.isArray(doc.columns) &&
        doc.columns.length===g.slots.length && doc.columns.every((c,i)=>safeName(c.name) && c.slot===g.slots[i] &&
            Array.isArray(c.pages) && c.pages.length===Math.ceil(doc.length/C.PAGE_SIZE) && c.pages.every(B.refOK)) &&
        Array.isArray(doc.primary) && doc.primary.every(name=>doc.columns.some(c=>c.name===name)),'Invalid view projection');
    const out=new SharedView({doc,g,claim,get,mask,keys:secrets.keys.map(s=>Buffer.from(s,'hex')),current});
    out._check();
    return out;
}

function apply(publisher,box,encoded) {
    publisher.assertCurrent();
    check(!publisher.busy && !publisher.state.pending,'Publication in progress');
    const {claim,intent}=unwrap(encoded,box,writeLayer);
    const {db,state,writer,tenant,epoch}=publisher;
    const g=authority(claim,writer);
    const stmt=S.verify(intent,{sub:writeLayer,issuer:g.recipient,fields:intentFields,maxAge:60});
    const accepted=state.grants?.[g.id];
    check(g.operation==='update' && boxKey(box)===g.primaryBox && g.tenant===tenant && g.epoch===epoch &&
        g.keyEpoch===state.keyEpoch && stmt.grant===hash(json(claim)) && accepted?.digest===stmt.grant &&
        stmt.audience===writer && stmt.tenant===tenant && stmt.epoch===epoch && stmt.keyEpoch===g.keyEpoch &&
        S.hex(stmt.nonce) && S.hex(stmt.version),'Expired or revoked write authority');
    const table=Object.values(db._catalog._tables).find(t=>t.id===g.table);
    check(table && !table.autoRowid,'Missing shared table or primary key');
    const cols=g.slots.map(slot=>table.columns.find(c=>c.slotId===slot && c.active!==false));
    check(cols.every(Boolean) && table.primaryKey.every(name=>cols.some(c=>c.name===name)),'Shared schema changed');
    const row=C.decode(Buffer.from(stmt.row,'base64')), patch=C.decode(Buffer.from(stmt.patch,'base64'));
    check(Array.isArray(row) && row.length===table.primaryKey.length && row.every(x=>C.scalar(x)&&x!==null) &&
        Array.isArray(patch) && patch.length && patch.length<=cols.length && new Set(patch.map(x=>x[0])).size===patch.length);
    const updates=patch.map(([slot,value])=>{
        const col=cols.find(c=>c.slotId===slot);
        check(col && !table.primaryKey.includes(col.name) && C.scalar(value),'Unauthorized write column');
        return quote(col.name)+'=?';
    });
    const name=quote(table.name), predicate=table.primaryKey.map(k=>quote(k)+'=?').join(' AND ');
    db.exec('CREATE TABLE IF NOT EXISTS __sc_internal_intents (nonce TEXT PRIMARY KEY, digest TEXT NOT NULL)');
    return db.transaction(()=>{
        publisher.assertCurrent();
        check(!db.prepare('SELECT nonce FROM __sc_internal_intents WHERE nonce=?').get(stmt.nonce),'Replayed write intent');
        // Conservative snapshot fencing also detects an ABA delete/reinsert
        // or an intervening change to a column outside this projection.
        check(db.stats().checkpoint===g.commit,'Shared row conflict (checkpoint)');
        const value=db.prepare('SELECT * FROM '+name+' WHERE '+predicate).get(...row);
        check(value && version(value,cols)===stmt.version,'Shared row conflict (version)');
        const result=db.prepare('UPDATE '+name+' SET '+updates.join(',')+' WHERE '+predicate).run(...patch.map(x=>x[1]),...row);
        check(result.changes===1,'Shared row conflict');
        db.prepare('INSERT INTO __sc_internal_intents VALUES (?,?)').run(stmt.nonce,hash(json(intent)));
        return {nonce:stmt.nonce,changes:result.changes};
    })();
}
function revoke(publisher,id) {
    check(S.hex(id) && publisher.state.grants?.[id],'Unknown grant');
    return publisher.rotate(); // epoch-wide revocation, reissue to remaining recipients
}
module.exports={issue,receive,apply,revoke};
