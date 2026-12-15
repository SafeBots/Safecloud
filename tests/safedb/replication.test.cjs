'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict');
const crypto=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const mysql=require('mysql2/promise');
const DB=require('../../classes/Safecloud/DB');
const {DatabaseManager,DBReplicator:R,DBGrant:G,DBServer}=DB;
const S=require('../../classes/Safecloud/DB/Signed');
const B=require('../../classes/Safecloud/DB/RemoteBlocks');
const CIDStore=require('../../classes/Safecloud/CIDStore');
const {setTimeout:delay}=require('node:timers/promises');
const box=()=>{const b=crypto.createECDH('prime256v1');b.generateKeys();return b;};
const signer=()=>crypto.generateKeyPairSync('ed25519').privateKey;
const key=()=>crypto.randomBytes(32);
const toRows=async view=>(await Array.fromAsync(view.rows())).map(row=>({...row}));
const rows=db=>db.prepare('SELECT * FROM patients ORDER BY id').all().map(row=>({...row}));
function fixture(t) {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-rep-'));
    const opts={dir:path.join(dir,'primary'),key:key()};
    const f={dir,opts,writer:signer(),user:signer(),box:box(),primaryBox:box()};
    f.stores=[1,2].map(n=>new CIDStore({backend:'filesystem',path:path.join(dir,'drop-'+n)}));
    f.start=create=>{
        f.m=new DatabaseManager({...opts,create});
        if (create) f.m.create('patients');
        const tenant=f.m._tenant('patients');
        f.tenant=tenant.id;
        f.key=Buffer.from(tenant.key,'hex');
        f.db=f.m.database('patients');
        if (create) f.db.exec("CREATE TABLE patients (id INT PRIMARY KEY, city TEXT, diagnosis TEXT, data BLOB); CREATE INDEX idx ON patients(city); CREATE TABLE empty_t (n INT PRIMARY KEY); INSERT INTO patients VALUES (1,'Lyon','confidential-1',NULL),(2,'London','secret-note',NULL),(3,NULL,'private',NULL); DELETE FROM patients WHERE id=2");
        f.p=R.fromManager(f.m,'patients',{stores:f.stores,writer:f.writer});
    };
    f.start(true);
    f.to=new DatabaseManager({dir:path.join(dir,'secondary'),key:key(),create:true});
    f.recipient=S.publicKey(f.user);
    f.share=async (pin,options={})=>{
        const share=await G.issue(f.p,{box:f.box,primaryBox:f.primaryBox,recipient:f.recipient,table:'patients',columns:['id','city'],...options});
        const args={...share,pin,box:f.box,recipient:f.recipient,stores:f.stores};
        return {share,args,view:await G.receive(args)};
    };
    f.restore=async (out,options={})=>R.recoverToManager(f.to,'restored',{...out,key:f.key,stores:f.stores,...options});
    t.after(()=>{f.m.close();f.to.close();fs.rmSync(dir,{recursive:true,force:true});});
    return f;
}
test('encrypted Prolly snapshots, index restoration, multichunk binary, cold retry and independent Client',async t=>{
    const f=fixture(t);
    f.db.prepare('UPDATE patients SET data=? WHERE id=1').run(crypto.randomBytes(600000));
    const old=await f.p.publish(), snap=rows(f.db);
    const first=old.replicas[0];
    assert.equal(first.uploaded,old.objects);
    assert.ok(first.uploaded>10);
    assert.equal(f.p.status().lastReplicated,old.commit);
    for (const file of fs.readdirSync(f.stores[0]._backend._basePath)) {
        const b=await f.stores[0].get(file);
        assert.ok(B.SIZES.includes(b.length));
        for (const str of ['confidential-1','diagnosis','patients',f.key.toString('hex'),'catalog.json','Lyon',f.tenant])
            assert.ok(!b.includes(str));
    }
    f.m.close();f.start(false);
    const same=await f.p.publish();
    assert.deepEqual(same.head,old.head);
    assert.equal(same.replicas[0].uploaded,0);
    f.db.exec("UPDATE patients SET city='Tokyo' WHERE id=1");
    const next=await f.p.publish();
    assert.ok(next.replicas[0].reused>=8);
    assert.notEqual(next.pin.head,old.pin.head);
    await assert.rejects(f.restore(old,{pin:next.pin}),/Stale/);
    const damaged=structuredClone(next.head); damaged.stm.epoch++;
    await assert.rejects(f.restore(next,{head:damaged}),/OCP/);
    await assert.rejects(f.restore(next,{key:key()}));
    const latest=rows(f.db);
    assert.notDeepEqual(latest,snap);
    f.m.close();
    fs.rmSync(f.opts.dir,{recursive:true});
    const restored=await f.restore(next);
    assert.equal(restored.commit,next.commit);
    const secondary=f.to.database('restored');
    assert.deepEqual(rows(secondary),latest);
    assert.equal(secondary.prepare('SELECT id FROM patients WHERE city=?').get('Tokyo').id,1);
    assert.equal(secondary.prepare('SELECT COUNT(*) AS n FROM empty_t').get().n,0);
    secondary.exec("INSERT INTO patients (id, city) VALUES (4,'Oslo')");
    assert.ok(secondary.stats().checkpoint>next.commit);
    await assert.rejects(f.restore(next),/Duplicate/);
});
test('partial availability, restart idempotency, async RPO and no partial activation',async t=>{
    const f=fixture(t);
    const second=f.stores[1],original=second.put;
    let count=0;
    second.put=async function(b) { if (++count===4) throw Error('link down'); return original.call(this,b); };
    const {local,ready}=f.p.publish({mode:'async'});
    assert.ok(local>0);
    assert.equal(f.p.status().lastReplicated,null);
    assert.throws(()=>f.p.publish(),/busy/);
    await assert.rejects(ready,/Insufficient/);
    assert.equal(f.p.status().pending,true);
    const pending=f.p.state.pending.head;
    second.put=original;
    f.m.close(); f.start(false);
    const receipt=await f.p.publish();
    assert.deepEqual(receipt.head,pending);
    assert.equal(receipt.replicas[0].uploaded,0);
    assert.ok(receipt.replicas[1].uploaded>0);
    const b=await second.get(receipt.head.stm.root[0]);
    b[92]^=1;
    fs.writeFileSync(second._backend._filePath(receipt.head.stm.root[0]),b);
    await assert.rejects(f.restore(receipt,{stores:[second]}),/unavailable/);
    assert.deepEqual(f.to.describe(),[]);
    await assert.rejects(f.restore(receipt,{maxBytes:100}),/size limit/);
    const result=await f.restore(receipt,{stores:[second,f.stores[0]]});
    assert.equal(result.commit,local);
    const repaired=await f.p.publish();
    assert.equal(repaired.replicas[1].uploaded,1);
    assert.equal(repaired.replicas[0].uploaded,0);
    const asyncCommit=f.p.publish({mode:'async'});
    f.db.exec("INSERT INTO patients (id,city) VALUES(7,'Sydney')");
    f.db.compact();
    const after=await asyncCommit.ready;
    assert.equal(after.commit,asyncCommit.local);
    assert.ok(f.p.status().lastReplicated<f.p.status().local);
    const last=await f.p.publish();
    assert.equal(last.commit,f.p.status().local);
});
test('no cross-tenant, cross-epoch or cross-slot reuse; reject missing immutable generation',async t=>{
    const f=fixture(t);
    const receipt=await f.p.publish();
    const addresses=new Set(Object.values(f.p.state.refs).flat());
    f.p.rotate();
    const changed=await f.p.publish();
    assert.equal(changed.replicas[0].reused,0);
    for(const cid of Object.values(f.p.state.refs).flat()) assert.ok(!addresses.has(cid));
    await assert.rejects(f.restore(receipt,{pin:changed.pin}));
    const spec={key:key(),tenant:f.tenant,epoch:1,identity:['page','abc',1,0]},data=crypto.randomBytes(128);
    const chunk=B.seal(spec,data)[0];
    assert.notDeepEqual(chunk,B.seal(spec,data)[0]);
    for(const change of [{tenant:S.randomId()},{epoch:2},{key:key()},{identity:['page','abc',2,0]}])
        await assert.rejects(B.open({...spec,...change},[B.hash(chunk)],async()=>chunk));
    const dbDir=f.db._engine._store('patients')._dir;
    f.m.close();
    fs.rmSync(dbDir,{recursive:true});
    assert.throws(()=>{f.start(false);rows(f.db);},/manifest/);
});
test('projected slots only, row holes, no hidden primary key, encrypted read-only registration and MySQL access',async t=>{
    const f=fixture(t);
    const {pin}=await f.p.publish();
    const {args,view}=await f.share(pin,{columns:['city']});
    assert.ok(!args.envelope.includes(f.tenant));
    assert.deepEqual(view.describe().primary,[]);
    assert.deepEqual(await toRows(view),[{city:'Lyon'},{city:null}]);
    assert.throws(()=>view.update(f.user,{city:null},{city:'new'}),/Read-only/);
    await assert.rejects(G.receive({...args,box:box()}));
    await assert.rejects(G.receive({...args,recipient:S.publicKey(signer())}));
    await assert.rejects(G.receive({...args,pin:{...pin,epoch:2}}));
    await assert.rejects(G.issue(f.p,{table:'patients',recipient:f.recipient,columns:['city'],box:f.box,
        operation:'update',primaryBox:f.primaryBox}),/primary key/);
    await view.register(f.to,'subset');
    assert.throws(()=>f.to.issue({user:'app',scopes:{subset:'write'}}));
    const info=f.to.issue({user:'app',scopes:{subset:'read'}});
    const server=new DBServer(f.to);
    await new Promise((resolve,reject)=>server.listen(err=>err?reject(err):resolve()));
    try {
        const c=await mysql.createConnection({host:'127.0.0.1',port:server.address().port,user:'app',
            password:info.password,database:'subset'});
        try {
            const [data,cols]=await c.execute('SELECT * FROM patients');
            assert.deepEqual(cols.map(x=>x.name),['city']);
            assert.equal(data.length,2);
            await assert.rejects(c.execute("UPDATE patients SET city='denied'"));
        } finally { await c.end(); }
    } finally { await new Promise(resolve=>server.close(resolve)); }
    view.close();
    assert.throws(()=>view.describe(),/Expired/);
});
test('delegated signed updates, stale versions, durable nonce rollback and epoch revocation',async t=>{
    const f=fixture(t);
    const {pin}=await f.p.publish();
    const {share,view}=await f.share(pin,{operation:'update'});
    const [first]=await toRows(view);
    assert.throws(()=>view.update(f.user,first,{diagnosis:'denied'}),/Unauthorized/);
    assert.throws(()=>view.update(signer(),first,{city:'new'}),/recipient/);
    const encrypted=view.update(f.user,first,{city:'Melbourne'});
    const stale=view.update(f.user,first,{city:'Berlin'});
    assert.throws(()=>G.apply(f.p,box(),encrypted));
    assert.equal(G.apply(f.p,f.primaryBox,encrypted).changes,1);
    f.m.close();f.start(false);
    assert.throws(()=>G.apply(f.p,f.primaryBox,encrypted),/Replayed/);
    assert.throws(()=>G.apply(f.p,f.primaryBox,stale),/conflict/);
    assert.equal(rows(f.db)[0].city,'Melbourne');
    assert.equal(rows(f.db)[0].diagnosis,'confidential-1');
    G.revoke(f.p,share.id);
    assert.throws(()=>G.apply(f.p,f.primaryBox,stale),/revoked/);
    const rotated=await f.p.publish();
    assert.equal(rotated.replicas[0].reused,0);
    const fresh=await f.share(rotated.pin,{operation:'read'});
    assert.equal((await toRows(fresh.view))[0].city,'Melbourne');
    // Rotation cannot retract data a recipient was already entitled to read.
    assert.deepEqual((await toRows(view))[0],first);
    fresh.view.close();view.close();
});
test('expiry fences subsequent versions and forces a new encryption epoch',async t=>{
    const f=fixture(t);
    const {pin}=await f.p.publish();
    const {view,args}=await f.share(pin,{ttl:2});
    await delay(2100);
    await assert.rejects(toRows(view),/Expired/);
    await assert.rejects(G.receive(args),/expired/i);
    const newer=await f.p.publish();
    assert.ok(newer.pin.keyEpoch>pin.keyEpoch);
    assert.equal(newer.replicas[0].reused,0);
});
