'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const S=require('../../classes/Safecloud/DB/Signed');
const R=require('../../classes/Safecloud/Reservations');
const rawCID=require('../../classes/Safecloud/RawCID');
const {allocateFair}=require('../../classes/Safecloud/PriorityContract');
const key=()=>crypto.generateKeyPairSync('ed25519').privateKey;
const store=(bytes)=>({reserveStore:S.randomId(),storage:{GB:bytes/1073741824},socket:{connected:true}});
function setup(t,bps=10000) {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc5-alloc-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const cfg=path.join(dir,'app.json'),env={clock:2000000,drops:[]};
    env.start=(manage=false)=>{
        env.pool=R.create(cfg,manage,{poolBps:bps},()=>env.clock);
        env.pool.attach(()=>env.drops);
    };
    assert.equal(R.create(cfg,false),null);
    env.start(true);
    const jetId=env.pool.info().jetId;
    env.claim=(signer,n,days=1)=>R.request(signer,{jetId,bytes:n,days,role:'author'},env.clock);
    env.review=(...requests)=>{
        const body={revision:env.pool.info().revision,requests};
        const {proof,awards}=env.pool.change({...body,action:'review'});
        return {awards,apply:()=>env.pool.change({...body,proof,action:'allocate'})};
    };
    return env;
}
function chunk() {
    const iv=crypto.randomBytes(12),tag=crypto.randomBytes(16),ciphertext=crypto.randomBytes(128);
    return {iv:iv.toString('base64'),tag:tag.toString('base64'),ciphertext:ciphertext.toString('base64'),
        cid:rawCID(S.digest(Buffer.concat([ciphertext,tag])))};
}
test('max-min allocation is independent of order and conserves whole bytes',()=>{
    for(let a=0;a<=10;a++)for(let b=0;b<=8;b++)for(let c=0;c<=4;c++)for(let n=0;n<=26;n++) {
        const offers=[{id:'3',bytes:a},{id:'2',bytes:b},{id:'1',bytes:c}];
        const r=allocateFair(offers,n);
        assert.deepEqual([...r].sort(),[...allocateFair(offers.reverse(),n)].sort());
        assert.equal([...r.values()].reduce((x,y)=>x+y,0),Math.min(a+b+c,n));
        for(const x of offers) {
            const got=r.get(x.id);
            assert(Number.isSafeInteger(got)&&got>=0&&got<=x.bytes);
            if(got<x.bytes)assert(got+1>=Math.max(...r.values()));
        }
    }
    const sample=[{id:'b',bytes:1000},{id:'a',bytes:100},{id:'z',bytes:4}];
    assert.deepEqual(Object.fromEntries(allocateFair(sample,27)),{a:12,b:11,z:4});
    assert.throws(()=>allocateFair([sample[0],sample[0]],100),/duplicate/);
    assert.throws(()=>allocateFair(sample,2**53),/storage pool/);
});
test('multiple stores, exact reviewed approvals, no reallocation on disconnect, smaller online budgets and expiry',t=>{
    const e=setup(t,8000),one=store(1000),two=store(500),owner=key();
    e.drops=[one,two];
    const a=e.claim(owner,100),b=e.claim(key(),900),c=e.claim(key(),1000);
    assert.throws(()=>e.review(a,e.claim(owner,20)),/represented/);
    assert.throws(()=>e.review({...a,exp:a.exp+1}),/valid/);
    const review=e.review(b,c,a);
    assert.equal(e.pool.info().free,1200);
    assert.deepEqual(review.awards.map(x=>x.bytes),[550,550,100]);
    two.socket.connected=false;
    assert.throws(review.apply,/capacity changed/);
    two.socket.connected=true;
    const result=e.review(a,b,c).apply();
    assert.equal(result.free,0);
    assert.equal(result.grants.length,3);
    assert.throws(review.apply,/capacity changed/);
    assert.equal(e.pool.plan(one).entries.reduce((n,x)=>n+x.bytes,0),800);
    assert.equal(e.pool.plan(two).entries.reduce((n,x)=>n+x.bytes,0),400);
    e.start();
    assert.deepEqual(e.pool.info(),result);
    // Two active sockets claiming one store never increase the budget.
    e.drops.push({...one,socket:{connected:true}});
    assert.equal(e.pool.info().capacity,400);
    assert.equal(e.pool.plan(one),null);
    e.drops.pop();
    one.offlineSince=123;
    assert.equal(e.pool.info().free,0);
    one.offlineSince=null;
    one.storage.GB/=2;
    const shrunk=e.pool.info();
    assert.equal(shrunk.capacity,800);
    assert.equal(shrunk.grants.reduce((n,x)=>n+x.online,0),800);
    assert.equal(shrunk.free,0);
    assert(shrunk.grants.every(g=>g.online<=g.bytes));
    one.storage.GB*=2;
    assert.deepEqual(e.pool.info(),result);
    e.clock--;
    assert.equal(e.pool.info().grants.length,0);
    assert.throws(()=>e.review(a),/clock/);
    e.clock=a.exp;
    assert.equal(e.pool.info().free,1200);
    assert.throws(()=>e.review(a),/current/);
    assert.equal(e.review(e.claim(owner,500)).apply().free,700);
});
test('holder proof binds the exact Jet, encrypted upload and time, revoke persists until expiry',t=>{
    const e=setup(t),holder=key(),claim=e.claim(holder,500);
    e.drops=[store(1024)];
    const index=e.review(claim).apply();
    const x=chunk(),y=chunk(),body={rootCid:x.cid,chunks:[x,y],link:['track','data']};
    const signed={...body,reservation:R.signBatch(holder,claim,body,e.clock)};
    assert.equal(e.pool.authorize(signed).id,claim.stm.requestId);
    assert.throws(()=>e.pool.authorize({...signed,chunks:[y,x]}),/match/);
    assert.throws(()=>e.pool.authorize({...signed,shareWithPeers:true}),/match/);
    assert.throws(()=>e.pool.authorize({...signed,link:['track','meta']}),/match/);
    assert.throws(()=>R.signBatch(key(),claim,body,e.clock),/same key/);
    assert.throws(()=>R.verifyRequest(claim,S.randomId(),e.clock),/requested Jet/);
    assert.throws(()=>e.pool.authorize({...signed,chunks:[{...x,tag:y.tag},y]}),/CID/);
    e.clock+=300;
    assert.throws(()=>e.pool.authorize(signed),/expired/);
    const next={...body,reservation:R.signBatch(holder,claim,body,e.clock)};
    assert.equal(e.pool.authorize(next).id,claim.stm.requestId);
    const out=e.pool.change({action:'revoke',revision:index.revision,id:claim.stm.requestId});
    assert.equal(out.free,1024);
    e.start();
    assert.throws(()=>e.pool.authorize(next),/active/);
    assert.throws(()=>e.review(claim),/represented/);
    assert.equal(e.review(e.claim(holder,1024)).apply().free,0);
});
test('write tries only the remaining chunks on the next assigned Drop',async t=>{
    const e=setup(t),k=key(),request=e.claim(k,1024);
    e.drops=[store(512),store(512),{socket:{connected:true},storage:{GB:4}}];
    assert.equal(e.pool.info().capacity,1024);
    e.review(request).apply();
    const x=chunk(),y=chunk(),body={rootCid:x.cid,chunks:[x,y]};
    const grant=e.pool.authorize({...body,reservation:R.signBatch(k,request,body,e.clock)});
    const calls=[];
    const r=await e.pool.write(grant,body.chunks,async(store,chunks,lease)=>{
        calls.push(chunks.map(c=>c.cid));
        assert.equal(e.pool.plan(store,lease).claim,grant.id);
        return {results:chunks.map((c,i)=>({cid:c.cid,stored:true,reserved:i===0}))};
    });
    assert.deepEqual(calls,[[x.cid,y.cid],[y.cid]]);
    assert(r.results.every(g=>g.reserved&&g.stored));
});
