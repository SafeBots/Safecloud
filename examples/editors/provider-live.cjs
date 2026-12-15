'use strict';
// Requires the signed Streams test harness and a loopback-only disposable Jet.
const assert = require('node:assert/strict');
const {createHash,randomBytes} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {setup} = require('../../tests/roadmap/sdk-live.cjs');

// Optional external fixture. Use the actual host methods with just the Q.Tool
// registration and event shims. Never fetch or run unpinned vendor code.
function editorsTool() {
    const arg = process.argv.find(x => x.startsWith('--editors-tool='));
    if (!arg) return;
    const source = readFileSync(arg.slice('--editors-tool='.length),'utf8').replaceAll('\r\n','\n');
    assert.equal(createHash('sha256').update(source).digest('hex'),
        '5f1f3c5b59904d12cda34e79633f617aaacc74141956a129f6faf3bc5f8b7d23','Unexpected Editors document tool');
    return source;
}

async function prepare(env, page, raw, source) {
    await env.login(page,['js/room-yjs.generated.js']);
    await page.addScriptTag({path:join(__dirname,'Safecloud5YjsProvider.js')});
    if (source) {
        await page.evaluate(() => {
            window.Q = {Event:class {},handle:(fn,tool,args)=>fn.apply(tool,args),
                Tool:{define:(name,init,opts,methods)=>{
                    if (name === 'Editors/document') window.hostMethods = methods;
                }}};
        });
        await page.addScriptTag({content:source});
        assert.equal(await page.evaluate(() => typeof window.hostMethods?.connectStream),'function');
    }
    await page.evaluate(async bytes => {
        window.hooksFor = async bytes => Safecloud5YjsProvider.aesGcm(await crypto.subtle.importKey(
            'raw',new Uint8Array(bytes),'AES-GCM',false,['encrypt','decrypt']));
        window.hooks = await hooksFor(bytes);
        window.attachEditor = async (readOnly = false) => {
            const {publisherId,streamName} = room.resource;
            const options = {jetUrl:location.origin,publisherId,streamName,...hooks};
            window.events = {synced:0,confirmed:[],errors:[],unknown:0};
            const synced = () => events.synced++;
            // Exactly the arguments and registration order of connectStream.
            window.SafecloudYjsProvider = Safecloud5YjsProvider.forRoom(room,{readOnly});
            if (window.hostMethods) {
                window.tool = {...hostMethods,state:{userId:room.userId,onSync:synced}};
                tool.connectStream(options);
                window.editor = tool.provider();
            } else {
                window.editor = new SafecloudYjsProvider(new Y.Doc(),{...options,userId:room.userId});
                editor.connect();
                editor.on('synced',synced);
            }
            editor.on('error',e=>events.errors.push(e.status || e.message))
                .on('confirmed',r=>events.confirmed.push(r.ordinal))
                .on('unconfirmed',()=>events.unknown++);
            window.notes = editor.ydoc.getText('notes');
            window.fields = editor.ydoc.getMap('metadata');
            await editor.ready;
        };
        window.closeEditor = () => {
            if (window.tool) tool.teardown();
            else { editor.disconnect(); editor.ydoc.destroy(); }
        };
    },raw);
}

module.exports = async function providerTrial() {
    const source = editorsTool();
    const raw = [...randomBytes(32)];
    const env = await setup();
    const {a,b} = env;
    const both = fn => Promise.all([a,b].map(fn));
    const connect = async page => {
        await page.evaluate(() => attachEditor());
        await page.waitForFunction(() => editor.connected && events.synced > 0);
    };
    const access = writeLevel => a.evaluate(async level => room.setAccess({
        ofUserId:'bob',readLevel:35,writeLevel:level,adminLevel:0
    },(await room.read()).version),writeLevel);
    const count = () => a.evaluate(async () => (await room.read()).messageCount);
    const state = async () => {
        const values = await both(p => p.evaluate(async () => {
            await editor.flush(); await editor.sync();
            return {text:notes.toString(), fields:fields.toJSON(),pending:editor.pending,errors:events.errors};
        }));
        assert.deepEqual(values[0],values[1]);
        assert.equal(values[0].pending,0);
        assert.deepEqual(values[0].errors,[]);
        return values[0];
    };
    const clear = 'Blue jay, 青い鳥';
    const sent = [], frames = [];
    for (const p of [a,b]) {
        p.on('request',r => {
            if (r.url() === env.origin+'/Streams/message' && r.method() === 'POST') sent.push(r.postData());
        });
        p.on('websocket',ws=>ws.on('framesent',f=>frames.push(String(f.payload))));
    }
    try {
        await both(p => prepare(env,p,raw,source));
        await a.evaluate(() => room.create({type:'Safecloud/docs/document',title:'Private test'}));
        await access(20);
        for (const bad of [{userId:'bob'},{streamName:'other'},{jetUrl:'https://invalid.example'},
                           {encryptUpdate:null},{decryptUpdate:null}]) {
            await assert.rejects(a.evaluate(opts => {
                new Safecloud5YjsProvider(new Y.Doc(),{room,...hooks,...opts});
            },bad),/scope|encryptUpdate/);
        }
        await both(connect);
        assert.equal(await count(),0);
        await a.evaluate(s => notes.insert(0,s),clear);
        await b.waitForFunction(s => notes.toString() === s,clear);
        await a.waitForFunction(() => events.confirmed.length === 1);
        assert.equal((await state()).text,clear);
        assert.equal(await count(),1);
        assert.equal(sent.length,1);
        console.log('PASS encrypted live Y.Doc, signed confirmation and no echo using',
            source ? 'pinned Editors/document host methods' : 'the Editors/document constructor contract');

        // Both edits precede receipt of the other one.
        await both((p,i) => p.evaluate(text => {
            editor.disconnect(); notes.insert(0,text);
            if (editor.pending !== 1 || editor.connected) throw Error('Offline draft missing');
        },i ? 'BETA' : 'ALPHA'));
        assert.equal(await count(),1);
        await both(p => p.evaluate(async () => {
            editor.connect().connect(); await editor.ready; await editor.flush();
        }));
        await both(p=>p.waitForFunction(()=>editor.connected));
        const merged = await state();
        assert(['ALPHABETA','BETAALPHA'].includes(merged.text.slice(0,-clear.length)));
        assert.equal(await count(),3);
        await b.evaluate(() => editor.disconnect());
        await a.evaluate(async () => {
            editor.ydoc.transact(() => { fields.set('topic','private birds'); notes.delete(0,1); });
            await editor.flush();
        });
        assert.equal(await b.evaluate(() => fields.has('topic')),false);
        await b.evaluate(async () => { editor.connect(); await editor.ready; });
        assert.deepEqual((await state()).fields,{topic:'private birds'});
        assert.equal(await count(),4);
        console.log('PASS concurrent insertions, offline drafts, cursor reconnect, Y.Map and Y.Text deletion');

        // Discard the HTTP reply after the Jet has durably accepted the append.
        // Only the signed watch/query result can now confirm the change.
        let intercepted = 0;
        await a.route('**/Streams/message',async route => {
            const response = await route.fetch();
            intercepted = response.status();
            await route.abort('failed');
        },{times:1});
        await a.evaluate(async () => {
            fields.set('received',true);
            fields.set('sameBatch',true);
            await editor.flush();
        });
        assert.equal(intercepted,200);
        const replay = await state();
        assert.equal(replay.fields.received,true);
        assert.equal(replay.fields.sameBatch,true);
        assert.equal(await count(),5);
        assert.equal(await a.evaluate(() => events.confirmed.filter(n=>n===5).length),1);
        // A manual save can overlap another caller and the batching timer.
        // Hold the only POST past the automatic save interval. Both callers
        // must hear the rejection, but observers see one unresolved attempt.
        const before = sent.length;
        await a.route('**/Streams/message',async route => {
            await new Promise(resolve => setTimeout(resolve,160));
            await route.abort('failed');
        },{times:1});
        const missing = await a.evaluate(async () => {
            fields.set('discarded',true);
            const calls = await Promise.allSettled([editor.flush(),editor.flush()]);
            return {
                results:calls.map(c => c.status === 'rejected' && c.reason.unconfirmed === true),
                draft:fields.get('discarded'), pending:editor.pending, warnings:events.unknown
            };
        });
        assert.deepEqual(missing,{results:[true,true],draft:true,pending:1,warnings:1});
        assert.equal(sent.length,before+1);
        // An explicit later request is a new check against signed history.
        // The original message must never be posted twice.
        await assert.rejects(a.evaluate(() => editor.flush()),/No signed confirmation/);
        assert.deepEqual(await a.evaluate(() => [editor.pending,events.unknown]),[1,2]);
        assert.equal(sent.length,before+1);
        assert.equal(await count(),5);
        // This test explicitly discards its unconfirmed local change.
        await a.evaluate(() => closeEditor());
        await connect(a);
        assert.equal(await a.evaluate(() => fields.has('discarded')),false);
        console.log('PASS lost response recovered from signed history, uncertain write held without a duplicate POST');

        await b.context().setOffline(true);
        try {
            await b.waitForFunction(() => !navigator.onLine);
            await assert.rejects(b.evaluate(async () => {
                fields.set('cached',true); await editor.flush();
            }),/Offline/);
            await a.evaluate(async () => { fields.set('other',true); await editor.flush(); });
            assert.equal(await count(),6);
            assert.equal(await b.evaluate(() => editor.pending),1);
        } finally { await b.context().setOffline(false); }
        await a.waitForFunction(() => fields.has('cached'));
        await b.waitForFunction(() => fields.has('other') && editor.pending === 0);
        assert.equal(await count(),7);
        console.log('PASS browser network interruption, catch-up and queued edits after reconnect');
        await a.evaluate(async () => {
            for (let i=0; i<27; i++) { fields.set('revision',i); await editor.flush(); }
        });
        const saved = await state();
        assert.equal(saved.fields.revision,26);
        assert.equal(await count(),34);
        await both(async p => {
            await p.evaluate(() => closeEditor());
            await assert.rejects(p.evaluate(() => { editor.connect(); }), /destroyed/);
        });
        await env.stop();
        await env.start();
        await both(p => prepare(env,p,raw,source));
        await both(connect);
        assert.deepEqual(await state(),saved);
        assert.equal(await count(),34);
        console.log('PASS fresh passkey sessions after Jet restart and verified replay across two pages');

        assert.deepEqual(await b.evaluate(async () => {
            const wrong = await hooksFor(crypto.getRandomValues(new Uint8Array(32)));
            const instance = new Safecloud5YjsProvider(new Y.Doc(),{room,readOnly:true,...wrong});
            try { instance.connect(); await instance.ready; return false; }
            catch (e) { return [!!instance.error,instance.synced,instance.ydoc.getText('notes').length]; }
            finally { instance.destroy(); }
        }),[true,false,0]);
        for (const [mode,reason] of [['identity',/authenticated binary/],['mismatch',/round-trip/],['oversize',/exceeds/]]) {
            await assert.rejects(a.evaluate(async mode => {
                let sealing = false;
                const instance = new Safecloud5YjsProvider(new Y.Doc(),{room,...hooks,
                    ...(mode === 'identity' ? {encryptUpdate:async bytes=>bytes} : {}),
                    ...(mode === 'mismatch' ? {decryptUpdate:async (box,context) =>
                        sealing ? new Uint8Array(0) : hooks.decryptUpdate(box,context)} : {})});
                try {
                    instance.connect(); await instance.ready;
                    sealing = true;
                    instance.ydoc.getText('notes').insert(0,mode==='oversize'?'x'.repeat(6200):'unsafe');
                    await instance.flush();
                } finally { instance.destroy(); }
            },mode),reason);
        }
        assert.equal(await count(),34);
        console.log('PASS rejected missing hooks, mismatched scope, wrong key, plaintext return and oversize update');

        await access(10); // may still subscribe, cannot post
        await assert.rejects(b.evaluate(async () => { notes.insert(0,'denied'); await editor.flush(); }), /403/);
        assert.deepEqual(await b.evaluate(() => [events.errors,editor.pending]),[[403],1]);
        await b.evaluate(() => closeEditor());
        await access(0);
        const version = await a.evaluate(async () => (await room.read()).version);
        await assert.rejects(b.evaluate(() => attachEditor()),/requested document mode/);
        await b.evaluate(async () => { closeEditor(); await attachEditor(true); });
        assert.equal(await a.evaluate(async () => (await room.read()).version),version);
        await a.evaluate(async () => { fields.set('readers',true); await editor.flush(); });
        await b.evaluate(() => editor.sync());
        assert.equal((await state()).fields.readers,true);
        await assert.rejects(b.evaluate(async () => { notes.insert(0,'blocked'); await editor.flush(); }),/read-only/);
        assert.equal(await count(),35);
        assert(!sent.some(body=>body.includes(clear) || body.includes('private birds')));
        assert(!frames.some(frame=>frame.includes('Streams/ephemeral')));
        assert.deepEqual(env.errors,[]);
        await both(p=>p.evaluate(()=>closeEditor()));
        console.log('PASS revoked write blocked, explicit read-only replay, no plaintext awareness');
    } finally { await env.close(); }
};
