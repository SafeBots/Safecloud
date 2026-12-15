'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {cluster,native}=require('../support/cluster.cjs');
const {key,counter,phase,method,replace}=require('./fixture.cjs');
const S=require('../../classes/Safecloud/DB/Signed');
const {Package,Distribution:D,Host}=require('../../classes/Safecloud/Activities');
const P=require('../../classes/Safecloud/Registration/Protocol');
const c=cluster('sc-publish-');
async function main() {
    const [a,b,fork]=await Promise.all(['first','mirror','fork'].map(x=>c.create(x)));
    const issuer=key(),publisher=S.publicKey(issuer),another=key();
    const registrar=P.material(crypto.randomBytes(32)),jet=P.material(crypto.randomBytes(32));
    const hostname='silver-otter.jet.safecloud.network',now=Date.now();
    const signed=P.snapshot(registrar,[{jet:jet.id,hostname,verifiedAt:now,expires:now+1800000}]);
    assert.ok(P.validSnapshot(signed,registrar.id));
    const dir=path.join(a.cwd,'local','jet-directory');fs.mkdirSync(dir,{mode:0o700});
    fs.writeFileSync(path.join(dir,'snapshot.json'),JSON.stringify(signed),{mode:0o600});
    const common={packageStore:{enabled:true}};
    await c.start(a,{...common,network:{mode:'public'},jetDirectory:{enabled:true,
        registrarKey:registrar.id,registrarUrl:'https://127.0.0.1:14443'}});
    await Promise.all([c.start(b,common),c.start(fork,common)]);
    const current=await D.directory(a.url,registrar.id);
    assert.deepEqual(current.entries.map(x=>x.url),['https://'+hostname]);
    await assert.rejects(D.directory(a.url,registrar.id,now+1000));
    await assert.rejects(D.directory(a.url,jet.id));
    const p=counter(),claim=D.announce(issuer,p);
    const v2=Package.build({name:'counter',version:2,previous:p.cid,types:{counter:{initial:{count:0},methods:{
        add:method(phase('return {state:{count:1},result:1};'))}}},assets:{'index.html':'<!doctype html><title>counter</title>'}});
    const next=D.announce(issuer,v2);
    await assert.rejects(D.publish(a.url,next,v2),e=>e.status===409);
    assert.equal((await D.publish(a.url,claim,p)).stored,true);
    assert.equal((await D.publish(a.url,claim,p)).stored,false);
    const altered=replace(p,'add',{VALIDATE:phase('return false;')});
    assert.equal((await D.publish(a.url,D.announce(another,altered),altered)).stored,true);
    await assert.rejects(D.publish(a.url,D.announce(issuer,altered),altered),e=>e.status===409);
    await D.publish(a.url,next,v2);
    const changed=structuredClone(p);changed.objects[Object.keys(p.objects)[0]]='wrong code';
    const post=await fetch(a.url+D.prefix,{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({announcement:claim,pack:changed})});
    assert.equal(post.status,400);
    const receipts=await D.mirror(a.url,b.url);
    assert.equal(receipts.length,3);
    const matches=await D.discover([a.url,b.url],{publisher,app:'counter',minimum:2});
    assert.equal(matches.length,1);assert.equal(matches[0].peers.length,2);
    await c.stop(a.process,'SIGKILL');await c.stop(b.process,'SIGKILL');await c.start(b);
    const [row]=await D.discover([a.url,b.url],{publisher,version:2});
    assert.equal(row.peers.length,1);
    const verified=await D.retrieve(b.url,row.announcement,publisher);
    assert.deepEqual(verified,v2);
    await assert.rejects(D.retrieve(b.url,row.announcement,S.publicKey(another)));
    await D.publish(fork.url,D.announce(issuer,altered),altered);
    await assert.rejects(D.discover([b.url,fork.url],{publisher}),/Conflicting/);
    const h=new Host({key:another});
    try {
        assert.throws(()=>h.inspect('counter'));
        h.install(verified,v2.cid);
        assert.throws(()=>h.inspect('counter'));
    } finally {await h.close();}
    console.log(JSON.stringify({native,peers:3,publishers:2,versions:2,
        passed:'verified Jet directory, publish, mirror, restart, discover, no implicit execution, conflicting publication rejected'}));
}
main().catch(e=>{for(const n of c.nodes)console.error(n.log.slice(-380));console.error(e);process.exitCode=1;}).finally(c.close);
