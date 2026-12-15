'use strict';
// Run inside a private, NIC-less ARM64 VM from the extracted release archive.
// No cross-architecture wrapper or host data path is available to the apps.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {spawn,execFileSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {once}=require('node:events');
const {Scheduler}=require('../../classes/Safecloud/Activities/Scheduler');
const version=require('../../package.json').version;
const root='/opt/Safecloud/safecloud-';

async function until(fn) {
    for(let i=0;i<200;i++) {
        const value=await fn();
        if(value)return value;
        await delay(200);
    }
    throw Error('ARM guest startup timed out');
}
async function evaluate(client) {
    const scheduler=new Scheduler({native:client,workers:1,startupMs:45000,phaseMs:10000});
    try {
        const phase=(step,env)=>scheduler.schedule('counter',w=>w.phase(step,
            fs.readFileSync('counter/'+step.toLowerCase()+'.safe','utf8'),env));
        const input={delta:7};
        const reads=await phase('WHEN',{state:{count:5}});
        assert.deepEqual(reads,{before:5});
        assert.equal(await phase('VALIDATE',{input}),true);
        const proposal=await phase('PROPOSE',{reads,input});
        assert.deepEqual(proposal,{state:{count:12},result:{count:12}});
        assert.equal(await phase('REQUIRE',{proposal}),true);
        assert.deepEqual(await phase('EMIT',{}),[]);
        console.log('ARM64 packaged worker evaluated all five counter phases');
    } finally { await scheduler.close(); }
}
async function run() {
    assert.equal(process.arch,'arm64');
    assert.equal(process.getuid(),1000);
    assert.equal(process.versions.node,'22.21.1');
    for(const kind of ['jet','client']) {
        const got=execFileSync(root+kind,['--version'],{encoding:'utf8'}).trim();
        assert.equal(got,'safecloud-'+kind+' '+version);
        const notices=execFileSync(root+kind,['--licenses'],{encoding:'utf8',maxBuffer:4096*1024});
        assert.ok(notices.includes('GNU AFFERO GENERAL PUBLIC LICENSE') &&
            notices.includes('Node.js '+process.versions.node));
    }
    assert.match(execFileSync(root+'jet',['--check-addons'],{encoding:'utf8'}),/linux-arm64/);
    console.log('ARM64 versions, license notices and embedded native addons verified');
    await evaluate(root+'client');
    const app=spawn(root+'client',['--no-open','--port','0','--data-dir','Fresh profile'],
        {stdio:['ignore','pipe','pipe']});
    let output='';
    app.stdout.on('data',b=>output+=b);
    app.stderr.resume();
    try {
        const launch=await until(()=>{
            if(app.exitCode!==null)throw Error('Client stopped during startup');
            return output.match(/Open (http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]{64})/)?.[1];
        });
        const origin=new URL(launch).origin;
        assert.equal((await fetch(origin+'/api/status')).status,401);
        let session;
        async function request(endpoint,method='GET',body={},code=200) {
            const headers={Origin:origin,'Content-Type':'application/json'};
            if(session)headers['X-Safecloud-Session']=session;
            const r=await fetch(origin+'/api/'+endpoint,{method,headers,body:method==='POST'?JSON.stringify(body):undefined});
            assert.equal(r.status,code,endpoint);
            return r.json();
        }
        session=(await request('session','POST',{token:launch.split('#')[1]})).session;
        assert.ok(session);
        const state=await request('status');
        assert.equal(state.jet.state,'disabled');
        assert.equal(state.network.state,'idle');
        console.log('ARM64 Client authenticated and fresh profile stayed local');
        await request('apps/tally/open','POST');
        const tally=await request('apps/tally/verify','POST');
        assert.equal(tally.transitions,0);
        await request('apps/tally/stop','POST');
        console.log('ARM64 private Tally package opened, verified and stopped');
        await request('jet/start','POST',{},202);
        const jet=await until(async()=>{
            const j=(await request('status')).jet;
            if(j.state==='error')throw Error(j.error);
            return j.state==='running'&&j.url;
        });
        assert.equal(new URL(jet).hostname,'127.0.0.1');
        assert.equal((await fetch(jet+'/desktop/index.html')).status,404);
        assert.equal((await (await fetch(jet+'/Safecloud/api/status')).json()).version,version);
        await request('drop/start','POST');
        const {drop}=await request('status');
        assert.equal(drop.state,'running');
        assert.equal(drop.objects,1);
        assert.ok(drop.used>0 && drop.verifiedAt);
        console.log('ARM64 optional Jet and Drop completed an authenticated storage round trip');
        await request('jet/stop','POST');
        await assert.rejects(fetch(jet));
        const done=once(app,'exit');
        await request('quit','POST');
        assert.deepEqual(await done,[0,null]);
        await assert.rejects(fetch(origin));
        console.log('ARM64 Client stopped both roles and closed its own listener');
    } finally { if(app.exitCode===null)app.kill('SIGKILL'); }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
