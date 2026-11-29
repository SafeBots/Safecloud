'use strict';
/**
 * Tests for Archive.Manager — create, list, delete, getInfo
 */

var fs      = require('fs');
var path    = require('path');
var crypto  = require('crypto');
var Manager = require('../../classes/Safecloud/Archive/Manager');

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

// ─── Temp directory ─────────────────────────────────────────────────────────

var tmpDir = path.join(__dirname, '.test-archives-' + process.pid);

function setup() {
    try { fs.mkdirSync(tmpDir, { recursive: true }); } catch (e) { /* */ }
}

function cleanup() {
    try {
        var files = fs.readdirSync(tmpDir);
        for (var i = 0; i < files.length; i++) {
            fs.unlinkSync(path.join(tmpDir, files[i]));
        }
        fs.rmdirSync(tmpDir);
    } catch (e) { /* */ }
}

// ─── Tests ──────────────────────────────────────────────────────────────────

setup();

try {

// ── createArchive ───────────────────────────────────────────────────────
section('Manager.create');

var archive1Path = path.join(tmpDir, 'test-archive.safecloud');
var result1 = Manager.create(archive1Path, { name: 'Test Archive' });

check('create returns path', result1.path === archive1Path);
check('create returns tree', result1.tree && typeof result1.tree === 'object');
check('tree has root name', result1.tree.name === '/');
check('tree has empty children', Array.isArray(result1.tree.children) && result1.tree.children.length === 0);
check('tree has meta.name', result1.tree.meta && result1.tree.meta.name === 'Test Archive');
check('tree has meta.createdAt', result1.tree.meta && typeof result1.tree.meta.createdAt === 'string');
check('file exists on disk', fs.existsSync(archive1Path));

var fileSize = fs.statSync(archive1Path).size;
check('file has content (size > footer)', fileSize > Manager.FOOTER_SIZE);

// Verify magic bytes in footer
var fd = fs.openSync(archive1Path, 'r');
var footerBuf = Buffer.alloc(Manager.FOOTER_SIZE);
fs.readSync(fd, footerBuf, 0, Manager.FOOTER_SIZE, fileSize - Manager.FOOTER_SIZE);
fs.closeSync(fd);

var magic = footerBuf.slice(Manager.FOOTER_SIZE - 4);
check('footer has SFCL magic', magic.equals(Manager.MAGIC));

var version = footerBuf.readUInt16BE(16);
check('footer version is 2', version === Manager.VERSION);

var chunkCount = footerBuf.readUInt32BE(12);
check('footer chunkCount is 0 (empty archive)', chunkCount === 0);

// ── Create with default name ────────────────────────────────────────────
section('Manager.create — default name');

var archive2Path = path.join(tmpDir, 'my-backup.safecloud');
var result2 = Manager.create(archive2Path);
check('default name from filename', result2.tree.meta.name === 'my-backup');

// ── Create with folders and keyFingerprint ──────────────────────────────
section('Manager.create — with options');

var archive3Path = path.join(tmpDir, 'with-options.safecloud');
var result3 = Manager.create(archive3Path, {
    name: 'USB Backup',
    folders: ['/home/user/docs', '/home/user/photos'],
    keyFingerprint: 'abc123def456'
});
check('meta.folders set', result3.tree.meta.folders.length === 2);
check('meta.keyFingerprint set', result3.tree.meta.keyFingerprint === 'abc123def456');

// ── open → round-trip ───────────────────────────────────────────────────
section('Manager.open — round-trip');

var opened = Manager.open(archive1Path);
check('open returns path', opened.path === archive1Path);
check('open returns tree', opened.tree && typeof opened.tree === 'object');
check('opened tree name is /', opened.tree.name === '/');
check('opened tree meta.name preserved', opened.tree.meta && opened.tree.meta.name === 'Test Archive');
check('opened chunkCount is 0', opened.chunkCount === 0);
check('opened footer version is 2', opened.footer.version === 2);

// ── getArchiveInfo ──────────────────────────────────────────────────────
section('Manager.getArchiveInfo');

var info1 = Manager.getArchiveInfo(archive1Path);
check('info returns path', info1.path === archive1Path);
check('info returns name', info1.name === 'Test Archive');
check('info returns size', info1.size === fileSize);
check('info returns version 2', info1.version === 2);
check('info returns chunkCount 0', info1.chunkCount === 0);
check('info returns createdAt string', typeof info1.createdAt === 'string');
check('info returns treeDepth 0', info1.treeDepth === 0);

var info3 = Manager.getArchiveInfo(archive3Path);
check('info3 name is USB Backup', info3.name === 'USB Backup');

// ── getArchiveInfo on non-archive ───────────────────────────────────────
section('Manager.getArchiveInfo — errors');

var notArchive = path.join(tmpDir, 'not-an-archive.safecloud');
fs.writeFileSync(notArchive, 'this is not an archive');
var threw = false;
try { Manager.getArchiveInfo(notArchive); } catch (e) { threw = true; }
check('getArchiveInfo throws on non-archive', threw);

var tooSmall = path.join(tmpDir, 'tiny.safecloud');
fs.writeFileSync(tooSmall, 'x');
var threw2 = false;
try { Manager.getArchiveInfo(tooSmall); } catch (e) { threw2 = true; }
check('getArchiveInfo throws on too-small file', threw2);

// ── listArchives ────────────────────────────────────────────────────────
section('Manager.listArchives');

// Create a non-.safecloud file to verify it's ignored
fs.writeFileSync(path.join(tmpDir, 'readme.txt'), 'ignore me');
fs.writeFileSync(path.join(tmpDir, 'data.json'), '{}');

var list = Manager.listArchives(tmpDir);
// Should find: test-archive, my-backup, with-options (not: not-an-archive, tiny — invalid magic)
check('listArchives returns array', Array.isArray(list));
check('listArchives finds valid archives', list.length === 3);

var names = list.map(function (a) { return a.name; }).sort();
check('list includes Test Archive', names.indexOf('Test Archive') >= 0);
check('list includes my-backup', names.indexOf('my-backup') >= 0);
check('list includes USB Backup', names.indexOf('USB Backup') >= 0);

// Each entry has expected fields
var first = list[0];
check('list entry has path', typeof first.path === 'string');
check('list entry has name', typeof first.name === 'string');
check('list entry has size', typeof first.size === 'number' && first.size > 0);
check('list entry has version', first.version === 2);
check('list entry has chunkCount', typeof first.chunkCount === 'number');

// listArchives on nonexistent dir returns empty
var emptyList = Manager.listArchives('/nonexistent/path/xyz');
check('listArchives on bad dir returns []', Array.isArray(emptyList) && emptyList.length === 0);

// ── deleteArchive ───────────────────────────────────────────────────────
section('Manager.deleteArchive');

// Delete without confirmed flag — should throw
var threw3 = false;
try { Manager.deleteArchive(archive2Path); } catch (e) { threw3 = true; }
check('deleteArchive throws without confirmed', threw3);

var threw4 = false;
try { Manager.deleteArchive(archive2Path, { confirmed: false }); } catch (e) { threw4 = true; }
check('deleteArchive throws with confirmed: false', threw4);

// Delete non-.safecloud file
var threw5 = false;
try { Manager.deleteArchive(path.join(tmpDir, 'readme.txt'), { confirmed: true }); } catch (e) { threw5 = true; }
check('deleteArchive throws on non-.safecloud file', threw5);

// Successful delete
check('file exists before delete', fs.existsSync(archive2Path));
var delResult = Manager.deleteArchive(archive2Path, { confirmed: true });
check('deleteArchive returns deleted: true', delResult.deleted === true);
check('deleteArchive returns path', delResult.path === archive2Path);
check('file removed after delete', !fs.existsSync(archive2Path));

// List should now show 2
var listAfterDelete = Manager.listArchives(tmpDir);
check('listArchives shows 2 after delete', listAfterDelete.length === 2);

// ── stats on created archive ────────────────────────────────────────────
section('Manager.stats — empty archive');

var stats1 = Manager.stats(archive1Path);
check('stats name is Test Archive', stats1.name === 'Test Archive');
check('stats totalSize is 0 (empty)', stats1.totalSize === 0);
check('stats chunkCount is 0', stats1.chunkCount === 0);
check('stats treeDepth is 0', stats1.treeDepth === 0);
check('stats dedupRatio is 0', stats1.dedupRatio === 0);

// ── verify on created archive ───────────────────────────────────────────
section('Manager.verify — empty archive');

var verify1 = Manager.verify(archive1Path);
check('verify valid is true', verify1.valid === true);
check('verify total is 0', verify1.total === 0);
check('verify no failures', verify1.failed.length === 0);

// ── setMeta on created archive ──────────────────────────────────────────
section('Manager.setMeta');

Manager.setMeta(archive1Path, { description: 'A test archive', name: 'Renamed Archive' });
var afterMeta = Manager.open(archive1Path);
check('setMeta updates name', afterMeta.tree.meta.name === 'Renamed Archive');
check('setMeta adds description', afterMeta.tree.meta.description === 'A test archive');
check('setMeta preserves createdAt', typeof afterMeta.tree.meta.createdAt === 'string');

} finally {
    cleanup();
}

// ── Results ─────────────────────────────────────────────────────────────────

console.log('\n══════════════════════════════════════════════════');
console.log('Archive create: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
