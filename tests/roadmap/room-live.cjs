'use strict';
const assert=require('node:assert/strict');
const {setup}=require('./sdk-live.cjs');
const {native}=require('../support/cluster.cjs');
async function main() {
    const env=await setup(),{a,b,login}=env;
    const scripts=['js/room-yjs.generated.js','js/room-client.js'];
    const join=async p=>{
        await p.evaluate(async()=>{
            window.log=[];window.chat=[];window.states=[];
            window.editor=await SafecloudRoom.open(room,{onStatus:s=>states.push(s),onMessage:m=>chat.push(m),
                onError:e=>log.push({message:e.message,status:e.status})});
        });
        await p.waitForFunction(()=>editor.connected());
    };
    const text=async(p,value)=>p.waitForFunction(v=>editor.getText()===v,value,{timeout:15000});
    const flush=p=>p.evaluate(async()=>{await editor.flush();});
    const change=(p,value)=>p.evaluate(x=>editor.setText(x),value);
    const save=async(p,value)=>{await change(p,value);await flush(p);};
    const status=async p=>p.evaluate(()=>({text:editor.getText(),queue:editor.pending(),states:states.slice(-3),errors:log}));
    const acl=writeLevel=>a.evaluate(async writeLevel=>room.setAccess(
        {ofUserId:'bob',readLevel:35,writeLevel,adminLevel:0},(await room.read()).version),writeLevel);
    try {
        await Promise.all([login(a,scripts),login(b,scripts)]);
        await a.evaluate(()=>room.create({type:'Safecloud/room',title:'Design notes'}));
        await acl(20);
        await Promise.all([join(a),join(b)]);
        await assert.rejects(a.evaluate(()=>room.post({type:'Safecloud/yjs/v1',content:'d3Jvbmc=',instructions:'wrong'})),/400/);
        await save(a,'Morning 🌤');await text(b,'Morning 🌤');
        await b.evaluate(()=>editor.send('What about Thursday?'));
        await a.waitForFunction(()=>chat.length===1);
        assert.equal(await a.evaluate(()=>chat[0].byUserId),'bob');
        await b.context().setOffline(true);
        await b.waitForFunction(()=>!navigator.onLine);
        await change(b,'Morning 🌤 · Tea');
        assert.equal((await status(b)).queue,1);
        await save(a,'Plans · Morning 🌤');
        await b.context().setOffline(false);await b.waitForFunction(()=>navigator.onLine);
        await flush(b);
        const merged='Plans · Morning 🌤 · Tea';
        await Promise.all([text(a,merged),text(b,merged)]);
        // Simultaneous connected edits at opposite boundaries of the document.
        await Promise.all([change(a,'Monday · '+merged),change(b,merged+' · Coffee')]);
        await Promise.all([flush(a),flush(b)]);
        const both='Monday · '+merged+' · Coffee';
        await Promise.all([text(a,both),text(b,both)]);
        // Close the offline page before submission. The next authorized
        // session must load the encrypted, durable edit and rebase it.
        await b.context().setOffline(true);await b.waitForFunction(()=>!navigator.onLine);
        await change(b,both+' · Bring cups');
        await b.evaluate(()=>editor.close());
        assert.equal(await b.evaluate(async()=>{
            const row=(await indexedDB.databases()).find(x=>x.name.startsWith('Safecloud room '));
            const db=await new Promise(resolve=>{const req=indexedDB.open(row.name);req.onsuccess=()=>resolve(req.result);});
            const get=k=>new Promise(resolve=>{const q=db.transaction('pending').objectStore('pending').get(k);
                q.onsuccess=()=>resolve(q.result);});
            const key=await get('key'),box=await get('drafts');
            db.close();return !key.extractable&&box.iv.length===12&&box.data.byteLength>16;
        }),true);
        await env.stop();await env.start();await b.context().setOffline(false);
        await login(a,scripts);await join(a);
        await text(a,both);
        await login(b,scripts);await join(b);await flush(b);
        await Promise.all([text(a,both+' · Bring cups'),text(b,both+' · Bring cups')]);
        assert.equal((await status(b)).queue,0);
        await acl(10);await flush(b);
        await assert.rejects(change(b,'must be refused'),/read-only/);
        await assert.rejects(b.evaluate(()=>room.post({type:'Streams/chat/message',content:'disallowed'})),/403/);
        await a.evaluate(async()=>room.setAccess({ofUserId:'bob',remove:true},(await room.read()).version));
        await b.waitForFunction(()=>!editor.connected());
        await save(a,'Only Alice');
        await assert.rejects(b.evaluate(()=>room.query()),/403/);
        assert.equal((await status(b)).text,both+' · Bring cups');
        assert.deepEqual(env.errors,[]);
        console.log(JSON.stringify({native,profiles:2,backend:'SafeDB',concurrent:true,offline:true,restart:true,
            encryptedPending:true,readOnly:true,revoked:true,updates:await a.evaluate(async()=>
                (await room.query({type:'Safecloud/yjs/v1'})).messages.length)}));
    } catch(e) {
        for(const p of [a,b])console.error(await status(p).catch(()=>({errors:env.errors})));
        throw e;
    } finally {await env.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
