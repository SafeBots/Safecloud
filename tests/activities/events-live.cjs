'use strict';
const cp=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const assert=require('node:assert/strict'),crypto=require('node:crypto'),{once}=require('node:events');
const DB=require('../../classes/Safecloud/DB'),S=require('../../classes/Safecloud/DB/Signed');
const {Host,Package,Scheduler,Policy,History}=require('../../classes/Safecloud/Activities');
const {key}=require('./fixture.cjs');
const {compare}=require('./php.cjs');
const market=require('../../examples/activities/market-policy.cjs');
const pack=Package.loadDirectory(path.resolve('examples/activities/market'));
const native=process.argv.includes('--native');
const workers=()=>new Scheduler({workers:1,native:native?path.resolve('dist/native/safecloud-client'):undefined});
async function party() {
    const [cfg]=await once(process,'message');
    const id=cfg.spec.activity,dir=path.join(cfg.dir,id),scheduler=workers();
    const db=new DB(dir,{tenant:id,key:Buffer.from(cfg.key,'hex'),requireOSWriterLock:true});
    const h=new Host({key:crypto.createPrivateKey(cfg.issuer),scheduler});
    h.install(pack,pack.cid);h.deploy(cfg.spec,db,{create:cfg.create,expected:cfg.expected});
    const journal=h.instance(id).journal;
    process.on('message',async({command,arg})=>{
        try {
            let value;
            if(command==='invoke')value=await h.invoke(arg);
            else if(command==='inspect')value=h.inspect(id);
            else if(command==='history')value=h.history(id);
            else if(command==='receive')value=await h.receive(arg);
            else if(command==='due')value=journal.due(S.seconds()).map(x=>JSON.parse(x.packet));
            else if(command==='settle')value=await h.settle(id,arg.stm.id,arg);
            else if(command==='fail')value=await h.pump(id,async()=>{throw Error('offline');});
            else if(command==='close') {
                await h.close();await scheduler.close();db.close();process.disconnect();return;
            } else throw Error('Unknown fixture request');
            process.send({value});
        } catch (e) {process.send({error:e.message,phase:e.phase});}
    });
    process.send({value:'running'});
}
async function main() {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-market-'));
    const keys={inventory:key(),wallet:key()},buyer=key();
    const specs=market(pack.cid,S.publicKey(buyer),S.publicKey(keys.inventory),S.publicKey(keys.wallet));
    const storage={inventory:S.randomId(),wallet:S.randomId()};
    const children=new Set(),scheduler=workers();
    const decode=async child=>{
        const response=await new Promise((resolve,reject)=>{
            const finish=(err,data)=>{
                clearTimeout(timer);child.off('message',message);child.off('exit',exit);
                if(err)reject(err);else resolve(data);
            };
            const message=data=>finish(null,data),exit=()=>finish(Error('Activity process exited'));
            const timer=setTimeout(()=>finish(Error('No Activity process response')),15000);
            child.once('message',message);child.once('exit',exit);
        });
        if(response.error)throw Error(response.error+(response.phase?' '+response.phase:''));
        return response.value;
    };
    async function start(id,create=false,expected) {
        const child=cp.fork(__filename,['party',...native?['--native']:[]],{stdio:['ignore','inherit','inherit','ipc']});
        child.on('exit',()=>children.delete(child));children.add(child);
        const cfg={spec:specs[id],dir,key:storage[id],create,expected,issuer:keys[id].export({format:'pem',type:'pkcs8'})};
        child.send(cfg);
        assert.equal(await decode(child),'running');
        const rpc=(command,arg)=>{child.send({command,arg});return decode(child);};
        rpc.kill=async()=>{const done=once(child,'exit');child.kill('SIGKILL');await done;};
        rpc.policy=Policy.admit(specs[id],S.publicKey(keys[id]));
        return rpc;
    }
    try {
        let source=await start('inventory',true),target=await start('wallet',true);
        const order=version=>Policy.request(buyer,source.policy,{actor:'buyer',method:'reserve',expectedVersion:version,input:{quantity:1}});
        const first=order(0),before=await source('invoke',first);
        await source.kill(); // no graceful flush between durable state commit and delivery
        source=await start('inventory',false,before);
        assert.deepEqual(await source('invoke',first),before);
        assert.equal((await source('inspect')).state.held,1);
        await assert.rejects(source('invoke',order(1)),/WHEN/);
        const [packet]=await source('due');
        assert.equal(packet.input.amount,7);
        const bad=structuredClone(packet);bad.input.amount=70;
        await assert.rejects(target('receive',bad));
        const ack=await target('receive',packet);
        assert.equal(ack.stm.verdict,'applied');
        await target.kill(); // sender did not learn whether the receiver committed
        target=await start('wallet');
        assert.deepEqual(await target('receive',packet),ack);
        const lost=structuredClone(ack);lost.stm.verdict='expired';
        await assert.rejects(source('settle',lost));
        assert.equal(await source('settle',ack),true);
        assert.equal(await source('settle',ack),false);
        assert.deepEqual((await target('inspect')).state,{credit:3,charged:7});
        assert.deepEqual((await source('inspect')).state,{free:2,held:0,sold:1,price:7});
        assert.equal((await source('due')).length,0);
        await source('invoke',order(2));
        const [second]=await source('due');
        const stats=await source('fail');
        assert.deepEqual(stats,{delivered:0,deferred:1});
        assert.equal((await source('inspect')).state.held,1,'transport timeout caused an unsafe refund');
        const rejected=await target('receive',second);
        assert.equal(rejected.stm.verdict,'refused');
        await target.kill();target=await start('wallet');
        assert.deepEqual(await target('receive',second),rejected);
        assert.equal(await source('settle',rejected),true);
        await source.kill();source=await start('inventory');
        assert.equal(await source('settle',rejected),false);
        assert.equal(await source('settle',ack),false);
        assert.deepEqual(await target('receive',packet),ack);
        const inventory=await source('inspect'),wallet=await target('inspect');
        assert.equal(inventory.version,4);assert.equal(wallet.version,1);
        assert.deepEqual(inventory.state,{free:2,held:0,sold:1,price:7});
        assert.deepEqual(wallet.state,{credit:3,charged:7});
        let phpPhases=0;
        for (const party of [source,target]) {
            const records=await party('history'),trace=[];
            const expected=await party('inspect');
            const replayed=await History.replay({policy:party.policy,packages:[pack],records,expected,scheduler,trace});
            assert.deepEqual(replayed,expected);
            phpPhases+=compare(dir,pack,trace);
        }
        console.log(JSON.stringify({native,processes:2,forcedStops:4,phpPhases,inventory:inventory.state,wallet:wallet.state,
            passed:'durable outbox, duplicate and delayed event, receipt loss, crash recovery and signed compensation'}));
    } finally {
        for(const child of children) {
            const done=once(child,'exit');child.kill('SIGKILL');await done;
        }
        await scheduler.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
    }
}
(process.argv.includes('party')?party():main()).catch(e=>{console.error(e.stderr||e);process.exitCode=1;if(process.connected)process.disconnect();});
