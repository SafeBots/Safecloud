'use strict';
/**
 * Tests for Safecloud/Backup/Sync — bidirectional sync engine.
 */
const EventEmitter = require('events');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log(`  ${cond ? '✓' : '✗ FAIL:'} ${name}${!cond && detail ? ' — ' + detail : ''}`);
}
function section(t) { console.log('\n── ' + t + ' ──'); }

const Sync = require('../../classes/Safecloud/Backup/Sync');

// ── Mock dependencies ────────────────────────────────────────────────────────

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
        },
        diff: function (entries) {
            var added = [], modified = [], removed = [];
            var seen = {};
            entries.forEach(function (e) {
                seen[e.path] = true;
                var existing = store[e.path];
                if (!existing) { added.push(e.path); }
                else if (existing.mtime !== e.mtime || existing.size !== e.size) { modified.push(e.path); }
            });
            Object.keys(store).forEach(function (k) {
                if (!seen[k]) { removed.push(k); }
            });
            return { added: added, modified: modified, removed: removed };
        }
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
        put: async function (data) {
            var cid = 'cid-' + (++counter);
            stored[cid] = data;
            return cid;
        },
        get: async function (cid) { return stored[cid] || null; },
        stored: stored
    };
}

function mockStreams() {
    var messages = [];
    return {
        post: async function (msg) { messages.push(msg); return { ordinal: messages.length }; },
        messages: messages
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
        encrypt: function (buf, key, iv) { return buf; }, // passthrough for testing
        decrypt: function (buf, key, iv) { return buf; }
    };
}

// ── pushLocal ────────────────────────────────────────────────────────────────

section('pushLocal');

(async function () {
    var sync = new Sync({
        index: mockIndex(),
        manifest: mockManifest(),
        jets: mockJets(),
        streams: mockStreams(),
        sharedFolder: mockSharedFolder(),
        folderId: 'folder-1',
        folderType: 'sync',
        deviceId: 'dev-A'
    });

    var streams = mockStreams();
    sync.streams = streams;

    var result = await sync.pushLocal([
        { path: 'file1.txt', eventType: 'change', cid: 'cid1', size: 100, chunks: [{ data: Buffer.from('hello') }] },
        { path: 'file2.txt', eventType: 'add', cid: 'cid2', size: 200, chunks: [{ data: Buffer.from('world') }, { data: Buffer.from('!') }] }
    ]);

    check('pushLocal returns manifestCid', result && typeof result.manifestCid === 'string');
    check('pushLocal posted Streams message',
        streams.messages.length === 1 &&
        streams.messages[0].type === 'Safecloud/sync/update');
    check('pushLocal message has added paths',
        streams.messages[0].instructions &&
        streams.messages[0].instructions.added &&
        streams.messages[0].instructions.added.includes('file1.txt') &&
        streams.messages[0].instructions.added.includes('file2.txt'));

    // ── pullRemote ───────────────────────────────────────────────────────────

    section('pullRemote');

    // Pre-store a manifest and chunk data in mock Jets
    var jets2 = mockJets();
    var remoteManifest = { children: [{ name: 'new-remote.txt', cid: 'rcid1', size: 500, chunks: ['chunk-rc1'] }] };
    // Store the manifest buffer (encrypt is passthrough in mock)
    jets2.stored['manifest-cid-5'] = Buffer.from(JSON.stringify(remoteManifest));
    // Store the chunk data
    jets2.stored['chunk-rc1'] = Buffer.from('remote file content');

    // Also need a manifest mock that has findNode:
    var manifest2 = mockManifest();
    manifest2.diff = function (localTree, remoteTree) {
        return { added: ['new-remote.txt'], modified: [], removed: [] };
    };
    manifest2.findNode = function (tree, path) {
        return tree.children.find(c => c.name === path) || null;
    };
    manifest2.deserialize = function (buf) { return JSON.parse(buf.toString()); };

    var sync2 = new Sync({
        index: mockIndex(),
        manifest: manifest2,
        jets: jets2,
        streams: mockStreams(),
        sharedFolder: mockSharedFolder(),
        folderId: 'folder-2',
        folderType: 'sync',
        deviceId: 'dev-B'
    });

    var remoteMsg = {
        type: 'Safecloud/sync/update',
        ordinal: 5,
        byDeviceId: 'dev-A',
        content: 'manifest-cid-5',
        instructions: {
            op: 'add',
            added: ['new-remote.txt'],
            removed: []
        }
    };

    var pullResult = await sync2.pullRemote(remoteMsg);
    check('pullRemote returns toWrite array',
        pullResult && Array.isArray(pullResult.toWrite));
    check('pullRemote identifies new files',
        pullResult && pullResult.toWrite.some(f => f.path === 'new-remote.txt'));

    // ── Conflict detection ───────────────────────────────────────────────────

    section('Conflict detection');

    var localMsg = {
        type: 'Safecloud/sync/update',
        ordinal: 10,
        byDeviceId: 'dev-A',
        instructions: { added: ['shared.txt'], removed: [], deviceId: 'dev-A' }
    };

    var remoteConflict = {
        type: 'Safecloud/sync/update',
        ordinal: 9,
        byDeviceId: 'dev-B',
        instructions: { added: ['shared.txt'], removed: [], deviceId: 'dev-B' }
    };

    var conflict = sync2.detectConflict(localMsg, remoteConflict);
    check('conflict detected for same path, different ordinals', conflict !== null);

    // Remote has lower ordinal (9 < 10), so remote wins
    check('lower ordinal wins',
        conflict && conflict.winner === remoteConflict,
        conflict ? 'winner ordinal=' + (conflict.winner && conflict.winner.ordinal) : 'no conflict');

    check('conflict file naming pattern',
        conflict && conflict.conflictPaths && conflict.conflictPaths[0] &&
        conflict.conflictPaths[0].conflictName.match(/shared\.sync-conflict-\d{14}-dev-A\.txt/),
        conflict && conflict.conflictPaths ? conflict.conflictPaths[0].conflictName : 'no path');

    // No conflict for different paths
    var noConflictMsg = {
        type: 'Safecloud/sync/update',
        ordinal: 11,
        byDeviceId: 'dev-B',
        instructions: { added: ['other.txt'], removed: [] }
    };
    var nc = sync2.detectConflict(localMsg, noConflictMsg);
    check('no conflict for different paths', nc === null);

    // ── Folder types ─────────────────────────────────────────────────────────

    section('Folder type enforcement');

    // Publish: local changes push, remote ignored
    var publishSync = new Sync({
        index: mockIndex(), manifest: mockManifest(), jets: mockJets(),
        streams: mockStreams(), sharedFolder: mockSharedFolder(),
        folderId: 'pub-1', folderType: 'publish', deviceId: 'dev-A'
    });

    var pubLocal = publishSync.applyFolderType([{ path: 'x.txt', eventType: 'change' }], 'local');
    check('publish: local changes allowed',
        pubLocal.length === 1);

    var pubRemote = publishSync.applyFolderType([{ path: 'y.txt', eventType: 'change' }], 'remote');
    check('publish: remote changes filtered out',
        pubRemote.length === 0);

    // Mirror: remote applies, local blocked
    var mirrorSync = new Sync({
        index: mockIndex(), manifest: mockManifest(), jets: mockJets(),
        streams: mockStreams(), sharedFolder: mockSharedFolder(),
        folderId: 'mir-1', folderType: 'mirror', deviceId: 'dev-A'
    });

    var mirLocal = mirrorSync.applyFolderType([{ path: 'x.txt', eventType: 'change' }], 'local');
    check('mirror: local changes blocked', mirLocal.length === 0);

    var mirRemote = mirrorSync.applyFolderType([{ path: 'y.txt', eventType: 'change' }], 'remote');
    check('mirror: remote changes allowed', mirRemote.length === 1);

    // Sync: bidirectional
    var biSync = new Sync({
        index: mockIndex(), manifest: mockManifest(), jets: mockJets(),
        streams: mockStreams(), sharedFolder: mockSharedFolder(),
        folderId: 'bi-1', folderType: 'sync', deviceId: 'dev-A'
    });

    var biLocal = biSync.applyFolderType([{ path: 'x.txt', eventType: 'change' }], 'local');
    var biRemote = biSync.applyFolderType([{ path: 'y.txt', eventType: 'change' }], 'remote');
    check('sync: both directions allowed', biLocal.length === 1 && biRemote.length === 1);

    // Backup: mirror + versioned flag
    var backupSync = new Sync({
        index: mockIndex(), manifest: mockManifest(), jets: mockJets(),
        streams: mockStreams(), sharedFolder: mockSharedFolder(),
        folderId: 'bk-1', folderType: 'backup', deviceId: 'dev-A'
    });

    var bkLocal = backupSync.applyFolderType([{ path: 'x.txt', eventType: 'change' }], 'local');
    var bkRemote = backupSync.applyFolderType([{ path: 'y.txt', eventType: 'change' }], 'remote');
    check('backup: local blocked (like mirror)', bkLocal.length === 0);
    check('backup: remote allowed (like mirror)', bkRemote.length === 1);

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch(function (err) {
    console.error('Test error:', err);
    process.exit(1);
});
