"use strict";
/**
 * Safecloud — Playwright E2E tests against a live Jet server.
 *
 * Tests the full stack: a real Chromium browser talking to a real
 * Jet process (bin/jet.js) via socket.io and HTTP.
 *
 * What's tested:
 *   1. Jet health endpoint — /Safecloud/health returns { ok: true }
 *   2. socket.io /Safecloud/cloud namespace — browser can connect
 *   3. streamPath IIFE (localStorage) — verified in real browser
 *   4. _choosePath in real Chromium — sw path selected (SW available, not iOS)
 *   5. _choosePath with SW absent — mse or blob path selected
 *   6. socket.io /Safecloud/cloud emit round-trip (Safecloud/jet/info)
 *   7. Jet /Safecloud/cloud/chunk/:cid HTTP GET — responds (404 for unknown CID)
 *
 * Usage:  node tests/playwright_e2e_test.js
 *
 * Requires the built runtime, installed dependencies and Chromium.
 */
const {cluster}=require('./support/cluster.cjs');
const {launch}=require('./browser-launcher.cjs');
const http   = require('http');
const path   = require('path');
const fs     = require('fs');

// ── config ────────────────────────────────────────────────────────────────────
const ROOT         = path.resolve(__dirname, '..');
const WEB_JS       = path.join(ROOT, 'web', 'js');

// ── helpers ───────────────────────────────────────────────────────────────────
let pass = 0, fail = 0;
function ok(name, value, expected) {
    if (value === expected) {
        console.log(`  ✓  ${name}`);
        pass++;
    } else {
        console.error(`  ✗  ${name}`);
        console.error(`       expected: ${JSON.stringify(expected)}`);
        console.error(`       got:      ${JSON.stringify(value)}`);
        fail++;
    }
}
function okTruthy(name, value) {
    if (value) {
        console.log(`  ✓  ${name}`);
        pass++;
    } else {
        console.error(`  ✗  ${name}: falsy (${JSON.stringify(value)})`);
        fail++;
    }
}
function section(name) { console.log(`\n── ${name}`); }

// ── fetch JSON helper ─────────────────────────────────────────────────────────
function fetchJSON(url) {
    return new Promise(function (resolve, reject) {
        http.get(url, function (res) {
            var body = '';
            res.on('data', function (d) { body += d; });
            res.on('end', function () {
                try { resolve({ status: res.statusCode, body: JSON.parse(body) }); }
                catch (e) { resolve({ status: res.statusCode, body: body }); }
            });
        }).on('error', reject);
    });
}

// ── inline page JS ────────────────────────────────────────────────────────────
// Reads the real production files so the tests exercise actual code.
const SAFECLOUD_JS = fs.readFileSync(path.join(WEB_JS, 'Safecloud.js'), 'utf8');
const STREAM_JS    = fs.readFileSync(
    path.join(WEB_JS, 'methods', 'Safecloud', 'Client', 'stream.js'), 'utf8');
// Bind the real functions to specific platform feature sets in Chromium.
const pathExpression=SAFECLOUD_JS.match(/Q\.Safecloud\.Client\.streamPath = (\(function \(\) \{[\s\S]*?\n\}\)\(\));/)[1];
const choose=STREAM_JS.match(/function _choosePath\(videoManifest\) \{[\s\S]*?\n    \}/)[0];
const isIOS=STREAM_JS.match(/function _isIOS\(\) \{[\s\S]*?\n    \}/)[0];

const TEST_PAGE = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8">
<title>Safecloud E2E</title>
</head>
<body>
<script>
function makeStreamPath() { return ${pathExpression}; }
function functions(window,navigator) {
    ${choose}
    ${isIOS}
    return {choose:_choosePath,ios:_isIOS};
}
function _isIOS(userAgent,platform,maxTouchPoints) {
    return functions(window,userAgent?{userAgent,platform,maxTouchPoints}:navigator).ios();
}
function _choosePath(videoManifest,noSW,noMS) {
    const device=noSW?{userAgent:navigator.userAgent,platform:navigator.platform,maxTouchPoints:navigator.maxTouchPoints}:navigator;
    return functions(noMS?{}:window,device).choose(videoManifest);
}

// ─── Tests ───────────────────────────────────────────────────────────────────
window.__e2eResults = {};

// streamPath: default (no localStorage)
window.__e2eResults.streamPathDefault = makeStreamPath();

// streamPath: from localStorage
localStorage.setItem('Q.Safecloud.Client.streamPath', 'mse');
window.__e2eResults.streamPathMse = makeStreamPath();
localStorage.setItem('Q.Safecloud.Client.streamPath', 'sw');
window.__e2eResults.streamPathSw = makeStreamPath();
localStorage.setItem('Q.Safecloud.Client.streamPath', 'invalid');
window.__e2eResults.streamPathInvalid = makeStreamPath(); // should be 'auto'
localStorage.removeItem('Q.Safecloud.Client.streamPath');

// _choosePath: Chromium has SW + MediaSource, not iOS → expect 'sw' with index track
var fullManifest = { tracks: ['index', 'video'] };
window.__e2eResults.choosePathSW = _choosePath(fullManifest);

// _choosePath: no SW → expect 'mse' (Chromium has MediaSource)
window.__e2eResults.choosePathNoSW = _choosePath(fullManifest, true);

// _choosePath: no SW, no MediaSource → expect 'blob'
window.__e2eResults.choosePathBlob = _choosePath(fullManifest, true, true);

// _choosePath: no index track → falls past SW check directly to blob
var noIndexManifest = { tracks: ['video'] };
window.__e2eResults.choosePathNoIndex = _choosePath(noIndexManifest);

// _choosePath: versioned manifest structure
var versionedManifest = {
    versions: [{ label: '1080p', manifest: { tracks: ['index', 'video'], rootCid: 'abc' } }]
};
window.__e2eResults.choosePathVersioned = _choosePath(versionedManifest);

// _isIOS: desktop Chrome should be false
window.__e2eResults.isIOSFalse = _isIOS();
// _isIOS: fake iPhone UA
window.__e2eResults.isIOSiPhone = _isIOS('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)');
// _isIOS: fake iPad (MacIntel + touch)
window.__e2eResults.isIOSiPad = _isIOS('Mozilla/5.0 (Macintosh; Intel Mac OS X)', 'MacIntel', 5);

console.log('E2E browser tests ready');
</script>
</body>
</html>`;

// ── Main ──────────────────────────────────────────────────────────────────────
(async function main() {
    const network=cluster('sc-transport-');
    let browser;
    try {
        section('Isolated Jet server startup');
        const jet=await network.start(await network.create('transport'));
        const JET_URL=jet.url, HEALTH_URL=jet.url+'/Safecloud/health';
        okTruthy('Jet listening on isolated loopback',jet.port>0);

        // ── 2. Health endpoint ────────────────────────────────────────────────
        section('HTTP health endpoint');
        try {
            var health = await fetchJSON(HEALTH_URL);
            ok('GET /Safecloud/health returns 200', health.status, 200);
            ok('health.ok is true', health.body && health.body.ok, true);
            ok('health.requirePayment is false', health.body && health.body.requirePayment, false);
            okTruthy('health.jetAddress is a string', typeof (health.body && health.body.jetAddress) === 'string');
        } catch (e) {
            console.error('  ✗  Health request failed: ' + e.message);
            fail++;
        }

        // ── 3. HTTP chunk endpoint responds (even for unknown CID) ────────────
        section('HTTP chunk endpoint');
        try {
            var chunkRes = await new Promise(function (resolve, reject) {
                http.get(JET_URL + '/Safecloud/cloud/chunk/QmUnknownCidForTesting', function (res) {
                    resolve(res.statusCode);
                }).on('error', reject);
            });
            // Any HTTP response (4xx) is correct — server is alive and handling requests
            // 402 = Payment Required (requirePayment=false but no token), 404 = not found
            ok('GET /Safecloud/cloud/chunk/:cid responds with HTTP error', chunkRes >= 400 && chunkRes < 500, true);
        } catch (e) {
            console.error('  ✗  Chunk request failed: ' + e.message);
            fail++;
        }

        // ── 4. socket.io /Safecloud/cloud namespace ───────────────────────────
        section('socket.io /Safecloud/cloud namespace');
        try {
            var { io } = require('socket.io-client');
            var socketConnected = await new Promise(function (resolve, reject) {
                var socket = io(JET_URL + '/Safecloud/cloud', {
                    transports: ['websocket'],
                    timeout: 8000
                });
                socket.on('connect', function () {
                    var sid = socket.id;
                    socket.disconnect();
                    resolve(sid);
                });
                socket.on('connect_error', function (e) {
                    reject(new Error(e.message));
                });
                setTimeout(function () { reject(new Error('timeout')); }, 9000);
            });
            okTruthy('socket.io connects to /Safecloud/cloud', socketConnected);
            console.log('    socket id: ' + socketConnected);
        } catch (e) {
            console.error('  ✗  socket.io connect failed: ' + e.message);
            fail++;
        }

        // ── 5. socket.io: Safecloud/jet/info event ───────────────────────────
        section('socket.io Safecloud/jet/info event');
        try {
            const socket=require('socket.io-client').io(JET_URL+'/Safecloud/cloud',{transports:['websocket'],timeout:8000});
            try {
                const info=await new Promise((resolve,reject)=>{
                    socket.once('connect_error',reject);
                    socket.timeout(7000).emit('Safecloud/jet/info',{},(timeout,err,reply)=>{
                        if(timeout||err)return reject(timeout||err);
                        resolve(reply);
                    });
                });
                ok('Safecloud/jet/info payment policy',info.requirePayment,false);
                okTruthy('Safecloud/jet/info network',info.safebux?.chainId);
            } finally { socket.disconnect(); }
        } catch (e) {
            console.error('  ✗  Safecloud/jet/info failed: ' + e.message);
            fail++;
        }

        // ── 6. Browser tests (Playwright Chromium) ───────────────────────────
        section('Browser: streamPath IIFE and _choosePath (real Chromium)');
        browser = await launch();
        const context = await browser.newContext();
        const page = await context.newPage();

        // Serve the test page from a tiny http server to get a real origin
        var testServer = http.createServer(function (req, res) {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end(TEST_PAGE);
        });
        await new Promise(function (r) { testServer.listen(0, '127.0.0.1', r); });
        var testPort = testServer.address().port;

        try {
            await page.goto('http://127.0.0.1:' + testPort, { waitUntil: 'load' });

            var results = await page.evaluate(function () {
                return window.__e2eResults;
            });

            // streamPath tests
            ok('streamPath default = auto',  results.streamPathDefault, 'auto');
            ok('streamPath from localStorage = mse', results.streamPathMse, 'mse');
            ok('streamPath from localStorage = sw',  results.streamPathSw, 'sw');
            ok('streamPath invalid value → auto',    results.streamPathInvalid, 'auto');

            // _choosePath tests
            ok('_choosePath: Chromium + index track → sw',    results.choosePathSW, 'sw');
            ok('_choosePath: no SW + index track → mse',      results.choosePathNoSW, 'mse');
            ok('_choosePath: no SW + no MS + index → blob',   results.choosePathBlob, 'blob');
            ok('_choosePath: no index track → blob',          results.choosePathNoIndex, 'blob');
            ok('_choosePath: versioned manifest + index → sw',results.choosePathVersioned, 'sw');

            // _isIOS tests
            ok('_isIOS: desktop Chromium → false', results.isIOSFalse, false);
            ok('_isIOS: iPhone UA → true',          results.isIOSiPhone, true);
            ok('_isIOS: iPad (MacIntel + touch) → true', results.isIOSiPad, true);

        } finally {
            testServer.close();
            await context.close();
        }

        // ── 7. Browser: socket.io connection from real browser ────────────────
        section('Browser: socket.io /Safecloud/cloud from Chromium');
        const context2 = await browser.newContext();
        const page2 = await context2.newPage();

        var socketTestServer = http.createServer(function (req, res) {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end(`<!DOCTYPE html>
<html><head><meta charset="utf-8"></head>
<body>
<script src="${JET_URL}/socket.io/socket.io.js"></script>
<script>
  window.__socketResult = null;
  var socket = io('${JET_URL}/Safecloud/cloud', {
    transports: ['websocket'],
    timeout: 8000
  });
  socket.on('connect', function() {
    window.__socketResult = { connected: true, id: socket.id };
    socket.disconnect();
  });
  socket.on('connect_error', function(e) {
    window.__socketResult = { connected: false, error: e.message };
  });
</script>
</body></html>`);
        });
        await new Promise(function (r) { socketTestServer.listen(0, '127.0.0.1', r); });
        var socketTestPort = socketTestServer.address().port;

        try {
            await page2.goto('http://127.0.0.1:' + socketTestPort, { waitUntil: 'load' });

            // Wait for socket to connect or error (max 5s)
            var socketResult = await page2.waitForFunction(function () {
                return window.__socketResult !== null;
            }, undefined, { timeout: 10000 }).then(function () {
                return page2.evaluate(function () { return window.__socketResult; });
            }).catch(function () {
                return page2.evaluate(function () { return window.__socketResult; });
            });

            ok('Browser socket.io connects to /Safecloud/cloud',
                socketResult && socketResult.connected, true);
            if (socketResult && socketResult.id) {
                console.log('    browser socket id: ' + socketResult.id);
            }
        } finally {
            socketTestServer.close();
            await context2.close();
        }

    } finally {
        if (browser) { await browser.close(); }
        await network.close();
    }

    // ── Summary ───────────────────────────────────────────────────────────────
    console.log(`\n${'─'.repeat(60)}`);
    console.log(`E2E: ${pass + fail} tests — ${pass} passed, ${fail} failed`);
    console.log('─'.repeat(60));
    if (fail > 0) {
        process.exitCode = 1;
    }
})();
