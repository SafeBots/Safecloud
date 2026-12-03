'use strict';
/**
 * Tests for Safecloud/Archive/Manager — archive management operations.
 */

var fs     = require('fs');
var path   = require('path');
var crypto = require('crypto');
var zlib   = require('zlib');
var os     = require('os');

var pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log('  ' + (cond ? '✓' : '✗ FAIL:') + ' ' + name + (!cond && detail ? ' — ' + detail : ''));
}
function section(t) { console.log('\n── ' + t + ' ──'); }

var Manager = require('../../classes/Safecloud/Archive/Manager');

var TMP = path.join(os.tmpdir(), 'safecloud-test-manager-' + process.pid);
fs.mkdirSync(TMP, { recursive: true });

// ── Helpers ─────────────────────────────────────────────────────────────────

function buildTestArchive(archivePath, files) {
    // Build a test archive with real chunks whose CIDs are SHA-256 hashes
    var MAGIC       = Buffer.from('SFCL');
    var FOOTER_SIZE = 32;
    var preamble    = Buffer.from(Manager.PREAMBLE, 'utf8');

    var fd = fs.openSync(archivePath, 'w');
    fs.writeSync(fd, preamble, 0, preamble.length, 0);

    var offset = preamble.length;
    var children = [];

    for (var i = 0; i < files.length; i++) {
        var f = files[i];
        var data = Buffer.from(f.content, 'utf8');
        var cid = crypto.createHash('sha256').update(data).digest('hex');

        fs.writeSync(fd, data, 0, data.length, offset);

        children.push({
            name: f.name,
            cid: cid,
            size: data.length,
            chunkCount: 1,
            offset: offset,
            length: data.length,
            chunks: [{ cid: cid, offset: offset, size: data.length }]
        });

        offset += data.length;
    }

    var tree = {
        name: '/',
        cid: null,
        size: offset - preamble.length,
        chunkCount: children.length,
        offset: preamble.length,
        length: offset - preamble.length,
        children: children,
        meta: { name: 'Test Archive', folders: ['/test'] }
    };

    var treeJson = Buffer.from(JSON.stringify(tree), 'utf8');
    var treeCompressed = zlib.deflateSync(treeJson);

    fs.writeSync(fd, treeCompressed, 0, treeCompressed.length, offset);

    var footer = Buffer.alloc(FOOTER_SIZE);
    footer.writeUIntBE(offset, 0, 6);                 // treeOffset
    footer.writeUIntBE(treeCompressed.length, 6, 6);   // treeSize
    footer.writeUInt32BE(children.length, 12);          // chunkCount
    footer.writeUInt16BE(2, 16);                        // version
    MAGIC.copy(footer, FOOTER_SIZE - 4);               // magic

    fs.writeSync(fd, footer, 0, FOOTER_SIZE, offset + treeCompressed.length);
    fs.closeSync(fd);

    return { tree: tree, children: children };
}

// ── create ──────────────────────────────────────────────────────────────────

section('create');

var createPath = path.join(TMP, 'created.safecloud');
var created = Manager.create(createPath, {
    name: 'My Documents',
    folders: ['~/Documents'],
    keyFingerprint: 'abc123'
});

check('create returns path', created.path === createPath);
check('create returns tree', created.tree && created.tree.name === '/');
check('create file exists', fs.existsSync(createPath));

// Verify preamble is at the start of the file
var rawContent = fs.readFileSync(createPath);
var preambleBufLen = Buffer.from(Manager.PREAMBLE, 'utf8').length;
var preambleStr = rawContent.slice(0, preambleBufLen).toString('utf8');
check('preamble at start of file', preambleStr === Manager.PREAMBLE);

// Verify SFCL footer at end
var footerSlice = rawContent.slice(rawContent.length - 4);
check('SFCL magic at end', footerSlice.equals(Buffer.from('SFCL')));

// Verify meta
check('meta.name set', created.tree.meta.name === 'My Documents');
check('meta.folders set', Array.isArray(created.tree.meta.folders) && created.tree.meta.folders[0] === '~/Documents');
check('meta.keyFingerprint set', created.tree.meta.keyFingerprint === 'abc123');
check('meta.createdAt exists', typeof created.tree.meta.createdAt === 'string');

// ── open ────────────────────────────────────────────────────────────────────

section('open');

var openResult = Manager.open(createPath);
check('open returns path', openResult.path === createPath);
check('open returns tree', openResult.tree && openResult.tree.name === '/');
check('open returns chunkCount', openResult.chunkCount === 0);
check('open returns footer', openResult.footer && typeof openResult.footer.treeOffset === 'number');
check('open meta preserved', openResult.tree.meta && openResult.tree.meta.name === 'My Documents');

// Open a file with real chunks
var testPath = path.join(TMP, 'test-with-data.safecloud');
var testData = buildTestArchive(testPath, [
    { name: 'hello.txt', content: 'Hello World' },
    { name: 'readme.md', content: '# README\nThis is a test.' }
]);

var opened = Manager.open(testPath);
check('open with data returns 2 chunks', opened.chunkCount === 2);
check('open with data has 2 children', opened.tree.children.length === 2);

// Invalid archive
var badPath = path.join(TMP, 'bad.safecloud');
fs.writeFileSync(badPath, 'not an archive');
var openErr = null;
try { Manager.open(badPath); } catch (e) { openErr = e; }
check('open rejects invalid archive', openErr !== null,
    openErr ? openErr.message : 'no error');

// ── verify ──────────────────────────────────────────────────────────────────

section('verify');

var verifyResult = Manager.verify(testPath);
check('verify reports valid', verifyResult.valid === true);
check('verify reports total chunks', verifyResult.total === 2);
check('verify no failed CIDs', verifyResult.failed.length === 0);

// Corrupt a chunk and verify
var corruptPath = path.join(TMP, 'corrupt.safecloud');
fs.copyFileSync(testPath, corruptPath);
var cfd = fs.openSync(corruptPath, 'r+');
// Write garbage over part of the first chunk (after preamble)
var preambleLen = Buffer.from(Manager.PREAMBLE, 'utf8').length;
fs.writeSync(cfd, Buffer.from('CORRUPT'), 0, 7, preambleLen);
fs.closeSync(cfd);

var corruptResult = Manager.verify(corruptPath);
check('verify detects corruption', corruptResult.valid === false);
check('verify reports 1 failure', corruptResult.failed.length === 1);

// ── stats ───────────────────────────────────────────────────────────────────

section('stats');

var statsResult = Manager.stats(testPath);
check('stats returns name', statsResult.name === 'Test Archive');
check('stats returns totalSize > 0', statsResult.totalSize > 0);
check('stats returns fileSize > 0', statsResult.fileSize > 0);
check('stats returns chunkCount 2', statsResult.chunkCount === 2);
check('stats returns uniqueCids 2', statsResult.uniqueCids === 2);
check('stats dedupRatio is 0 (no dupes)', statsResult.dedupRatio === 0);
check('stats treeDepth is 1', statsResult.treeDepth === 1);

// ── diff ────────────────────────────────────────────────────────────────────

section('diff');

var testPathB = path.join(TMP, 'test-b.safecloud');
buildTestArchive(testPathB, [
    { name: 'hello.txt', content: 'Hello World' }, // same as A
    { name: 'other.txt', content: 'Different content' }
]);

var diffResult = Manager.diff(testPath, testPathB);
check('diff finds 1 common CID', diffResult.common.length === 1, 'got ' + diffResult.common.length);
check('diff finds 1 onlyInA', diffResult.onlyInA.length === 1, 'got ' + diffResult.onlyInA.length);
check('diff finds 1 onlyInB', diffResult.onlyInB.length === 1, 'got ' + diffResult.onlyInB.length);

// Self-diff
var selfDiff = Manager.diff(testPath, testPath);
check('self-diff: 0 onlyInA', selfDiff.onlyInA.length === 0);
check('self-diff: 0 onlyInB', selfDiff.onlyInB.length === 0);
check('self-diff: all common', selfDiff.common.length === 2);

// ── merge ───────────────────────────────────────────────────────────────────

section('merge');

var mergePath = path.join(TMP, 'merged.safecloud');
var mergeResult = Manager.merge(testPath, testPathB, mergePath);
check('merge file exists', fs.existsSync(mergePath));
check('merge deduped 1 chunk', mergeResult.deduped === 1, 'deduped=' + mergeResult.deduped);
check('merge has 3 unique chunks', mergeResult.chunkCount === 3, 'count=' + mergeResult.chunkCount);

// Verify merged archive opens
var mergedOpened = Manager.open(mergePath);
check('merged archive opens', mergedOpened.tree.name === '/');
check('merged has children from both', mergedOpened.tree.children.length >= 2);

// ── slice ───────────────────────────────────────────────────────────────────

section('slice');

var sliceCid = testData.children[0].cid; // hello.txt
var slicePath = path.join(TMP, 'slice.safecloud');
var sliceResult = Manager.slice(testPath, sliceCid, slicePath);
check('slice file exists', fs.existsSync(slicePath));
check('slice has 1 chunk', sliceResult.chunkCount === 1);

var sliceOpened = Manager.open(slicePath);
check('sliced archive opens', sliceOpened.tree.name === testData.children[0].name);

// Slice with bad CID
var sliceErr = null;
try { Manager.slice(testPath, 'nonexistent', path.join(TMP, 'bad-slice.safecloud')); }
catch (e) { sliceErr = e; }
check('slice rejects bad CID', sliceErr && sliceErr.message.includes('not found'));

// ── prune ───────────────────────────────────────────────────────────────────

section('prune');

var prunePath = path.join(TMP, 'prune.safecloud');
fs.copyFileSync(testPath, prunePath);

// Keep only the first chunk
var keepCid = testData.children[0].cid;
var pruneResult = Manager.prune(prunePath, [keepCid]);
check('prune kept 1', pruneResult.kept === 1);
check('prune removed 1', pruneResult.removed === 1);

// Verify pruned archive
var prunedOpened = Manager.open(prunePath);
var prunedChunks = [];
(function walkPruned(node) {
    if (node.chunks) prunedChunks.push.apply(prunedChunks, node.chunks);
    if (node.children) node.children.forEach(walkPruned);
})(prunedOpened.tree);
check('pruned archive has 1 chunk', prunedChunks.length === 1);
check('pruned chunk CID matches', prunedChunks[0].cid === keepCid);

// ── compact ─────────────────────────────────────────────────────────────────

section('compact');

var compactPath = path.join(TMP, 'compact.safecloud');
fs.copyFileSync(testPath, compactPath);

var compactResult = Manager.compact(compactPath);
check('compact returns chunkCount', compactResult.chunkCount === 2);
check('compact savedBytes >= 0', compactResult.savedBytes >= 0);

// Verify compacted archive
var compactVerify = Manager.verify(compactPath);
check('compacted archive still valid', compactVerify.valid === true);

// ── setMeta ─────────────────────────────────────────────────────────────────

section('setMeta');

var metaPath = path.join(TMP, 'meta.safecloud');
fs.copyFileSync(testPath, metaPath);

Manager.setMeta(metaPath, {
    name: 'Updated Archive',
    description: 'A test archive with updated metadata',
    customField: 42
});

var metaOpened = Manager.open(metaPath);
check('setMeta updates name', metaOpened.tree.meta.name === 'Updated Archive');
check('setMeta adds description', metaOpened.tree.meta.description === 'A test archive with updated metadata');
check('setMeta adds custom field', metaOpened.tree.meta.customField === 42);
check('setMeta preserves folders', Array.isArray(metaOpened.tree.meta.folders));

// Verify data integrity after setMeta
var metaVerify = Manager.verify(metaPath);
check('archive still valid after setMeta', metaVerify.valid === true);

// ── Cleanup ─────────────────────────────────────────────────────────────────

fs.rmSync(TMP, { recursive: true, force: true });

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
