'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const crypto=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {once}=require('node:events');
const certificate=require('../support/tls.cjs');
const {port}=require('../support/cluster.cjs');
const DB=require('../../classes/Safecloud/DB');
const S=require('../../classes/Safecloud/DB/Signed');
const {Trust}=require('../../classes/Safecloud/Activities');
const {cid}=require('../../classes/Safecloud/Activities/Values');
const {createProvider}=require('../../examples/providers/provider.cjs');
const {key,spec,counter}=require('./fixture.cjs');
const server=certificate(),authorized=certificate(),outsider=certificate();
const identity=pair=>({cert:pair.cert,key:pair.key});

async function start(t,receive,hardware=false) {
    const signer=key(),issuer=S.publicKey(signer),n=await port();
    const policy=spec(counter(),key(),'secure',{role:'client',visibility:'private',
        trust:hardware?'attested':'operator',environment:hardware?'safebox':'server'});
    const head={version:1,root:cid('authorized checkpoint')},pin={...head};
    const endpoint='https://127.0.0.1:'+n;
    const service=createProvider({policy,signer,endpoint,...server,
        clientCA:[authorized.cert,outsider.cert],ownerKey:Trust.spki(authorized.cert),current:()=>head,receive});
    service.listen(n,'127.0.0.1');await once(service,'listening');
    t.after(()=>new Promise(resolve=>service.close(resolve)));
    return {head,pin,options:{policy,issuer,endpoint,current:()=>pin,tlsKey:Trust.spki(server.cert),
        certificate:server.cert,identity:identity(authorized)}};
}
test('Mutual TLS Client can release one scoped key to reopen a protected database',async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'safecloud-provider-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const tenant=S.randomId(),secret=crypto.randomBytes(32);
    const db=new DB(dir,{tenant,key:secret});
    try {db.exec("CREATE TABLE test (id INT PRIMARY KEY, label TEXT); INSERT INTO test VALUES (1,'sc-private-791')");}
    finally {db.close();}
    const reads=[];
    let borrowed;
    const {options}=await start(t,(granted,context)=>{
        borrowed=granted;
        assert.equal(context.policy.activity,'secure');
        assert.equal(context.head.version,1);
        assert.ok(context.expiry>Date.now() && context.expiry<=Date.now()+30000);
        const restored=new DB(dir,{tenant,key:granted});
        try {reads.push(restored.prepare('SELECT label FROM test WHERE id=1').get().label);}
        finally {restored.close();}
    });
    const {policy,issuer}=options;
    await assert.rejects(Trust.connect({...options,identity:undefined}));
    // This certificate chains to an accepted CA but is not the approved owner.
    await assert.rejects(Trust.connect({...options,identity:identity(outsider)}),/unavailable/);
    const session=await Trust.connect(options);
    try {
        assert.equal(session.profile,'operator');
        assert.throws(()=>Trust.requireAttested(session,policy,issuer));
        const receipt=await Trust.deliver(session,policy,issuer,secret);
        assert.match(receipt.scope,/^sha256:[a-f0-9]{64}$/);
        assert.equal(Date.parse(receipt.expiry)<=session.expires,true);
        assert.deepEqual(borrowed,Buffer.alloc(32));
        await assert.rejects(Trust.deliver(session,policy,issuer,secret),/release denied/);
        assert.deepEqual(reads,['sc-private-791']);
    } finally {Trust.close(session);secret.fill(0);}
});
test('A change to either independently tracked checkpoint blocks key consumption',async t=>{
    let calls=0;
    const {options,pin,head}=await start(t,()=>{calls++;});
    const {policy,issuer}=options;
    const secret=crypto.randomBytes(32);
    const client=await Trust.connect(options),remote=await Trust.connect(options);
    try {
        pin.version++;
        await assert.rejects(Trust.deliver(client,policy,issuer,secret),/Fresh/);
        pin.version--;
        head.version++;
        await assert.rejects(Trust.deliver(remote,policy,issuer,secret),/unavailable/);
        await assert.rejects(Trust.deliver(remote,policy,issuer,secret),/release denied/);
        assert.equal(calls,0);
    } finally {Trust.close(client);Trust.close(remote);secret.fill(0);}
});
test('A failed operation consumes the grant, clears the borrowed key and returns no confirmation',async t=>{
    let calls=0,borrowed;
    const {options}=await start(t,key=>{calls++;borrowed=key;throw Error('consumer aborted');});
    const {policy,issuer}=options,secret=crypto.randomBytes(32);
    const handle=await Trust.connect(options);
    try {
        await assert.rejects(Trust.deliver(handle,policy,issuer,secret),/unavailable/);
        await assert.rejects(Trust.deliver(handle,policy,issuer,secret),/release denied/);
        assert.equal(calls,1);
        assert.deepEqual(borrowed,Buffer.alloc(32));
    } finally {Trust.close(handle);secret.fill(0);}
});
test('A missing Nitro device cannot be replaced by an operator response',{skip:fs.existsSync('/dev/nsm')},async t=>{
    let calls=0;
    const {options}=await start(t,()=>{calls++;},true);
    await assert.rejects(Trust.connect(options),/unavailable/);
    assert.equal(calls,0);
});
