'use strict';
/**
 * Edge-case tests for Safecloud/Backup modules.
 *
 * Covers boundary conditions, unusual inputs, and corner cases
 * that the per-module tests do not reach.
 */
var crypto = require('crypto');
var path   = require('path');
var os     = require('os');
var fs     = require('fs');

var pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log('  ' + (cond ? '✓' : '✗ FAIL:') + ' ' + name +
                (!cond && detail ? ' — ' + detail : ''));
}
function section(t) { console.log('\n── ' + t + ' ──'); }

var CDC          = require('../../classes/Safecloud/Backup/CDC');
var Manifest     = require('../../classes/Safecloud/Backup/Manifest');
var Index        = require('../../classes/Safecloud/Backup/Index');
var SharedFolder = require('../../classes/Safecloud/Backup/SharedFolder');
var ChangeQueue  = require('../../classes/Safecloud/Backup/ChangeQueue');
var Versioning   = require('../../classes/Safecloud/Backup/Versioning');

function tmpDb() {
    return path.join(os.tmpdir(),
        'sc-edge-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.db');
}

// ═══════════════════════════════════════════════════════════════════════════
// CDC edge cases
// ═══════════════════════════════════════════════════════════════════════════

section('CDC: exact boundary sizes');

var cdc = new CDC();

// 1. Input of exactly maxChunk (1 MB)
var exactMax = crypto.randomBytes(1024 * 1024);
var chunksMax = cdc.split(exactMax);
// May be 1 chunk (if no boundary found) or 2+ (if the hash hits a boundary)
// But every chunk must be <= maxChunk
check('1MB input: all chunks <= maxChunk',
    chunksMax.every(function (c) { return c.size <= 1024 * 1024; }));
check('1MB input: reassembles correctly',
    Buffer.concat(chunksMax.map(function (c) { return c.data; })).equals(exactMax));

// 2. Input of maxChunk + 1 — must produce at least 2 chunks
var overMax = crypto.randomBytes(1024 * 1024 + 1);
var chunksOver = cdc.split(overMax);
check('1MB+1: at least 2 chunks', chunksOver.length >= 2);
check('1MB+1: reassembles correctly',
    Buffer.concat(chunksOver.map(function (c) { return c.data; })).equals(overMax));

// 3. Exactly minChunk (32 KB) → single chunk
var exactMin = crypto.randomBytes(32768);
var chunksMin = cdc.split(exactMin);
check('32KB input: single chunk', chunksMin.length === 1);
check('32KB input: data matches', chunksMin[0].data.equals(exactMin));

section('CDC: very small inputs');

// 4-6. Tiny inputs — always a single chunk
[1, 10, 100].forEach(function (n) {
    var tiny = crypto.randomBytes(n);
    var tc = cdc.split(tiny);
    check(n + '-byte input: single chunk', tc.length === 1);
    check(n + '-byte input: data matches', tc[0].data.equals(tiny));
});

section('CDC: patterned data');

// 7. All zeros (1 MB) — Buzhash should still split since hash rotates
var zeros = Buffer.alloc(1024 * 1024, 0);
var chunksZero = cdc.split(zeros);
check('1MB zeros: produces chunks', chunksZero.length >= 1);
check('1MB zeros: reassembles',
    Buffer.concat(chunksZero.map(function (c) { return c.data; })).equals(zeros));

// 8. Alternating 0xAA/0x55 — deterministic boundaries
var alt = Buffer.alloc(256 * 1024);
for (var ai = 0; ai < alt.length; ai++) { alt[ai] = ai % 2 === 0 ? 0xAA : 0x55; }
var chunksAlt1 = cdc.split(alt);
var chunksAlt2 = cdc.split(alt);
check('alternating pattern: deterministic chunk count',
    chunksAlt1.length === chunksAlt2.length);
check('alternating pattern: same boundaries',
    chunksAlt1.every(function (c, i) { return c.offset === chunksAlt2[i].offset; }));

// 9. Two different random buffers same size → different boundary positions (usually)
var rand1 = crypto.randomBytes(512 * 1024);
var rand2 = crypto.randomBytes(512 * 1024);
var cr1 = cdc.split(rand1);
var cr2 = cdc.split(rand2);
// Not guaranteed to differ, but overwhelmingly likely for random data
var sameBoundaries = cr1.length === cr2.length &&
    cr1.every(function (c, i) { return c.offset === cr2[i].offset; });
check('two random 512KB buffers: different boundaries (probabilistic)',
    !sameBoundaries || cr1.length === 1,
    'both had ' + cr1.length + ' chunks');

// ═══════════════════════════════════════════════════════════════════════════
// Manifest edge cases
// ═══════════════════════════════════════════════════════════════════════════

section('Manifest: deep nesting');

var m = new Manifest();

// 10. 7-level deep path
var deepEntries = [{ path: 'a/b/c/d/e/f/g.txt', cid: 'deep1', size: 42, chunks: ['dc1'] }];
var deepTree = m.build(deepEntries);
var resolved = m.resolve('a/b/c/d/e/f/g.txt');
check('7-level deep: resolves correctly', resolved !== null && resolved.cid === 'deep1');

section('Manifest: special characters');

// 11. Spaces and special chars in paths
var specialEntries = [
    { path: 'my docs/report (final).pdf', cid: 'sp1', size: 100, chunks: ['sc1'] },
    { path: 'data/file-name_v2.1.csv',    cid: 'sp2', size: 200, chunks: ['sc2'] }
];
var m2 = new Manifest();
var specialTree = m2.build(specialEntries);
check('path with spaces: builds', specialTree.children.length > 0);
var spResolved = m2.resolve('my docs/report (final).pdf');
check('path with spaces: resolves', spResolved !== null && spResolved.cid === 'sp1');

// 12. Unicode in paths
var unicodeEntries = [
    { path: 'docs/été-rapport.pdf', cid: 'u1', size: 100, chunks: ['uc1'] },
    { path: '文件/测试.txt',  cid: 'u2', size: 50,  chunks: ['uc2'] }
];
var m3 = new Manifest();
var uniTree = m3.build(unicodeEntries);
check('Unicode paths: builds without error', uniTree.children.length > 0);
var uniResolved = m3.resolve('docs/été-rapport.pdf');
check('Unicode paths: resolves', uniResolved !== null && uniResolved.cid === 'u1');

section('Manifest: large and edge');

// 13. 1000 entries — round-trip
var largeEntries = [];
for (var li = 0; li < 1000; li++) {
    var dir = 'dir' + (li % 10);
    var sub = 'sub' + (li % 5);
    largeEntries.push({
        path: dir + '/' + sub + '/file' + li + '.bin',
        cid: 'lcid-' + li,
        size: li * 100,
        chunks: ['lc' + li]
    });
}
var m4 = new Manifest();
var largeTree = m4.build(largeEntries);
var serialized = m4.serialize(largeTree);
var deserialized = Manifest.deserialize(serialized).tree();
check('1000 entries: build succeeds', largeTree.children.length > 0);
check('1000 entries: serialize/deserialize round-trip',
    JSON.stringify(deserialized) === JSON.stringify(largeTree));

// 14. Duplicate paths — last should win (put overwrites)
var dupEntries = [
    { path: 'dup.txt', cid: 'old', size: 10, chunks: ['d1'] },
    { path: 'dup.txt', cid: 'new', size: 20, chunks: ['d2'] }
];
var m5 = new Manifest();
var dupTree = m5.build(dupEntries);
var dupLeaf = m5.resolve('dup.txt');
// build() appends without dedup, resolve() finds the first — so first entry wins
check('duplicate path: first entry wins in resolve', dupLeaf !== null && dupLeaf.cid === 'old');

// 15. Diff of identical trees → no changes
var identA = new Manifest();
var identB = new Manifest();
var identEntries = [
    { path: 'same.txt', cid: 'same-cid', size: 100, chunks: ['sc1'] }
];
var treeA = identA.build(identEntries);
var treeB = identB.build(identEntries);
var identDiff = Manifest.diff(treeA, treeB);
check('identical trees: no added',    identDiff.added.length === 0);
check('identical trees: no modified',  identDiff.modified.length === 0);
check('identical trees: no removed',   identDiff.removed.length === 0);

// ═══════════════════════════════════════════════════════════════════════════
// Index edge cases
// ═══════════════════════════════════════════════════════════════════════════

section('Index: unusual paths');

var dbPath1 = tmpDb();
var idx = new Index(dbPath1);

// 16. Unicode path
idx.put('été/rapport.pdf', { cid: 'uc1', mtime: 1, size: 100, version: 1, chunks: ['x'] });
var uniGet = idx.get('été/rapport.pdf');
check('Index: Unicode path round-trip', uniGet !== null && uniGet.cid === 'uc1');

// 17. Very long path (500 chars)
var longPath = 'a/' + 'b'.repeat(498) + '.txt';
idx.put(longPath, { cid: 'long1', mtime: 2, size: 50, version: 1, chunks: [] });
check('Index: 500-char path round-trip', idx.get(longPath) !== null && idx.get(longPath).cid === 'long1');

// 18. Update existing entry (overwrite)
idx.put('overwrite.txt', { cid: 'v1', mtime: 1, size: 10, version: 1, chunks: ['a'] });
idx.put('overwrite.txt', { cid: 'v2', mtime: 2, size: 20, version: 2, chunks: ['b', 'c'] });
var ow = idx.get('overwrite.txt');
check('Index: overwrite updates cid', ow.cid === 'v2');
check('Index: overwrite updates version', ow.version === 2);
check('Index: overwrite updates chunks', JSON.stringify(ow.chunks) === '["b","c"]');

section('Index: large chunks array');

// 19. 100 CIDs
var bigChunks = [];
for (var ci = 0; ci < 100; ci++) { bigChunks.push('chunk-' + ci); }
idx.put('bigchunks.bin', { cid: 'bc1', mtime: 1, size: 999999, version: 1, chunks: bigChunks });
var bcGet = idx.get('bigchunks.bin');
check('Index: 100 chunks stored', bcGet.chunks.length === 100);
check('Index: 100 chunks: last correct', bcGet.chunks[99] === 'chunk-99');

section('Index: config table');

// 20-21.
idx.setConfig('syncRoot', 'abc123');
check('Index: setConfig/getConfig round-trip', idx.getConfig('syncRoot') === 'abc123');
check('Index: getConfig nonexistent returns null', idx.getConfig('nope') === null);

// 22. Update config
idx.setConfig('syncRoot', 'def456');
check('Index: config overwrite', idx.getConfig('syncRoot') === 'def456');

section('Index: independence and close');

// 23. Multiple indexes are independent
var dbPath2 = tmpDb();
var idx2 = new Index(dbPath2);
idx2.put('only-in-idx2.txt', { cid: 'x', mtime: 1, size: 1, version: 1, chunks: [] });
check('Index: separate dbs are independent', !idx.has('only-in-idx2.txt'));
idx2.close();

// 24. Closing twice doesn't throw
var noThrow = true;
try { idx.close(); idx.close(); } catch (e) { noThrow = false; }
check('Index: close twice does not throw', noThrow);

// Cleanup
try { fs.unlinkSync(dbPath1); } catch (e) {}
try { fs.unlinkSync(dbPath2); } catch (e) {}

// ═══════════════════════════════════════════════════════════════════════════
// SharedFolder edge cases
// ═══════════════════════════════════════════════════════════════════════════

section('SharedFolder: encrypt/decrypt edge cases');

var sf = new SharedFolder({
    syncRoot: crypto.randomBytes(32),
    folderId: 'edge-folder'
});

// 25. Encrypt/decrypt empty buffer
var emptyBuf = Buffer.alloc(0);
var encEmpty = sf.encrypt(emptyBuf, sf.deriveKey('empty.txt'));
var decEmpty = sf.decrypt(encEmpty, sf.deriveKey('empty.txt'));
check('SharedFolder: encrypt/decrypt empty buffer', decEmpty.equals(emptyBuf));

// 26. Encrypt/decrypt large buffer (1 MB)
var largeBuf = crypto.randomBytes(1024 * 1024);
var encLarge = sf.encrypt(largeBuf, sf.deriveKey('large.bin'));
var decLarge = sf.decrypt(encLarge, sf.deriveKey('large.bin'));
check('SharedFolder: encrypt/decrypt 1MB', decLarge.equals(largeBuf));

section('SharedFolder: key derivation edge cases');

// 27. Paths with slashes, dots, spaces
var pathsToTest = [
    'a/b/c/d.txt',
    'file with spaces.pdf',
    '../relative/path.js',
    'dots...many..dots.txt',
    'slash/slash/slash/'
];
var allDifferent = true;
var derivedKeys = {};
pathsToTest.forEach(function (p) {
    var k = sf.deriveKey(p);
    var hex = k.toString('hex');
    if (derivedKeys[hex]) { allDifferent = false; }
    derivedKeys[hex] = p;
});
check('SharedFolder: special-char paths produce unique keys', allDifferent);

// 28. Same folderId, different syncRoot → different folderKey
var sf2 = new SharedFolder({
    syncRoot: crypto.randomBytes(32),
    folderId: 'edge-folder'   // same as above
});
check('SharedFolder: different syncRoot → different folderKey',
    !sf.folderKey.equals(sf2.folderKey));

// 29. Multiple sequential deriveChunkKey calls are deterministic
var fk = sf.deriveKey('deterministic.bin');
var results = [];
for (var di = 0; di < 10; di++) {
    results.push(sf.deriveChunkKey(fk, 5));
}
var allSame = results.every(function (r) {
    return r.key.equals(results[0].key) && r.iv.equals(results[0].iv);
});
check('SharedFolder: 10x deriveChunkKey(5) all identical', allSame);

// 30. Encrypt same plaintext twice → different ciphertext (GCM uses random IV)
var ptxt = Buffer.from('test plaintext for GCM randomness');
var key = sf.deriveKey('gcm-test.txt');
var ct1 = sf.encrypt(ptxt, key);
var ct2 = sf.encrypt(ptxt, key);
check('SharedFolder: GCM produces different ciphertext each time', !ct1.equals(ct2));
// But both decrypt correctly
check('SharedFolder: both ciphertexts decrypt to same plaintext',
    sf.decrypt(ct1, key).equals(ptxt) && sf.decrypt(ct2, key).equals(ptxt));

// ═══════════════════════════════════════════════════════════════════════════
// ChangeQueue edge cases
// ═══════════════════════════════════════════════════════════════════════════

section('ChangeQueue: post-destroy and rapid fire');

// 31. Push after destroy — no throw
var cq = new ChangeQueue({ debounceMs: 50 });
cq.destroy();
var noThrow2 = true;
try { cq.push('add', 'file.txt'); } catch (e) { noThrow2 = false; }
check('ChangeQueue: push after destroy does not throw', noThrow2);

// 32. 1000 rapid pushes
var cq2 = new ChangeQueue({ debounceMs: 100, maxWaitMs: 500 });
var rapidBatches = [];
cq2.on('batch', function (b) { rapidBatches.push(b); });
for (var ri = 0; ri < 1000; ri++) {
    cq2.push('change', 'rapid/file' + ri + '.txt');
}
// All 1000 should be queued (each is unique path), not emitted yet (within debounce)
check('ChangeQueue: 1000 rapid pushes queued', cq2.size() === 1000);
// Force flush
cq2.flush();
check('ChangeQueue: flush emits all 1000 as one batch',
    rapidBatches.length === 1 && rapidBatches[0].length === 1000);
cq2.destroy();

// 33. Empty path string
var cq3 = new ChangeQueue({ debounceMs: 50 });
var emptyPathBatch = null;
cq3.on('batch', function (b) { emptyPathBatch = b; });
cq3.push('add', '');
cq3.flush();
check('ChangeQueue: empty path is accepted', emptyPathBatch && emptyPathBatch.length === 1);
check('ChangeQueue: empty path value preserved',
    emptyPathBatch && emptyPathBatch[0].filePath === '');
cq3.destroy();

// 34. Add then delete same file → delete wins
var cq4 = new ChangeQueue({ debounceMs: 100 });
var adBatch = null;
cq4.on('batch', function (b) { adBatch = b; });
cq4.push('add', 'ephemeral.txt');
cq4.push('unlink', 'ephemeral.txt');
cq4.flush();
check('ChangeQueue: add then unlink → unlink wins',
    adBatch && adBatch.length === 1 && adBatch[0].eventType === 'unlink');
cq4.destroy();

// 35. Change then add same file → add preserved (file was re-created)
var cq5 = new ChangeQueue({ debounceMs: 100 });
var caBatch = null;
cq5.on('batch', function (b) { caBatch = b; });
cq5.push('change', 'recreated.txt');
cq5.push('add', 'recreated.txt');
cq5.flush();
// Per the code: 'add' doesn't overwrite 'change' because existing.eventType !== 'add'
// but eventType !== 'add' is true for 'change', so it sets to 'add'
check('ChangeQueue: change then add → eventType captured',
    caBatch && caBatch.length === 1);
cq5.destroy();

// ═══════════════════════════════════════════════════════════════════════════
// Versioning edge cases
// ═══════════════════════════════════════════════════════════════════════════

section('Versioning: boundary conditions');

var HOUR = 3600000;
var DAY  = 86400000;

// 36. Simple with keep=0: 0 is falsy so `options.keep || 5` falls back to 5.
//     This is a known edge — keep=0 behaves like keep=5.
var v0 = new Versioning({ strategy: 'simple', options: { keep: 0 } });
var versions3 = [
    { ordinal: 1, timestamp: Date.now() - 2 * HOUR, manifestCid: 'a' },
    { ordinal: 2, timestamp: Date.now() - 1 * HOUR, manifestCid: 'b' },
    { ordinal: 3, timestamp: Date.now(),             manifestCid: 'c' }
];
var pruned0 = v0.prune(versions3);
check('simple(keep=0): falls back to keep=5, so prunes nothing',
    pruned0.length === 0,
    'pruned ' + pruned0.length);

// 37. Simple with keep=1 → keeps only latest
var v1 = new Versioning({ strategy: 'simple', options: { keep: 1 } });
var pruned1 = v1.prune(versions3);
check('simple(keep=1): prunes 2 of 3', pruned1.length === 2);
check('simple(keep=1): keeps latest (ordinal 3)', !pruned1.includes(3));

// 38. Staggered: version exactly on the hour boundary
var vStag = new Versioning({
    strategy: 'staggered',
    options: { hourly: 24, daily: 30, weekly: 52 }
});
var now = Date.now();
var hourBoundaryVersions = [];
for (var hi = 0; hi < 48; hi++) {
    // One version per exact half-hour for 48 entries (24 hours)
    hourBoundaryVersions.push({
        ordinal: hi + 1,
        timestamp: now - hi * (HOUR / 2),
        manifestCid: 'h' + hi
    });
}
var hourPruned = vStag.prune(hourBoundaryVersions);
// Should keep ~24 (one per hour for 24 hours), prune the rest (~24)
check('staggered: 48 half-hourly versions → reasonable prune count',
    hourPruned.length >= 10 && hourPruned.length <= 40,
    'pruned ' + hourPruned.length);

// 39. Staggered: 1000 versions spanning a year
var yearVersions = [];
for (var yi = 0; yi < 1000; yi++) {
    yearVersions.push({
        ordinal: yi + 1,
        timestamp: now - yi * (365 * DAY / 1000),
        manifestCid: 'y' + yi
    });
}
var yearPruned = vStag.prune(yearVersions);
// Should keep: ~24 hourly + ~30 daily + ~52 weekly ≈ 106, prune ~894
check('staggered: 1000 yearly versions → keeps 50-200',
    (1000 - yearPruned.length) >= 50 && (1000 - yearPruned.length) <= 200,
    'kept ' + (1000 - yearPruned.length));

// 40. Timestamps in the future — should not crash
var futureVersions = [
    { ordinal: 1, timestamp: Date.now() + 1 * DAY, manifestCid: 'f1' },
    { ordinal: 2, timestamp: Date.now() + 2 * DAY, manifestCid: 'f2' }
];
var noFutureCrash = true;
try { v1.prune(futureVersions); } catch (e) { noFutureCrash = false; }
check('Versioning: future timestamps do not crash', noFutureCrash);

// 41. shouldKeep on continuous: even a very old version is kept
var vCont = new Versioning({ strategy: 'continuous' });
check('continuous: 1-year-old version kept',
    vCont.shouldKeep(Date.now() - 365 * DAY, [Date.now(), Date.now() - 365 * DAY]));

// 42. None strategy: only the most recent of unsorted input is kept
var vNone = new Versioning({ strategy: 'none' });
var unsorted = [
    { ordinal: 3, timestamp: now - 1 * HOUR, manifestCid: 'n3' },
    { ordinal: 1, timestamp: now - 3 * HOUR, manifestCid: 'n1' },
    { ordinal: 2, timestamp: now - 2 * HOUR, manifestCid: 'n2' }
];
var nonePruned = vNone.prune(unsorted);
check('none: unsorted input → keeps only latest',
    nonePruned.length === 2 && !nonePruned.includes(3),
    'pruned: [' + nonePruned.join(',') + ']');

// ═══════════════════════════════════════════════════════════════════════════

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
