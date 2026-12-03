'use strict';
/**
 * Tests for Editors × Safecloud Task 1: Conflict bypass flag.
 *
 * Covers:
 *   - Sync.detectConflict() skips editor-managed files
 *   - Index editorManaged column, setEditorManaged(), getEditorManaged()
 */

let pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log(`  ${cond ? '✓' : '✗ FAIL:'} ${name}${!cond && detail ? ' — ' + detail : ''}`);
}
function section(t) { console.log('\n── ' + t + ' ──'); }

const Sync  = require('../../classes/Safecloud/Backup/Sync');

// ── Mock dependencies (same pattern as test-sync.js) ────────────────────────

function mockIndex() {
    var store = {};
    return {
        get: function (p) { return store[p] || null; },
        put: function (p, e) { store[p] = e; },
        remove: function (p) { delete store[p]; },
        has: function (p) { return !!store[p]; },
        list: function (prefix) {
            return Object.keys(store)
                .filter(k => k.startsWith(prefix || ''))
                .map(k => ({ path: k, ...store[k] }));
        }
    };
}

function mockSharedFolder() {
    var crypto = require('crypto');
    var folderKey = Buffer.alloc(32, 0xAA);
    return {
        folderKey: folderKey,
        deriveKey: function (path) {
            return crypto.createHmac('sha256', folderKey).update('file/' + path).digest();
        },
        deriveChunkKey: function (fileKey, index) {
            var material = crypto.createHmac('sha256', fileKey).update('chunk/' + index).digest();
            return { key: material, iv: material.slice(0, 12) };
        },
        deriveManifestKey: function () {
            var material = crypto.createHmac('sha256', folderKey).update('manifest').digest();
            return { key: material, iv: material.slice(0, 12) };
        },
        encrypt: function (buf) { return buf; },
        decrypt: function (buf) { return buf; }
    };
}

function mockManifest() {
    return {
        build: function (entries) { return { children: entries }; },
        serialize: function (tree) { return Buffer.from(JSON.stringify(tree)); },
        deserialize: function (buf) { return JSON.parse(buf.toString()); }
    };
}

function mockJets() {
    var stored = {};
    var counter = 0;
    return {
        put: async function (data) { var cid = 'cid-' + (++counter); stored[cid] = data; return cid; },
        get: async function (cid) { return stored[cid] || null; }
    };
}

function mockStreams() {
    return {
        post: async function (msg) { return { ordinal: 1 }; }
    };
}

function makeSync(overrides) {
    return new Sync(Object.assign({
        index: mockIndex(),
        manifest: mockManifest(),
        jets: mockJets(),
        streams: mockStreams(),
        sharedFolder: mockSharedFolder(),
        folderId: 'test-folder',
        folderType: 'sync',
        deviceId: 'dev-A'
    }, overrides || {}));
}

// ── Tests ───────────────────────────────────────────────────────────────────

section('detectConflict — normal files conflict');

(function () {
    var sync = makeSync();

    var local  = { ordinal: 1, instructions: { added: ['a.txt', 'b.txt'], deviceId: 'dev-A' } };
    var remote = { ordinal: 2, instructions: { added: ['b.txt', 'c.txt'], deviceId: 'dev-B' } };

    var result = sync.detectConflict(local, remote);
    check('overlap detected for b.txt', result !== null);
    check('winner is lower ordinal (local)', result && result.winner === local);
    check('loser is higher ordinal (remote)', result && result.loser === remote);
    check('conflictPaths has b.txt', result && result.conflictPaths.length === 1 &&
        result.conflictPaths[0].original === 'b.txt');
})();

section('detectConflict — no overlap = no conflict');

(function () {
    var sync = makeSync();

    var local  = { ordinal: 1, instructions: { added: ['a.txt'], deviceId: 'dev-A' } };
    var remote = { ordinal: 2, instructions: { added: ['b.txt'], deviceId: 'dev-B' } };

    var result = sync.detectConflict(local, remote);
    check('null when no overlap', result === null);
})();

section('detectConflict — editor-managed files bypass conflict');

(function () {
    var sync = makeSync();

    // Both sides have b.txt but local marks it as editorManaged
    var local  = {
        ordinal: 1,
        instructions: { added: ['a.txt', 'b.txt'], editorManaged: ['b.txt'], deviceId: 'dev-A' }
    };
    var remote = {
        ordinal: 2,
        instructions: { added: ['b.txt', 'c.txt'], deviceId: 'dev-B' }
    };

    var result = sync.detectConflict(local, remote);
    check('null when only overlapping file is editor-managed', result === null);
})();

section('detectConflict — mixed: some editor-managed, some not');

(function () {
    var sync = makeSync();

    var local  = {
        ordinal: 1,
        instructions: { added: ['a.txt', 'b.txt', 'd.txt'], editorManaged: ['b.txt'], deviceId: 'dev-A' }
    };
    var remote = {
        ordinal: 2,
        instructions: { added: ['b.txt', 'd.txt'], deviceId: 'dev-B' }
    };

    var result = sync.detectConflict(local, remote);
    check('conflict detected for d.txt', result !== null);
    check('only d.txt in conflictPaths', result && result.conflictPaths.length === 1 &&
        result.conflictPaths[0].original === 'd.txt');
})();

section('detectConflict — remote side declares editorManaged');

(function () {
    var sync = makeSync();

    var local  = {
        ordinal: 1,
        instructions: { added: ['x.txt'], deviceId: 'dev-A' }
    };
    var remote = {
        ordinal: 2,
        instructions: { added: ['x.txt'], editorManaged: ['x.txt'], deviceId: 'dev-B' }
    };

    var result = sync.detectConflict(local, remote);
    check('null when remote marks x.txt as editor-managed', result === null);
})();

section('detectConflict — both sides declare editorManaged');

(function () {
    var sync = makeSync();

    var local  = {
        ordinal: 1,
        instructions: { added: ['f.md'], editorManaged: ['f.md'], deviceId: 'dev-A' }
    };
    var remote = {
        ordinal: 2,
        instructions: { added: ['f.md'], editorManaged: ['f.md'], deviceId: 'dev-B' }
    };

    var result = sync.detectConflict(local, remote);
    check('null when both sides mark file as editor-managed', result === null);
})();

// ── Index editorManaged flag ────────────────────────────────────────────────

section('Index — editorManaged column');

var indexAvailable = true;
try { require('better-sqlite3'); } catch (e) { indexAvailable = false; }

if (indexAvailable) {
    var fs   = require('fs');
    var path = require('path');
    var os   = require('os');
    var Index = require('../../classes/Safecloud/Backup/Index');

    var dbPath = path.join(os.tmpdir(), 'test-editor-managed-' + Date.now() + '.db');

    (function () {
        var idx = new Index(dbPath);

        // Put a file without editorManaged
        idx.put('docs/readme.md', {
            cid: 'cid-1', mtime: 100, size: 200, version: 1, chunks: []
        });
        var row = idx.get('docs/readme.md');
        check('editorManaged defaults to 0', row && row.editorManaged === 0);

        // Put with editorManaged = true
        idx.put('docs/collab.md', {
            cid: 'cid-2', mtime: 101, size: 300, version: 1, chunks: [],
            editorManaged: true
        });
        row = idx.get('docs/collab.md');
        check('editorManaged stored as 1 when true', row && row.editorManaged === 1);

        // setEditorManaged
        idx.setEditorManaged('docs/readme.md', true);
        check('setEditorManaged(true) updates flag', idx.getEditorManaged('docs/readme.md') === true);

        idx.setEditorManaged('docs/readme.md', false);
        check('setEditorManaged(false) clears flag', idx.getEditorManaged('docs/readme.md') === false);

        // getEditorManaged for nonexistent path
        check('getEditorManaged returns false for missing path', idx.getEditorManaged('nope') === false);

        idx.close();
        try { fs.unlinkSync(dbPath); } catch (e) {}
    })();
} else {
    console.log('  ⚠ Skipping Index editorManaged tests (better-sqlite3 not installed)');
}

// ── Summary ─────────────────────────────────────────────────────────────────

console.log(`\n${'═'.repeat(50)}`);
console.log(`Conflict bypass: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
