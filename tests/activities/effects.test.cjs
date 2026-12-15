'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),https=require('node:https'),{once}=require('node:events');
const {setTimeout:wait}=require('node:timers/promises');
const {Effects,Policy,History,Package,Trust}=require('../../classes/Safecloud/Activities');
const {cid}=require('../../classes/Safecloud/Activities/Values');
const S=require('../../classes/Safecloud/DB/Signed');
const {createFixture,key,spec}=require('./fixture.cjs');
const tls=require('../support/tls.cjs')();
const p=Package.loadDirectory(path.resolve(__dirname,'../../examples/activities/dispatch'));
test('deferred named HTTPS operation, lost reply, durable deduplication, callback, refusal and independent offline replay',async t=>{
    const f=createFixture(t),signer=key(),program=cid('postal-service/1');
    const route={kind:'effect',target:'postal',method:'send',key:S.publicKey(signer),package:program,
        from:['send'],confirm:'accepted',compensate:'cancel',delay:2,ttl:60};
    const deploy=spec(p,f.owner,'orders',{type:'orders',routes:{post:route},
        grants:{alice:{key:S.publicKey(f.owner),methods:['send']}}});
    const sources={post:{source:'orders',key:S.publicKey(f.issuer),package:p.cid,from:['send'],operation:'send'}};
    let db,service,policy,journal;
    function open(create=false,expected) {
        f.host.install(p,p.cid);
        policy=f.host.deploy(deploy,f.database('orders'),{create,expected});
        journal=f.host.instance('orders').journal;
        db=f.database('postal');
        db.exec('CREATE TABLE IF NOT EXISTS tickets (num INT PRIMARY KEY, orderid INT NOT NULL)');
        service=new Effects.Service({db,signer,target:'postal',program,sources,methods:{send({db,input}) {
            if(input.order>100)return {verdict:'refused',data:{reason:'unavailable'}};
            const number=db.prepare('SELECT COUNT(*) AS n FROM tickets').get().n+1;
            db.prepare('INSERT INTO tickets VALUES (?,?)').run(number,input.order);
            return {verdict:'applied',data:{number}};
        }}});
    }
    open(true);
    let hits=0,ack;
    const server=https.createServer(tls,async(req,res)=>{
        hits++;
        if(hits===1) {
            const parts=[];for await(const c of req)parts.push(c);
            ack=service.handle(JSON.parse(Buffer.concat(parts)));
            return res.destroy();
        }
        await service.http(req,res);
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{if(server.listening)server.close();});
    const target={endpoint:'https://127.0.0.1:'+server.address().port,tlsKey:Trust.spki(tls.cert),certificate:tls.cert};
    const dispatcher=()=>new Effects.Dispatcher(policy,{post:target});
    assert.throws(()=>new Effects.Dispatcher(policy,{other:target}));
    assert.throws(()=>new Effects.Dispatcher(policy,{post:{...target,endpoint:target.endpoint+'/unexpected'}}));
    assert.throws(()=>Policy.admit({...deploy,routes:{post:{...route,delay:60}}},S.publicKey(f.issuer)));
    const call=(expectedVersion,order,method='send')=>f.host.invoke(Policy.request(f.owner,policy,
        {actor:'alice',expectedVersion,input:{order},method}));
    await assert.rejects(call(0,1,'accepted'));
    const held=await call(0,42);
    const [row]=journal.due(S.seconds()+10),packet=JSON.parse(row.packet);
    assert.equal(row.due,packet.claim.nbf);
    assert.equal(row.due,f.host.history('orders')[0].body.at+2);
    assert.throws(()=>service.handle(packet),/not due/);
    assert.deepEqual(await f.host.pump('orders',x=>dispatcher().send(x)),{delivered:0,deferred:0});
    await f.stop();f.open();open(false,held);
    assert.equal(hits,0);
    await wait(Math.max(0,row.due*1000-Date.now()+20));
    const tampered=structuredClone(packet);tampered.input.order++;
    assert.throws(()=>service.handle(tampered));
    const wrong=new Effects.Dispatcher(policy,{post:{...target,tlsKey:cid('wrong TLS pin')}});
    await assert.rejects(wrong.send(packet),/TLS key mismatch/);
    assert.deepEqual(await f.host.pump('orders',x=>dispatcher().send(x)),{delivered:0,deferred:1});
    assert.equal(ack.stm.data.number,1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tickets').get().n,1);
    const invalid=structuredClone(ack);invalid.stm.data.number=2;
    await assert.rejects(f.host.settle('orders',row.eventid,invalid));
    await f.stop();f.open();open(false,held);
    assert.deepEqual(service.handle(packet),ack);
    const stop=dispatcher().start(f.host,{interval:70});
    const until=async version=>{
        const due=Date.now()+10000;
        while(f.host.inspect('orders').version<version&&Date.now()<due)await wait(80);
        assert.equal(f.host.inspect('orders').version,version);
    };
    try {
        await until(2);
        assert.equal(hits,2);
        assert.deepEqual(f.host.inspect('orders').state,{state:'sent',number:1});
        assert.equal(await f.host.settle('orders',row.eventid,ack),false);
        await call(2,190);
        await until(4);
        assert.equal(f.host.inspect('orders').state.state,'cancelled');
        assert.equal(hits,3);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tickets').get().n,1);
    } finally {await stop();}
    await new Promise(resolve=>server.close(resolve));
    const expected=f.host.inspect('orders'),records=f.host.history('orders');
    assert.equal(records[1].body.frame.trigger,'effect');
    assert.equal(records[3].body.frame.trigger,'compensate');
    const opts={policy,packages:[p],records,expected,scheduler:f.scheduler};
    assert.deepEqual(await History.replay(opts),expected);
    assert.equal(hits,3);
    records[1].body.auth.ack.stm.data.number=50;
    await assert.rejects(History.replay(opts));
    await f.stop();f.open();open(false,expected);
    assert.equal(journal.more(),false);
});
