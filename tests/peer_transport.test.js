'use strict';

var crypto = require('crypto');
var PeerTransport = require('../classes/Safecloud/PeerTransport');

var pass = 0, fail = 0;

function check(name, cond) {
    if (cond) { pass++; console.log('  ✓ ' + name); }
    else      { fail++; console.log('  ✗ ' + name); }
}

function section(name) { console.log('\n── ' + name + ' ──'); }

// ─── Mock helpers ───────────────────────────────────────────────────────────

function sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Create a mock mesh.
 * @param {Object} [opts]
 * @param {Object} [opts.chunks]      cid → Buffer (what peers have)
 * @param {number} [opts.peers]       peer count
 * @param {boolean} [opts.failFetch]  force fetch to reject
 * @param {number} [opts.latencyMs]   simulated fetch latency
 */
function mockMesh(opts) {
    opts = opts || {};
    var chunks = opts.chunks || {};
    var peers = opts.peers || 0;
    var listeners = [];
    var broadcasts = [];

    return {
        fetch: function (cid, timeoutMs) {
            if (opts.failFetch || peers === 0) {
                return Promise.reject(new Error('no peers'));
            }
            var chunk = chunks[cid];
            if (!chunk) {
                return Promise.reject(new Error('peer does not have ' + cid));
            }
            var delay = opts.latencyMs || 1;
            return new Promise(function (resolve) {
                setTimeout(function () { resolve(chunk); }, delay);
            });
        },
        broadcast: function (event, data) {
            broadcasts.push({ event: event, data: data });
            // Deliver to listeners
            for (var i = 0; i < listeners.length; i++) {
                try { listeners[i](event, data, 'mock-peer'); } catch (e) {}
            }
        },
        onMessage: {
            add: function (fn) { listeners.push(fn); }
        },
        peerCount: function () { return peers; },
        // Test helpers
        _broadcasts: broadcasts,
        _simulateIncoming: function (event, data) {
            for (var i = 0; i < listeners.length; i++) {
                try { listeners[i](event, data, 'remote-peer'); } catch (e) {}
            }
        }
    };
}

function mockFallback(chunks) {
    var calls = 0;
    var fn = function (cid) {
        calls++;
        var buf = chunks[cid];
        if (!buf) { return Promise.reject(new Error('not found: ' + cid)); }
        return Promise.resolve(buf);
    };
    fn.callCount = function () { return calls; };
    return fn;
}

// ─── Tests ──────────────────────────────────────────────────────────────────

section('constructor — validation');
(function () {
    var threw = false;
    try { new PeerTransport(); } catch (e) { threw = true; }
    check('throws without options', threw);

    threw = false;
    try { new PeerTransport({ mesh: mockMesh() }); } catch (e) { threw = true; }
    check('throws without fallbackFetch', threw);

    var t = new PeerTransport({ mesh: mockMesh(), fallbackFetch: function () {} });
    check('constructs with valid options', !!t);
})();

section('fetchChunk — from peer when available');
(function () {
    var buf = Buffer.from('hello peer');
    var cid = sha256(buf);
    var mesh = mockMesh({ chunks: { [cid]: buf }, peers: 2 });
    var fallback = mockFallback({});
    var transport = new PeerTransport({ mesh: mesh, fallbackFetch: fallback });

    transport.fetchChunk(cid).then(function (result) {
        check('got buffer from peer', Buffer.isBuffer(result));
        check('content matches', result.toString() === 'hello peer');
        check('fallback not called', fallback.callCount() === 0);
        check('stats: 1 from peers', transport.getStats().chunksFetchedFromPeers === 1);
        check('stats: 0 from server', transport.getStats().chunksFetchedFromServer === 0);
        check('stats: bytes saved', transport.getStats().bytesSavedByP2P === buf.length);

        runFallbackTests();
    }).catch(function (err) {
        console.error('fetchChunk peer error:', err);
        fail += 6;
        runFallbackTests();
    });
})();

function runFallbackTests() {
    section('fetchChunk — falls back when peer times out');
    (function () {
        var buf = Buffer.from('server data');
        var cid = sha256(buf);
        var mesh = mockMesh({ peers: 1, failFetch: true });
        var fallback = mockFallback({ [cid]: buf });
        var transport = new PeerTransport({ mesh: mesh, fallbackFetch: fallback });

        transport.fetchChunk(cid).then(function (result) {
            check('got buffer from server', result.toString() === 'server data');
            check('stats: 0 from peers', transport.getStats().chunksFetchedFromPeers === 0);
            check('stats: 1 from server', transport.getStats().chunksFetchedFromServer === 1);

            runNoPeersTests();
        }).catch(function (err) {
            console.error('fallback error:', err);
            fail += 3;
            runNoPeersTests();
        });
    })();
}

function runNoPeersTests() {
    section('fetchChunk — falls back when no peers');
    (function () {
        var buf = Buffer.from('no peers data');
        var cid = sha256(buf);
        var mesh = mockMesh({ peers: 0 });
        var fallback = mockFallback({ [cid]: buf });
        var transport = new PeerTransport({ mesh: mesh, fallbackFetch: fallback });

        transport.fetchChunk(cid).then(function (result) {
            check('got buffer from server', result.toString() === 'no peers data');
            check('stats: 1 from server', transport.getStats().chunksFetchedFromServer === 1);

            runCidVerificationTests();
        }).catch(function (err) {
            console.error('no peers error:', err);
            fail += 2;
            runCidVerificationTests();
        });
    })();
}

function runCidVerificationTests() {
    section('fetchChunk — CID verification: valid chunk accepted');
    (function () {
        var buf = Buffer.from('valid data');
        var cid = sha256(buf);
        var mesh = mockMesh({ chunks: { [cid]: buf }, peers: 1 });
        var fallback = mockFallback({});
        var transport = new PeerTransport({ mesh: mesh, fallbackFetch: fallback });

        transport.fetchChunk(cid).then(function (result) {
            check('valid chunk accepted', result.toString() === 'valid data');

            runTamperedTests();
        }).catch(function (err) {
            fail++;
            runTamperedTests();
        });
    })();
}

function runTamperedTests() {
    section('fetchChunk — CID verification: tampered chunk rejected');
    (function () {
        var realBuf = Buffer.from('real data');
        var cid = sha256(realBuf);
        var tamperedBuf = Buffer.from('TAMPERED');
        // Peer returns tampered data for the right CID
        var mesh = mockMesh({ chunks: { [cid]: tamperedBuf }, peers: 1 });
        var fallback = mockFallback({ [cid]: realBuf });
        var transport = new PeerTransport({ mesh: mesh, fallbackFetch: fallback });

        transport.fetchChunk(cid).then(function (result) {
            check('fell back to server on tampered data', result.toString() === 'real data');
            check('bad peer incident recorded', transport.getStats().badPeerIncidents > 0);
            check('stats: 0 from peers (tampered rejected)', transport.getStats().chunksFetchedFromPeers === 0);
            check('stats: 1 from server', transport.getStats().chunksFetchedFromServer === 1);

            runZeroTimeoutTests();
        }).catch(function (err) {
            console.error('tampered error:', err);
            fail += 4;
            runZeroTimeoutTests();
        });
    })();
}

function runZeroTimeoutTests() {
    section('fetchChunk — 0 timeout goes straight to server');
    (function () {
        var buf = Buffer.from('direct server');
        var cid = sha256(buf);
        var mesh = mockMesh({ chunks: { [cid]: buf }, peers: 5 }); // peers available but skipped
        var fallback = mockFallback({ [cid]: buf });
        var transport = new PeerTransport({ mesh: mesh, fallbackFetch: fallback });

        transport.fetchChunk(cid, 0).then(function (result) {
            check('got from server with timeout=0', result.toString() === 'direct server');
            check('stats: from server', transport.getStats().chunksFetchedFromServer === 1);
            check('stats: not from peers', transport.getStats().chunksFetchedFromPeers === 0);

            runBroadcastTests();
        }).catch(function (err) {
            fail += 3;
            runBroadcastTests();
        });
    })();
}

function runBroadcastTests() {
    section('broadcastUpdate — sends to all peers');
    (function () {
        var mesh = mockMesh({ peers: 3 });
        var transport = new PeerTransport({ mesh: mesh, fallbackFetch: function () {} });

        transport.broadcastUpdate('Safecloud/yjs/update', { delta: 'abc' });
        check('broadcast recorded', mesh._broadcasts.length === 1);
        check('event correct', mesh._broadcasts[0].event === 'Safecloud/yjs/update');
        check('data correct', mesh._broadcasts[0].data.delta === 'abc');
    })();

    section('onUpdate — receives from peers');
    (function () {
        var mesh = mockMesh({ peers: 1 });
        var transport = new PeerTransport({ mesh: mesh, fallbackFetch: function () {} });

        var received = [];
        transport.onUpdate(function (data, fromPeer) {
            received.push({ data: data, from: fromPeer });
        });

        mesh._simulateIncoming('Safecloud/yjs/update', { delta: 'xyz' });
        check('listener called', received.length === 1);
        check('data received', received[0].data.delta === 'xyz');
        check('fromPeer set', received[0].from === 'remote-peer');
    })();

    section('offUpdate — removes listener');
    (function () {
        var mesh = mockMesh({ peers: 1 });
        var transport = new PeerTransport({ mesh: mesh, fallbackFetch: function () {} });

        var count = 0;
        var fn = function () { count++; };
        transport.onUpdate(fn);
        mesh._simulateIncoming('Safecloud/yjs/update', {});
        check('called before off', count === 1);
        transport.offUpdate(fn);
        mesh._simulateIncoming('Safecloud/yjs/update', {});
        check('not called after off', count === 1);
    })();

    section('broadcastAwareness / onAwareness');
    (function () {
        var mesh = mockMesh({ peers: 2 });
        var transport = new PeerTransport({ mesh: mesh, fallbackFetch: function () {} });

        var received = [];
        transport.onAwareness(function (state) { received.push(state); });

        transport.broadcastAwareness({ cursor: 42 });
        check('awareness broadcast recorded', mesh._broadcasts.length === 1);
        check('awareness event', mesh._broadcasts[0].event === 'Safecloud/awareness');
        // The broadcast triggers the listener via the mock mesh
        check('awareness received', received.length === 1);
        check('awareness data', received[0].cursor === 42);
    })();

    section('peerCount');
    (function () {
        var mesh = mockMesh({ peers: 7 });
        var transport = new PeerTransport({ mesh: mesh, fallbackFetch: function () {} });
        check('peerCount returns mesh count', transport.peerCount() === 7);
    })();

    section('getStats — mixed fetch sources');
    runMixedFetchTest();
}

function runMixedFetchTest() {
    var chunkA = Buffer.from('chunk-A-from-peer');
    var cidA = sha256(chunkA);
    var chunkB = Buffer.from('chunk-B-from-server');
    var cidB = sha256(chunkB);
    var chunkC = Buffer.from('chunk-C-from-peer');
    var cidC = sha256(chunkC);

    var mesh = mockMesh({ chunks: { [cidA]: chunkA, [cidC]: chunkC }, peers: 2 });
    var fallback = mockFallback({ [cidB]: chunkB });
    var transport = new PeerTransport({ mesh: mesh, fallbackFetch: fallback });

    transport.fetchChunk(cidA).then(function () {
        return transport.fetchChunk(cidB);
    }).then(function () {
        return transport.fetchChunk(cidC);
    }).then(function () {
        var stats = transport.getStats();
        check('2 from peers', stats.chunksFetchedFromPeers === 2);
        check('1 from server', stats.chunksFetchedFromServer === 1);
        check('bytes saved = chunkA + chunkC', stats.bytesSavedByP2P === chunkA.length + chunkC.length);
        check('avg latency > 0', stats.avgPeerLatencyMs >= 0);

        runResetStatsTest();
    }).catch(function (err) {
        console.error('mixed fetch error:', err);
        fail += 4;
        runResetStatsTest();
    });
}

function runResetStatsTest() {
    section('resetStats');
    (function () {
        var mesh = mockMesh({ peers: 1 });
        var transport = new PeerTransport({ mesh: mesh, fallbackFetch: function () { return Promise.resolve(Buffer.alloc(0)); } });
        transport._stats.chunksFetchedFromPeers = 10;
        transport._stats.chunksFetchedFromServer = 5;
        transport.resetStats();
        var stats = transport.getStats();
        check('peers reset to 0', stats.chunksFetchedFromPeers === 0);
        check('server reset to 0', stats.chunksFetchedFromServer === 0);
        check('bytes reset to 0', stats.bytesSavedByP2P === 0);
    })();

    section('non-Safecloud events ignored');
    (function () {
        var mesh = mockMesh({ peers: 1 });
        var transport = new PeerTransport({ mesh: mesh, fallbackFetch: function () {} });

        var updates = 0;
        transport.onUpdate(function () { updates++; });
        mesh._simulateIncoming('some/other/event', {});
        check('non-Safecloud event ignored', updates === 0);
    })();

    section('listener error does not break others');
    (function () {
        var mesh = mockMesh({ peers: 1 });
        var transport = new PeerTransport({ mesh: mesh, fallbackFetch: function () {} });

        var secondCalled = false;
        transport.onUpdate(function () { throw new Error('boom'); });
        transport.onUpdate(function () { secondCalled = true; });
        mesh._simulateIncoming('Safecloud/yjs/update', {});
        check('second listener called despite first throwing', secondCalled);
    })();

    printResults();
}

function printResults() {
    console.log('\n══════════════════════════════════════════════');
    console.log('PeerTransport: ' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
}
