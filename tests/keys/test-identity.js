'use strict';
/**
 * Tests for Safecloud/Keys/Identity — Layer 1 authentication.
 */

var pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log('  ' + (cond ? '✓' : '✗ FAIL:') + ' ' + name + (!cond && detail ? ' — ' + detail : ''));
}
function section(t) { console.log('\n── ' + t + ' ──'); }

var Identity = require('../../classes/Safecloud/Keys/Identity');
var Recovery = require('../../classes/Safecloud/Keys/Recovery');
var Keychain = require('../../classes/Safecloud/Keys/Keychain');
var fs = require('fs');
var path = require('path');
var os = require('os');
var crypto = require('crypto');

// ── generate ──────────────────────────────────────────────────────────────────

section('generate');

var key1 = Identity.generate();
check('generates a Buffer', Buffer.isBuffer(key1));
check('generates 32 bytes', key1.length === 32);

var key2 = Identity.generate();
check('generates unique keys', !key1.equals(key2));

// ── verify ────────────────────────────────────────────────────────────────────

section('verify');

check('valid key passes', Identity.verify(key1));
check('rejects null', !Identity.verify(null));
check('rejects undefined', !Identity.verify(undefined));
check('rejects string', !Identity.verify('not a buffer'));
check('rejects short buffer', !Identity.verify(Buffer.alloc(16)));
check('rejects long buffer', !Identity.verify(Buffer.alloc(64)));
check('rejects all-zero buffer', !Identity.verify(Buffer.alloc(32, 0)));
check('accepts non-zero 32 bytes', Identity.verify(Buffer.alloc(32, 0xAB)));

// single non-zero byte is fine
var almostZero = Buffer.alloc(32, 0);
almostZero[31] = 1;
check('accepts single non-zero byte', Identity.verify(almostZero));

// ── fingerprint ───────────────────────────────────────────────────────────────

section('fingerprint');

var fp = Identity.fingerprint(key1);
check('fingerprint is a string', typeof fp === 'string');
check('fingerprint has 8 colon-separated parts', fp.split(':').length === 8);
check('each part is 2 hex chars', fp.split(':').every(function (p) { return /^[0-9a-f]{2}$/.test(p); }));

var fp2 = Identity.fingerprint(key1);
check('fingerprint is deterministic', fp === fp2);

var fp3 = Identity.fingerprint(key2);
check('different keys have different fingerprints', fp !== fp3);

// ── fromShamirShares ──────────────────────────────────────────────────────────

section('fromShamirShares');

var secret = Identity.generate();
var shares = Recovery.split(secret, 3, 2);

var result = Identity.fromShamirShares(shares.slice(0, 2), 2);
check('fromShamirShares returns identityRootKey', Buffer.isBuffer(result.identityRootKey));
check('fromShamirShares reconstructs correctly', result.identityRootKey.equals(secret));
check('fromShamirShares source is "shamir"', result.source === 'shamir');

// Different pair of shares
var result2 = Identity.fromShamirShares([shares[0], shares[2]], 2);
check('different share pair reconstructs same key', result2.identityRootKey.equals(secret));

// Not enough shares
var threw = false;
try { Identity.fromShamirShares([shares[0]], 2); } catch (e) { threw = true; }
check('throws with insufficient shares', threw);

// ── fromSafecloudKeychain ─────────────────────────────────────────────────────

section('fromSafecloudKeychain');

var tempDir = path.join(os.tmpdir(), 'safecloud-test-identity-' + process.pid);
fs.mkdirSync(tempDir, { recursive: true });
var keychainPath = path.join(tempDir, 'keychain.enc');

var testKey = Identity.generate();
Keychain.create('test-passphrase', testKey, { path: keychainPath, kdfParams: { N: 1024, r: 8, p: 1 } });

var kcResult = Identity.fromSafecloudKeychain('test-passphrase', { path: keychainPath });
check('fromSafecloudKeychain returns identityRootKey', Buffer.isBuffer(kcResult.identityRootKey));
check('fromSafecloudKeychain reconstructs correctly', kcResult.identityRootKey.equals(testKey));
check('fromSafecloudKeychain source is "safecloud-keychain"', kcResult.source === 'safecloud-keychain');

var threwBad = false;
try { Identity.fromSafecloudKeychain('wrong-passphrase', { path: keychainPath }); } catch (e) { threwBad = true; }
check('throws with wrong passphrase', threwBad);

// Cleanup
fs.unlinkSync(keychainPath);
fs.rmdirSync(tempDir);

// ── fromOSKeychain ────────────────────────────────────────────────────────────

section('fromOSKeychain');

var osKey = Identity.generate();
var mockAdapter = {
    _store: {},
    read: function (service, account) {
        return Promise.resolve(this._store[service + '/' + account] || null);
    },
    write: function (service, account, value) {
        this._store[service + '/' + account] = value;
        return Promise.resolve();
    }
};

(async function () {
    // Store key via toOSKeychain with mock adapter
    await Identity.toOSKeychain(osKey, { _adapter: mockAdapter });
    check('toOSKeychain stores key', !!mockAdapter._store['com.safebots.safecloud/' + os.userInfo().username]);

    var osResult = await Identity.fromOSKeychain({ _adapter: mockAdapter });
    check('fromOSKeychain returns identityRootKey', Buffer.isBuffer(osResult.identityRootKey));
    check('fromOSKeychain reconstructs correctly', osResult.identityRootKey.equals(osKey));
    check('fromOSKeychain source is "os-keychain"', osResult.source === 'os-keychain');

    // Empty adapter
    var emptyAdapter = {
        read: function () { return Promise.resolve(null); },
        write: function () { return Promise.resolve(); }
    };
    var threwEmpty = false;
    try { await Identity.fromOSKeychain({ _adapter: emptyAdapter }); } catch (e) { threwEmpty = true; }
    check('throws when OS keychain is empty', threwEmpty);

    console.log('\n' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
})().catch(function (err) {
    console.error('Test error:', err);
    process.exit(1);
});
