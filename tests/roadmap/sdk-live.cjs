'use strict';
const assert=require('node:assert/strict');
const {cluster,native}=require('../support/cluster.cjs');
const {launch}=require('../browser-launcher.cjs');
const {profiles}=require('../support/passkeys.cjs');
const Store=require('../../classes/Safecloud/Streams/SecureStore');
const SafeDB=require('../../classes/Safecloud/Streams/SafeDBStore');
const I=require('../../web/js/identity-protocol');
const scope={publisherId:'alice',streamName:'projects/morning',operations:I.operations};
async function setup({page='Drop'}={}) {
    const c=cluster('sdk-'),browser=await launch();
    const jet=await c.create('room');
    const origin='http://localhost:'+jet.port;
    const {profile,credential}=profiles(browser,origin,scope);
    const close=async()=>{await browser.close();await c.close();};
    try {
        await c.start(jet);
        const [a,b]=await Promise.all([profile(),profile()]);
        const [alice,bob]=await Promise.all([credential(a,'alice'),credential(b,'bob')]);
        await c.stop(jet.process);
        SafeDB.factory(Store.schema).initialize(jet.cwd);
        const store=Store.open(jet.cwd,{backend:'safedb'});
        const receiptKey=store.publicKey;store.close();
        const identity={enabled:true,origin,allowLoopbackHttp:true,sessionSeconds:600,
            users:[{userId:'alice',credentials:[alice],scopes:[scope]},{userId:'bob',credentials:[bob],scopes:[scope]}]};
        const start=()=>c.start(jet,{identity,secureStreams:{enabled:true,backend:'safedb',rateLimit:512}});
        await start();
        const errors=[];
        for(const p of [a,b])p.on('pageerror',e=>errors.push(e.message));
        const login=async(p,extra=[])=>{
            await p.goto(origin+'/'+page);
            for(const src of ['js/ocp.js','js/identity-protocol.js','js/identity-client.js','socket.io.js',
                'js/safecloud-sdk.js',...extra])await p.addScriptTag({url:origin+'/'+src});
            const credentialId=p===a?alice.id:bob.id;
            await p.evaluate(async opts=>{window.room=await SafecloudSDK.login(opts);},{credentialId,scope,receiptKey});
        };
        return {origin,a,b,alice,bob,login,close,start,stop:()=>c.stop(jet.process,'SIGKILL'),errors,scope,receiptKey};
    } catch(e){await close();throw e;}
}
async function main() {
    const env=await setup(),{a,b,login,close}=env;
    try {
        await Promise.all([login(a),login(b)]);
        await a.evaluate(()=>room.create({title:'Morning',type:'Streams/chat'}));
        await assert.rejects(b.evaluate(()=>room.read()),/403/);
        await a.evaluate(()=>room.setAccess({ofUserId:'bob',readLevel:35,writeLevel:20,adminLevel:0},1));
        assert.equal(await b.evaluate(async()=>(await room.read()).writeLevel),20);
        await assert.rejects(b.evaluate(()=>room.setAccess({ofUserId:'bob',readLevel:40,writeLevel:40,adminLevel:0},2)),/403/);
        const listen=p=>p.evaluate(async()=>{
            window.rows=[];window.updates=[];window.signals=[];window.fail=[];
            window.live=await room.watch(ms=>rows.push(...ms),{onError:e=>fail.push(e.message),
                onStatus:s=>updates.push(s),onEphemeral:m=>signals.push(m)});
        });
        await Promise.all([listen(a),listen(b)]);
        for(const p of [a,b])await p.waitForFunction(()=>live.connected());
        const target=await b.evaluate(()=>room.session);
        const grant=await a.evaluate(target=>room.delegate(target,'stream.message',{seconds:25}),target);
        const message=await b.evaluate(async grant=>(await room.post({type:'Streams/chat/message',content:'Hello from Bob'},{grant})).message,grant);
        await a.waitForFunction(()=>rows.length===1);
        assert.deepEqual(await a.evaluate(()=>rows[0]),message);
        assert.equal(message.publisherId,'alice');assert.equal(message.byUserId,'bob');
        assert.equal(message.intent.stm.sessionId,target.sessionId);
        assert.equal(message.intent.exp,grant.exp);assert.ok(message.intent.exp<target.exp);
        await assert.rejects(a.evaluate(()=>SafecloudSDK.verifyMessage({...rows[0],content:'wrong'},room.resource)));
        await assert.rejects(a.evaluate(()=>SafecloudSDK.verifyMessage(rows[0],{...room.resource,receiptKey:'0'.repeat(64)})));
        await a.evaluate(()=>room.revokeGrant(rows[0].grant));
        await assert.rejects(b.evaluate(g=>room.post({type:'Streams/chat/message',content:'revoked'},{grant:g}),grant),/403/);
        await b.evaluate(()=>live.ephemeral({typing:true}));
        await a.waitForFunction(()=>signals.length===1);
        const both=await Promise.all([a,b].map(p=>p.evaluate(()=>room.post({type:'Streams/chat/message',content:room.userId}))));
        assert.equal(new Set(both.map(m=>m.version)).size,2);
        await a.waitForFunction(()=>rows.length===3);
        const filtered=await a.evaluate(async()=>{
            const first=await room.query({limit:1});
            const next=await room.query({cursor:first.cursor,type:'Streams/chat/message',byUserId:'bob'});
            return next.messages.map(x=>x.content);
        });
        assert.deepEqual(filtered,['bob']);
        await a.evaluate(async()=>room.setAccess({ofUserId:'bob',remove:true},(await room.read()).version));
        await b.waitForFunction(()=>!live.connected());
        await assert.rejects(b.evaluate(()=>room.query()),/403/);
        await a.evaluate(()=>room.post({type:'Streams/chat/message',content:'private'}));
        await a.waitForFunction(()=>rows.length===4);assert.equal(await b.evaluate(()=>rows.length),3);
        await a.evaluate(()=>room.logout());
        await assert.rejects(a.evaluate(()=>room.read()),/closed/i);
        assert.deepEqual(env.errors,[]);
        console.log(JSON.stringify({native,users:2,messages:4,passkeys:true,signed:true,filtered:true,
            race:true,delegated:true,revoked:true,backend:'SafeDB'}));
    } finally {await close();}
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
module.exports={setup};
