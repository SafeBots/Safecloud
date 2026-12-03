'use strict';
/**
 * Tests for Safecloud/Backup/Index — SQLite local file index.
 */
const path = require('path');
const os   = require('os');
const fs   = require('fs');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log(`  ${cond ? '✓' : '✗ FAIL:'} ${name}${!cond && detail ? ' — ' + detail : ''}`);
}
function section(t) { console.log('\n── ' + t + ' ──'); }

const Index = require('../../classes/Safecloud/Backup/Index');

function tmpDb() {
    return path.join(os.tmpdir(), 'sc-idx-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.db');
}

// ── Basic CRUD ───────────────────────────────────────────────────────────────

section('Basic CRUD');

var dbPath = tmpDb();
var idx = new Index(dbPath);

var entry = {
    cid: 'sha256-aabbccdd',
    mtime: 1700000000,
    size: 12345,
    version: 1,
    chunks: ['cid1', 'cid2', 'cid3']
};

idx.put('docs/report.pdf', entry);
var got = idx.get('docs/report.pdf');

check('put/get round-trip: cid', got && got.cid === entry.cid);
check('put/get round-trip: mtime', got && got.mtime === entry.mtime);
check('put/get round-trip: size', got && got.size === entry.size);
check('put/get round-trip: version', got && got.version === entry.version);
check('put/get round-trip: chunks', got && JSON.stringify(got.chunks) === JSON.stringify(entry.chunks));

check('get nonexistent returns null', idx.get('no/such/file') === null);

// ── has ──────────────────────────────────────────────────────────────────────

section('has');

check('has returns true for existing', idx.has('docs/report.pdf') === true);
check('has returns false for missing', idx.has('nope.txt') === false);

// ── remove ───────────────────────────────────────────────────────────────────

section('remove');

idx.put('tmp/delete-me.txt', { cid: 'x', mtime: 1, size: 1, version: 1, chunks: [] });
check('exists before remove', idx.has('tmp/delete-me.txt'));
idx.remove('tmp/delete-me.txt');
check('gone after remove', !idx.has('tmp/delete-me.txt'));
check('remove nonexistent does not throw', (() => { idx.remove('nope'); return true; })());

// ── list with prefix ─────────────────────────────────────────────────────────

section('list with prefix');

idx.put('photos/2024/jan.jpg', { cid: 'p1', mtime: 1, size: 100, version: 1, chunks: [] });
idx.put('photos/2024/feb.jpg', { cid: 'p2', mtime: 2, size: 200, version: 1, chunks: [] });
idx.put('photos/2023/dec.jpg', { cid: 'p3', mtime: 3, size: 300, version: 1, chunks: [] });
idx.put('music/song.mp3',     { cid: 'm1', mtime: 4, size: 400, version: 1, chunks: [] });

var photos2024 = idx.list('photos/2024/');
check('list prefix filters correctly', photos2024.length === 2);
check('list prefix: correct paths',
    photos2024.some(e => e.path === 'photos/2024/jan.jpg') &&
    photos2024.some(e => e.path === 'photos/2024/feb.jpg'));

var allPhotos = idx.list('photos/');
check('list broader prefix', allPhotos.length === 3);

var everything = idx.list('');
check('list empty prefix returns all', everything.length >= 5);

// ── diff ─────────────────────────────────────────────────────────────────────

section('diff — change detection');

var currentEntries = [
    { path: 'docs/report.pdf', mtime: 1700000000, size: 12345 },   // unchanged
    { path: 'photos/2024/jan.jpg', mtime: 999, size: 100 },        // changed mtime
    { path: 'photos/2024/feb.jpg', mtime: 2, size: 999 },          // changed size
    { path: 'newfile.txt', mtime: 5, size: 50 }                    // new file
    // photos/2023/dec.jpg missing → deleted
    // music/song.mp3 missing → deleted
];

var diffResult = idx.diff(currentEntries);

check('diff detects new files',
    diffResult.added && diffResult.added.includes('newfile.txt'));

check('diff detects changed mtime',
    diffResult.modified && diffResult.modified.includes('photos/2024/jan.jpg'));

check('diff detects changed size',
    diffResult.modified && diffResult.modified.includes('photos/2024/feb.jpg'));

check('diff does not flag unchanged files',
    diffResult.modified && !diffResult.modified.includes('docs/report.pdf') &&
    diffResult.added && !diffResult.added.includes('docs/report.pdf'));

check('diff detects deleted files',
    diffResult.removed && diffResult.removed.includes('photos/2023/dec.jpg'));

idx.close();

// ── Persistence ──────────────────────────────────────────────────────────────

section('Persistence');

var dbPath2 = tmpDb();
var idx2 = new Index(dbPath2);
idx2.put('persist/test.txt', { cid: 'abc', mtime: 42, size: 7, version: 1, chunks: ['c1'] });
idx2.close();

var idx3 = new Index(dbPath2);
var persisted = idx3.get('persist/test.txt');
check('data survives close and reopen', persisted && persisted.cid === 'abc');
check('chunks survive close and reopen',
    persisted && JSON.stringify(persisted.chunks) === '["c1"]');
idx3.close();

// ── Concurrent put/get ───────────────────────────────────────────────────────

section('Concurrent operations');

var dbPath3 = tmpDb();
var idx4 = new Index(dbPath3);
var concurrentOk = true;
for (var i = 0; i < 100; i++) {
    idx4.put('concurrent/' + i + '.txt', { cid: 'c' + i, mtime: i, size: i * 10, version: 1, chunks: [] });
}
for (var j = 0; j < 100; j++) {
    var r = idx4.get('concurrent/' + j + '.txt');
    if (!r || r.cid !== 'c' + j) { concurrentOk = false; break; }
}
check('100 rapid put/get round-trips', concurrentOk);
idx4.close();

// ── Cleanup ──────────────────────────────────────────────────────────────────

try { fs.unlinkSync(dbPath); } catch (e) {}
try { fs.unlinkSync(dbPath2); } catch (e) {}
try { fs.unlinkSync(dbPath3); } catch (e) {}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
