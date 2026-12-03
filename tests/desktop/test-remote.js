'use strict';
/**
 * Tests for desktop/remote.js — Safecloud Remote Server
 *
 * Uses actual HTTP requests against a running server instance.
 */

var http   = require('http');
var fs     = require('fs');
var path   = require('path');
var crypto = require('crypto');

var RemoteServer = require('../../desktop/remote');

// ─── Test harness ───────────────────────────────────────────────────────────

var pass = 0;
var fail = 0;

function check(name, cond) {
    if (cond) {
        pass++;
        console.log('  ✓ ' + name);
    } else {
        fail++;
        console.log('  ✗ ' + name);
    }
}

function section(name) {
    console.log('\n── ' + name + ' ──');
}

// ─── HTTP helper ────────────────────────────────────────────────────────────

function request(options, body) {
    return new Promise(function (resolve, reject) {
        var opts = {
            hostname: '127.0.0.1',
            port:     options.port,
            path:     options.path,
            method:   options.method || 'GET',
            headers:  options.headers || {}
        };
        if (body && typeof body === 'object') {
            body = JSON.stringify(body);
            opts.headers['Content-Type'] = 'application/json';
            opts.headers['Content-Length'] = Buffer.byteLength(body);
        }

        var req = http.request(opts, function (res) {
            var data = '';
            res.on('data', function (chunk) { data += chunk; });
            res.on('end', function () {
                var json = null;
                try { json = JSON.parse(data); } catch (e) { /* not JSON */ }
                resolve({
                    statusCode: res.statusCode,
                    headers:    res.headers,
                    body:       json,
                    raw:        data
                });
            });
        });
        req.on('error', reject);
        if (body) { req.write(typeof body === 'string' ? body : ''); }
        req.end();
    });
}

// ─── Temp state file ────────────────────────────────────────────────────────

var tmpStateFile = path.join(__dirname, '.test-owner-' + process.pid + '.json');

function cleanup() {
    try { fs.unlinkSync(tmpStateFile); } catch (e) { /* ignore */ }
}

// ─── Tests ──────────────────────────────────────────────────────────────────

async function runTests() {
    var port;

    // ── Start server ────────────────────────────────────────────────────
    section('Server startup');

    RemoteServer._clearState();

    // Create a minimal webRoot so static serving doesn't crash
    var tmpWebRoot = path.join(__dirname, '.test-webroot-' + process.pid);
    try { fs.mkdirSync(tmpWebRoot, { recursive: true }); } catch (e) { /* */ }
    try { fs.mkdirSync(path.join(tmpWebRoot, 'console'), { recursive: true }); } catch (e) { /* */ }

    RemoteServer.start({
        port:      0,  // random port
        stateFile: tmpStateFile,
        webRoot:   tmpWebRoot,
        domain:    'test.safecloud.example'
    });

    // Wait for listen
    await new Promise(function (resolve) { setTimeout(resolve, 200); });
    port = RemoteServer.getPort();
    check('server started on a port', port > 0);
    check('hasOwner is false initially', !RemoteServer.hasOwner());
    check('getDomain returns configured domain', RemoteServer.getDomain() === 'test.safecloud.example');
    check('getSessionCount is 0', RemoteServer.getSessionCount() === 0);

    // ── Static serving ──────────────────────────────────────────────────
    section('Static serving');

    var indexRes = await request({ port: port, path: '/' });
    check('/ returns 200', indexRes.statusCode === 200);
    check('/ contains safecloud-mode meta', indexRes.raw.indexOf('safecloud-mode') >= 0);
    check('/ content-type is html', (indexRes.headers['content-type'] || '').indexOf('text/html') >= 0);

    // ── CORS headers ────────────────────────────────────────────────────
    section('CORS headers');

    var corsRes = await request({ port: port, path: '/auth/status', method: 'OPTIONS' });
    check('OPTIONS returns 204', corsRes.statusCode === 204);

    var authStatusRes = await request({ port: port, path: '/auth/status' });
    check('Access-Control-Allow-Origin present', !!authStatusRes.headers['access-control-allow-origin']);
    check('CORS origin includes domain', authStatusRes.headers['access-control-allow-origin'].indexOf('test.safecloud.example') >= 0);

    // ── Auth: status ────────────────────────────────────────────────────
    section('Auth status');

    check('/auth/status hasOwner is false', authStatusRes.body && authStatusRes.body.hasOwner === false);
    check('/auth/status sessionCount is 0', authStatusRes.body && authStatusRes.body.sessionCount === 0);

    // ── Auth: WebAuthn challenge ────────────────────────────────────────
    section('WebAuthn challenge');

    var challengeRes = await request({ port: port, path: '/auth/webauthn/challenge' });
    check('challenge returns 200', challengeRes.statusCode === 200);
    check('challenge has challenge string', challengeRes.body && typeof challengeRes.body.challenge === 'string');
    check('challenge has challengeId', challengeRes.body && typeof challengeRes.body.challengeId === 'string');
    check('challenge rpId is domain', challengeRes.body && challengeRes.body.rpId === 'test.safecloud.example');
    check('challenge rpName is Safecloud', challengeRes.body && challengeRes.body.rpName === 'Safecloud');
    check('challenge hasOwner false', challengeRes.body && challengeRes.body.hasOwner === false);
    check('challenge has timeout', challengeRes.body && challengeRes.body.timeout === 300000);

    // ── Auth: register ──────────────────────────────────────────────────
    section('Auth register');

    var regBad = await request({ port: port, path: '/auth/register', method: 'POST' }, {});
    check('register without data returns 400', regBad.statusCode === 400);

    var testCredId = crypto.randomBytes(32).toString('base64url');
    var testPubKey = crypto.randomBytes(65).toString('base64url');

    var regRes = await request({ port: port, path: '/auth/register', method: 'POST' }, {
        credentialId: testCredId,
        publicKey:    testPubKey
    });
    check('register returns 200', regRes.statusCode === 200);
    check('register returns registered: true', regRes.body && regRes.body.registered === true);
    check('register returns bearerToken', regRes.body && typeof regRes.body.bearerToken === 'string');
    check('hasOwner is now true', RemoteServer.hasOwner());

    var ownerToken = regRes.body.bearerToken;

    // Try to register again — should fail
    var regAgain = await request({ port: port, path: '/auth/register', method: 'POST' }, {
        credentialId: crypto.randomBytes(32).toString('base64url'),
        publicKey:    crypto.randomBytes(65).toString('base64url')
    });
    check('second register returns 403', regAgain.statusCode === 403);
    check('error mentions already registered', regAgain.body && regAgain.body.error.indexOf('already registered') >= 0);

    // ── Auth: authenticate ──────────────────────────────────────────────
    section('Auth authenticate');

    var authWrong = await request({ port: port, path: '/auth/authenticate', method: 'POST' }, {
        credentialId: 'wrong-credential'
    });
    check('wrong credential returns 401', authWrong.statusCode === 401);

    var authOk = await request({ port: port, path: '/auth/authenticate', method: 'POST' }, {
        credentialId: testCredId
    });
    check('correct credential returns 200', authOk.statusCode === 200);
    check('returns authenticated: true', authOk.body && authOk.body.authenticated === true);
    check('returns bearerToken', authOk.body && typeof authOk.body.bearerToken === 'string');

    var secondToken = authOk.body.bearerToken;

    // ── API: bearer token auth ──────────────────────────────────────────
    section('API bearer auth');

    var apiNoToken = await request({ port: port, path: '/api/status' });
    check('API without token returns 401', apiNoToken.statusCode === 401);

    var apiBadToken = await request({
        port: port, path: '/api/status',
        headers: { 'Authorization': 'Bearer totally-wrong-token' }
    });
    check('API with bad token returns 401', apiBadToken.statusCode === 401);

    var apiOk = await request({
        port: port, path: '/api/status',
        headers: { 'Authorization': 'Bearer ' + ownerToken }
    });
    check('API with valid token returns 200', apiOk.statusCode === 200);
    check('API status mode is remote', apiOk.body && apiOk.body.mode === 'remote');
    check('API status has domain', apiOk.body && apiOk.body.domain === 'test.safecloud.example');
    check('API status hasOwner true', apiOk.body && apiOk.body.hasOwner === true);

    // ── API routes ──────────────────────────────────────────────────────
    section('API routes');

    var volumesRes = await request({
        port: port, path: '/api/volumes',
        headers: { 'Authorization': 'Bearer ' + ownerToken }
    });
    check('/api/volumes returns 200', volumesRes.statusCode === 200);
    check('/api/volumes has volumes array', volumesRes.body && Array.isArray(volumesRes.body.volumes));

    var archivesRes = await request({
        port: port, path: '/api/archives',
        headers: { 'Authorization': 'Bearer ' + ownerToken }
    });
    check('/api/archives returns 200', archivesRes.statusCode === 200);

    var foldersRes = await request({
        port: port, path: '/api/folders',
        headers: { 'Authorization': 'Bearer ' + ownerToken }
    });
    check('/api/folders returns 200', foldersRes.statusCode === 200);

    var devicesRes = await request({
        port: port, path: '/api/devices',
        headers: { 'Authorization': 'Bearer ' + ownerToken }
    });
    check('/api/devices returns 200', devicesRes.statusCode === 200);

    // /api/archive/create
    var createBad = await request({
        port: port, path: '/api/archive/create', method: 'POST',
        headers: { 'Authorization': 'Bearer ' + ownerToken }
    }, {});
    check('/api/archive/create without params returns 400', createBad.statusCode === 400);

    var createOk = await request({
        port: port, path: '/api/archive/create', method: 'POST',
        headers: { 'Authorization': 'Bearer ' + ownerToken }
    }, { path: '/tmp/test.safecloud', name: 'Test Archive' });
    check('/api/archive/create with params returns 200', createOk.statusCode === 200);
    check('/api/archive/create returns created: true', createOk.body && createOk.body.created === true);

    // /api/archive/delete
    var deleteBad = await request({
        port: port, path: '/api/archive/delete', method: 'POST',
        headers: { 'Authorization': 'Bearer ' + ownerToken }
    }, { path: '/tmp/test.safecloud' });
    check('/api/archive/delete without confirmed returns 400', deleteBad.statusCode === 400);

    // Unknown route
    var unknown = await request({
        port: port, path: '/api/nonexistent',
        headers: { 'Authorization': 'Bearer ' + ownerToken }
    });
    check('unknown API route returns 404', unknown.statusCode === 404);

    // ── Auth: logout ────────────────────────────────────────────────────
    section('Auth logout');

    var logoutRes = await request({
        port: port, path: '/auth/logout', method: 'POST',
        headers: { 'Authorization': 'Bearer ' + secondToken }
    });
    check('logout returns 200', logoutRes.statusCode === 200);
    check('logout returns loggedOut: true', logoutRes.body && logoutRes.body.loggedOut === true);

    // The logged-out token should no longer work
    var postLogout = await request({
        port: port, path: '/api/status',
        headers: { 'Authorization': 'Bearer ' + secondToken }
    });
    check('logged-out token returns 401', postLogout.statusCode === 401);

    // The other token should still work
    var stillValid = await request({
        port: port, path: '/api/status',
        headers: { 'Authorization': 'Bearer ' + ownerToken }
    });
    check('other token still works', stillValid.statusCode === 200);

    // ── Reset owner ─────────────────────────────────────────────────────
    section('Reset owner');

    RemoteServer.resetOwner();
    check('hasOwner false after reset', !RemoteServer.hasOwner());
    check('sessions cleared on reset', RemoteServer.getSessionCount() === 0);

    // Old token should fail
    var afterReset = await request({
        port: port, path: '/api/status',
        headers: { 'Authorization': 'Bearer ' + ownerToken }
    });
    check('old token fails after reset', afterReset.statusCode === 401);

    // Status should show no owner
    var statusAfterReset = await request({ port: port, path: '/auth/status' });
    check('auth/status shows hasOwner false', statusAfterReset.body && statusAfterReset.body.hasOwner === false);

    // Can register again
    var reReg = await request({ port: port, path: '/auth/register', method: 'POST' }, {
        credentialId: crypto.randomBytes(32).toString('base64url'),
        publicKey:    crypto.randomBytes(65).toString('base64url')
    });
    check('can register again after reset', reReg.statusCode === 200 && reReg.body.registered === true);

    // ── Rate limiting ───────────────────────────────────────────────────
    section('Rate limiting');

    RemoteServer._clearState();

    // Fire many auth requests
    var rateLimitHit = false;
    for (var i = 0; i < 25; i++) {
        var rlRes = await request({ port: port, path: '/auth/status' });
        if (rlRes.statusCode === 429) {
            rateLimitHit = true;
            break;
        }
    }
    check('rate limit triggers after many requests', rateLimitHit);

    // ── 404 for unknown paths ───────────────────────────────────────────
    section('404 handling');

    var notFound = await request({ port: port, path: '/completely/unknown' });
    check('unknown path returns 404', notFound.statusCode === 404);

    var unknownAuth = await request({ port: port, path: '/auth/nonexistent' });
    // Will be 429 if rate limited, or 404 — either is acceptable since we just hammered it
    check('unknown auth route returns 404 or 429', unknownAuth.statusCode === 404 || unknownAuth.statusCode === 429);

    // ── Cleanup ─────────────────────────────────────────────────────────
    RemoteServer.stop();
    cleanup();
    try { fs.rmdirSync(path.join(tmpWebRoot, 'console')); } catch (e) { /* */ }
    try { fs.rmdirSync(tmpWebRoot); } catch (e) { /* */ }

    // ── Results ──────────────────────────────────────────────────────────
    console.log('\n══════════════════════════════════════════════════');
    console.log('Remote server: ' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
}

runTests().catch(function (err) {
    console.error('Test error:', err);
    RemoteServer.stop();
    cleanup();
    process.exit(1);
});
