'use strict';
/**
 * Tests for Editors × Safecloud Task 5: Version Bridge
 *
 * Covers:
 *   - Manifest.setFileAttribute / getFileAttribute / findNode
 *   - Attributes survive serialize/deserialize
 *   - VersionBridge.onSnapshot encrypts, uploads, sets attribute
 *   - VersionBridge.getSnapshotCid extracts from node
 *   - VersionBridge.openVersion with snapshot — round trip
 *   - VersionBridge.openVersion without snapshot — falls back to chunks
 *   - VersionBridge.listVersions returns ordered array
 */

var pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log('  ' + (cond ? '✓' : '✗ FAIL:') + ' ' + name + (!cond && detail ? ' — ' + detail : ''));
}
function section(t) { console.log('\n── ' + t + ' ──'); }

var crypto   = require('crypto');
var zlib     = require('zlib');
var Manifest = require('../../classes/Safecloud/Backup/Manifest');
var VersionBridge = require('../../classes/Safecloud/Editors/VersionBridge');

// ── Mock helpers ────────────────────────────────────────────────────────────

function mockJets() {
    var store = {};
    return {
        store: store,
        put: function (buf) {
            var cid = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
            store[cid] = buf;
            return Promise.resolve(cid);
        },
        get: function (cid) {
            if (!store[cid]) { return Promise.reject(new Error('Not found: ' + cid)); }
            return Promise.resolve(store[cid]);
        }
    };
}

function mockSharedFolder() {
    // Passthrough encrypt/decrypt for testing (XOR with 0x42)
    var xorByte = 0x42;
    return {
        deriveKey: function (purpose) {
            var h = crypto.createHash('sha256').update(purpose).digest();
            return { key: h.slice(0, 32), iv: h.slice(0, 12) };
        },
        deriveChunkKey: function (fileKey, index) {
            var h = crypto.createHash('sha256').update(
                Buffer.concat([fileKey.key || fileKey, Buffer.from(String(index))])
            ).digest();
            return { key: h.slice(0, 32), iv: h.slice(0, 12) };
        },
        deriveManifestKey: function () {
            var h = crypto.createHash('sha256').update('manifest-key').digest();
            return { key: h.slice(0, 32), iv: h.slice(0, 12) };
        },
        encrypt: function (buf, key, iv) {
            // Simple XOR for testing
            var out = Buffer.alloc(buf.length);
            for (var i = 0; i < buf.length; i++) {
                out[i] = buf[i] ^ xorByte;
            }
            return out;
        },
        decrypt: function (buf, key, iv) {
            // Reverse the XOR
            var out = Buffer.alloc(buf.length);
            for (var i = 0; i < buf.length; i++) {
                out[i] = buf[i] ^ xorByte;
            }
            return out;
        }
    };
}

function mockSync() {
    var pushes = [];
    return {
        pushes: pushes,
        pushLocal: function (changes) {
            pushes.push(changes);
            return Promise.resolve({ manifestCid: 'sync-manifest', uploadedChunks: 0 });
        }
    };
}

function mockStreams(messages) {
    return {
        getMessages: function (opts) {
            var filtered = messages.filter(function (m) {
                return !opts.type || m.type === opts.type;
            });
            return Promise.resolve(filtered);
        }
    };
}

// ── Manifest attribute tests ────────────────────────────────────────────────

section('Manifest.setFileAttribute / getFileAttribute');

(function () {
    var m = new Manifest();
    m.build([
        { path: 'docs/readme.md', cid: 'abc', size: 100, chunks: ['c1'] },
        { path: 'src/index.js', cid: 'def', size: 200, chunks: ['c2'] }
    ]);

    var set = m.setFileAttribute('docs/readme.md', 'yjsSnapshot', 'snap-cid-123');
    check('setFileAttribute returns true', set === true);

    var val = m.getFileAttribute('docs/readme.md', 'yjsSnapshot');
    check('getFileAttribute returns stored value', val === 'snap-cid-123');

    var missing = m.getFileAttribute('docs/readme.md', 'nonexistent');
    check('getFileAttribute returns undefined for missing key', missing === undefined);

    var noFile = m.getFileAttribute('no/such/file.txt', 'yjsSnapshot');
    check('getFileAttribute returns undefined for missing file', noFile === undefined);

    var noSet = m.setFileAttribute('no/such/file.txt', 'foo', 'bar');
    check('setFileAttribute returns false for missing file', noSet === false);

    // Multiple attributes on same file
    m.setFileAttribute('docs/readme.md', 'editor', 'tiptap');
    check('multiple attributes on same file', m.getFileAttribute('docs/readme.md', 'editor') === 'tiptap');
    check('first attribute still there', m.getFileAttribute('docs/readme.md', 'yjsSnapshot') === 'snap-cid-123');
})();

section('Manifest.findNode');

(function () {
    var m = new Manifest();
    m.build([
        { path: 'docs/readme.md', cid: 'abc', size: 100, chunks: ['c1'] },
        { path: 'docs/guide/intro.md', cid: 'xyz', size: 50, chunks: ['c3'] }
    ]);

    var node = m.findNode('docs/readme.md');
    check('findNode finds leaf', node !== null);
    check('findNode leaf name', node && node.name === 'readme.md');

    var deep = m.findNode('docs/guide/intro.md');
    check('findNode deep path', deep !== null && deep.name === 'intro.md');

    var notFound = m.findNode('no/such.txt');
    check('findNode returns null for missing', notFound === null);

    // With explicit tree argument
    var tree = m.tree();
    var node2 = m.findNode(tree, 'docs/readme.md');
    check('findNode with explicit tree', node2 !== null && node2.name === 'readme.md');
})();

section('Attributes survive serialize/deserialize');

(function () {
    var m = new Manifest();
    m.build([
        { path: 'file.txt', cid: 'abc', size: 10, chunks: ['c1'], attributes: { yjsSnapshot: 'snap-1' } }
    ]);

    check('attribute present before serialize', m.getFileAttribute('file.txt', 'yjsSnapshot') === 'snap-1');

    var buf = m.serialize();
    var m2 = Manifest.deserialize(buf);
    var node = m2.findNode('file.txt');
    check('attribute survives deserialize', node && node.attributes && node.attributes.yjsSnapshot === 'snap-1');

    // Set attribute after build, then serialize
    m.setFileAttribute('file.txt', 'editor', 'codemirror');
    var buf2 = m.serialize();
    var m3 = Manifest.deserialize(buf2);
    var node3 = m3.findNode('file.txt');
    check('post-build attribute survives serialize', node3 && node3.attributes && node3.attributes.editor === 'codemirror');
    check('original attribute also preserved', node3 && node3.attributes && node3.attributes.yjsSnapshot === 'snap-1');
})();

section('Attributes in build from entries');

(function () {
    var m = new Manifest();
    m.build([
        { path: 'a.txt', cid: 'a', size: 1, chunks: [] },
        { path: 'b.txt', cid: 'b', size: 2, chunks: [], attributes: { custom: 'val' } }
    ]);

    var nodeA = m.findNode('a.txt');
    check('no attributes when entry has none', !nodeA.attributes);

    var nodeB = m.findNode('b.txt');
    check('attributes copied from entry', nodeB && nodeB.attributes && nodeB.attributes.custom === 'val');
})();

// ── VersionBridge tests ─────────────────────────────────────────────────────

section('VersionBridge constructor validation');

(function () {
    var threw = false;
    try { new VersionBridge(null); } catch (e) { threw = true; }
    check('null options throws', threw);

    threw = false;
    try { new VersionBridge({}); } catch (e) { threw = true; }
    check('missing manifest throws', threw);

    threw = false;
    try { new VersionBridge({ manifest: {}, jets: {}, sharedFolder: {} }); } catch (e) { threw = true; }
    check('missing filePath throws', threw);
})();

section('VersionBridge.getSnapshotCid');

(function () {
    var vb = new VersionBridge({
        manifest: new Manifest(),
        jets: mockJets(),
        sharedFolder: mockSharedFolder(),
        filePath: 'test.md'
    });

    check('null node returns null', vb.getSnapshotCid(null) === null);
    check('no attributes returns null', vb.getSnapshotCid({ name: 'test.md' }) === null);
    check('empty attributes returns null', vb.getSnapshotCid({ name: 'test.md', attributes: {} }) === null);
    check('with yjsSnapshot returns cid', vb.getSnapshotCid({ attributes: { yjsSnapshot: 'cid-x' } }) === 'cid-x');
})();

section('VersionBridge.onSnapshot');

(function () {
    var jets = mockJets();
    var sf = mockSharedFolder();
    var sync = mockSync();
    var m = new Manifest();
    m.build([{ path: 'doc.md', cid: 'orig', size: 50, chunks: ['c1'] }]);

    var vb = new VersionBridge({
        manifest: m,
        jets: jets,
        sharedFolder: sf,
        sync: sync,
        filePath: 'doc.md'
    });

    var snapshotData = Buffer.from('yjs-snapshot-binary-data');

    vb.onSnapshot(snapshotData).then(function (cid) {
        check('onSnapshot returns a CID', typeof cid === 'string' && cid.length > 0);
        check('snapshot uploaded to jets', !!jets.store[cid]);
        check('manifest attribute set', m.getFileAttribute('doc.md', 'yjsSnapshot') === cid);
        check('sync.pushLocal called', sync.pushes.length === 1);
        check('sync change has snapshotCid', sync.pushes[0][0].snapshotCid === cid);

        return runOpenVersionTests(jets, sf);
    }).then(function () {
        return runListVersionsTests();
    }).then(function () {
        // Print results
        console.log('\n' + '═'.repeat(50));
        console.log('Version bridge: ' + pass + ' passed, ' + fail + ' failed');
        process.exit(fail ? 1 : 0);
    }).catch(function (err) {
        console.error('Test error:', err);
        process.exit(1);
    });
})();

function runOpenVersionTests(jets, sf) {
    section('VersionBridge.openVersion — with snapshot');

    var m2 = new Manifest();
    m2.build([{
        path: 'doc.md',
        cid: 'file-cid',
        size: 100,
        chunks: ['chunk-1'],
        attributes: { yjsSnapshot: null } // will be set after upload
    }]);

    // Upload a snapshot and manifest
    var snapshotContent = Buffer.from('snapshot-content-for-open');
    var snapshotKey = sf.deriveKey('yjs-snapshot:doc.md');
    var encSnapshot = sf.encrypt(snapshotContent, snapshotKey.key, snapshotKey.iv);

    return jets.put(encSnapshot).then(function (snapCid) {
        m2.setFileAttribute('doc.md', 'yjsSnapshot', snapCid);

        // Build and encrypt the manifest
        var manifestBuf = m2.serialize();
        var mk = sf.deriveManifestKey();
        var encManifest = sf.encrypt(manifestBuf, mk.key, mk.iv);

        return jets.put(encManifest).then(function (manifestCid) {
            var vb2 = new VersionBridge({
                manifest: m2,
                jets: jets,
                sharedFolder: sf,
                filePath: 'doc.md'
            });

            return vb2.openVersion(manifestCid).then(function (result) {
                check('openVersion returns object', typeof result === 'object');
                check('fromSnapshot is true', result.fromSnapshot === true);
                check('buffer matches original snapshot', Buffer.compare(result.buffer, snapshotContent) === 0);
            });
        });
    }).then(function () {
        section('VersionBridge.openVersion — without snapshot (chunks)');

        var m3 = new Manifest();
        var chunkData = Buffer.from('hello-world-chunk');
        var fileKey = sf.deriveKey('doc2.md');
        var ck = sf.deriveChunkKey(fileKey, 0);
        var encChunk = sf.encrypt(chunkData, ck.key, ck.iv);

        return jets.put(encChunk).then(function (chunkCid) {
            m3.build([{ path: 'doc2.md', cid: 'file-cid-2', size: chunkData.length, chunks: [chunkCid] }]);

            var manifestBuf = m3.serialize();
            var mk = sf.deriveManifestKey();
            var encManifest = sf.encrypt(manifestBuf, mk.key, mk.iv);

            return jets.put(encManifest).then(function (manifestCid) {
                var vb3 = new VersionBridge({
                    manifest: m3,
                    jets: jets,
                    sharedFolder: sf,
                    filePath: 'doc2.md'
                });

                return vb3.openVersion(manifestCid).then(function (result) {
                    check('fromSnapshot is false', result.fromSnapshot === false);
                    check('buffer matches chunk data', Buffer.compare(result.buffer, chunkData) === 0);
                });
            });
        });
    }).then(function () {
        section('VersionBridge.openVersion — file not found');

        var m4 = new Manifest();
        m4.build([{ path: 'other.txt', cid: 'oc', size: 5, chunks: ['oc1'] }]);

        var manifestBuf = m4.serialize();
        var mk = sf.deriveManifestKey();
        var encManifest = sf.encrypt(manifestBuf, mk.key, mk.iv);

        return jets.put(encManifest).then(function (manifestCid) {
            var vb4 = new VersionBridge({
                manifest: m4,
                jets: jets,
                sharedFolder: sf,
                filePath: 'missing.md'
            });

            return vb4.openVersion(manifestCid).then(function () {
                check('should have thrown', false);
            }).catch(function (err) {
                check('throws for missing file', err.message.indexOf('not found') !== -1);
            });
        });
    });
}

function runListVersionsTests() {
    section('VersionBridge.listVersions');

    var messages = [
        { ordinal: 3, type: 'Safecloud/sync/update', content: 'man-3', instructions: { added: ['doc.md'], timestamp: 300 } },
        { ordinal: 1, type: 'Safecloud/sync/update', content: 'man-1', instructions: { added: ['doc.md'], timestamp: 100, snapshotCid: 'snap-1' } },
        { ordinal: 2, type: 'Safecloud/sync/update', content: 'man-2', instructions: { added: ['other.txt'], timestamp: 200 } },
        { ordinal: 4, type: 'Safecloud/sync/delegate', content: 'del-1', instructions: {} }
    ];

    var streams = mockStreams(messages);
    var vb = new VersionBridge({
        manifest: new Manifest(),
        jets: mockJets(),
        sharedFolder: mockSharedFolder(),
        filePath: 'doc.md'
    });

    return vb.listVersions(streams, 'folder-1').then(function (versions) {
        check('filters to sync/update only', versions.length === 3);
        check('sorted by ordinal ascending', versions[0].ordinal === 1 && versions[2].ordinal === 3);
        check('first version has snapshot', versions[0].hasSnapshot === true);
        check('second version no snapshot', versions[1].hasSnapshot === false);
        check('first touches file', versions[0].touchesFile === true);
        check('second does not touch file', versions[1].touchesFile === false);
        check('third touches file', versions[2].touchesFile === true);
        check('manifestCid correct', versions[0].manifestCid === 'man-1');
        check('timestamp correct', versions[0].timestamp === 100);
    });
}
