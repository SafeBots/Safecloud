'use strict';
/**
 * Tests for DuressKeychain — plausible-deniability keychain (v2 format).
 *
 * Run: node tests/duress-keychain.js
 */

var crypto = require('crypto');
var fs     = require('fs');
var path   = require('path');
var os     = require('os');

// Resolve from project root
var DK       = require('../classes/Safecloud/Keys/DuressKeychain');
var Keychain = require('../classes/Safecloud/Keys/Keychain');
var Identity = require('../classes/Safecloud/Keys/Identity');

var TMP_DIR = path.join(os.tmpdir(), 'safecloud-duress-test-' + process.pid);
fs.mkdirSync(TMP_DIR, { recursive: true });

var passed = 0;
var failed = 0;

function assert(condition, label) {
    if (condition) {
        passed++;
        console.log('  ✓ ' + label);
    } else {
        failed++;
        console.error('  ✗ FAIL: ' + label);
    }
}

function test(name, fn) {
    console.log('\n' + name);
    try { fn(); } catch (e) {
        failed++;
        console.error('  ✗ THREW: ' + e.message);
    }
}

// Fast KDF params for testing (don't use 256MB of RAM per key derivation)
var FAST_KDF = { N: 1024, r: 8, p: 1 };

// ─── Tests ─────────────────────────────────────────────────────────────────

test('Create v2 keychain', function () {
    var key = Identity.generate();
    var kPath = path.join(TMP_DIR, 'kc-create.enc');
    var result = DK.create('my-real-passphrase', key, { path: kPath, kdfParams: FAST_KDF });
    assert(fs.existsSync(kPath), 'File created');

    var envelope = JSON.parse(fs.readFileSync(kPath, 'utf8'));
    assert(envelope.version === 2, 'Version is 2');
    assert(envelope.slots.length === 4, 'Has 4 slots');
    assert(envelope.slots[0].encrypted.length === 64, 'Slot 0 has 32-byte ciphertext (hex)');
    assert(envelope.slots[1].encrypted.length === 64, 'Slot 1 same size');
    assert(envelope.slots[2].encrypted.length === 64, 'Slot 2 same size');
    assert(envelope.slots[3].encrypted.length === 64, 'Slot 3 same size');
});

test('Open v2 keychain with correct passphrase', function () {
    var key = Identity.generate();
    var kPath = path.join(TMP_DIR, 'kc-open.enc');
    DK.create('correct-pass', key, { path: kPath, kdfParams: FAST_KDF });

    var result = DK.open('correct-pass', { path: kPath });
    assert(result.identityRootKey.equals(key), 'Decrypted key matches');
    assert(result.slot === 0, 'Slot is 0 (primary)');
    assert(result.isDuress === false, 'isDuress is false');
});

test('Wrong passphrase throws', function () {
    var key = Identity.generate();
    var kPath = path.join(TMP_DIR, 'kc-wrong.enc');
    DK.create('real-pass', key, { path: kPath, kdfParams: FAST_KDF });

    var threw = false;
    try { DK.open('wrong-pass', { path: kPath }); } catch (e) { threw = true; }
    assert(threw, 'Throws on wrong passphrase');
});

test('Set up duress passphrase', function () {
    var realKey = Identity.generate();
    var kPath = path.join(TMP_DIR, 'kc-duress.enc');
    DK.create('real', realKey, { path: kPath, kdfParams: FAST_KDF });

    var decoy = DK.generateDecoyIdentity();
    var result = DK.setDuress('real', 'duress', decoy.identityRootKey, { path: kPath });
    assert(typeof result.duressFingerprint === 'string', 'Returns duress fingerprint');
    assert(result.duressFingerprint.indexOf(':') > 0, 'Fingerprint is colon-separated hex');

    // Now both passphrases should work
    var r1 = DK.open('real', { path: kPath });
    assert(r1.slot === 0, 'Real passphrase opens slot 0');
    assert(r1.isDuress === false, 'Not duress');
    assert(r1.identityRootKey.equals(realKey), 'Returns real key');

    var r2 = DK.open('duress', { path: kPath });
    assert(r2.slot === 1, 'Duress passphrase opens slot 1');
    assert(r2.isDuress === true, 'isDuress is true');
    assert(r2.identityRootKey.equals(decoy.identityRootKey), 'Returns decoy key');
    assert(!r2.identityRootKey.equals(realKey), 'Decoy key differs from real key');
});

test('Duress identity produces different CIDs', function () {
    var MasterChunk = require('../classes/Safecloud/Keys/MasterChunk');

    var realKey  = Identity.generate();
    var decoyKey = Identity.generate();
    var userId   = 'user123';
    var password = 'sesame';

    var realMCKey  = MasterChunk.derive(realKey, password);
    var decoyMCKey = MasterChunk.derive(decoyKey, password);

    var realCid  = MasterChunk.computeCid(userId, realMCKey);
    var decoyCid = MasterChunk.computeCid(userId, decoyMCKey);

    assert(realCid !== decoyCid, 'Different identity keys produce different CIDs');
    assert(realCid.length === 64, 'CID is SHA-256 hex');
});

test('Remove duress passphrase', function () {
    var realKey = Identity.generate();
    var kPath = path.join(TMP_DIR, 'kc-remove.enc');
    DK.create('real', realKey, { path: kPath, kdfParams: FAST_KDF });

    var decoy = DK.generateDecoyIdentity();
    DK.setDuress('real', 'duress', decoy.identityRootKey, { path: kPath });

    // Verify duress works
    var r1 = DK.open('duress', { path: kPath });
    assert(r1.isDuress === true, 'Duress works before removal');

    // Remove
    DK.removeDuress('real', { path: kPath });

    // Now duress passphrase should fail
    var threw = false;
    try { DK.open('duress', { path: kPath }); } catch (e) { threw = true; }
    assert(threw, 'Duress passphrase fails after removal');

    // Real still works
    var r2 = DK.open('real', { path: kPath });
    assert(r2.identityRootKey.equals(realKey), 'Real passphrase still works');
});

test('All 4 slots are always same byte size', function () {
    var key = Identity.generate();
    var kPath = path.join(TMP_DIR, 'kc-sizes.enc');
    DK.create('pass', key, { path: kPath, kdfParams: FAST_KDF });

    var env = JSON.parse(fs.readFileSync(kPath, 'utf8'));
    var sizes = env.slots.map(function (s) {
        return s.encrypted.length + '/' + s.iv.length + '/' + s.tag.length;
    });
    assert(sizes[0] === sizes[1], 'Slot 0 and 1 same size');
    assert(sizes[1] === sizes[2], 'Slot 1 and 2 same size');
    assert(sizes[2] === sizes[3], 'Slot 2 and 3 same size');
});

test('Cannot set duress with duress passphrase', function () {
    var realKey = Identity.generate();
    var kPath = path.join(TMP_DIR, 'kc-no-duress-set.enc');
    DK.create('real', realKey, { path: kPath, kdfParams: FAST_KDF });

    var d1 = DK.generateDecoyIdentity();
    DK.setDuress('real', 'duress1', d1.identityRootKey, { path: kPath });

    // Try to set duress from duress passphrase — should fail
    var threw = false;
    var d2 = DK.generateDecoyIdentity();
    try { DK.setDuress('duress1', 'duress2', d2.identityRootKey, { path: kPath }); }
    catch (e) { threw = true; }
    assert(threw, 'Cannot set duress using the duress passphrase');
});

test('v1 to v2 migration', function () {
    var key = Identity.generate();
    var kPath = path.join(TMP_DIR, 'kc-migrate.enc');

    // Create a v1 keychain using the original module
    Keychain.create('old-pass', key, { path: kPath, kdfParams: FAST_KDF });
    var v1Env = JSON.parse(fs.readFileSync(kPath, 'utf8'));
    assert(v1Env.version === 1, 'Starts as v1');

    // Migrate
    var migResult = DK.migrate('old-pass', { path: kPath });
    assert(migResult.migrated === true, 'Reports migration');

    var v2Env = JSON.parse(fs.readFileSync(kPath, 'utf8'));
    assert(v2Env.version === 2, 'Now v2');
    assert(v2Env.slots.length === 4, 'Has 4 slots');

    // Open with same passphrase
    var r = DK.open('old-pass', { path: kPath });
    assert(r.identityRootKey.equals(key), 'Same key after migration');
    assert(r.slot === 0, 'Primary slot');

    // Can now add duress
    var decoy = DK.generateDecoyIdentity();
    DK.setDuress('old-pass', 'duress', decoy.identityRootKey, { path: kPath });
    var r2 = DK.open('duress', { path: kPath });
    assert(r2.isDuress === true, 'Duress works after migration');
});

test('DuressKeychain.open reads v1 without migrating', function () {
    var key = Identity.generate();
    var kPath = path.join(TMP_DIR, 'kc-read-v1.enc');
    Keychain.create('v1pass', key, { path: kPath, kdfParams: FAST_KDF });

    var r = DK.open('v1pass', { path: kPath });
    assert(r.identityRootKey.equals(key), 'Opens v1 file correctly');
    assert(r.isDuress === false, 'Not duress');

    // File should still be v1 (not migrated)
    var env = JSON.parse(fs.readFileSync(kPath, 'utf8'));
    assert(env.version === 1, 'File unchanged — still v1');
});

test('Change primary passphrase preserves duress', function () {
    var realKey = Identity.generate();
    var kPath = path.join(TMP_DIR, 'kc-changepass.enc');
    DK.create('old', realKey, { path: kPath, kdfParams: FAST_KDF });

    var decoy = DK.generateDecoyIdentity();
    DK.setDuress('old', 'duress', decoy.identityRootKey, { path: kPath });

    // Change primary passphrase
    DK.changePassphrase('old', 'new', { path: kPath });

    // Old passphrase should fail
    var threw = false;
    try { DK.open('old', { path: kPath }); } catch (e) { threw = true; }
    assert(threw, 'Old passphrase fails');

    // New passphrase works
    var r = DK.open('new', { path: kPath });
    assert(r.identityRootKey.equals(realKey), 'New passphrase returns real key');

    // Duress still works
    var r2 = DK.open('duress', { path: kPath });
    assert(r2.isDuress === true, 'Duress still active');
    assert(r2.identityRootKey.equals(decoy.identityRootKey), 'Decoy key unchanged');
});

test('Destroy keychain', function () {
    var key = Identity.generate();
    var kPath = path.join(TMP_DIR, 'kc-destroy.enc');
    DK.create('pass', key, { path: kPath, kdfParams: FAST_KDF });
    assert(fs.existsSync(kPath), 'File exists before destroy');

    DK.destroy({ path: kPath });
    assert(!fs.existsSync(kPath), 'File gone after destroy');
});

// ─── Summary ───────────────────────────────────────────────────────────────

console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log(passed + ' passed, ' + failed + ' failed');
if (failed > 0) {
    process.exit(1);
} else {
    console.log('All tests passed.');
}

// Cleanup
try { fs.rmSync(TMP_DIR, { recursive: true }); } catch (e) {}
