'use strict';
const http = require('node:http');
const {once} = require('node:events');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readGuestJSON: read, nextPeerObservation} = require('./guest-json.cjs');

async function fixture(t, reply) {
    const server = http.createServer(reply);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
    }));
    return 'http://127.0.0.1:' + server.address().port + '/intercloud';
}

test('each guest status check opens its own connection and reads the current observation', async t => {
    const sockets = new Set();
    const requests = [];
    const url = await fixture(t, (req, res) => {
        requests.push([req.method, req.url, req.headers.connection]);
        // Simulate a server closing a connection just as it is reused.
        if (sockets.has(req.socket)) return req.socket.destroy();
        sockets.add(req.socket);
        res.write('{"verified":');
        res.end(sockets.size + '}');
    });
    for (let verified = 1; verified <= 3; verified++) {
        assert.deepEqual(await read(url), {verified});
    }
    assert.equal(sockets.size, 3);
    assert.deepEqual(requests, Array(3).fill(['GET', '/intercloud', 'close']));
});

test('a dropped or incomplete response is a failed observation without an automatic retry', async t => {
    let count = 0;
    const url = await fixture(t, (req, res) => {
        if (++count === 1) return req.socket.destroy();
        res.writeHead(200, {'Content-Length': '200'});
        res.write('{"verified":42}', () => req.socket.destroy());
    });
    await assert.rejects(read(url), {code: 'ECONNRESET'});
    assert.equal(count, 1);
    await assert.rejects(read(url), /aborted|reset|incomplete|hang up/i);
    assert.equal(count, 2);
});

test('guest status rejects HTTP errors, redirects, invalid JSON and a stalled peer', async t => {
    let count = 0;
    const url = await fixture(t, (req, res) => {
        switch (++count) {
        case 1: return res.writeHead(503).end('{}');
        case 2: return res.writeHead(302, {Location: '/other'}).end();
        case 3: return res.end('{');
        default: return res.write('{');
        }
    });
    await assert.rejects(read(url), /HTTP 503/);
    await assert.rejects(read(url), /HTTP 302/);
    await assert.rejects(read(url), SyntaxError);
    await assert.rejects(read(url, 500), {name: 'AbortError'});
    assert.equal(count, 4);
});

const state = (verified, accepted, online = true, id = 'peer') =>
    ({boot: 'boot-a', peers: [{id, online}], verified, accepted});

test('the cut waits for new traffic in both directions and a live peer', async () => {
    const base = state(1, 2, false);
    const observations = [base, state(1, 2), state(2, 2), state(2, 3, false), state(3, 3)];
    const readStatus = async () => observations.shift();
    const value = await nextPeerObservation(readStatus, base, {intervalMs: 1});
    assert.deepEqual(value, state(3, 3));
    assert.equal(observations.length, 0);
});

test('a lost response, invalid history or stalled peer cannot authorize the cut', async () => {
    const base = state(4, 5);
    let calls = 0;
    await assert.rejects(nextPeerObservation(async () => {
        calls++;
        throw Error('disconnected');
    }, base), /disconnected/);
    assert.equal(calls, 1);
    for (const value of [{}, state(5, 6, true, 'other'), {...state(5, 6), boot: 'boot-b'},
        state(3, 6), state(5, 4), state(5, '6')]) {
        await assert.rejects(nextPeerObservation(async () => value, base), /Incomplete|changed/);
    }
    await assert.rejects(nextPeerObservation(async () => state(4, 6), base,
        {timeoutMs: 40, intervalMs: 3}), /Timed out/);
});
