#!/usr/bin/env node
'use strict';
/*
 * Opt-in browser compatibility exercise. Both server and browsers are private
 * test instances. Reuses the project's documented virtual passkey harness.
 */
const assert = require('node:assert/strict');
const {createHash, randomBytes} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {setup} = require('../../tests/roadmap/sdk-live.cjs');
const {native} = require('../../tests/support/cluster.cjs');

const digest = data => createHash('sha256').update(data).digest('hex');
const provider = 'web/js/SafecloudYjsProvider.js';
// GitHub Qbix/Editors 8d3b5aa788894961370c35ef55c36d4f27810930, LF file contents.
// These copies are already in Safecloud. The trial never fetches code from GitHub.
const files = {
    [provider]: '674e98b266e3fb2d0cb205d7eec85ac38247f9d7547d5f024704541a878f9942',
    'web/js/DocStore.js': 'f9a6bb9d92bc04e2f7823365b97c60737d878a6e0b02a006acbceaa87b2b066c',
    'classes/Safecloud/Editors/SafecloudCrypto.js': '51113b6af355e1af567df72cb808b59389533fdb9010c522c7818009223d9c57'
};
const sourceHash = data => digest(data.toString('utf8').replaceAll('\r\n', '\n'));

async function checkProvider({origin, a}) {
    const response = await fetch(origin + '/js/SafecloudYjsProvider.js');
    assert(response.ok);
    assert.equal(sourceHash(Buffer.from(await response.arrayBuffer())), files[provider]);
    console.log('PASS pinned provider, document store and crypto hook source, plus the served provider');
    const [history] = await Promise.all([
        a.waitForResponse(r => r.request().method() === 'GET' &&
            r.url().startsWith(origin+'/Streams/messages?') && r.url().includes('ascending=1')),
        a.evaluate(() => {
            window.raw = new Y.Doc();
            window.provider = new SafecloudYjsProvider(raw, {
                jetUrl:location.origin, publisherId:room.resource.publisherId, streamName:room.resource.streamName,
                userId:room.userId, yjs:Y, io, debounceMs:50
            });
            provider.connect();
        })
    ]);
    const [append] = await Promise.all([
        a.waitForResponse(r => r.request().method() === 'POST' && r.url() === origin+'/Streams/message'),
        a.evaluate(() => raw.getText('notes').insert(0, 'public test text'))
    ]);
    const sent = append.request().postDataJSON();
    assert.equal(sent.type, 'Safecloud/docs/yjs');
    assert(sent.content.startsWith('data:application/octet-stream;base64,'));
    assert.equal(history.status(), 400);
    assert.equal(append.status(), 401);
    await a.evaluate(() => { provider.destroy(); raw.destroy(); });
    assert.equal(await a.evaluate(async () => (await room.query()).messages.length), 0);
    console.log('PASS expected incompatibility with stock provider — catch-up HTTP 400, append HTTP 401, empty log');
}

async function demonstrate({a,b}) {
    const pages = [a,b];
    const both = fn => Promise.all(pages.map(fn));
    // Out-of-band test setup only. The application server never distributes
    // this key. Real deployments need verified invitations and key rotation.
    const members = await both(async p => {
        await p.addScriptTag({path:join(__dirname, 'round.js')});
        return p.evaluate(async () => {
            window.editor = await EditorsTextRound(room);
            return [editor.actor, editor.publicKey];
        });
    });
    const enrollment = {members, epoch:randomBytes(16).toString('base64'), groupKey:randomBytes(32).toString('base64')};
    const policies = await both(p => p.evaluate(async invitation => {
        window.round = await editor.start(invitation);
        window.replica = round.replica();
        window.outcomes = [];
        window.errors = [];
        window.live = await room.watch(async rows => {
            for (const row of rows) outcomes.push(await replica.apply(row));
        }, {onError:e=>errors.push(e.message)});
        return round.policy;
    }, enrollment));
    assert.equal(policies[0], policies[1]);
    await both(p => p.waitForFunction(() => live.connected()));
    const received = async n => {
        await both(p => p.waitForFunction(size => outcomes.length === size || errors.length, n));
        for (const p of pages) assert.deepEqual(await p.evaluate(() => errors), []);
    };

    // A legitimate writer can submit a signed, encrypted change which violates
    // an invisible text rule. Both readers independently reject its plaintext.
    await b.evaluate(async () => room.post(await round.seal('lowercaseonly')));
    await received(1);
    for (const p of pages) {
        assert.deepEqual(await p.evaluate(() => [outcomes[0], replica.text()]), ['rule','']);
    }
    console.log('PASS server stored a signed envelope, both readers excluded the hidden lowercase edit');

    // Both changes are prepared independently before either author posts.
    const notes = ['CERULEANBLUEJAY', 'CALIFORNIAGOLDFINCH'];
    await both((p,i) => p.evaluate(async text => { window.change = await round.seal(text); }, notes[i]));
    await both(p => p.evaluate(async () => { await room.post(change); }));
    await received(3);
    const states = await both(p => p.evaluate(async () => {
        const {messages} = await room.query();
        const replay = round.replica();
        try {
            const ordered = [...messages].reverse();
            const statuses = [];
            for (const row of ordered) statuses.push(await replay.apply(row));
            const duplicate = await replay.apply(ordered[0]);
            const snapshot = messages.map(row => ({
                sender:row.byUserId, signed:!!(row.intent?.sig && row.sig), ordinal:row.ordinal
            }));
            const mismatch = {...ordered[0], byUserId:ordered[0].byUserId==='alice'?'bob':'alice'};
            const denied = await replay.apply(mismatch);
            const otherPolicy = await replay.apply({...ordered[0], instructions:'different epoch'});
            const history = JSON.stringify(messages);
            return {text:replica.text(), replay:replay.text(), outcomes, statuses, duplicate, denied,
                otherPolicy, snapshot, hasPlaintext:['CERULEANBLUEJAY','CALIFORNIAGOLDFINCH','lowercaseonly'].some(s => history.includes(s))};
        } finally { replay.destroy(); }
    }));
    assert.deepEqual(states[0], states[1]);
    const state = states[0];
    assert.deepEqual(state.outcomes, ['rule','accepted','accepted']);
    assert.deepEqual(state.statuses, ['accepted','accepted','rule']);
    assert.equal(state.duplicate, 'duplicate');
    assert.equal(state.denied, 'signature');
    assert.equal(state.otherPolicy, 'scope');
    assert.equal(state.hasPlaintext, false);
    assert(state.snapshot.every(m => m.signed));
    assert.deepEqual(state.snapshot.map(m => m.ordinal), [1,2,3]);
    assert.deepEqual(state.snapshot.slice(1).map(m => m.sender).sort(), ['alice','bob']);
    assert.equal(state.text, state.replay);
    assert([notes.join(''), [...notes].reverse().join('')].includes(state.text));
    console.log('PASS verified stream history, encrypted updates, convergence, reverse replay, duplicate, wrong signer and wrong policy');

    // A separate application decision. No Intercloud witnesses are used here.
    const votes = await both(p => p.evaluate(() => replica.approve()));
    for (const p of pages) {
        const decisions = await p.evaluate(async v => [
            await replica.approved(v), await replica.approved([v[0]]), await replica.approved([v[1],v[1]]),
            await replica.approved([v[0],{id:v[1].id,signature:v[0].signature}])
        ], votes);
        assert.deepEqual(decisions, [true, false, false, false]);
    }
    console.log('PASS both approved one state, one signer or duplicate approval was insufficient');
    // A second independently valid proposal from Alice conflicts with her first.
    // No client may approve a different state by silently choosing a winner.
    await a.evaluate(async () => room.post(await round.seal('SECONDPROPOSAL')));
    await received(4);
    for (const p of pages) {
        assert.deepEqual(await p.evaluate(() => [outcomes[3], replica.text()]), ['conflict', state.text]);
        await assert.rejects(p.evaluate(() => replica.approve()), /Round halted/);
    }
    console.log('PASS conflicting proposal halted both replicas without changing the prior text');
    await b.evaluate(() => live.stop());
    await a.evaluate(async () => room.setAccess(
        {ofUserId:'bob',readLevel:35,writeLevel:0,adminLevel:0}, (await room.read()).version));
    await assert.rejects(b.evaluate(async () => room.post(await round.seal('MORE'))), /403/);
    assert.equal(await a.evaluate(async () => (await room.query()).messages.length), 4);
    console.log('PASS the trusted Streams service enforced a read-only ACL on the next write');
}

async function main() {
    for (const [file, expected] of Object.entries(files)) {
        assert.equal(sourceHash(readFileSync(join(__dirname, '../..', file))), expected, 'Review changed source '+file);
    }
    const env = await setup();
    const {a,b,login} = env;
    try {
        const scripts = ['js/room-yjs.generated.js','js/SafecloudYjsProvider.js'];
        await Promise.all([login(a,scripts),login(b,scripts)]);
        console.log('PASS two independent test passkeys on',native?'packaged Jet':'source Jet',a.context().browser().version());
        await a.evaluate(() => room.create({type:'Safecloud/docs/document',title:'Two-user test'}));
        await a.evaluate(() => room.setAccess({ofUserId:'bob',readLevel:35,writeLevel:20,adminLevel:0},1));
        await checkProvider(env);
        await demonstrate(env);
        assert.deepEqual(env.errors, []);
    } finally {
        await env.close();
    }
    await require('./provider-live.cjs')();
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
