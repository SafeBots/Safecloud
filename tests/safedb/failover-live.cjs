'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {cluster,native}=require('../support/cluster.cjs');
const {voters}=require('../support/voters.cjs');
const {ProofLog}=require('../../classes/Safecloud/Intercloud/ProofLog');
const {WriterAuthority:A,purpose,makePromotion}=require('../../classes/Safecloud/DB/WriterAuthority');
const S=require('../../classes/Safecloud/DB/Signed');
const {connect}=require('../../classes/Safecloud/DB/JetStorage');
const DB=require('../../classes/Safecloud/DB');
const R=DB.DBReplicator;
const c=cluster('sc-fence-');
const signer=()=>crypto.generateKeyPairSync('ed25519').privateKey;
const owner=signer(),alice=signer(),bob=signer(),rival=signer();
const file=n=>path.join(c.dir,n);
let network,log,fork,db,restored;
const stores=[];
async function run() {
    network=await voters(c,{dbTrack:{enabled:true}});
    const {C,activity,anchor,genesis,peers,author,nodes}=network;
    for (const n of nodes.slice(0,2)) { await c.drop(n); stores.push(await connect(n.url)); }
    const options={dir:file('approver'),key:crypto.randomBytes(32),activity,anchor,genesis,peers,author,purpose};
    const tenant=S.randomId(),key=crypto.randomBytes(32);
    const policy={tenant,owner:S.publicKey(owner),writer:S.publicKey(alice),activity};
    log=await ProofLog.open(options);
    let control=new A(policy,log);
    db=new DB(file('sender'),{tenant,key});
    db.exec("CREATE TABLE inventory (id INT PRIMARY KEY, description TEXT); INSERT INTO inventory VALUES (1,'owner-visible-cfc2d7d')");
    const old=new R({db,tenant,key,writer:alice,stores,authority:control});
    const slot=async i=>(await (await fetch(nodes[i].url+'/intercloud/finality/'+activity)).json()).slot;
    // One voter misses the entire first publication. A quorum can certify it
    // without waiting for every member to have a durable local copy.
    await network.stop(3);
    const first=await old.publish();
    assert.equal(first.certificate.tip.slot,1);
    const heartbeat=control.heartbeat(alice);
    control.observe(heartbeat);
    assert.ok(control.routing({jetEpoch:require('../../classes/Safecloud/JetEpoch'),jetSwarm:require('../../classes/Safecloud/JetSwarm')}).live);
    assert.equal(control.routing({now:heartbeat.exp}).live,false);
    assert.equal(control.state.epoch,1);
    const prior=log.history(),previous=log.tip();
    fork=await ProofLog.open({...options,dir:file('racing-approver'),bootstrap:prior,expected:previous});
    const other=new A(policy,fork);
    const chosen=makePromotion(control.state,owner,S.publicKey(bob));
    const alternate=makePromotion(control.state,owner,S.publicKey(rival));
    await assert.rejects(control.promote({...chosen,sig:'f'.repeat(128)}),/OCP/);
    await network.stop(2);
    await assert.rejects(control.promote(chosen),/quorum/);
    assert.equal(control.state.epoch,1);
    assert.throws(()=>old.publish(),/Pending/);
    log.close();
    log=await ProofLog.open({...options,expected:previous});
    control=new A(policy,log);
    await network.start(2);
    // Two voters are still locked to the initial decision. Only one signer can back the rival.
    await assert.rejects(other.promote(alternate),/quorum/);
    await network.stop(2);
    await network.start(3);
    assert.equal(await slot(3),0);
    assert.equal(log.tip().slot,1);
    // The third reachable voter cannot prepare slot two until it verifies
    // the certificate it missed. Reuse the locked promotion across restart.
    const confirmation=await control.promote(chosen);
    assert.equal(confirmation.tip.slot,2);
    assert.equal(await slot(3),2);
    assert.equal(control.state.epoch,2);
    await assert.rejects(control.promote(alternate),/Stale/);
    assert.throws(()=>control.observe(heartbeat));
    old.authority=control;
    db.exec("UPDATE inventory SET description='unpublished-old-writer' WHERE id=1");
    assert.throws(()=>old.publish(),/Stale writer/);
    db.close();db=null;
    fs.rmSync(file('sender'),{recursive:true});
    await R.recover({head:first.head,key,stores,authority:control,dest:file('new-client')});
    restored=new DB(file('new-client'),{tenant,key});
    assert.equal(restored.prepare('SELECT description FROM inventory').get().description,'owner-visible-cfc2d7d');
    restored.exec("UPDATE inventory SET description='new-epoch-fad917d' WHERE id=1");
    const promoted=new R({db:restored,tenant,key,writer:bob,epoch:2,stores,authority:control});
    const second=await promoted.publish();
    assert.equal(second.pin.epoch,2);
    assert.ok(second.pin.keyEpoch>first.pin.keyEpoch);
    assert.equal(second.certificate.tip.slot,3);
    // The voter that had prepared the losing alternative must verify both
    // missing decisions, including the quorum that resolved the open slot.
    await network.start(2);
    assert.equal(await slot(2),1);
    const repair=await log.catchUp([peers[2]]);
    assert.deepEqual(repair.map(([r])=>[r.id,r.delivered,!!r.skipped]),[
        [peers[2].id,false,true],[peers[2].id,true,false],[peers[2].id,true,false]
    ]);
    assert.equal(await slot(2),3);
    await assert.rejects(other.promote(alternate),/quorum/);
    await assert.rejects(R.recover({head:first.head,key,stores,authority:control,dest:file('replay')}),/OCP|Stale/);
    const inspect=entries=>A.inspect({anchor,genesis,policy,entries,expected:log.tip()});
    const verified=await inspect(log.history());
    assert.deepEqual(verified.pin,second.pin);
    await assert.rejects(inspect(prior),/Stale/);
    const tampered=log.history();
    tampered[0].opening.salt='f'.repeat(64);
    await assert.rejects(inspect(tampered),/opening/);
    assert.equal((await C.verifyChain(anchor,genesis,log.publicProof())).slot,3);
    for (const n of nodes) {
        for (const entry of fs.readdirSync(n.cwd,{recursive:true,withFileTypes:true})) {
            if (!entry.isFile()) continue;
            const data=fs.readFileSync(path.join(entry.parentPath,entry.name));
            for (const str of [tenant,first.pin.head,policy.writer,'owner-visible-cfc2d7d','new-epoch-fad917d'])
                assert.equal(data.includes(str),false,'Private value reached a watcher');
        }
    }
    const expected=log.tip();
    log.close();log=await ProofLog.open({...options,expected});
    assert.deepEqual(new A(policy,log).pin(),second.pin);
    console.log(JSON.stringify({native,watchers:4,quorum:3,certifiedSlots:3,writerEpoch:2,voterCaughtUp:true,missingSlotsRecovered:[1,2],
        passed:'partition, competing promotions, journal restart, cold restore, stale writer rejection, independent history replay and watcher privacy'}));
}
run().catch(e=>{
    for(const n of network?.nodes||[]) console.error(n.process?.log.slice(-380));
    console.error(e);process.exitCode=1;
}).finally(async()=>{
    db?.close();restored?.close();log?.close();fork?.close();network?.close();
    for (const s of stores) s.close();
    await c.close();
});
