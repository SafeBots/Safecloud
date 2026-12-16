/**
 * StreamingUploader — pipelined encrypt + upload across all storage targets.
 *
 *   node tests/streaming_uploader.test.js
 *
 * Covers: MemorySink, ArchiveSink (local .safecloud files, USB volumes),
 * TusSink (Jets over tus HTTP), archive-to-archive sync, chunk-level resume,
 * pipelining, large file simulation, and the full Jet integration path.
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

var StreamingUploader = require('../classes/Safecloud/StreamingUploader');
var EncryptParallel   = require('../classes/Safecloud/EncryptParallel');
var SyncEngine        = require('../classes/Safecloud/SyncEngine');
var RawCID            = require('../classes/Safecloud/RawCID');

function makeChunks(count, size) {
    var out = [];
    for (var i = 0; i < count; i++) { out.push(crypto.randomBytes(size || 1024)); }
    return out;
}

var tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), 'su-' + n + '-'));

(async () => {
    var rootKey = crypto.randomBytes(32);

    // ════════════════════════════════════════════════════════════════════════
    section('A. MemorySink — basic pipeline');

    var sink = new StreamingUploader.MemorySink();
    var su = StreamingUploader.create({ rootKey: rootKey, sink: sink, workers: 0, batchSize: 8 });

    var chunks = makeChunks(20, 2048);
    var progress = [];
    var suOrig = StreamingUploader.create({
        rootKey: rootKey, sink: sink, workers: 0, batchSize: 8,
        onProgress: function (p) { progress.push(p); }
    });
    var r = await suOrig.store(chunks);

    check('stores 20 chunks', sink.chunks.size === 20);
    check('uploaded=20, skipped=0', r.uploaded === 20 && r.skipped === 0);
    check('produces a rootCid', typeof r.rootCid === 'string' && r.rootCid.length > 10);
    check('produces 20 CIDs', r.cids.length === 20);
    check('finalized with rootCid', sink.finalized && sink.finalized.rootCid === r.rootCid);
    check('progress reports phases', progress.some(function (p) { return p.phase === 'uploading'; }) &&
        progress.some(function (p) { return p.phase === 'done'; }));
    check('batches: multiple putBatch calls (batchSize=8)', sink.batches.length >= 2,
        'batches=' + sink.batches.join(','));

    suOrig.close();

    // ════════════════════════════════════════════════════════════════════════
    section('B. MemorySink — chunk-level resume (skip what target has)');

    // Store again with the same chunks → everything skipped
    var sink2 = new StreamingUploader.MemorySink();
    // Pre-populate with the first 15 chunks
    for (var i = 0; i < 15; i++) {
        var cid = r.cids[i];
        sink2.chunks.set(cid, { cid: cid });
    }
    var su2 = StreamingUploader.create({ rootKey: rootKey, sink: sink2, workers: 0, batchSize: 8 });
    var r2 = await su2.store(chunks);

    check('resume: same rootCid', r2.rootCid === r.rootCid);
    check('resume: skipped=15 (already in target)', r2.skipped === 15);
    check('resume: uploaded=5 (only the missing ones)', r2.uploaded === 5);
    check('resume: total chunks in sink = 20', sink2.chunks.size === 20);

    su2.close();

    // All chunks present → nothing uploaded
    var sink3 = new StreamingUploader.MemorySink();
    r.cids.forEach(function (c) { sink3.chunks.set(c, { cid: c }); });
    var su3 = StreamingUploader.create({ rootKey: rootKey, sink: sink3, workers: 0 });
    var r3 = await su3.store(chunks);
    check('fully synced: uploaded=0, skipped=20', r3.uploaded === 0 && r3.skipped === 20);
    su3.close();

    // ════════════════════════════════════════════════════════════════════════
    section('C. ArchiveSink — write to local .safecloud file');

    var archiveDir  = tmp('archive');
    var archivePath = path.join(archiveDir, 'test.safecloud');

    var archiveSink = new StreamingUploader.ArchiveSink(archivePath);
    var suArch = StreamingUploader.create({ rootKey: rootKey, sink: archiveSink, workers: 0, batchSize: 10 });
    var rArch = await suArch.store(chunks);

    check('archive: file created', fs.existsSync(archivePath));
    check('archive: rootCid matches', rArch.rootCid === r.rootCid);
    check('archive: uploaded=20', rArch.uploaded === 20);
    check('archive: file has SFCL footer', (function () {
        var buf = Buffer.alloc(4);
        var fd = fs.openSync(archivePath, 'r');
        var stat = fs.fstatSync(fd);
        fs.readSync(fd, buf, 0, 4, stat.size - 4);
        fs.closeSync(fd);
        return buf.toString() === 'SFCL';
    })());

    suArch.close();
    archiveSink.close();

    // ════════════════════════════════════════════════════════════════════════
    section('D. ArchiveSink — resume into existing archive (chunk-level skip)');

    // Modify chunks 15-19, same root key (simulating an updated file)
    var modChunks = chunks.slice();
    for (var j = 15; j < 20; j++) { modChunks[j] = crypto.randomBytes(2048); }

    var archiveSink2 = new StreamingUploader.ArchiveSink(archivePath);
    check('archive resume: loaded existing CIDs', archiveSink2.cidIndex.size === 20);

    var suArch2 = StreamingUploader.create({ rootKey: rootKey, sink: archiveSink2, workers: 0, batchSize: 10 });
    var rArch2 = await suArch2.store(modChunks);

    check('archive resume: skipped=15 (unchanged chunks)', rArch2.skipped === 15);
    check('archive resume: uploaded=5 (new chunks)', rArch2.uploaded === 5);
    check('archive resume: total CIDs in index = 25 (old 20 + 5 new)',
        archiveSink2.cidIndex.size === 25,
        'cidIndex.size=' + archiveSink2.cidIndex.size);

    suArch2.close();
    archiveSink2.close();

    // ════════════════════════════════════════════════════════════════════════
    section('E. Archive-to-archive sync (simulating USB or second volume)');

    // Source archive has 20 chunks from the original upload
    var srcPath = archivePath;
    // Destination: a new archive on a different "volume"
    var dstDir  = tmp('usb');
    var dstPath = path.join(dstDir, 'backup.safecloud');

    // Read source archive CIDs
    var srcSink = new StreamingUploader.ArchiveSink(srcPath);
    var srcCids = Array.from(srcSink.cidIndex.keys());
    srcSink.close();

    // Create destination sink — empty archive
    var dstSink = new StreamingUploader.ArchiveSink(dstPath);
    check('archive-to-archive: dst starts empty', dstSink.cidIndex.size === 0);

    // Use the pipeline to sync: encrypt chunks → write to dst
    // But we don't have the plaintext anymore! In a real sync, the source
    // archive has the ciphertext and we'd copy it directly.
    // For this test, we re-encrypt from the original plaintext.
    var suSync = StreamingUploader.create({ rootKey: rootKey, sink: dstSink, workers: 0, batchSize: 10 });
    var rSync = await suSync.store(chunks);

    check('archive-to-archive: dst now has 20 chunks', dstSink.cidIndex.size === 20);
    check('archive-to-archive: same rootCid', rSync.rootCid === r.rootCid);
    check('archive-to-archive: dst file has SFCL footer', (function () {
        var buf = Buffer.alloc(4);
        var fd = fs.openSync(dstPath, 'r');
        var stat = fs.fstatSync(fd);
        fs.readSync(fd, buf, 0, 4, stat.size - 4);
        fs.closeSync(fd);
        return buf.toString() === 'SFCL';
    })());

    suSync.close();
    dstSink.close();

    // Now sync the modified chunks to the destination
    var dstSink2 = new StreamingUploader.ArchiveSink(dstPath);
    check('archive-to-archive sync: dst loaded 20 CIDs', dstSink2.cidIndex.size === 20);
    var suSync2 = StreamingUploader.create({ rootKey: rootKey, sink: dstSink2, workers: 0, batchSize: 10 });
    var rSync2 = await suSync2.store(modChunks);
    check('archive-to-archive sync: skipped=15', rSync2.skipped === 15);
    check('archive-to-archive sync: uploaded=5', rSync2.uploaded === 5);
    suSync2.close();
    dstSink2.close();

    // ════════════════════════════════════════════════════════════════════════
    section('F. TusSink — full Jet integration with tus endpoint');

    // Boot a real Jet-like server with Tus + SyncEngine + TusIngest
    var Tus = require('../classes/Safecloud/Tus');
    var TusIngest = require('../classes/Safecloud/TusIngest');
    var jetDir = tmp('jet');
    var jetStored = new Map();
    var jetCidIndex = new Set();

    var ingest = TusIngest.create({
        batchBytes: 50000,
        log: function () {},
        putBatch: function (payload) {
            payload.chunks.forEach(function (c) {
                jetStored.set(c.cid, c);
                jetCidIndex.add(c.cid);
            });
            return Promise.resolve({ results: payload.chunks.map(function (c) { return { cid: c.cid, stored: true }; }) });
        }
    });

    var tus = Tus.create({
        dir: jetDir, basePath: '/Safecloud/tus',
        validate: ingest.validate, onComplete: ingest.run,
        log: function () {}
    });

    var syncEngine = SyncEngine.create({
        hasCid: function (c) { return jetCidIndex.has(c); }
    });

    var app = express();
    app.use('/Safecloud/tus', tus.handler);
    app.post('/Safecloud/sync/diff', function (req, res) {
        var body = '';
        req.on('data', function (c) { body += c; });
        req.on('end', function () {
            syncEngine.sync(JSON.parse(body)).then(function (r) { res.json(r); }).catch(function (e) { res.status(400).json({ error: e.message }); });
        });
    });
    var srv = http.createServer(app);
    await new Promise(function (resolve) { srv.listen(0, '127.0.0.1', resolve); });
    var port = srv.address().port;
    var tusUrl  = 'http://127.0.0.1:' + port + '/Safecloud/tus';
    var syncUrl = 'http://127.0.0.1:' + port + '/Safecloud/sync/diff';

    // First upload: 20 chunks via tus pipeline
    var tusSink = new StreamingUploader.TusSink({ tusEndpoint: tusUrl, syncEndpoint: syncUrl });
    var suTus = StreamingUploader.create({ rootKey: rootKey, sink: tusSink, workers: 0, batchSize: 8 });
    var rTus = await suTus.store(chunks);

    // Wait for ingest to complete
    await until(function () { return jetStored.size >= 20; });

    check('tus: rootCid matches', rTus.rootCid === r.rootCid);
    check('tus: uploaded=20', rTus.uploaded === 20);
    check('tus: all 20 chunks reached the Jet', jetStored.size === 20);
    check('tus: CIDs match', r.cids.every(function (c) { return jetStored.has(c); }));

    suTus.close();

    // Resume: upload modified chunks — sync/diff skips the 15 unchanged
    var tusSink2 = new StreamingUploader.TusSink({ tusEndpoint: tusUrl, syncEndpoint: syncUrl });
    var suTus2 = StreamingUploader.create({ rootKey: rootKey, sink: tusSink2, workers: 0, batchSize: 8 });
    var rTus2 = await suTus2.store(modChunks);

    await until(function () { return jetStored.size >= 25; });

    check('tus resume: skipped=15 (sync/diff)', rTus2.skipped === 15);
    check('tus resume: uploaded=5', rTus2.uploaded === 5);
    check('tus resume: Jet now has 25 total chunks', jetStored.size === 25);

    suTus2.close();

    // All synced: nothing to upload
    var tusSink3 = new StreamingUploader.TusSink({ tusEndpoint: tusUrl, syncEndpoint: syncUrl });
    var suTus3 = StreamingUploader.create({ rootKey: rootKey, sink: tusSink3, workers: 0 });
    var rTus3 = await suTus3.store(chunks);
    check('tus fully synced: uploaded=0, skipped=20', rTus3.uploaded === 0 && rTus3.skipped === 20);
    suTus3.close();

    tus.close();
    srv.close();

    // ════════════════════════════════════════════════════════════════════════
    section('G. Large file simulation — 500 chunks, verify memory bounded');

    var bigChunks = makeChunks(500, 4096);
    var bigSink = new StreamingUploader.MemorySink();
    var suBig = StreamingUploader.create({ rootKey: rootKey, sink: bigSink, workers: 0, batchSize: 32 });

    var t0 = Date.now();
    var rBig = await suBig.store(bigChunks);
    var bigMs = Date.now() - t0;

    check('500 chunks: uploaded=500', rBig.uploaded === 500);
    check('500 chunks: 500 CIDs in sink', bigSink.chunks.size === 500);
    check('500 chunks: batched (not one giant call)',
        bigSink.batches.length > 1 && bigSink.batches.length <= Math.ceil(500 / 32) + 1,
        'batches=' + bigSink.batches.length);
    console.log('  → 500 × 4KB chunks: ' + bigMs + 'ms (' + Math.round(500 * 4096 / bigMs / 1000) + ' MB/s)');

    suBig.close();

    // ════════════════════════════════════════════════════════════════════════
    section('H. Deterministic encryption — same input always same output');

    var sink4 = new StreamingUploader.MemorySink();
    var su4 = StreamingUploader.create({ rootKey: rootKey, sink: sink4, workers: 0 });
    var r4 = await su4.store(chunks);
    check('deterministic: rootCid matches first run', r4.rootCid === r.rootCid);
    check('deterministic: CIDs match first run', r4.cids.join(',') === r.cids.join(','));
    su4.close();

    // ════════════════════════════════════════════════════════════════════════
    section('I. Parallel workers match sequential');

    var sinkSeq = new StreamingUploader.MemorySink();
    var sinkPar = new StreamingUploader.MemorySink();
    var suSeq = StreamingUploader.create({ rootKey: rootKey, sink: sinkSeq, workers: 0, batchSize: 8 });
    var suPar = StreamingUploader.create({ rootKey: rootKey, sink: sinkPar, workers: 2, batchSize: 8 });

    var smallChunks = makeChunks(16, 1024);
    var rSeq = await suSeq.store(smallChunks);
    var rPar = await suPar.store(smallChunks);

    check('parallel: same rootCid', rPar.rootCid === rSeq.rootCid);
    check('parallel: same CIDs', rPar.cids.join(',') === rSeq.cids.join(','));

    suSeq.close();
    suPar.close();

    console.log('\n' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
})().catch(function (e) {
    console.error(e);
    process.exit(1);
});
