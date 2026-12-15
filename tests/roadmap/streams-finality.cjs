'use strict';
// Two real WebAuthn users, a trusted loopback Streams Jet and four independent
// finality Jets. No application values or bearer/session material in votes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {cluster,until,native}=require('../support/cluster.cjs');
const {voters}=require('../support/voters.cjs');
const {profiles}=require('../support/passkeys.cjs');
const {launch}=require('../browser-launcher.cjs');
const Store=require('../../classes/Safecloud/Streams/SecureStore');
const {verifyStream}=require('../../classes/Safecloud/Streams/Bridge');
const c=cluster('sc-stream-proof-');
let node,browser,network;
async function run() {
    network=await voters(c);
    node=await c.create('streams');
    await c.start(node);
    browser=await launch();
    const origin='http://localhost:'+node.port;
    const resource={publisherId:'alice',streamName:'chat/main'};
    const scope={...resource,operations:['stream.create','stream.access','stream.subscribe','stream.message','stream.read']};
    const {profile,login,credential,socket,mutate,claim,submit,ok,read}=profiles(browser,origin,scope);
    const a=await profile(),b=await profile();
    const ac=await credential(a,'alice'),bc=await credential(b,'bob');
    await c.stop(node.process);
    const adapter=require('../../classes/Safecloud/Streams/SafeDBStore').factory(Store.schema);
    adapter.initialize(node.cwd);
    const s=Store.open(node.cwd,{backend:'safedb'});
    const receiptKey=s.publicKey;s.close();
    const {authorSeed,peers,anchor,genesis}=network;
    const authorFile=path.join(c.dir,'author'),keyFile=path.join(c.dir,'log');
    fs.writeFileSync(authorFile,authorSeed.toString('hex'),{mode:0o600});
    fs.writeFileSync(keyFile,crypto.randomBytes(32).toString('hex'),{mode:0o600});
    const pin={...resource,receiptKey,audience:origin+'/Safecloud/identity',anchor,genesis};
    const witness={...resource,receiptKey,peers,anchor,genesis,authorFile,keyFile,delivery:'final-only'};
    const config={identity:{enabled:true,origin,allowLoopbackHttp:true,sessionSeconds:300,users:[
        {userId:'alice',credentials:[ac],scopes:[scope]},{userId:'bob',credentials:[bc],scopes:[scope]}]},
        secureStreams:{enabled:true,backend:'safedb',witnesses:[witness]}};
    async function start() {
        await c.start(node,config);
        await Promise.all([login(a,ac),login(b,bc)]);
    }
    await start();
    const status=async()=> (await read(a,'finality')).body.slots;
    const wait=async n=>until(async()=>(await status())?.finalized===n,90000);
    const independent=async n=>until(async()=>{
        const results=await Promise.all(network.nodes.map(async v=>{
            const r=await fetch(v.url+'/intercloud/finality/'+anchor.activity);
            return r.json();
        }));
        const good=results.filter(s=>s.slot===n);
        if(good.length>=3 && good.every(s=>s.previous===good[0].previous)) {
            const {slot,previous,activity}=good[0];return {slot,previous,activity};
        }
    });
    const versioned=(p,v)=>p.evaluate(async v=>{
        const r=await fetch('/Streams/proof?publisherId=alice&streamName=chat%2Fmain&version='+v,
            {headers:{Authorization:'Bearer '+token}});
        return {status:r.status,data:(await r.json()).slots};
    },v);
    const create={type:'Streams/chat',title:'Private',content:'',attributes:{},readLevel:0,writeLevel:0,adminLevel:0,inheritAccess:[]};
    const msg={type:'Streams/chat/message',content:'confidential-bcf0281742',instructions:''};
    const access={ofUserId:'bob',readLevel:35,writeLevel:20,adminLevel:0};
    const one=ok(await mutate(a,'stream.create',null,create),1);
    assert.equal(one.finality.state,'provisional');
    ok(await mutate(a,'stream.access',1,access),2);
    ok(await mutate(b,'stream.subscribe',2,{}),3);
    await wait(3);
    await socket(b);
    await network.stop(2);await network.stop(3);
    const grant=await a.evaluate(async target=>session.delegate(target,{publisherId:'alice',streamName:'chat/main',
        operation:'stream.message'}),await b.evaluate(()=>session.session));
    const intent=await claim(b,'stream.message',3,msg,grant);
    const result=ok(await submit(b,'stream.message',intent,msg,grant),4);
    assert.equal(result.finality.delivery,'final-only');
    await until(async()=>(await status()).blocked);
    assert.equal((await read(b,'messages')).body.slots.messages.length,0);
    assert.equal((await versioned(b,4)).status,409);
    assert.equal(await b.evaluate(()=>events.length),0);
    await c.stop(node.process,'SIGKILL');
    await start();
    await socket(b);
    await network.start(2);await network.start(3);
    await wait(4);
    console.log('PASS recovered four certified decisions after partition');
    await b.waitForFunction(()=>confirmed.some(x=>x.version===4) && events.length===1);
    assert.equal(await b.evaluate(()=>events[0].content),msg.content);
    const expected=await independent(4);
    const proof=(await read(a,'proof')).body.slots;
    assert.equal((await read(b,'proof')).status,403);
    assert.equal((await versioned(b,2)).status,403);
    const selective=await verifyStream((await versioned(b,4)).data,pin,expected);
    assert.deepEqual(selective.events[0].grant,grant);
    const verified=await verifyStream(proof,pin,expected);
    assert.equal(verified.fullHistory,true);
    assert.deepEqual(verified.events[3].intent,intent);
    assert.equal(verified.events[3].message.byUserId,'bob');
    for(const mutate of [x=>x.events.reverse(),x=>x.events[3].intent.stm.byUserId='alice',
        x=>x.events[3].payload.content='tamper',x=>x.opening[3].salt='a'.repeat(64),
        x=>x.certificates[2].proposal.record.body.sequence=4]) {
        const copy=structuredClone(proof);mutate(copy);
        await assert.rejects(verifyStream(copy,pin,expected));
    }
    await assert.rejects(verifyStream(proof,{...pin,audience:'wrong'},expected));
    await assert.rejects(verifyStream(proof,pin));
    console.log('PASS final-only delivery, independent full and selective verification, SIGKILL and pending quorum recovery');
    await c.stop(node.process);
    witness.delivery='provisional';
    await start();await wait(4);
    await socket(b);
    await network.stop(2);await network.stop(3);
    ok(await mutate(a,'stream.message',4,msg),5);
    await b.waitForFunction(()=>events.length===1);
    await until(async()=>(await status()).blocked);
    assert.equal(await b.evaluate(()=>confirmed.length),0);
    ok(await mutate(a,'stream.access',5,{...access,readLevel:0,writeLevel:0}),6);
    await b.waitForFunction(()=>!sock.connected);
    assert.equal((await versioned(b,4)).status,403);
    await network.start(2);await network.start(3);
    await wait(6);
    assert.equal(await b.evaluate(()=>confirmed.length),0);
    const fresh=await independent(6);
    await assert.rejects(verifyStream(proof,pin,fresh),/Stale/);
    const final=await verifyStream((await read(a,'proof')).body.slots,pin,fresh);
    assert.equal(final.events[4].message.prev_hash,verified.events[3].message.hash);
    for (const v of network.nodes) {
        for (const entry of fs.readdirSync(v.cwd,{recursive:true,withFileTypes:true})) {
            if (!entry.isFile()) continue;
            const data=fs.readFileSync(path.join(entry.parentPath,entry.name));
            for (const str of [msg.content,'chat/main',intent.sig,intent.stm.sessionId,grant.sig,receiptKey])
                assert.equal(data.includes(str),false,'Private data reached a watcher');
        }
    }
    console.log(JSON.stringify({native,watchers:4,slots:6,users:2,
        passed:'provisional notification, ACL revocation before certification, stale proof rejection, no stream payloads at watchers'}));
}
run().catch(e=>{console.error(node?.process?.log.slice(-900),e);process.exitCode=1;})
.finally(async()=>{await browser?.close();network?.close();await c.close();});
