'use strict';
/**
 * Tests for Editors × Safecloud Task 6: Save-through-CDC Pipeline
 *
 * Covers:
 *   - save() chunks, encrypts, uploads, updates index
 *   - save() returns correct manifestCid and chunkCount
 *   - startAutoSave calls save when content changes
 *   - startAutoSave skips when content unchanged
 *   - stopAutoSave clears interval
 *   - flush() forces immediate save
 *   - _contentHash is deterministic
 *   - batch interval queuing
 */

var pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log('  ' + (cond ? '✓' : '✗ FAIL:') + ' ' + name + (!cond && detail ? ' — ' + detail : ''));
}
function section(t) { console.log('\n── ' + t + ' ──'); }

var crypto = require('crypto');
var SafecloudSave = require('../../classes/Safecloud/Editors/SafecloudSave');

// ── Mock helpers ────────────────────────────────────────────────────────────

function mockCDC() {
    // Simple fixed-size splitter (64-byte chunks for testing)
    return {
        split: function (buf) {
            var chunks = [];
            var chunkSize = 64;
            for (var i = 0; i < buf.length; i += chunkSize) {
                var end = Math.min(i + chunkSize, buf.length);
                var data = buf.slice(i, end);
                chunks.push({ data: data, size: data.length, originalSize: data.length });
            }
            if (chunks.length === 0) {
                chunks.push({ data: Buffer.alloc(0), size: 0, originalSize: 0 });
            }
            return chunks;
        }
    };
}

function mockJets() {
    var store = {};
    var putCount = 0;
    return {
        store: store,
        getPutCount: function () { return putCount; },
        put: function (buf) {
            putCount++;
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
        encrypt: function (buf) {
            var out = Buffer.alloc(buf.length);
            for (var i = 0; i < buf.length; i++) { out[i] = buf[i] ^ xorByte; }
            return out;
        },
        decrypt: function (buf) {
            var out = Buffer.alloc(buf.length);
            for (var i = 0; i < buf.length; i++) { out[i] = buf[i] ^ xorByte; }
            return out;
        }
    };
}

function mockIndex() {
    var store = {};
    return {
        store: store,
        get: function (p) { return store[p] || null; },
        put: function (p, e) { store[p] = e; },
        remove: function (p) { delete store[p]; },
        list: function (prefix) {
            return Object.keys(store)
                .filter(function (k) { return k.indexOf(prefix || '') === 0; })
                .map(function (k) {
                    var e = store[k];
                    return { path: k, cid: e.cid, size: e.size, chunks: JSON.parse(e.chunks || '[]') };
                });
        }
    };
}

function mockManifest() {
    var Manifest = require('../../classes/Safecloud/Backup/Manifest');
    return new Manifest();
}

function mockSync() {
    var pushes = [];
    return {
        pushes: pushes,
        pushLocal: function (changes) {
            pushes.push(changes);
            return Promise.resolve({ manifestCid: 'sync-man', uploadedChunks: 0 });
        }
    };
}

// ── Constructor tests ───────────────────────────────────────────────────────

section('SafecloudSave constructor validation');

(function () {
    var threw;

    threw = false;
    try { new SafecloudSave(null); } catch (e) { threw = true; }
    check('null options throws', threw);

    threw = false;
    try { new SafecloudSave({}); } catch (e) { threw = true; }
    check('missing cdc throws', threw);

    threw = false;
    try { new SafecloudSave({ cdc: mockCDC() }); } catch (e) { threw = true; }
    check('missing sharedFolder throws', threw);

    threw = false;
    try { new SafecloudSave({ cdc: mockCDC(), sharedFolder: mockSharedFolder() }); } catch (e) { threw = true; }
    check('missing jets throws', threw);

    threw = false;
    try { new SafecloudSave({ cdc: mockCDC(), sharedFolder: mockSharedFolder(), jets: mockJets() }); } catch (e) { threw = true; }
    check('missing filePath throws', threw);

    var saver = new SafecloudSave({
        cdc: mockCDC(),
        sharedFolder: mockSharedFolder(),
        jets: mockJets(),
        filePath: 'test.md'
    });
    check('autoSaveMs defaults to 30000', saver.autoSaveMs === 30000);
    check('no auto-save timer initially', saver._autoSaveTimer === null);
    check('no pending queue initially', saver._pendingQueue.length === 0);
})();

// ── _contentHash tests ──────────────────────────────────────────────────────

section('_contentHash');

(function () {
    var saver = new SafecloudSave({
        cdc: mockCDC(),
        sharedFolder: mockSharedFolder(),
        jets: mockJets(),
        filePath: 'test.md'
    });

    var buf1 = Buffer.from('hello');
    var buf2 = Buffer.from('hello');
    var buf3 = Buffer.from('world');

    check('deterministic — same input same hash', saver._contentHash(buf1) === saver._contentHash(buf2));
    check('different input different hash', saver._contentHash(buf1) !== saver._contentHash(buf3));
    check('returns hex string', /^[0-9a-f]{64}$/.test(saver._contentHash(buf1)));
})();

// ── save() tests ────────────────────────────────────────────────────────────

section('save() — basic');

(function () {
    var jets = mockJets();
    var index = mockIndex();
    var manifest = mockManifest();

    var saver = new SafecloudSave({
        cdc: mockCDC(),
        sharedFolder: mockSharedFolder(),
        jets: jets,
        index: index,
        manifest: manifest,
        filePath: 'doc.md'
    });

    // 200 bytes → 4 chunks at 64 bytes each (last chunk < 64)
    var content = Buffer.alloc(200, 0x41); // 'AAAA...'

    saver.save(content).then(function (result) {
        check('returns object', typeof result === 'object');
        check('has manifestCid', typeof result.manifestCid === 'string');
        check('chunkCount is 4', result.chunkCount === 4, 'got ' + result.chunkCount);

        // Index was updated
        var entry = index.get('doc.md');
        check('index updated', entry !== null);
        check('index size correct', entry && entry.size === 200);
        check('index has chunks', entry && JSON.parse(entry.chunks).length === 4);

        // Jets has uploaded chunks + manifest (some chunks may deduplicate since content is uniform)
        var storeKeys = Object.keys(jets.store);
        check('jets has items (deduplicated chunks + manifest)', storeKeys.length >= 2, 'got ' + storeKeys.length);
        check('jets put called 5 times (4 chunks + 1 manifest)', jets.getPutCount() === 5, 'got ' + jets.getPutCount());

        return runSaveWithSync();
    }).then(function () {
        return runAutoSaveTests();
    }).then(function () {
        return runFlushTests();
    }).then(function () {
        return runBatchIntervalTests();
    }).then(function () {
        return runDestroyTests();
    }).then(function () {
        console.log('\n' + '═'.repeat(50));
        console.log('Save pipeline: ' + pass + ' passed, ' + fail + ' failed');
        process.exit(fail ? 1 : 0);
    }).catch(function (err) {
        console.error('Test error:', err);
        process.exit(1);
    });
})();

function runSaveWithSync() {
    section('save() — with sync');

    var sync = mockSync();
    var saver = new SafecloudSave({
        cdc: mockCDC(),
        sharedFolder: mockSharedFolder(),
        jets: mockJets(),
        index: mockIndex(),
        manifest: mockManifest(),
        sync: sync,
        filePath: 'synced.md'
    });

    return saver.save(Buffer.from('hello world')).then(function (result) {
        check('sync.pushLocal called', sync.pushes.length === 1);
        check('sync change has path', sync.pushes[0][0].path === 'synced.md');
        check('sync change has eventType', sync.pushes[0][0].eventType === 'change');
    });
}

function runAutoSaveTests() {
    section('startAutoSave / stopAutoSave');

    return new Promise(function (resolve) {
        var saveCount = 0;
        var contentVersion = 0;

        var saver = new SafecloudSave({
            cdc: mockCDC(),
            sharedFolder: mockSharedFolder(),
            jets: mockJets(),
            filePath: 'auto.md',
            autoSaveMs: 20 // very short for testing
        });

        // Override save to count calls
        var origSave = saver.save.bind(saver);
        saver.save = function (content) {
            saveCount++;
            return origSave(content);
        };

        var stop = saver.startAutoSave(function () {
            contentVersion++;
            if (contentVersion <= 2) {
                return Buffer.from('version-' + contentVersion);
            }
            // After version 2, return same content (should not trigger save)
            return Buffer.from('version-2');
        });

        check('startAutoSave returns a function', typeof stop === 'function');
        check('timer is set', saver._autoSaveTimer !== null);

        // Wait for a few ticks
        setTimeout(function () {
            stop();
            check('stopAutoSave clears timer', saver._autoSaveTimer === null);
            check('auto-save was called at least once', saveCount >= 1);
            // After contentVersion > 2, same hash should prevent saves
            var saveCountAfterStop = saveCount;

            // Verify no more saves happen after stop
            setTimeout(function () {
                check('no saves after stop', saveCount === saveCountAfterStop);
                resolve();
            }, 50);
        }, 100);
    });
}

function runFlushTests() {
    section('flush()');

    var jets = mockJets();
    var saver = new SafecloudSave({
        cdc: mockCDC(),
        sharedFolder: mockSharedFolder(),
        jets: jets,
        filePath: 'flush.md'
    });

    // No pending — flush returns null
    return saver.flush().then(function (result) {
        check('flush with no pending returns null', result === null);

        // Queue some updates
        saver.queueUpdate(Buffer.from('update-1'));
        saver.queueUpdate(Buffer.from('update-2'));
        check('hasPending after queue', saver.hasPending());

        return saver.flush();
    }).then(function (result) {
        check('flush returns save result', result !== null);
        check('flush has chunkCount', typeof result.chunkCount === 'number');
        check('queue cleared after flush', !saver.hasPending());
        saver.destroy();
    });
}

function runBatchIntervalTests() {
    section('batch interval queuing');

    return new Promise(function (resolve) {
        var saveCount = 0;
        var saver = new SafecloudSave({
            cdc: mockCDC(),
            sharedFolder: mockSharedFolder(),
            jets: mockJets(),
            filePath: 'batch.md'
        });

        saver.setBatchInterval(30);

        var origSave = saver.save.bind(saver);
        saver.save = function (content) {
            saveCount++;
            return origSave(content);
        };

        // Queue multiple updates rapidly
        saver.queueUpdate(Buffer.from('a'));
        saver.queueUpdate(Buffer.from('b'));
        saver.queueUpdate(Buffer.from('c'));

        check('flush timer is set after queue', saver._flushTimer !== null);
        check('save not called yet (batching)', saveCount === 0);

        // Wait for batch interval to fire
        setTimeout(function () {
            check('save called once after batch interval', saveCount === 1);
            check('queue cleared after auto-flush', !saver.hasPending());
            saver.destroy();
            resolve();
        }, 80);
    });
}

function runDestroyTests() {
    section('destroy()');

    var saver = new SafecloudSave({
        cdc: mockCDC(),
        sharedFolder: mockSharedFolder(),
        jets: mockJets(),
        filePath: 'destroy.md',
        autoSaveMs: 50
    });

    saver.startAutoSave(function () { return Buffer.from('x'); });
    saver.queueUpdate(Buffer.from('y'));

    check('timer active before destroy', saver._autoSaveTimer !== null);
    check('pending before destroy', saver.hasPending());

    saver.destroy();

    check('auto-save cleared after destroy', saver._autoSaveTimer === null);
    check('flush timer cleared after destroy', saver._flushTimer === null);
    check('queue cleared after destroy', !saver.hasPending());

    return Promise.resolve();
}
