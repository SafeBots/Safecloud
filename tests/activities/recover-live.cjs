'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {fork}=require('node:child_process'),{once}=require('node:events');
const {cluster,native}=require('../support/cluster.cjs'),{voters}=require('../support/voters.cjs');
const {counter,key,spec,phase,method}=require('./fixture.cjs');
const {Host,Scheduler,Policy,Package,Checkpoint}=require('../../classes/Safecloud/Activities');
const {ProofLog}=require('../../classes/Safecloud/Intercloud/ProofLog');
const {WriterAuthority,purpose,makePromotion}=require('../../classes/Safecloud/DB/WriterAuthority');
const {connect}=require('../../classes/Safecloud/DB/JetStorage');
const S=require('../../classes/Safecloud/DB/Signed');
const DB=require('../../classes/Safecloud/DB');
const p=counter();
const next=Package.build({name:p.manifest.name,version:2,previous:p.cid,types:{counter:{
    initial:{count:0,format:2},methods:{
        migrate:method(phase('return {state:{count:state.count, format:2},result:{version:2}};',['state'])),
        add:method(phase('return {state:{count:state.count + input.delta,format:2},result:{count:state.count + input.delta}};',
            ['state','input']))}}}});
const packages=[p,next];
const pool=()=>new Scheduler({native:native?path.resolve('dist/native/safecloud-client'):undefined});
async function reader() {
    const [cfg]=await once(process,'message');
    const {pin}=await WriterAuthority.inspect(cfg.history);
    const scheduler=pool(),stores=[];
    try {
        for (const u of cfg.servers)stores.push(await connect(u));
        // Authenticated offline decision at the reader's pinned tip.
        const verified=Object.freeze({pin:()=>pin});
        const result=await Checkpoint.recover({dest:cfg.dest,key:Buffer.from(cfg.key,'hex'),packages,stores,
            policy:cfg.policy,checkpoint:cfg.checkpoint,expected:cfg.expected,authority:verified,scheduler});
        process.send(result);
    } finally {stores.forEach(s=>s.close());await scheduler.close();process.disconnect();}
}
async function run() {
    const c=cluster('sc5-proof-recovery-');
    const file=n=>path.join(c.dir,n);
    const stores=[],executor=key(),owner=key(),alice=key(),bob=key(),tenant=S.randomId(),secret=crypto.randomBytes(32);
    const scheduler=pool();
    let network,log,service,db,child;
    function deploy(writer,epoch,authority,dir,expected) {
        db=new DB(dir,{tenant,key:secret,requireOSWriterLock:true});
        const publisher=new DB.DBReplicator({db,tenant,key:secret,stores,authority,writer,epoch});
        service=new Host({key:executor,scheduler});packages.forEach(p=>service.install(p,p.cid));
        const policy=service.deploy(spec(p,owner,'local',{visibility:'private',role:'client',environment:'device',trust:'owner'}),
            db,{create:!expected,expected,writer:()=>publisher.assertCurrent()});
        return {publisher,policy};
    }
    const request=(policy,expectedVersion,extra={})=>Policy.request(owner,policy,{actor:'alice',method:'add',
        input:{delta:8},expectedVersion,...extra});
    try {
        network=await voters(c,{dbTrack:{enabled:true}});
        const {activity,nodes,anchor,genesis,peers,author}=network;
        for(const n of nodes.slice(0,2)) { await c.drop(n);stores.push(await connect(n.url)); }
        log=await ProofLog.open({anchor,genesis,peers,author,purpose,dir:file('authority'),key:crypto.randomBytes(32)});
        const policy={tenant,activity,owner:S.publicKey(owner),writer:S.publicKey(alice)};
        const authority=new WriterAuthority(policy,log);
        const original=deploy(alice,1,authority,file('old'));
        const first=await service.invoke(request(original.policy,0));
        const old=await Checkpoint.publish(service,'local',original.publisher);
        const oldProof=log.history();
        const upgrade=request(original.policy,1,{operation:'migrate',method:'migrate',package:next.cid,input:{}});
        const migrated=await service.invoke(upgrade);
        assert.equal(service.inspect('local').state.format,2);
        await assert.rejects(service.invoke(request(original.policy,2)),/version/);
        const third=await service.invoke(request(original.policy,2,{package:next.cid}));
        const checkpoint=await Checkpoint.publish(service,'local',original.publisher);
        await authority.promote(makePromotion(authority.state,owner,S.publicKey(bob)));
        await assert.rejects(service.invoke(request(original.policy,3,{package:next.cid})),/Stale/);
        await service.close();db.close();fs.rmSync(file('old'),{recursive:true,force:true});
        const history={anchor,genesis,policy,entries:log.history(),expected:log.tip()};
        await assert.rejects(WriterAuthority.inspect({...history,entries:oldProof}),/Stale/);
        const staging={dest:file('stale'),key:secret,stores,policy:original.policy,packages,scheduler,authority};
        await assert.rejects(Checkpoint.recover({...staging,checkpoint:old,expected:first}),/mismatched/);
        await assert.rejects(Checkpoint.recover({...staging,checkpoint,expected:first}),/Stale/);
        await assert.rejects(Checkpoint.recover({...staging,checkpoint,expected:third,packages:[p]}),/Missing pinned/);
        assert.equal(fs.existsSync(staging.dest),false);
        child=fork(__filename,['reader',...native?['--native']:[]],{stdio:['ignore','inherit','inherit','ipc']});
        let observed;
        child.once('message',m=>observed=m);
        const exited=once(child,'exit');
        child.send({servers:[nodes[1].url],history,policy:original.policy,dest:file('new'),key:secret.toString('hex'),
            checkpoint,expected:third});
        const [code]=await exited;child=null;
        assert.equal(code,0);assert.equal(observed.current.root,third.root);
        assert.deepEqual(observed.current.state,{count:16,format:2});
        const newer=deploy(bob,2,authority,file('new'),third);
        assert.deepEqual(await service.invoke(upgrade),migrated);
        await service.invoke(request(newer.policy,3,{package:next.cid}));
        const latest=await Checkpoint.publish(service,'local',newer.publisher);
        assert.equal(latest.head.stm.epoch,2);
        assert.equal(service.inspect('local').state.count,24);
        console.log(JSON.stringify({native,activities:1,versions:2,certifiedSlots:log.tip().slot,restoredObjects:observed.objects,
            passed:'encrypted independent recovery and replay, package migration, stale checkpoints, missing code and old writer rejected'}));
    } finally {
        child?.kill('SIGKILL');
        await service?.close();db?.close();await scheduler.close();
        stores.forEach(s=>s.close());log?.close();network?.close();await c.close();secret.fill(0);
    }
}
(process.argv.includes('reader')?reader():run()).catch(e=>{console.error(e);process.exitCode=1;if(process.connected)process.disconnect();});
