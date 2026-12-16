/**
 * SyncEngine — Merkle diff, bloom negotiation, end-to-end sync.
 *
 *   node tests/sync_engine.test.js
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

var SyncEngine      = require('../classes/Safecloud/SyncEngine');
var EncryptParallel = require('../classes/Safecloud/EncryptParallel');
var RawCID          = require('../classes/Safecloud/RawCID');
var Bloom           = require('../classes/Q/Data/Bloom');
var Merkle          = require('../classes/Q/Data/Merkle');

function randomCid() {
    return RawCID(crypto.randomBytes(32));
}

(async () => {

    // ════════════════════════════════════════════════════════════════════════
    section('A. CID list negotiation');

    var allCids = [];
    for (var i = 0; i < 100; i++) { allCids.push(randomCid()); }

    // Jet "has" the first 80
    var jetSet = new Set(allCids.slice(0, 80));

    var engine = SyncEngine.create({
        hasCid: function (cid) { return jetSet.has(cid); }
    });

    var result = engine.negotiate(allCids);
    check('negotiate: total=100', result.total === 100);
    check('negotiate: have=80', result.have === 80);
    check('negotiate: missing=20', result.missing.length === 20);
    check('negotiate: missing are the last 20', result.missing.every(function (c) {
        return allCids.indexOf(c) >= 80;
    }));

    // All new CIDs
    var newCids = [];
    for (var j = 0; j < 50; j++) { newCids.push(randomCid()); }
    var r2 = engine.negotiate(newCids);
    check('all new: missing=50', r2.missing.length === 50);
    check('all new: have=0', r2.have === 0);

    // All existing
    var r3 = engine.negotiate(allCids.slice(0, 10));
    check('all existing: missing=0', r3.missing.length === 0);
    check('all existing: have=10', r3.have === 10);

    // ════════════════════════════════════════════════════════════════════════
    section('B. Bloom filter negotiation');

    var bloomResult = await engine.bloomNegotiate(null, allCids);
    check('bloom with explicit CIDs: have=80', bloomResult.have === 80);
    check('bloom with explicit CIDs: missing=20', bloomResult.missing === 20);
    check('bloom returns a haveBloom base64 string', typeof bloomResult.haveBloom === 'string' &&
        bloomResult.haveBloom.length > 0);

    // Verify the bloom filter is usable
    var haveFilter = await Bloom.fromBase64(bloomResult.haveBloom);
    var fpCount = 0;
    for (var k = 0; k < allCids.length; k++) {
        var has = await haveFilter.has(allCids[k]);
        if (k < 80) {
            // Should be in the filter
            if (!has) { fpCount = -1; break; } // false negative — impossible for bloom
        } else {
            // Should NOT be in the filter (but false positives are OK)
            if (has) { fpCount++; }
        }
    }
    check('bloom has zero false negatives', fpCount >= 0);
    check('bloom false positive rate < 5%', fpCount >= 0 && fpCount <= 1,
        'fpCount=' + fpCount + '/20');

    // ════════════════════════════════════════════════════════════════════════
    section('C. Merkle tree diff — set-based');

    var oldCids = allCids.slice(0, 50);
    var newCids2 = allCids.slice(0, 40).concat(newCids.slice(0, 10));
    // 40 unchanged, 10 new, 10 deleted (oldCids[40..49])

    var diff = engine.merkleDiff(oldCids, newCids2);
    check('merkleDiff: toUpload=10 (new CIDs)', diff.toUpload.length === 10);
    check('merkleDiff: toDelete=10 (removed CIDs)', diff.toDelete.length === 10);
    check('merkleDiff: unchanged=40', diff.unchanged === 40);
    check('merkleDiff: toUpload are the new CIDs', diff.toUpload.every(function (c) {
        return newCids.indexOf(c) >= 0;
    }));
    check('merkleDiff: toDelete are the old tail', diff.toDelete.every(function (c) {
        return oldCids.indexOf(c) >= 40;
    }));

    // ════════════════════════════════════════════════════════════════════════
    section('D. Merkle tree diff — tree walk (subtree skipping)');

    // Build two similar CID lists: 1000 entries, 50 changed at the end
    var base = [];
    for (var m = 0; m < 1000; m++) { base.push(randomCid()); }
    var modified = base.slice();
    for (var n = 950; n < 1000; n++) { modified[n] = randomCid(); }

    var treeDiff = engine.merkleTreeDiff(base, modified);
    check('treeDiff: toUpload=50', treeDiff.toUpload.length === 50);
    check('treeDiff: unchanged=950', treeDiff.unchanged === 950);
    check('treeDiff: compared fewer nodes than 2000 (subtree skipping works)',
        treeDiff.nodesCompared < 2000,
        'nodesCompared=' + treeDiff.nodesCompared);

    // Identical trees: should skip everything
    var sameDiff = engine.merkleTreeDiff(base, base);
    check('identical trees: toUpload=0', sameDiff.toUpload.length === 0);
    check('identical trees: unchanged=1000', sameDiff.unchanged === 1000);
    check('identical trees: compared only 1 node (root)', sameDiff.nodesCompared === 1);

    // Completely different trees
    var diff2 = [];
    for (var p = 0; p < 1000; p++) { diff2.push(randomCid()); }
    var fullDiff = engine.merkleTreeDiff(base, diff2);
    check('fully different trees: toUpload=1000', fullDiff.toUpload.length === 1000);
    check('fully different trees: unchanged=0', fullDiff.unchanged === 0);

    // ════════════════════════════════════════════════════════════════════════
    section('E. sync() auto-strategy selection');

    // With old CIDs → merkle strategy
    var syncResult = await engine.sync({ cids: modified, oldCids: base });
    check('sync with oldCids uses merkle strategy', syncResult.strategy === 'merkle');
    check('sync merkle: missing=50', syncResult.missing.length === 50);

    // Without old CIDs → list strategy
    var syncResult2 = await engine.sync({ cids: allCids });
    check('sync without oldCids uses list strategy', syncResult2.strategy === 'list');
    check('sync list: have=80, missing=20', syncResult2.have === 80 && syncResult2.missing.length === 20);

    // ════════════════════════════════════════════════════════════════════════
    section('F. end-to-end: encrypt, sync diff, partial upload');

    // Simulate: upload a file, then modify it and upload only the delta
    var rootKey = crypto.randomBytes(32);
    var ep = EncryptParallel.create({ workers: 0 });

    // Original file: 20 chunks
    var origChunks = [];
    for (var q = 0; q < 20; q++) { origChunks.push(crypto.randomBytes(1024)); }
    var origResult = await ep.encrypt(origChunks, rootKey, { treeN: 2 });

    // Simulate: Jet "stores" these CIDs
    var jetIndex = new Set(origResult.cids);
    var syncEng = SyncEngine.create({
        hasCid: function (c) { return jetIndex.has(c); }
    });

    // Modified file: change chunks 15-19, keep 0-14.
    // Same root key — in a real scenario the unchanged chunks produce
    // identical ciphertext and CIDs because the key derivation path
    // from root to leaf is deterministic.
    var modChunks = origChunks.slice();
    for (var s = 15; s < 20; s++) { modChunks[s] = crypto.randomBytes(1024); }
    var modResult = await ep.encrypt(modChunks, rootKey, { treeN: 2 });

    // Client asks: what do I need to upload?
    var syncDiff = syncEng.merkleTreeDiff(origResult.cids, modResult.cids);
    check('e2e: 5 chunks changed → 5 to upload', syncDiff.toUpload.length === 5,
        'toUpload=' + syncDiff.toUpload.length);
    check('e2e: 15 unchanged', syncDiff.unchanged === 15);

    // The 5 toUpload CIDs match the modified chunks' CIDs
    var modifiedCidSet = new Set(modResult.cids.slice(15));
    check('e2e: toUpload CIDs are from modified chunks',
        syncDiff.toUpload.every(function (c) { return modifiedCidSet.has(c); }));

    // Client builds partial upload body from only the missing frames
    var missingIndices = [];
    for (var t = 0; t < modResult.cids.length; t++) {
        if (syncDiff.toUpload.indexOf(modResult.cids[t]) >= 0) {
            missingIndices.push(t);
        }
    }
    var partialBody = Buffer.concat(missingIndices.map(function (idx) {
        return modResult.frames[idx];
    }));
    check('e2e: partial body is 5 frames', missingIndices.length === 5);
    check('e2e: partial body is smaller than full body',
        partialBody.length < Buffer.concat(modResult.frames).length,
        'partial=' + partialBody.length + ' full=' + Buffer.concat(modResult.frames).length);

    // Verify the partial body is valid tus framing
    var TusIngest = require('../classes/Safecloud/TusIngest');
    var tmpFile = path.join(os.tmpdir(), 'sync-test-' + Date.now() + '.bin');
    fs.writeFileSync(tmpFile, partialBody);
    var fd = fs.openSync(tmpFile, 'r');
    var parsedCount = TusIngest.walkFrames(fd, partialBody.length, function () {});
    fs.closeSync(fd);
    fs.unlinkSync(tmpFile);
    check('e2e: partial body parses as 5 valid frames', parsedCount === 5);

    ep.close();

    // ════════════════════════════════════════════════════════════════════════
    section('G. Merkle root consistency with Q.Data.Merkle');

    // The rootCid from EncryptParallel should match Q.Data.Merkle.build
    var testCids = origResult.cids;
    var merkleRoot = await Merkle.build(testCids);
    check('EncryptParallel rootCid matches Q.Data.Merkle.build', origResult.rootCid === merkleRoot);

    // ════════════════════════════════════════════════════════════════════════
    section('H. HTTP sync/diff endpoint simulation');

    // Build a mock Jets-like HTTP server with the sync/diff endpoint
    var httpJetIndex = new Set(origResult.cids);
    var httpSyncEngine = SyncEngine.create({
        hasCid: function (c) { return httpJetIndex.has(c); }
    });
    var app = express();
    app.post('/Safecloud/sync/diff', function (req, res) {
        var body = '';
        req.on('data', function (c) { body += c; });
        req.on('end', function () {
            httpSyncEngine.sync(JSON.parse(body)).then(function (r) {
                res.json(r);
            }).catch(function (e) {
                res.status(400).json({ error: e.message });
            });
        });
    });
    var srv = http.createServer(app);
    await new Promise(function (resolve) { srv.listen(0, '127.0.0.1', resolve); });
    var port = srv.address().port;

    // Client sends sync/diff request
    var httpResult = await new Promise(function (resolve, reject) {
        var payload = JSON.stringify({ cids: modResult.cids });
        var req = http.request({
            host: '127.0.0.1', port: port,
            path: '/Safecloud/sync/diff', method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
        }, function (res) {
            var parts = [];
            res.on('data', function (c) { parts.push(c); });
            res.on('end', function () {
                resolve(JSON.parse(Buffer.concat(parts).toString()));
            });
        });
        req.on('error', reject);
        req.end(payload);
    });
    check('HTTP sync/diff: strategy=list', httpResult.strategy === 'list');
    check('HTTP sync/diff: have=15', httpResult.have === 15,
        'have=' + httpResult.have);
    check('HTTP sync/diff: missing=5', httpResult.missing.length === 5,
        'missing=' + httpResult.missing.length);

    // With oldCids → merkle strategy over HTTP
    var httpResult2 = await new Promise(function (resolve, reject) {
        var payload = JSON.stringify({ cids: modResult.cids, oldCids: origResult.cids });
        var req = http.request({
            host: '127.0.0.1', port: port,
            path: '/Safecloud/sync/diff', method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
        }, function (res) {
            var parts = [];
            res.on('data', function (c) { parts.push(c); });
            res.on('end', function () {
                resolve(JSON.parse(Buffer.concat(parts).toString()));
            });
        });
        req.on('error', reject);
        req.end(payload);
    });
    check('HTTP sync/diff with oldCids: strategy=merkle', httpResult2.strategy === 'merkle');
    check('HTTP sync/diff with oldCids: missing=5', httpResult2.missing.length === 5);

    srv.close();

    // ════════════════════════════════════════════════════════════════════════
    section('I. scale: 10,000 CIDs, 500 missing');

    var scaleCids = [];
    for (var u = 0; u < 10000; u++) { scaleCids.push(randomCid()); }
    var scaleJetSet = new Set(scaleCids.slice(0, 9500));
    var scaleEngine = SyncEngine.create({
        hasCid: function (c) { return scaleJetSet.has(c); }
    });
    var t0 = Date.now();
    var scaleResult = scaleEngine.negotiate(scaleCids);
    var scaleMs = Date.now() - t0;
    check('10K CIDs negotiation: missing=500', scaleResult.missing.length === 500);
    check('10K CIDs negotiation: < 100ms', scaleMs < 100, scaleMs + 'ms');

    // Merkle tree diff at scale
    var scaleMod = scaleCids.slice();
    for (var v = 9500; v < 10000; v++) { scaleMod[v] = randomCid(); }
    var t1 = Date.now();
    var scaleTreeDiff = scaleEngine.merkleTreeDiff(scaleCids, scaleMod);
    var treeMs = Date.now() - t1;
    check('10K Merkle tree diff: toUpload=500', scaleTreeDiff.toUpload.length === 500);
    check('10K Merkle tree diff: < 500ms', treeMs < 500, treeMs + 'ms');
    check('10K Merkle tree diff: skipped subtrees (nodes < 20000)',
        scaleTreeDiff.nodesCompared < 20000,
        'nodesCompared=' + scaleTreeDiff.nodesCompared);

    console.log('\n' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
})().catch(function (e) {
    console.error(e);
    process.exit(1);
});
