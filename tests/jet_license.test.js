'use strict';

var JetLicense = require('../classes/Safecloud/JetLicense');
var crypto = require('crypto');

var passed = 0, failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; process.stdout.write('  \x1b[32m✓\x1b[0m ' + msg + '\n'); }
    else { failed++; process.stdout.write('  \x1b[31m✗\x1b[0m ' + msg + '\n'); }
}

// Generate test keys
var authorityPrivateKey = crypto.randomBytes(32).toString('hex');
var authorityPublicKey = crypto.createHash('sha256').update(Buffer.from(authorityPrivateKey, 'hex')).digest('hex');
var jetKey = crypto.randomBytes(32).toString('hex');
var jetId = crypto.createHash('sha256').update(Buffer.from(jetKey, 'hex')).digest('hex');
var nowSec = Math.floor(Date.now() / 1000);

// ─── init ────────────────────────────────────────────────────────────────────
console.log('\n── init ──');

assert(function () { try { JetLicense.init({}); return false; } catch (e) { return true; } }(),
    'init without authorityKey throws');

JetLicense.init({ authorityKey: authorityPublicKey, networkId: 'test-net-v1' });
assert(true, 'init with authorityKey succeeds');

// ─── issue ───────────────────────────────────────────────────────────────────
console.log('\n── issue ──');

assert(function () { try { JetLicense.issue({}); return false; } catch (e) { return true; } }(),
    'issue without required fields throws');

assert(function () { try { JetLicense.issue({ jetId: jetId, licenseType: 'bogus', authorityPrivateKey: authorityPrivateKey }); return false; } catch (e) { return true; } }(),
    'issue with invalid licenseType throws');

var license = JetLicense.issue({
    jetId: jetId,
    licenseType: 'registered',
    authorityPrivateKey: authorityPrivateKey,
    networkId: 'test-net-v1',
    durationDays: 30,
    maxDrops: 100,
    maxStorageGB: 500,
    features: 'container-registry,editors'
});

assert(license.type === 'SafecloudJetLicense', 'claim type correct');
assert(license.ocp === 1, 'ocp version = 1');
assert(license.sub === jetId, 'sub = jetId');
assert(license.iss === authorityPublicKey, 'iss = authority public key');
assert(typeof license.nbf === 'number', 'nbf is a number (Unix timestamp)');
assert(typeof license.exp === 'number', 'exp is a number (Unix timestamp)');
assert(license.nbf <= nowSec + 2, 'nbf is around now');
assert(license.exp > nowSec, 'exp is in the future');
assert(license.exp - license.nbf === 30 * 86400, 'exp - nbf = 30 days');
assert(typeof license.sig === 'string' && license.sig.length === 64, 'sig is 64-char hex');

// stm fields
assert(license.stm.licenseType === 'registered', 'stm.licenseType = registered');
assert(typeof license.stm.issuedTime === 'number', 'stm.issuedTime is Unix timestamp');
assert(license.stm.maxDrops === 100, 'stm.maxDrops = 100');
assert(license.stm.maxStorageGB === 500, 'stm.maxStorageGB = 500');
assert(license.stm.networkId === 'test-net-v1', 'stm.networkId matches');
assert(license.stm.features === 'container-registry,editors', 'stm.features set');

var attestedLicense = JetLicense.issue({
    jetId: jetId, licenseType: 'attested',
    authorityPrivateKey: authorityPrivateKey, networkId: 'test-net-v1'
});
assert(attestedLicense.stm.licenseType === 'attested', 'attested license type');

var enterpriseLicense = JetLicense.issue({
    jetId: jetId, licenseType: 'enterprise',
    authorityPrivateKey: authorityPrivateKey, networkId: 'test-net-v1'
});
assert(enterpriseLicense.stm.licenseType === 'enterprise', 'enterprise license type');

// Custom nbf (future activation)
var futureLicense = JetLicense.issue({
    jetId: jetId, licenseType: 'registered',
    authorityPrivateKey: authorityPrivateKey, networkId: 'test-net-v1',
    nbf: nowSec + 86400 // activates tomorrow
});
assert(futureLicense.nbf === nowSec + 86400, 'custom nbf = tomorrow');
assert(futureLicense.stm.issuedTime <= nowSec + 2, 'issuedTime is still now');

// ─── verify ──────────────────────────────────────────────────────────────────
console.log('\n── verify ──');

var result = JetLicense.verify(license);
assert(result.valid === true, 'valid license verifies');
assert(result.reason === null, 'no reason on valid');

// Wrong authority
var wrongResult = JetLicense.verify(license, { authorityKey: crypto.randomBytes(32).toString('hex') });
assert(wrongResult.valid === false, 'wrong authority key fails');
assert(wrongResult.reason === 'issuer does not match authority', 'correct reason for wrong authority');

// Tampered signature
var tampered = JSON.parse(JSON.stringify(license));
tampered.sig = crypto.randomBytes(32).toString('hex');
assert(JetLicense.verify(tampered).valid === false, 'tampered sig fails');
assert(JetLicense.verify(tampered).reason === 'invalid signature', 'correct reason for tampered sig');

// Tampered field
var tampered2 = JSON.parse(JSON.stringify(license));
tampered2.stm.maxDrops = 999999;
assert(JetLicense.verify(tampered2).valid === false, 'tampered stm field fails');

// Missing signature
var noSig = JSON.parse(JSON.stringify(license));
delete noSig.sig;
assert(JetLicense.verify(noSig).valid === false, 'missing sig fails');
assert(JetLicense.verify(noSig).reason === 'missing signature', 'reason: missing signature');

// Wrong type / null
assert(JetLicense.verify({ type: 'bogus' }).valid === false, 'wrong type fails');
assert(JetLicense.verify(null).valid === false, 'null fails');

// Wrong ocp version
var wrongOcp = JSON.parse(JSON.stringify(license));
wrongOcp.ocp = 99;
assert(JetLicense.verify(wrongOcp).valid === false, 'wrong ocp version fails');

// Expired license
var expired = JetLicense.issue({
    jetId: jetId, licenseType: 'registered',
    authorityPrivateKey: authorityPrivateKey, networkId: 'test-net-v1',
    durationDays: -1
});
assert(JetLicense.verify(expired).valid === false, 'expired license fails');
assert(JetLicense.verify(expired).reason === 'license expired', 'reason: expired');

// Not-yet-valid (nbf in the future)
var notYet = JetLicense.verify(futureLicense);
assert(notYet.valid === false, 'future nbf fails');
assert(notYet.reason === 'license not yet valid (nbf)', 'reason: nbf');

// But a future-nbf license verifies if nowSec is after nbf
var futureOk = JetLicense.verify(futureLicense, { nowSec: nowSec + 86400 + 1 });
assert(futureOk.valid === true, 'future nbf passes when time arrives');

// Wrong network
assert(JetLicense.verify(license, { networkId: 'other-net' }).valid === false, 'wrong network fails');
assert(JetLicense.verify(license, { networkId: 'other-net' }).reason === 'wrong network: test-net-v1', 'reason: wrong network');

// Empty authority key
assert(JetLicense.verify(license, { authorityKey: '' }).valid === false, 'empty authority key fails');

// ─── features ────────────────────────────────────────────────────────────────
console.log('\n── features ──');

var feats = JetLicense.features(license);
assert(feats.length === 2, 'two features parsed');
assert(feats[0] === 'container-registry', 'first feature');
assert(feats[1] === 'editors', 'second feature');
assert(JetLicense.hasFeature(license, 'editors') === true, 'hasFeature true');
assert(JetLicense.hasFeature(license, 'nonexistent') === false, 'hasFeature false');
assert(JetLicense.features(null).length === 0, 'null → empty');
assert(JetLicense.features({}).length === 0, 'no stm → empty');

// ─── accessor helpers ────────────────────────────────────────────────────────
console.log('\n── accessors ──');

assert(JetLicense.jetId(license) === jetId, 'jetId() extracts sub');
assert(JetLicense.jetId(null) === null, 'jetId(null) = null');
assert(JetLicense.licenseType(license) === 'registered', 'licenseType() extracts stm.licenseType');
assert(JetLicense.licenseType(null) === null, 'licenseType(null) = null');

// ─── revocation ──────────────────────────────────────────────────────────────
console.log('\n── revocation ──');

assert(JetLicense.isRevoked(jetId) === false, 'not revoked initially');

var revocation = JetLicense.revoke({
    jetId: jetId,
    reason: 'terms violation',
    authorityPrivateKey: authorityPrivateKey
});
assert(revocation.type === 'SafecloudLicenseRevocation', 'revocation type');
assert(revocation.ocp === 1, 'revocation ocp = 1');
assert(revocation.sub === jetId, 'revocation sub = jetId');
assert(revocation.stm.reason === 'terms violation', 'revocation reason in stm');
assert(typeof revocation.nbf === 'number', 'revocation nbf is Unix timestamp');
assert(typeof revocation.sig === 'string', 'revocation is signed');

var applied = JetLicense.applyRevocation(revocation);
assert(applied === true, 'revocation applied');
assert(JetLicense.isRevoked(jetId) === true, 'Jet is now revoked');

// Verify fails after revocation
var revokedResult = JetLicense.verify(license);
assert(revokedResult.valid === false, 'revoked license fails');
assert(revokedResult.reason.indexOf('revoked') !== -1, 'reason mentions revocation');

// Invalid revocations
var badRev = JSON.parse(JSON.stringify(revocation));
badRev.iss = crypto.randomBytes(32).toString('hex');
assert(JetLicense.applyRevocation(badRev) === false, 'wrong-authority revocation rejected');

var badRev2 = JSON.parse(JSON.stringify(revocation));
badRev2.sig = crypto.randomBytes(32).toString('hex');
assert(JetLicense.applyRevocation(badRev2) === false, 'tampered revocation rejected');

assert(JetLicense.applyRevocation(null) === false, 'null revocation rejected');
assert(JetLicense.applyRevocation({ type: 'wrong' }) === false, 'wrong type rejected');

// Deferred revocation (nbf in the future)
var deferredRev = JetLicense.revoke({
    jetId: 'other-jet',
    reason: '24h grace period',
    authorityPrivateKey: authorityPrivateKey,
    nbf: nowSec + 86400
});
assert(deferredRev.nbf === nowSec + 86400, 'deferred revocation nbf is tomorrow');

// ─── handshake ───────────────────────────────────────────────────────────────
console.log('\n── handshake ──');

// Reset revocations
JetLicense._revocations = new Map();

var hs = JetLicense.handshake(license, { dropCount: 5, uptime: 3600 });
assert(hs.license === license, 'handshake contains license');
assert(hs.status.dropCount === 5, 'handshake status');
assert(typeof hs.timestamp === 'number', 'handshake timestamp is Unix');

var hsResult = JetLicense.verifyHandshake(hs);
assert(hsResult.valid === true, 'valid handshake verifies');

assert(JetLicense.verifyHandshake({}).valid === false, 'empty handshake fails');
assert(JetLicense.verifyHandshake(null).valid === false, 'null handshake fails');

// ─── schema ──────────────────────────────────────────────────────────────────
console.log('\n── schema ──');

var schema = JetLicense.schema();
assert(schema.type === 'SafecloudJetLicense', 'schema type');
assert(schema.ocp === 1, 'schema ocp version');
assert(schema.envelope.indexOf('nbf') !== -1, 'envelope has nbf');
assert(schema.envelope.indexOf('exp') !== -1, 'envelope has exp');
assert(schema.envelope.indexOf('iss') !== -1, 'envelope has iss');
assert(schema.envelope.indexOf('sub') !== -1, 'envelope has sub');
assert(schema.stm.indexOf('issuedTime') !== -1, 'stm has issuedTime');
assert(schema.stm.indexOf('licenseType') !== -1, 'stm has licenseType');

// ─── time bounds nesting ─────────────────────────────────────────────────────
console.log('\n── time bounds ──');

var parent = { nbf: 1000, exp: 2000 };
var childOk = { nbf: 1000, exp: 2000 };
var childEarly = { nbf: 999, exp: 2000 };
var childLate = { nbf: 1000, exp: 2001 };
var childNarrow = { nbf: 1100, exp: 1900 };

assert(JetLicense.checkTimeBounds(parent, childOk).valid === true, 'exact match valid');
assert(JetLicense.checkTimeBounds(parent, childNarrow).valid === true, 'narrower bounds valid');
assert(JetLicense.checkTimeBounds(parent, childEarly).valid === false, 'child nbf before parent fails');
assert(JetLicense.checkTimeBounds(parent, childEarly).reason === 'child nbf before parent nbf', 'reason: nbf');
assert(JetLicense.checkTimeBounds(parent, childLate).valid === false, 'child exp after parent fails');
assert(JetLicense.checkTimeBounds(parent, childLate).reason === 'child exp after parent exp', 'reason: exp');
assert(JetLicense.checkTimeBounds(null, childOk).valid === false, 'null parent fails');
assert(JetLicense.checkTimeBounds(parent, null).valid === false, 'null child fails');
assert(JetLicense.checkTimeBounds({}, childOk).valid === false, 'missing parent fields fails');
assert(JetLicense.checkTimeBounds(parent, {}).valid === false, 'missing child fields fails');

// ─── edge cases ──────────────────────────────────────────────────────────────
console.log('\n── edge cases ──');

// Default features (empty)
var noFeatLicense = JetLicense.issue({
    jetId: jetId, licenseType: 'registered',
    authorityPrivateKey: authorityPrivateKey, networkId: 'test-net-v1'
});
assert(JetLicense.features(noFeatLicense).length === 0, 'no features = empty array');
assert(noFeatLicense.stm.maxDrops === 0, 'default maxDrops = 0');
assert(noFeatLicense.stm.maxStorageGB === 0, 'default maxStorageGB = 0');

// Default nbf = now
assert(noFeatLicense.nbf <= nowSec + 2, 'default nbf is around now');
assert(noFeatLicense.nbf >= nowSec - 2, 'default nbf not in the past');

console.log('\n' + '='.repeat(50));
console.log('JetLicense: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed > 0 ? 1 : 0);
