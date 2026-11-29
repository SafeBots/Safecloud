'use strict';

var crypto   = require('crypto');
var fs       = require('fs');
var path     = require('path');
var os       = require('os');
var CIDStore = require('../classes/Safecloud/CIDStore');

var pass = 0, fail = 0;
function check(name, cond) {
    if (cond) { pass++; console.log('  ✓ ' + name); }
    else      { fail++; console.log('  ✗ ' + name); }
}
function section(name) { console.log('\n── ' + name + ' ──'); }

// helper: SHA-256 hex
function sha256hex(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

// ═════════════════════════════════════════════════════════════════════════════
// All tests run as a promise chain
// ═════════════════════════════════════════════════════════════════════════════

(function () {

    var store = new CIDStore({ backend: 'memory' });
    var testBuf = Buffer.from('hello safecloud', 'utf8');
    var testCid = sha256hex(testBuf);
    var storedCid;

    // ── Memory backend: put/get ─────────────────────────────────────────────

    section('Memory backend: put/get');

    return store.put(testBuf).then(function (cid) {
        storedCid = cid;
        check('put returns CID string', typeof cid === 'string');
        check('CID is SHA-256 hex (64 chars)', cid.length === 64);
        check('CID matches expected SHA-256', cid === testCid);
        return store.get(cid);
    }).then(function (retrieved) {
        check('get returns Buffer', Buffer.isBuffer(retrieved));
        check('get returns original content', retrieved.equals(testBuf));
        return store.get('nonexistent-cid');
    }).then(function (missing) {
        check('get nonexistent returns null', missing === null);

    // ── has ──────────────────────────────────────────────────────────────────

    }).then(function () {
        section('Memory backend: has');
        return store.has(storedCid);
    }).then(function (exists) {
        check('has returns true for stored CID', exists === true);
        return store.has('nonexistent');
    }).then(function (exists) {
        check('has returns false for missing CID', exists === false);

    // ── delete ──────────────────────────────────────────────────────────────

    }).then(function () {
        section('Memory backend: delete');
        return store.put(Buffer.from('delete-me'));
    }).then(function (cid) {
        return store.delete(cid).then(function (existed) {
            check('delete returns true when existed', existed === true);
            return store.has(cid);
        });
    }).then(function (exists) {
        check('has returns false after delete', exists === false);
        return store.delete('never-existed');
    }).then(function (existed) {
        check('delete returns false for missing', existed === false);

    // ── list ────────────────────────────────────────────────────────────────

    }).then(function () {
        section('Memory backend: list');
        var s2 = new CIDStore({ backend: 'memory' });
        return s2.put(Buffer.from('aaa')).then(function () {
            return s2.put(Buffer.from('bbb'));
        }).then(function () {
            return s2.put(Buffer.from('ccc'));
        }).then(function () {
            return s2.list();
        }).then(function (cids) {
            check('list returns all CIDs', cids.length === 3);
            check('list items are strings', typeof cids[0] === 'string');
        });

    // ── stat ─────────────────────────────────────────────────────────────────

    }).then(function () {
        section('Memory backend: stat');
        return store.stat(storedCid);
    }).then(function (info) {
        check('stat returns object', info !== null);
        check('stat.size matches buffer length', info.size === testBuf.length);
        check('stat.storedAt is a number', typeof info.storedAt === 'number');
        return store.stat('nonexistent');
    }).then(function (info) {
        check('stat returns null for missing', info === null);

    // ── size ─────────────────────────────────────────────────────────────────

    }).then(function () {
        section('Memory backend: size');
        return store.size();
    }).then(function (count) {
        check('size returns number >= 1', count >= 1);

    // ── deduplication ────────────────────────────────────────────────────────

    }).then(function () {
        section('Deduplication');
        var dedup = new CIDStore({ backend: 'memory' });
        var buf = Buffer.from('duplicate-content');
        return dedup.put(buf).then(function (cid1) {
            return dedup.put(buf).then(function (cid2) {
                check('same content → same CID', cid1 === cid2);
                return dedup.size();
            });
        }).then(function (count) {
            check('stored only once', count === 1);
        });

    // ── Capability tokens ────────────────────────────────────────────────────

    }).then(function () {
        section('Capability tokens');
        var capStore = new CIDStore({ backend: 'memory', secret: 'test-secret' });
        return capStore.put(Buffer.from('secret-data')).then(function (cid) {
            var cap = capStore.grantRead(cid, { expiresIn: 60000, issuer: 'alice' });
            check('grantRead returns token', typeof cap.token === 'string');
            check('grantRead returns cid', cap.cid === cid);
            check('grantRead returns expires', typeof cap.expires === 'number');
            check('grantRead returns issuer', cap.issuer === 'alice');

            check('verifyCapability accepts valid token', capStore.verifyCapability(cid, cap) === true);
            check('verifyCapability rejects wrong CID', capStore.verifyCapability('wrong-cid', cap) === false);

            // Expired token
            var expiredCap = capStore.grantRead(cid, { expiresIn: -1000 });
            check('verifyCapability rejects expired token', capStore.verifyCapability(cid, expiredCap) === false);

            // Tampered token
            var tamperedCap = { token: 'fake', cid: cid, expires: cap.expires, issuer: 'alice' };
            check('verifyCapability rejects tampered token', capStore.verifyCapability(cid, tamperedCap) === false);

            // Null/undefined
            check('verifyCapability rejects null', capStore.verifyCapability(cid, null) === false);
            check('verifyCapability rejects empty', capStore.verifyCapability(cid, {}) === false);
        });

    // ── Filesystem backend ──────────────────────────────────────────────────

    }).then(function () {
        section('Filesystem backend');
        var tmpDir = path.join(os.tmpdir(), 'cidstore-test-' + Date.now());
        var fsStore = new CIDStore({ backend: 'filesystem', path: tmpDir });
        var buf = Buffer.from('filesystem-test-data');
        var cid;
        return fsStore.put(buf).then(function (c) {
            cid = c;
            check('fs put returns CID', typeof cid === 'string');
            return fsStore.get(cid);
        }).then(function (retrieved) {
            check('fs get returns Buffer', Buffer.isBuffer(retrieved));
            check('fs get returns original content', retrieved.equals(buf));
            return fsStore.has(cid);
        }).then(function (exists) {
            check('fs has returns true', exists === true);
            return fsStore.has('nonexistent');
        }).then(function (exists) {
            check('fs has returns false for missing', exists === false);
            return fsStore.stat(cid);
        }).then(function (info) {
            check('fs stat returns size', info && info.size === buf.length);
            return fsStore.delete(cid);
        }).then(function (existed) {
            check('fs delete returns true', existed === true);
            return fsStore.has(cid);
        }).then(function (exists) {
            check('fs has returns false after delete', exists === false);
            // Cleanup
            try { fs.rmdirSync(tmpDir, { recursive: true }); } catch (e) {}
        });

    // ── Large buffer ─────────────────────────────────────────────────────────

    }).then(function () {
        section('Large buffer');
        var bigStore = new CIDStore({ backend: 'memory' });
        var bigBuf = crypto.randomBytes(1024 * 1024); // 1MB
        return bigStore.put(bigBuf).then(function (cid) {
            check('1MB put returns CID', typeof cid === 'string');
            return bigStore.get(cid);
        }).then(function (retrieved) {
            check('1MB round-trip matches', retrieved.equals(bigBuf));
        });

    // ── Drops backend (mock) ─────────────────────────────────────────────────

    }).then(function () {
        section('Drops backend (mock)');
        var mockStore = {};
        var mockJets = {
            put: function (buf) {
                var cid = sha256hex(buf);
                mockStore[cid] = Buffer.from(buf);
                return Promise.resolve(cid);
            },
            get: function (cid) {
                return Promise.resolve(mockStore[cid] || null);
            }
        };
        var dropStore = new CIDStore({ backend: 'drops', jets: mockJets });
        var buf = Buffer.from('drops-test');
        return dropStore.put(buf).then(function (cid) {
            check('drops put returns CID', typeof cid === 'string');
            return dropStore.get(cid);
        }).then(function (retrieved) {
            check('drops get returns original', retrieved.equals(Buffer.from('drops-test')));
            return dropStore.has(sha256hex(Buffer.from('drops-test')));
        }).then(function (exists) {
            check('drops has returns true', exists === true);
        });

    // ── Done ─────────────────────────────────────────────────────────────────

    }).then(function () {
        console.log('\n══════════════════════════════════════════════════');
        console.log('CIDStore: ' + pass + ' passed, ' + fail + ' failed');
        process.exit(fail ? 1 : 0);
    }).catch(function (err) {
        console.error('UNEXPECTED ERROR:', err);
        process.exit(1);
    });

})();
