'use strict';
// Isolate scheduling from the network. The browser trial in examples/editors
// covers the real Jet, signed history, watch channel and their permissions.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');
const Y = require('yjs');

const file = join(__dirname, '../../examples/editors/Safecloud5YjsProvider.js');
const code = readFileSync(file, 'utf8');
async function setup() {
    const window = Object.assign(new EventTarget(), {Y, isSecureContext:true});
    const timers = new Map();
    let sequence = 0;
    runInNewContext(code, {
        window, navigator:{onLine:true}, crypto, CryptoKey, DOMException, TypeError,
        TextEncoder, Uint8Array, btoa, atob, clearInterval, reportError:assert.fail,
        setTimeout(fn) { timers.set(++sequence,fn); return sequence; },
        clearTimeout(id) { timers.delete(id); }
    }, {filename:file});
    const Provider = window.Safecloud5YjsProvider;
    const started = Promise.withResolvers(), outcome = Promise.withResolvers();
    const observations = {posts:0, syncs:0, warnings:0, confirmed:0, errors:0};
    const room = {
        userId:'editor', resource:{publisherId:'owner',streamName:'document'},
        session:{sessionId:'local',scope:{operations:['stream.read','stream.message','stream.subscribe']}},
        read:async () => ({type:'Safecloud/docs/document',readLevel:35,writeLevel:20}),
        async watch() {
            return {connected:()=>true, stop(){}, async sync(){ observations.syncs++; }};
        },
        query:async () => assert.fail('Writer should use its live cursor'),
        async post(envelope) {
            observations.posts++;
            started.resolve(envelope);
            return outcome.promise;
        }
    };
    const doc = new Y.Doc();
    const key = await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    const provider = new Provider(doc, {room,...Provider.aesGcm(key)});
    provider.on('unconfirmed', () => observations.warnings++)
        .on('confirmed', () => observations.confirmed++)
        .on('error', () => observations.errors++);
    provider.connect();
    await provider.ready;
    const note = doc.getText('draft');
    note.insert(0,'Keep this edit');
    assert.equal(timers.size,1);
    const fire = () => {
        for (const [key,callback] of [...timers]) {
            timers.delete(key);
            callback();
        }
    };
    return {provider,doc,note,timers,fire,observations,started:started.promise,outcome};
}

for (const automatic of [false,true]) {
    for (const waiting of [1,2,8]) {
        test((automatic?'timer first':'manual first')+', '+waiting+' waiting', {timeout:10000}, async t => {
            const x = await setup();
            t.after(() => x.doc.destroy());
            if (automatic) x.fire();
            const responses = Promise.allSettled(Array.from({length:waiting},() => x.provider.flush()));
            await x.started;
            const scheduled = x.timers.size;
            x.fire();
            x.outcome.reject(new TypeError('No response'));
            const calls = await responses;
            assert.ok(calls.every(c => c.status === 'rejected' && c.reason.unconfirmed));
            assert.deepEqual(x.observations,{posts:1,syncs:1,warnings:1,confirmed:0,errors:0});
            assert.equal(scheduled,0,'An explicit flush left an automatic save scheduled');
            assert.equal(x.provider.pending,1);
            assert.equal(x.note.toString(),'Keep this edit');
            await assert.rejects(x.provider.flush(), {unconfirmed:true});
            assert.deepEqual(x.observations,{posts:1,syncs:2,warnings:2,confirmed:0,errors:0});
            assert.equal(x.timers.size,0);
            assert.equal(x.provider.pending,1);
            assert.equal(x.note.toString(),'Keep this edit');
        });
    }
}

test('one receipt satisfies concurrent callers', {timeout:10000}, async t => {
    const x = await setup();
    t.after(() => x.doc.destroy());
    const complete = Promise.all([x.provider.flush(),x.provider.flush()]);
    const envelope = await x.started;
    x.outcome.resolve({message:{...envelope,byUserId:'editor',intent:{stm:{sessionId:'local'}},
        ordinal:1,hash:'test-only'}});
    await complete;
    x.fire();
    assert.equal(x.provider.pending,0);
    assert.deepEqual(x.observations,{posts:1,syncs:0,warnings:0,confirmed:1,errors:0});
});

test('access denial is terminal, with one error and the local edit still present', {timeout:10000}, async t => {
    const x = await setup();
    t.after(() => x.doc.destroy());
    const denied = Promise.allSettled([x.provider.flush(),x.provider.flush()]);
    await x.started;
    x.outcome.reject(Object.assign(Error('Permission denied'), {status:403}));
    assert.ok((await denied).every(c => c.status === 'rejected' && c.reason.status === 403));
    assert.equal(x.provider.connected,false);
    assert.equal(x.timers.size,0);
    assert.equal(x.note.toString(),'Keep this edit');
    assert.equal(x.provider.pending,1);
    assert.deepEqual(x.observations,{posts:1,syncs:0,warnings:0,confirmed:0,errors:1});
});
