'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),crypto=require('node:crypto'),fs=require('node:fs'),os=require('node:os');
const {Worker}=require('node:worker_threads'),{once}=require('node:events');
const L=require('../../classes/Safecloud/AuthorLicenses');
const S=require('../../classes/Safecloud/DB/Signed');
const cid=require('../../classes/Safecloud/RawCID');
const start=Date.UTC(2026,11,2,12)/1000, end=start+86400*3;
const rootCid=cid(S.digest('private media'));
const origin='https://screen.example.org';
const policy={title:'Short film',rootCid,origin,start,end,minutesPerDay:1,safebuxPerDay:'0.300001'};
function request(cert,seconds=15,safebux='0.1'){
    return {licenseId:cert.stm.id,requestId:S.randomId(),origin,rootCid,segment:'scene-1',seconds,safebux};
}
function terms(b) {const {origin,rootCid,segment,seconds,safebux}=b;return {origin,rootCid,segment,seconds,safebux};}
function create(t) {
    let time=start;
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'safecloud-licenses-'));
    const open=()=>L.open(dir,{now:()=>time});
    let db=open();
    t.after(()=>{db?.close();fs.rmSync(dir,{recursive:true,force:true});});
    return {get db(){return db;},dir,set(t){time=t;},restart(){db.close();db=open();}};
}
test('integer Safebux, canonical CIDs, exact HTTPS origins, UTC policy validation and overlapping windows',t=>{
    const {db}=create(t);
    for(const [input,units] of [['0',0n],['0.1',100000n],['0.000001',1n],['12.305',12305000n],
        ['999999999999999999.999999',999999999999999999999999n]]) {
        assert.equal(L.micros(input),units);
        assert.equal(L.amount(units),input);
    }
    for(const x of [0,0.3,Infinity,'-1','0.0000001','+1','.5','1e-6','000','2.0 ']) assert.throws(()=>L.micros(x));
    for(let i=0;i<256;i++)assert(L.validRoot(cid(S.digest(String(i)))));
    for(const patch of [{rootCid:'x'},{origin:'http://x.test'},{origin:'https://*.test'},{origin:origin+'/'},
        {minutesPerDay:-1},{minutesPerDay:0},{minutesPerDay:2.5},{title:''},{start:end},{end:start-10},
        {unexpected:true},{safebuxPerDay:'-0.1'}])assert.throws(()=>db.issue({...policy,...patch}));
    db.issue(policy);
    assert.throws(()=>db.issue({...policy,title:'New name'}),/overlaps/);
    assert.equal(db.issue({...policy,start:end,end:end+3600}).status,'scheduled');
    db.issue({...policy,origin:'https://elsewhere.test'});
    db.issue({...policy,rootCid:'c'.repeat(64)});
    assert.equal(db.list().licenses.length,4);
});
test('signed time window, correct issuer, scope, price, one redemption and persistent revocation',t=>{
    const state=create(t), cert=state.db.issue({...policy,start:start+2}).certificate;
    const input=request(cert);
    assert.equal(state.db.list().licenses[0].status,'scheduled');
    assert.throws(()=>state.db.authorize(input),/scheduled/);
    state.set(start+2);
    assert.equal(L.verifyCertificate(cert,state.db.issuer,start+2).rootCid,rootCid);
    assert.throws(()=>L.verifyCertificate(cert,S.randomId(),start+2));
    assert.throws(()=>L.verifyCertificate(cert,state.db.issuer,end));
    assert.throws(()=>state.db.authorize({...input,origin:'https://other.example.org'}));
    assert.throws(()=>state.db.authorize({...input,rootCid:S.randomId()}));
    const permit=state.db.authorize(input);
    assert.equal(L.verifyPermit(cert,permit,{issuer:state.db.issuer,...terms(input),at:start+3}).seconds,15);
    for(const patch of [{origin:'https://other.test'},{rootCid:S.randomId()},{seconds:1},{safebux:'0.09'},{segment:'different'}])
        assert.throws(()=>state.db.redeem(permit,{...terms(input),...patch}));
    state.restart();
    assert(state.db.redeem(permit,terms(input)).allowed);
    const other=state.db.authorize(request(cert));
    assert.throws(()=>state.db.redeem(permit,terms(input)),/already used/);
    const rev=state.db.revoke(cert.stm.id);
    assert.equal(rev.status,'revoked');
    state.restart();
    assert.deepEqual(state.db.revoke(cert.stm.id).revocation,rev.revocation);
    assert.throws(()=>state.db.authorize(request(cert)),/revoked/);
    assert.throws(()=>state.db.redeem(other,terms(input)),/revoked/);
    assert.equal(state.db.history(cert.stm.id).length,2);
});
test('UTC reset and durable independent caps with exact arithmetic and no rollover double debit',t=>{
    const state=create(t), cert=state.db.issue(policy).certificate, first=request(cert,10,'0.1');
    const signed=state.db.authorize(first);
    assert.deepEqual(state.db.authorize(first),signed);
    assert.throws(()=>state.db.authorize({...first,seconds:20}),/request ID/);
    state.restart();
    state.db.authorize(request(cert,10,'0.2'));
    assert.throws(()=>state.db.authorize(request(cert,5,'0.000002')),/Safebux cap/);
    state.db.authorize(request(cert,5,'0.000001'));
    assert.throws(()=>state.db.authorize(request(cert,36,'0')),/playback limit/);
    state.db.authorize(request(cert,35,'0'));
    assert.deepEqual(state.db.list().licenses[0].today,{seconds:60,safebux:'0.300001',secondsLeft:0,safebuxLeft:'0'});
    state.db.revoke(cert.stm.id);
    const reissue=state.db.issue(policy);
    assert.equal(reissue.today.secondsLeft,0);
    state.set(start+43200-10);
    assert.throws(()=>state.db.authorize(request(reissue.certificate,11,'0')),/midnight/);
    state.set(start+43200);
    assert.equal(state.db.list().licenses[0].today.safebux,'0');
    state.db.authorize(request(reissue.certificate,60,'0.300001'));
    state.set(start);
    assert.throws(()=>state.db.authorize(request(reissue.certificate)),/backwards/);
    state.set(end);
    assert.throws(()=>state.db.authorize(request(reissue.certificate)),/expired/);
});
test('independent workers race for the last permitted playback, one commits both counters',async t=>{
    const {db,dir}=create(t),cert=db.issue(policy).certificate;
    const buf=new SharedArrayBuffer(4),flag=new Int32Array(buf);
    const run=async()=>{
        const worker=new Worker(`
            const {workerData:w,parentPort:p}=require('node:worker_threads');
            const db=require(w.module).open(w.dir,{now:()=>w.start});
            p.postMessage('ready');
            Atomics.wait(new Int32Array(w.buf),0,0,8000);
            try{db.authorize(w.input);p.postMessage(201);}catch(e){p.postMessage(e.status);}
            finally{db.close();}
        `,{eval:true,workerData:{dir,start,input:request(cert,35,'0.2'),buf,module:require.resolve('../../classes/Safecloud/AuthorLicenses')}});
        assert.equal((await once(worker,'message'))[0],'ready');
        const done=once(worker,'exit');
        return {result:once(worker,'message'),done};
    };
    const workers=await Promise.all([run(),run(),run(),run()]);
    Atomics.store(flag,0,1);Atomics.notify(flag,0);
    const outcomes=await Promise.all(workers.map(w=>w.result));
    assert.deepEqual(outcomes.flat().sort(),[201,429,429,429]);
    for(const w of workers) assert.equal((await w.done)[0],0);
    assert.deepEqual(db.list().licenses[0].today,{seconds:35,safebux:'0.2',secondsLeft:25,safebuxLeft:'0.100001'});
});
