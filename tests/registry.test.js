#!/usr/bin/env node
'use strict';
/**
 * registry.test.js — Test suite for the Package Hash Registry.
 *
 * 10 tests covering PackageEntry validation, TreeStore persistence,
 * OCP claim processing, signatures, and manifest verification.
 *
 * Run:  node tests/registry.test.js
 */

var crypto = require('crypto');

// ─── Test harness ────────────────────────────────────────────────────────────

var _passed = 0, _failed = 0, _tests = [];
function test(name, fn) { _tests.push({ name: name, fn: fn }); }
function assert(cond, msg) { if (!cond) throw new Error('Assertion failed: ' + msg); }
function assertEqual(a, b, msg) {
    if (a !== b) throw new Error((msg || 'assertEqual') + ': expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a));
}

function run() {
    console.log('\n=== Package Hash Registry Test Suite ===\n');
    for (var i = 0; i < _tests.length; i++) {
        var t = _tests[i];
        try {
            t.fn();
            _passed++;
            console.log('  ✓ ' + t.name);
        } catch (e) {
            _failed++;
            console.log('  ✗ ' + t.name);
            console.log('    ' + e.message);
        }
    }
    console.log('\n' + _passed + ' passed, ' + _failed + ' failed\n');
    process.exit(_failed ? 1 : 0);
}

// ─── Setup ───────────────────────────────────────────────────────────────────

var PackageEntry = require('../classes/Safecloud/Registry/PackageEntry');
var RegistryStore = require('../classes/Safecloud/Registry/RegistryStore');
var Publisher = require('../classes/Safecloud/Registry/Publisher');
var RegistryVerifier = require('../classes/Safecloud/Registry/RegistryVerifier');
var TreeStore = require('../data/TreeStore');

function makeEntry(name, version, sha, target) {
    return {
        package: { name: name, version: version, source: { type: 'git', repo: 'test', commit: 'abc' }, build: null },
        artifacts: [{ target: target || 'linux-x86_64', sha256: sha || crypto.randomBytes(32).toString('hex'), size: 1024, filename: name }],
        principal_binaries: [{ path: '/opt/safebox/bin/' + name, sha256: sha || '' }]
    };
}

// Generate a test Ed25519 keypair
var testKeyPair = crypto.generateKeyPairSync('ed25519');
var testPubHex = testKeyPair.publicKey.export({ type: 'spki', format: 'der' }).slice(-32).toString('hex');
var testPubHex2;
var testKeyPair2 = crypto.generateKeyPairSync('ed25519');
testPubHex2 = testKeyPair2.publicKey.export({ type: 'spki', format: 'der' }).slice(-32).toString('hex');

function signClaim(claim, keyPair) {
    var unsigned = {};
    var keys = Object.keys(claim).filter(function (k) { return k !== 'sig'; }).sort();
    keys.forEach(function (k) { unsigned[k] = claim[k]; });
    var canon = JSON.stringify(unsigned);
    var sig = crypto.sign(null, Buffer.from(canon, 'utf8'), keyPair.privateKey);
    claim.sig = sig.toString('hex');
    return claim;
}

function makePublishClaim(name, version, sha, target, keyPair, pubHex) {
    var claim = {
        ocp: 1,
        iss: 'data:key/ed25519;hex,' + pubHex,
        act: 'registry:publish',
        stm: {
            name: name,
            version: version,
            artifacts: [{ target: target || 'linux-x86_64', sha256: sha, size: 1024, filename: name }],
            principal_binaries: [{ path: '/opt/safebox/bin/' + name, sha256: sha }],
            source: { type: 'git', repo: 'test', commit: 'abc' }
        }
    };
    return signClaim(claim, keyPair);
}

function makeSignClaim(name, version, sha, target, keyPair, pubHex) {
    var claim = {
        ocp: 1,
        iss: 'data:key/ed25519;hex,' + pubHex,
        act: 'registry:sign',
        stm: {
            name: name,
            version: version,
            target: target || 'linux-x86_64',
            sha256: sha
        }
    };
    return signClaim(claim, keyPair);
}

// ─── Tests ───────────────────────────────────────────────────────────────────

test('1. PackageEntry validation — valid entry passes', function () {
    var entry = makeEntry('test-pkg', '1.0.0', 'a'.repeat(64));
    var result = PackageEntry.validate(entry);
    assert(result.valid, 'expected valid');
});

test('2. PackageEntry validation — missing sha256 fails', function () {
    var entry = makeEntry('test-pkg', '1.0.0');
    entry.artifacts[0].sha256 = '';
    var result = PackageEntry.validate(entry);
    assert(!result.valid, 'expected invalid');
    assert(result.errors[0].indexOf('sha256') >= 0, 'error should mention sha256');
});

test('3. Publish and retrieve by name+version+target', function () {
    var ts = new TreeStore();
    var store = new RegistryStore(ts);
    var sha = 'b'.repeat(64);
    var entry = makeEntry('my-pkg', '2.0.0', sha, 'linux-x86_64');
    store.publish(entry);
    var retrieved = store.get('my-pkg', '2.0.0', 'linux-x86_64');
    assert(retrieved, 'entry should be found');
    assertEqual(retrieved.artifacts[0].sha256, sha);
});

test('4. Hash reverse lookup returns correct entry', function () {
    var ts = new TreeStore();
    var store = new RegistryStore(ts);
    var sha = 'c'.repeat(64);
    store.publish(makeEntry('hash-pkg', '1.0.0', sha));
    var found = store.getByHash(sha);
    assert(found, 'should find by hash');
    assertEqual(found.package.name, 'hash-pkg');
});

test('5. Duplicate rejection (same name+version+target)', function () {
    var ts = new TreeStore();
    var store = new RegistryStore(ts);
    var sha = 'd'.repeat(64);
    store.publish(makeEntry('dup-pkg', '1.0.0', sha));
    var threw = false;
    try { store.publish(makeEntry('dup-pkg', '1.0.0', sha)); }
    catch (e) { threw = true; assertEqual(e.statusCode, 409); }
    assert(threw, 'should reject duplicate');
});

test('6. OCP claim signature verification', function () {
    var ts = new TreeStore();
    var store = new RegistryStore(ts);
    var pub = new Publisher(store, { publisherKeys: [testPubHex] });
    var sha = 'e'.repeat(64);
    var claim = makePublishClaim('ocp-pkg', '1.0.0', sha, 'linux-x86_64', testKeyPair, testPubHex);
    var result = pub.processPublish(claim);
    assert(result.key, 'should return key');
    assert(result.rootCid, 'should return rootCid');
    var entry = store.get('ocp-pkg', '1.0.0', 'linux-x86_64');
    assert(entry, 'entry should be stored');
});

test('7. Bad signature rejected', function () {
    var ts = new TreeStore();
    var store = new RegistryStore(ts);
    var pub = new Publisher(store, { publisherKeys: [testPubHex] });
    var sha = 'f'.repeat(64);
    var claim = makePublishClaim('bad-sig', '1.0.0', sha, 'linux-x86_64', testKeyPair, testPubHex);
    claim.sig = '00'.repeat(64); // corrupt signature
    var threw = false;
    try { pub.processPublish(claim); }
    catch (e) { threw = true; assertEqual(e.statusCode, 403); }
    assert(threw, 'should reject bad signature');
});

test('8. Auditor co-sign stored in signatures tree', function () {
    var ts = new TreeStore();
    var store = new RegistryStore(ts);
    var pubr = new Publisher(store, { publisherKeys: [testPubHex], auditorKeys: [testPubHex2] });
    var sha = 'aa'.repeat(32);
    pubr.processPublish(makePublishClaim('sign-pkg', '1.0.0', sha, 'linux-x86_64', testKeyPair, testPubHex));
    var signCl = makeSignClaim('sign-pkg', '1.0.0', sha, 'linux-x86_64', testKeyPair2, testPubHex2);
    pubr.processSign(signCl);
    var sigs = store.getSignatures('sign-pkg', '1.0.0', 'linux-x86_64');
    assertEqual(sigs.length, 1, 'should have 1 signature');
    assertEqual(sigs[0].auditor, testPubHex2);
});

test('9. Signature threshold: 1 of 3 → not verified', function () {
    var ts = new TreeStore();
    var store = new RegistryStore(ts);
    var sha = 'bb'.repeat(32);
    store.publish(makeEntry('thresh-pkg', '1.0.0', sha, 'linux-x86_64'));
    // Add one signature directly
    store.addSignature('thresh-pkg', '1.0.0', 'linux-x86_64', 'auditor1', { dummy: true });
    var status = store.isVerified('thresh-pkg', '1.0.0', 'linux-x86_64', 3);
    assert(!status.verified, 'should not be verified with 1/3');
    assertEqual(status.signatureCount, 1);
});

test('10. Manifest verification report', function () {
    var ts = new TreeStore();
    var store = new RegistryStore(ts);
    var sha1 = 'cc'.repeat(32);
    var sha2 = 'dd'.repeat(32);
    var sha3 = 'ee'.repeat(32);  // unknown
    store.publish(makeEntry('known-1', '1.0.0', sha1, 'linux-x86_64'));
    store.publish(makeEntry('known-2', '1.0.0', sha2, 'linux-x86_64'));
    // Add 3 signatures to known-1 to make it verified
    store.addSignature('known-1', '1.0.0', 'linux-x86_64', 'aud1', {});
    store.addSignature('known-1', '1.0.0', 'linux-x86_64', 'aud2', {});
    store.addSignature('known-1', '1.0.0', 'linux-x86_64', 'aud3', {});

    var verifier = new RegistryVerifier(store, 3);
    var report = verifier.verifyManifest([
        { path: '/opt/safebox/bin/known-1', sha256: sha1 },
        { path: '/opt/safebox/bin/known-2', sha256: sha2 },
        { path: '/opt/safebox/bin/unknown',  sha256: sha3 }
    ]);
    assertEqual(report.verified, 1, 'verified count');
    assertEqual(report.signed, 1, 'signed count');
    assertEqual(report.unknown, 1, 'unknown count');
    assertEqual(report.total, 3, 'total count');
});

// ─── Run ─────────────────────────────────────────────────────────────────────
run();
