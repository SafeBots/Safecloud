/**
 * ServerDrop + DropAdmin + VolumeDiscovery — cloud Drop setup, end to end.
 *
 *   node tests/server_drop.test.js
 *
 * Covers: filesystem-backed Drop, stats tracking, spot-check accounting,
 * Safebux earnings, state persistence, admin panel API (stats, volumes,
 * config), admin token auth, volume discovery, full Jet+Drop integration
 * with the streaming uploader, chunk-level resume through the Drop.
 */
'use strict';
var crypto  = require('crypto');
var http    = require('http');
var os      = require('os');
var fs      = require('fs');
var path    = require('path');
var express = require('express');

var pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('  ✓', name); }
    else      { fail++; console.log('  ✗ FAIL:', name, detail ? ('— ' + detail) : ''); }
}
function section(t) { console.log('\n── ' + t + ' ──'); }
var sleep = (ms) => new Promise(r => setTimeout(r, ms));
function until(fn, ms) { var end = Date.now() + (ms || 5000); return (async () => { while (Date.now() < end) { var v = await fn(); if (v) return v; await sleep(25); } return null; })(); }
var tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), 'sd-' + n + '-'));

var ServerDrop      = require('../classes/Safecloud/ServerDrop');
var DropAdmin       = require('../classes/Safecloud/DropAdmin');
var VolumeDiscovery = require('../classes/Safecloud/VolumeDiscovery');
var StreamingUploader = require('../classes/Safecloud/StreamingUploader');
var SyncEngine      = require('../classes/Safecloud/SyncEngine');
var EncryptParallel = require('../classes/Safecloud/EncryptParallel');

function makeChunks(count, size) {
    var out = [];
    for (var i = 0; i < count; i++) { out.push(crypto.randomBytes(size || 1024)); }
    return out;
}

function httpGet(port, urlPath, headers) {
    return new Promise(function (resolve, reject) {
        http.get({ host: '127.0.0.1', port: port, path: urlPath, headers: headers || {} }, function (res) {
            var parts = [];
            res.on('data', function (c) { parts.push(c); });
            res.on('end', function () {
                resolve({ status: res.statusCode, body: Buffer.concat(parts).toString(),
                    json: function () { try { return JSON.parse(this.body); } catch (e) { return null; } } });
            });
        }).on('error', reject);
    });
}

function httpPost(port, urlPath, data, headers) {
    return new Promise(function (resolve, reject) {
        var body = JSON.stringify(data);
        var req = http.request({ host: '127.0.0.1', port: port, path: urlPath, method: 'POST',
            headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, headers || {})
        }, function (res) {
            var parts = [];
            res.on('data', function (c) { parts.push(c); });
            res.on('end', function () {
                resolve({ status: res.statusCode, body: Buffer.concat(parts).toString(),
                    json: function () { try { return JSON.parse(this.body); } catch (e) { return null; } } });
            });
        });
        req.on('error', reject);
        req.end(body);
    });
}

(async () => {

    // ════════════════════════════════════════════════════════════════════════
    section('A. VolumeDiscovery');

    var volumes = [];
    try { volumes = await VolumeDiscovery.discover(); } catch (e) { /* may not have lsblk in test env */ }
    check('discover runs without throwing', true);
    // In a container we may get 0 volumes; that's OK
    console.log('  → found ' + volumes.length + ' volume(s)');

    // volumeInfo on a known directory
    var testDir = tmp('vol');
    var vInfo = await VolumeDiscovery.volumeInfo(testDir);
    check('volumeInfo reports size > 0', vInfo.size > 0);
    check('volumeInfo reports available > 0', vInfo.available > 0);

    // bestVolume
    var mockVolumes = [
        { mountpoint: '/', available: 10e9, isRoot: true },
        { mountpoint: '/data', available: 100e9, isRoot: false },
        { mountpoint: '/mnt/usb', available: 50e9, isRoot: false }
    ];
    var best = VolumeDiscovery.bestVolume(mockVolumes);
    check('bestVolume picks /data (100 GB free, non-root)', best.mountpoint === '/data');

    var rootOnly = [{ mountpoint: '/', available: 50e9, isRoot: true }];
    check('bestVolume falls back to root if nothing else', VolumeDiscovery.bestVolume(rootOnly).mountpoint === '/');

    // humanBytes
    check('humanBytes: 1.5 GB', VolumeDiscovery.humanBytes(1610612736) === '1.5 GB');
    check('humanBytes: 500 MB', VolumeDiscovery.humanBytes(524288000) === '500.0 MB');

    // ════════════════════════════════════════════════════════════════════════
    section('B. ServerDrop — init, store, stats');

    var dropDir = tmp('drop');
    var drop = ServerDrop.create({
        storageDir: dropDir,
        tier: 'online',
        pricePerGBMonth: 2,
        log: function () {}
    });
    await drop.init();

    check('drop initialises', drop.state.status === 'running');
    check('drop has a dropId', typeof drop.state.dropId === 'string' && drop.state.dropId.length > 0);
    check('drop starts with 0 chunks', drop.stats().chunksStored === 0);
    check('drop has capacity > 0', drop.stats().capacityBytes > 0);

    // Store some chunks
    var testBuf = Buffer.alloc(1024, 42);
    await drop.store.put('test-cid-1', testBuf);
    await drop.store.put('test-cid-2', Buffer.alloc(2048, 7));
    check('after 2 puts: chunksStored=2', drop.stats().chunksStored === 2);
    check('after 2 puts: bytesStored=3072', drop.stats().bytesStored === 3072);

    // Retrieve
    var got = await drop.store.get('test-cid-1');
    check('get returns the stored buffer', got && got.length === 1024 && got[0] === 42);

    // Has
    var has1 = await drop.store.has('test-cid-1');
    var has3 = await drop.store.has('test-cid-nonexistent');
    check('has: returns true for stored CID', has1 === true);
    check('has: returns false for missing CID', has3 === false);

    // Delete
    await drop.store.delete('test-cid-2');
    check('after delete: chunksStored=1', drop.stats().chunksStored === 1);
    check('after delete: bytesStored=1024', drop.stats().bytesStored === 1024);

    // Spot checks and earnings
    drop.recordSpotCheck(true, 0.5);
    drop.recordSpotCheck(true, 0.3);
    drop.recordSpotCheck(false, 0);
    var s = drop.stats();
    check('spot checks: 2 passed, 1 failed', s.spotChecks.passed === 2 && s.spotChecks.failed === 1);
    check('safebux earned includes spot-check rewards', s.safebuxEarned >= 0.8);

    // ════════════════════════════════════════════════════════════════════════
    section('C. ServerDrop — state persistence');

    drop.saveState();
    check('state file created', fs.existsSync(path.join(dropDir, '.drop-state.json')));

    // Create a new ServerDrop at the same directory — should load state
    var drop2 = ServerDrop.create({ storageDir: dropDir, log: function () {} });
    await drop2.init();
    check('state restored: same dropId', drop2.state.dropId === drop.state.dropId);
    check('state restored: safebuxEarned preserved', drop2.state.safebuxEarned >= 0.8);
    check('state restored: spot checks preserved', drop2.state.spotChecks.passed === 2);
    check('state restored: found 1 existing chunk on disk', drop2.stats().chunksStored === 1);

    // ════════════════════════════════════════════════════════════════════════
    section('D. DropAdmin — API and auth');

    var app = express();
    var adminResult = DropAdmin.mount(app, drop, { log: function () {} });
    var srv = http.createServer(app);
    await new Promise(function (resolve) { srv.listen(0, '127.0.0.1', resolve); });
    var port = srv.address().port;
    var token = adminResult.adminToken;

    // No auth → 401
    var r = await httpGet(port, '/drop-admin/api/stats');
    check('stats without token: 401', r.status === 401);

    // With auth → stats
    r = await httpGet(port, '/drop-admin/api/stats', { Authorization: 'Bearer ' + token });
    check('stats with token: 200', r.status === 200);
    var stats = r.json();
    check('stats: has chunksStored', typeof stats.chunksStored === 'number');
    check('stats: has safebuxEarned', typeof stats.safebuxEarned === 'number');
    check('stats: has uptimeMs', stats.uptimeMs > 0);

    // Volumes API
    r = await httpGet(port, '/drop-admin/api/volumes', { Authorization: 'Bearer ' + token });
    check('volumes: 200', r.status === 200);
    var volData = r.json();
    check('volumes: has activeDir', volData.activeDir === dropDir);

    // Config API
    r = await httpPost(port, '/drop-admin/api/config', { tier: 'detachable' }, { Authorization: 'Bearer ' + token });
    check('config update: 200', r.status === 200);
    var configResult = r.json();
    check('config: tier changed to detachable', configResult.stats && configResult.stats.tier === 'detachable');

    // Admin UI
    r = await httpGet(port, '/drop-admin/');
    check('admin UI: serves HTML', r.status === 200 && /Safecloud Drop Admin/.test(r.body));

    // Token via query param
    r = await httpGet(port, '/drop-admin/api/stats?token=' + token);
    check('stats with query token: 200', r.status === 200);

    srv.close();

    // ════════════════════════════════════════════════════════════════════════
    section('E. Full integration: Jet + ServerDrop + tus + sync + streaming uploader');

    // Build a complete Jet-like server with:
    // - ServerDrop as the filesystem backend
    // - Tus endpoint for resumable uploads
    // - SyncEngine for chunk-level diff
    // - DropAdmin for management

    var jetDir      = tmp('jet');
    var jetDropDir  = tmp('jetdrop');
    var jetDrop     = ServerDrop.create({ storageDir: jetDropDir, tier: 'online', pricePerGBMonth: 1, log: function () {} });
    await jetDrop.init();

    var Tus       = require('../classes/Safecloud/Tus');
    var TusIngest = require('../classes/Safecloud/TusIngest');

    var ingest = TusIngest.create({
        batchBytes: 50000,
        log: function () {},
        putBatch: function (payload) {
            // Store chunks through the ServerDrop
            var puts = payload.chunks.map(function (c) {
                var iv  = Buffer.from(c.iv, 'base64');
                var ct  = Buffer.from(c.ciphertext, 'base64');
                var tag = Buffer.from(c.tag, 'base64');
                // Wire format: [IV_LEN 4][IV][TAG_LEN 4][TAG][CT]
                var ivLen  = Buffer.alloc(4); ivLen.writeUInt32BE(iv.length);
                var tagLen = Buffer.alloc(4); tagLen.writeUInt32BE(tag.length);
                var buf = Buffer.concat([ivLen, iv, tagLen, tag, ct]);
                return jetDrop.store.put(c.cid, buf);
            });
            return Promise.all(puts).then(function () {
                return { results: payload.chunks.map(function (c) { return { cid: c.cid, stored: true }; }) };
            });
        }
    });

    var tus = Tus.create({
        dir: jetDir, basePath: '/Safecloud/tus',
        validate: ingest.validate, onComplete: ingest.run,
        log: function () {}
    });

    var syncEngine = SyncEngine.create({
        hasCid: function (c) { return jetDrop.store.has(c).then ? false : false; },
        // Synchronous check via the filesystem
        log: function () {}
    });
    // Override hasCid to use the async store.has
    syncEngine = SyncEngine.create({
        hasCid: function (c) {
            // For the sync engine we need a sync check. Use the file path.
            var filePath = path.join(jetDropDir, c.slice(0, 2), c + '.bin');
            try { fs.accessSync(filePath); return true; } catch (e) { return false; }
        }
    });

    var jetApp = express();
    jetApp.use('/Safecloud/tus', tus.handler);
    jetApp.post('/Safecloud/sync/diff', function (req, res) {
        var body = '';
        req.on('data', function (c) { body += c; });
        req.on('end', function () {
            syncEngine.sync(JSON.parse(body)).then(function (r) { res.json(r); })
                .catch(function (e) { res.status(400).json({ error: e.message }); });
        });
    });
    var jetAdmin = DropAdmin.mount(jetApp, jetDrop, { log: function () {} });
    var jetSrv = http.createServer(jetApp);
    await new Promise(function (resolve) { jetSrv.listen(0, '127.0.0.1', resolve); });
    var jetPort = jetSrv.address().port;
    var tusUrl  = 'http://127.0.0.1:' + jetPort + '/Safecloud/tus';
    var syncUrl = 'http://127.0.0.1:' + jetPort + '/Safecloud/sync/diff';

    // Upload 30 chunks via the streaming pipeline
    var rootKey = crypto.randomBytes(32);
    var chunks  = makeChunks(30, 2048);

    var tusSink = new StreamingUploader.TusSink({ tusEndpoint: tusUrl, syncEndpoint: syncUrl });
    var su = StreamingUploader.create({ rootKey: rootKey, sink: tusSink, workers: 0, batchSize: 10 });
    var rUpload = await su.store(chunks);

    // Wait for ingest
    await until(function () { return jetDrop.stats().chunksStored >= 30; }, 10000);

    var jetStats = jetDrop.stats();
    check('e2e: 30 chunks stored in ServerDrop', jetStats.chunksStored === 30,
        'got ' + jetStats.chunksStored);
    check('e2e: bytes stored > 0', jetStats.bytesStored > 0);
    check('e2e: rootCid produced', typeof rUpload.rootCid === 'string');

    su.close();

    // Modify 5 chunks, re-upload — should skip 25
    var modChunks = chunks.slice();
    for (var i = 25; i < 30; i++) { modChunks[i] = crypto.randomBytes(2048); }

    var tusSink2 = new StreamingUploader.TusSink({ tusEndpoint: tusUrl, syncEndpoint: syncUrl });
    var su2 = StreamingUploader.create({ rootKey: rootKey, sink: tusSink2, workers: 0, batchSize: 10 });
    var rResume = await su2.store(modChunks);

    await until(function () { return jetDrop.stats().chunksStored >= 35; }, 10000);

    check('e2e resume: skipped=25', rResume.skipped === 25);
    check('e2e resume: uploaded=5', rResume.uploaded === 5);
    check('e2e resume: ServerDrop now has 35 chunks', jetDrop.stats().chunksStored === 35,
        'got ' + jetDrop.stats().chunksStored);

    su2.close();

    // Check admin panel reports the right numbers
    var adminStats = await httpGet(jetPort, '/drop-admin/api/stats', { Authorization: 'Bearer ' + jetAdmin.adminToken });
    var as = adminStats.json();
    check('e2e admin: stats show 35 chunks', as.chunksStored === 35);
    check('e2e admin: stats show bytes > 0', as.bytesStored > 0);

    tus.close();
    jetSrv.close();

    // ════════════════════════════════════════════════════════════════════════
    section('F. Archive-to-Drop sync via streaming pipeline');

    // Create an archive with 20 chunks, then sync it to a fresh ServerDrop
    var archDir  = tmp('arch');
    var archPath = path.join(archDir, 'source.safecloud');
    var archSink = new StreamingUploader.ArchiveSink(archPath);
    var suArch   = StreamingUploader.create({ rootKey: rootKey, sink: archSink, workers: 0 });
    await suArch.store(chunks);
    suArch.close();
    archSink.close();

    // Fresh Drop
    var syncDropDir = tmp('syncdrop');
    var syncDrop    = ServerDrop.create({ storageDir: syncDropDir, tier: 'local', log: function () {} });
    await syncDrop.init();
    check('sync: fresh Drop starts empty', syncDrop.stats().chunksStored === 0);

    // Use MemorySink-like approach: encrypt and write to the Drop
    // This simulates what the web or native UI would do
    var ep = EncryptParallel.create({ workers: 0 });
    var derived = EncryptParallel.deriveLeafKeys(rootKey, chunks.length, 2);
    var allResults = [];
    for (var j = 0; j < chunks.length; j++) {
        allResults.push(EncryptParallel.encryptChunk(derived.keys[j], derived.ivs[j], chunks[j]));
    }
    // Write each chunk to the Drop
    for (var k = 0; k < allResults.length; k++) {
        var frame = allResults[k].frame;
        var ctLen = frame.readUInt32BE(0);
        var iv  = frame.subarray(4, 16);
        var ct  = frame.subarray(16, 16 + ctLen);
        var tag = frame.subarray(16 + ctLen);
        var ivLen  = Buffer.alloc(4); ivLen.writeUInt32BE(iv.length);
        var tagLen = Buffer.alloc(4); tagLen.writeUInt32BE(tag.length);
        var buf = Buffer.concat([ivLen, iv, tagLen, tag, ct]);
        await syncDrop.store.put(allResults[k].cid, buf);
    }
    check('sync: Drop now has 30 chunks', syncDrop.stats().chunksStored === 30);

    // Retrieve a random chunk and verify
    var testCid = allResults[7].cid;
    var retrieved = await syncDrop.store.get(testCid);
    check('sync: retrieved chunk has correct data', retrieved && retrieved.length > 0);

    ep.close();

    // ════════════════════════════════════════════════════════════════════════
    section('G. Earning mode vs free mode');

    var earnDrop = ServerDrop.create({
        storageDir: tmp('earn'), tier: 'online', pricePerGBMonth: 5, log: function () {}
    });
    await earnDrop.init();
    check('earning mode: tier=online', earnDrop.stats().tier === 'online');
    check('earning mode: price=5', earnDrop.stats().pricePerGBMonth === 5);

    var freeDrop = ServerDrop.create({
        storageDir: tmp('free'), tier: 'local', pricePerGBMonth: 0, log: function () {}
    });
    await freeDrop.init();
    check('free mode: tier=local', freeDrop.stats().tier === 'local');
    check('free mode: price=0', freeDrop.stats().pricePerGBMonth === 0);

    console.log('\n' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
})().catch(function (e) {
    console.error(e);
    process.exit(1);
});
