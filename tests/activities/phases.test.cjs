'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {Package,Policy,History,Transition}=require('../../classes/Safecloud/Activities');
const V=require('../../classes/Safecloud/Activities/Values');
const S=require('../../classes/Safecloud/DB/Signed');
const {spec,counter,phase,replace,createFixture,key,method}=require('./fixture.cjs');

test('worker startup allowance remains bounded independently of phase deadlines',async t=>{
    const {Scheduler}=require('../../classes/Safecloud/Activities');
    for(const startupMs of [0,60001,3.5,Infinity])assert.throws(()=>new Scheduler({startupMs}),/bounds/);
    for(const phaseMs of [0,10001,3.5,Infinity])assert.throws(()=>new Scheduler({phaseMs}),/bounds/);
    const lab=new Scheduler({workers:1,phaseMs:10000});
    t.after(()=>lab.close());
    assert.deepEqual(await lab.schedule('guest',w=>w.phase('EMIT',phase('return [];'),{})),[]);
    const pool=new Scheduler({startupMs:45000,workers:1});
    t.after(()=>pool.close());
    assert.equal(pool.phaseMs,2000);
    assert.deepEqual(await pool.schedule('warm',w=>w.phase('EMIT',phase('return [];'),{})),[]);
});

test('a completed phase returns its data without another VM deadline',()=>{
    const worker=path.resolve('classes/Safecloud/Activities/PhaseWorker.js');
    const runtime=path.resolve('vendor/safescript/runtime-source.json');
    // Record the real VM entries in a disposable worker. A separate timed
    // script to fetch the answer can spuriously expire after a short pause.
    const trace=[
        "const vm=require('node:vm');",
        "const original=vm.Script.prototype.runInContext;",
        "vm.Script.prototype.runInContext=function(context,options){",
        "    process.stderr.write(String(options.timeout)+'\\n');",
        "    return original.apply(this,arguments);",
        "};",
        "require("+JSON.stringify(worker)+").serve();"
    ].join('\n');
    const data={phase:'VALIDATE',source:phase('return input.ok;',['input']),scope:{input:{ok:true}}};
    const probe=require('node:child_process').spawnSync(process.execPath,
        ['--permission','--disable-proto=throw','--no-addons','--allow-fs-read='+worker,
            '--allow-fs-read='+runtime,'-e',trace],
        {input:JSON.stringify(data)+'\n',encoding:'utf8',timeout:10000,
            env:{...process.env,SAFECLOUD_PHASE_MS:'1800'}});
    assert.equal(probe.status,0,probe.stderr);
    const [handshake,result]=probe.stdout.trim().split('\n').map(line=>JSON.parse(line));
    assert.equal(handshake.phaseMs,1800);
    assert.deepEqual(result,{ok:true,value:true});
    const deadlines=probe.stderr.trim().split(/\r?\n/).filter(s=>/^\d+$/.test(s)).map(Number);
    assert.deepEqual(deadlines,[900,900],'only setup and evaluation should start VM timers');
});

test('all five phases, signed requests, package pin, independent state, same-version race, exact retry and rollback',async t=>{
    const f=createFixture(t),p=counter(),h=f.host;
    assert.throws(()=>h.install(p,V.cid('other')));
    const corrupt=structuredClone(p);
    corrupt.objects[Object.keys(p.objects)[0]]='return false;';
    assert.throws(()=>h.install(corrupt,p.cid));
    h.install(p,p.cid);
    const a=h.deploy(spec(p,f.owner,'north'),f.database('north'),{create:true});
    const b=h.deploy(spec(p,f.owner,'south'),f.database('south'),{create:true});
    const request=f.call(a,0,7);
    const other=f.call(a,0,4);
    const [first,second,third]=await Promise.allSettled([h.invoke(request),h.invoke(other),h.invoke(f.call(b,0,16))]);
    assert.equal(first.value.result.count,7);
    assert.equal(second.reason.status,409);
    assert.equal(third.value.result.count,16);
    assert.equal(f.scheduler.stats().peak,2);
    assert.equal(f.scheduler.stats().evaluations,10);
    assert.deepEqual(await h.invoke(request),first.value);
    await assert.rejects(h.invoke(f.call(a,1,0)),e=>e.phase==='VALIDATE');
    await assert.rejects(h.invoke(f.call(a,1,-10)),e=>e.phase==='REQUIRE');
    await assert.rejects(h.invoke(f.call(a,1,2,{nonce:request.claim.stm.nonce})),e=>e.status===409);
    await assert.rejects(h.invoke(f.call(a,1,2,{actor:'bob'})));
    const changed=f.call(a,1,2);changed.input={delta:1000};
    await assert.rejects(h.invoke(changed));
    assert.throws(()=>{h.inspect('north').state.count=19;});
    assert.equal(h.inspect('north').state.count,7);
    const entries=h.history('north');
    assert.equal(entries.length,1);
    const trace=[];
    const verify=()=>History.replay({policy:a,packages:[p],records:entries,expected:first.value,scheduler:f.scheduler,trace});
    const state=await verify();
    assert.equal(state.state.count,7);
    assert.deepEqual(trace.map(x=>x.phase),V.phases);
    assert.equal(trace[4].scope.state.count,7);
    assert.equal(trace[2].scope.state.count,0);
    entries[0].body.frame.input.delta=18;
    await assert.rejects(verify());
    await f.stop();f.open();f.host.install(p,p.cid);
    f.host.deploy(spec(p,f.owner,'north'),f.database('north'),{expected:first.value});
    assert.deepEqual(await f.host.invoke(request),first.value);
    assert.equal(f.host.inspect('north').state.count,7);
});
test('a correctly signed but miscomputed state is rejected on independent replay',async t=>{
    const f=createFixture(t),p=counter(),h=f.host;
    h.install(p,p.cid);
    const policy=h.deploy(spec(p,f.owner),f.database('one'),{create:true});
    const initial=h.inspect('one');
    await h.invoke(f.call(policy,0,3));
    const [{body}]=h.history('one');
    const {output}=body;
    output.state.count=123;
    output.stateRoot=Transition.hashState(output.state);
    output.outputRoot=V.root('activity.output',{state:output.state,events:output.events,result:output.result});
    const falseRecord=History.entry(f.issuer,policy,initial,body);
    const expected=History.verifyRecord(policy,initial,falseRecord,p);
    assert.equal(expected.state.count,123);
    await assert.rejects(History.replay({policy,packages:[p],records:[falseRecord],expected,scheduler:f.scheduler}),
        /Independent replay rejected/);
});
test('language admission, phase scope, immutable reads and failed EMIT never escape the staging Activity',async t=>{
    const f=createFixture(t);
    for(const [i,[where,source]] of [
        ['WHEN',phase('return false;')],
        ['WHEN',phase('return true;',['proposal'])],
        ['PROPOSE',phase('state.count = 99; return {state: state, result: 1};',['state'])],
        ['VALIDATE',phase('return 1;')],
        ['REQUIRE',phase('return resources.ok;',['resources'])],
        ['EMIT',phase('return [{channel: "pay", payload: {amount: 12}}];')],
        ['EMIT',phase('return false;')],
        ['PROPOSE',phase('return {state:{count:1},result:context.key};',['context'])],
        ['PROPOSE',phase('return {state:{count:1},result:1.1};')],
        ['WHEN',phase('return Date.now();')],
        ['WHEN',phase('while(true){} return true;')],
        ['WHEN','/**\n * @safescript 2.1\n * @needs secret: Key\n */\nreturn true;']
    ].entries()) {
        const p=replace(counter(),'add',{[where]:source});
        const id='a'+i;
        f.host.install(p,p.cid);
        const policy=f.host.deploy(spec(p,f.owner,id),f.database(id),{create:true});
        await assert.rejects(f.host.invoke(f.call(policy,0)),undefined,'phase '+i);
        assert.equal(f.host.inspect(id).version,0);
        assert.deepEqual(f.host.history(id),[]);
    }
    for (const v of [-0,Infinity,1.5,2**53,Array(2),'\ud800',JSON.parse('{"__proto__":7}')])assert.throws(()=>V.canonical(v));
    assert.throws(()=>V.canonical('a'.repeat(40000)));
});
test('deny generic Drop compute and unapproved private inputs, bind one prepared projection and a verified object to WHEN',async t=>{
    const f=createFixture(t),h=f.host;
    const p=Package.build({name:'quotes',types:{quote:{initial:{price:0},methods:{look:method(
        phase('return {state:{price:reads.price},result:reads.price};',['reads']),
        {when:phase('return {price:resources.row.amount + resources.rate.extra};',['resources'])})}}}});
    h.install(p,p.cid);
    const baseline=spec(p,f.owner,'quote',{type:'quote',role:'client',environment:'device',visibility:'private',trust:'owner',
        resources:{look:['row','rate']},grants:{alice:{key:S.publicKey(f.owner),methods:['look'],resources:['row','rate']}}});
    const db=f.database('one');
    for(const change of [{role:'drop'},{role:'jet'},{trust:'replay'},{environment:'server'},
        {environment:'safebox',trust:'attested'},{visibility:'public'}])
        assert.throws(()=>h.deploy({...baseline,...change},db,{create:true}));
    const policy=h.deploy(baseline,db,{create:true});
    const data=f.database('tenant');
    data.exec("CREATE TABLE items (id INT PRIMARY KEY, amount INT, note TEXT);INSERT INTO items VALUES(4,12,'extra-private-column-765')");
    h.resources.database('row',data,{table:'items',primaryKey:'id',columns:['amount'],inputKey:'id'});
    const req=f.call(policy,0,1,{method:'look',input:{id:4}});
    await assert.rejects(h.invoke(req),/capability denied/);
    const bytes=Buffer.from('{"extra":5}');
    let count=0;
    h.resources.object('rate',V.cid(bytes),async()=>{count++;return bytes;});
    const result=await h.invoke(req);
    assert.equal(result.result,17);
    const records=h.history('quote');
    assert.deepEqual(records[0].body.frame.resources.row,{amount:12});
    assert.ok(!JSON.stringify(records).includes('extra-private-column'));
    data.exec('UPDATE items SET amount=80 WHERE id=4');
    const verified=await History.replay({policy,packages:[p],records,expected:result,scheduler:f.scheduler});
    assert.equal(verified.state.price,17);
    assert.equal(count,1,'replay performed live I/O');
    await f.stop();
    for(const entry of fs.readdirSync(f.dir,{recursive:true,withFileTypes:true}))if(entry.isFile()) {
        const buf=fs.readFileSync(path.join(entry.parentPath,entry.name));
        for (const value of ['extra-private-column-765',req.claim.sig,'"price":17'])assert.ok(!buf.includes(value));
    }
});
test('round-robin fairness, bounded overload and dead phase worker replacement',async t=>{
    const f=createFixture(t,{workers:1,maxPending:4,maxPerActivity:3});
    const order=[],s=f.scheduler;
    let resume;
    const add=(id,n)=>s.schedule(id,async w=>{
        order.push(n);
        if(n===1) await new Promise(r=>resume=r);
        return w.phase('EMIT',phase('return [];'),{});
    });
    const all=[add('hot',1),add('hot',2),add('hot',3)];
    await assert.rejects(add('hot',4),e=>e.status===429);
    all.push(add('cool',5));
    await assert.rejects(add('extra',6),e=>e.status===429);
    resume();await Promise.all(all);
    assert.deepEqual(order,[1,5,2,3]);
    await assert.rejects(s.schedule('kill',async w=>{
        const pending=w.phase('EMIT',phase('return [];'),{});
        w.proc.kill('SIGKILL');return pending;
    }));
    assert.deepEqual(await add('after',7),[]);
    assert.equal(s.stats().starts,2);
    assert.equal(s.stats().denied,2);
});
