'use strict';
/**
 * Tests for Safecloud/Keys/MasterChunk — Layer 2 authorization.
 */

var pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log('  ' + (cond ? '✓' : '✗ FAIL:') + ' ' + name + (!cond && detail ? ' — ' + detail : ''));
}
function section(t) { console.log('\n── ' + t + ' ──'); }

var MasterChunk = require('../../classes/Safecloud/Keys/MasterChunk');
var crypto = require('crypto');

var rootKey = crypto.randomBytes(32);

// ── derive ────────────────────────────────────────────────────────────────────

section('derive');

var key1 = MasterChunk.derive(rootKey, 'password1');
check('derive returns Buffer', Buffer.isBuffer(key1));
check('derive returns 32 bytes', key1.length === 32);

var key1b = MasterChunk.derive(rootKey, 'password1');
check('derive is deterministic', key1.equals(key1b));

var key2 = MasterChunk.derive(rootKey, 'password2');
check('different passwords produce different keys', !key1.equals(key2));

var otherRoot = crypto.randomBytes(32);
var key3 = MasterChunk.derive(otherRoot, 'password1');
check('different root keys produce different keys', !key1.equals(key3));

// Bad inputs
var threw = false;
try { MasterChunk.derive(Buffer.alloc(16), 'pass'); } catch (e) { threw = true; }
check('rejects non-32-byte root key', threw);

threw = false;
try { MasterChunk.derive(rootKey, ''); } catch (e) { threw = true; }
check('rejects empty password', threw);

// ── computeCid ────────────────────────────────────────────────────────────────

section('computeCid');

var cid1 = MasterChunk.computeCid('alice', key1);
check('computeCid returns hex string', typeof cid1 === 'string' && /^[0-9a-f]{64}$/.test(cid1));

var cid1b = MasterChunk.computeCid('alice', key1);
check('computeCid is deterministic', cid1 === cid1b);

var cid2 = MasterChunk.computeCid('bob', key1);
check('different userId produces different CID', cid1 !== cid2);

var cid3 = MasterChunk.computeCid('alice', key2);
check('different key produces different CID', cid1 !== cid3);

// ── encrypt / decrypt ─────────────────────────────────────────────────────────

section('encrypt / decrypt');

var payload = {
    sensitiveManifestCid: 'bafy...abc123',
    metadata: { name: 'Sensitive Documents', fileCount: 42 }
};

var encrypted = MasterChunk.encrypt(payload, key1);
check('encrypt returns Buffer', Buffer.isBuffer(encrypted));
check('encrypted is longer than 28 bytes (iv+tag)', encrypted.length > 28);

var decrypted = MasterChunk.decrypt(encrypted, key1);
check('decrypt returns object', typeof decrypted === 'object');
check('decrypt preserves sensitiveManifestCid', decrypted.sensitiveManifestCid === payload.sensitiveManifestCid);
check('decrypt preserves metadata', decrypted.metadata.name === 'Sensitive Documents');
check('decrypt preserves metadata.fileCount', decrypted.metadata.fileCount === 42);

// Wrong key fails
threw = false;
try { MasterChunk.decrypt(encrypted, key2); } catch (e) { threw = true; }
check('decrypt with wrong key throws', threw);

// Tampered data fails
var tampered = Buffer.from(encrypted);
tampered[tampered.length - 1] ^= 0xFF;
threw = false;
try { MasterChunk.decrypt(tampered, key1); } catch (e) { threw = true; }
check('decrypt tampered data throws', threw);

// Too-short data fails
threw = false;
try { MasterChunk.decrypt(Buffer.alloc(10), key1); } catch (e) { threw = true; }
check('decrypt too-short data throws', threw);

// Each encryption produces different ciphertext (random IV)
var encrypted2 = MasterChunk.encrypt(payload, key1);
check('two encryptions produce different ciphertext', !encrypted.equals(encrypted2));

// But both decrypt to the same payload
var decrypted2 = MasterChunk.decrypt(encrypted2, key1);
check('both ciphertexts decrypt to same payload', decrypted2.sensitiveManifestCid === payload.sensitiveManifestCid);

// ── changePassword ────────────────────────────────────────────────────────────

section('changePassword');

var original = MasterChunk.encrypt(payload, key1);
var changed = MasterChunk.changePassword(rootKey, 'password1', 'newpassword', original, 'alice');

check('changePassword returns newKey', Buffer.isBuffer(changed.newKey) && changed.newKey.length === 32);
check('changePassword returns newCid', typeof changed.newCid === 'string' && changed.newCid.length === 64);
check('changePassword returns newEncrypted', Buffer.isBuffer(changed.newEncrypted));

// New key matches derive(rootKey, 'newpassword')
var expectedNewKey = MasterChunk.derive(rootKey, 'newpassword');
check('newKey matches derive with new password', changed.newKey.equals(expectedNewKey));

// New CID matches computeCid('alice', newKey)
var expectedCid = MasterChunk.computeCid('alice', changed.newKey);
check('newCid matches computeCid with new key', changed.newCid === expectedCid);

// Decrypt with new key succeeds
var decryptedNew = MasterChunk.decrypt(changed.newEncrypted, changed.newKey);
check('new encrypted data decrypts correctly', decryptedNew.sensitiveManifestCid === payload.sensitiveManifestCid);

// Old key can't decrypt new data
threw = false;
try { MasterChunk.decrypt(changed.newEncrypted, key1); } catch (e) { threw = true; }
check('old key cannot decrypt new data', threw);

// ── N passwords → N datasets ─────────────────────────────────────────────────

section('N passwords (coercion resistance)');

var passwords = ['real-password', 'coercion-password', 'decoy-password'];
var cids = passwords.map(function (pw) {
    var k = MasterChunk.derive(rootKey, pw);
    return MasterChunk.computeCid('alice', k);
});

check('3 passwords produce 3 different CIDs', cids[0] !== cids[1] && cids[1] !== cids[2] && cids[0] !== cids[2]);

// Each password's key can encrypt/decrypt its own data
passwords.forEach(function (pw, i) {
    var k = MasterChunk.derive(rootKey, pw);
    var data = { sensitiveManifestCid: 'manifest-' + i, label: pw };
    var enc = MasterChunk.encrypt(data, k);
    var dec = MasterChunk.decrypt(enc, k);
    check('password "' + pw + '" round-trips', dec.label === pw);
});

// ── hkdf ──────────────────────────────────────────────────────────────────────

section('hkdf');

var hkdfResult = MasterChunk.hkdf(Buffer.alloc(32, 0xAA), 'test-info', 32);
check('hkdf returns Buffer', Buffer.isBuffer(hkdfResult));
check('hkdf returns requested length', hkdfResult.length === 32);

var hkdf64 = MasterChunk.hkdf(Buffer.alloc(32, 0xAA), 'test-info', 64);
check('hkdf can produce 64 bytes', hkdf64.length === 64);

var hkdfAgain = MasterChunk.hkdf(Buffer.alloc(32, 0xAA), 'test-info', 32);
check('hkdf is deterministic', hkdfResult.equals(hkdfAgain));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
