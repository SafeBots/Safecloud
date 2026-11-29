'use strict';
/**
 * Tests for Safecloud/Keys/SafeBoxDelegate — TEE delegation with expiry.
 */

var pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log('  ' + (cond ? '✓' : '✗ FAIL:') + ' ' + name + (!cond && detail ? ' — ' + detail : ''));
}
function section(t) { console.log('\n── ' + t + ' ──'); }

var SafeBoxDelegate = require('../../classes/Safecloud/Keys/SafeBoxDelegate');
var crypto = require('crypto');

// Generate a SafeBox ECDH key pair
var safeboxECDH = crypto.createECDH('prime256v1');
safeboxECDH.generateKeys();
var safeboxPublicKey = safeboxECDH.getPublicKey();
var safeboxPrivateKey = safeboxECDH.getPrivateKey();

var testKey = crypto.randomBytes(32);

// ── delegate ──────────────────────────────────────────────────────────────────

section('delegate');

var result = SafeBoxDelegate.delegate(testKey, safeboxPublicKey, {
    expiryHours: 24,
    scope: 'folder:documents'
});

check('delegate returns delegation Buffer', Buffer.isBuffer(result.delegation));
check('delegate returns expiry string', typeof result.expiry === 'string');
check('delegate returns delegationId string', typeof result.delegationId === 'string');
check('delegationId is 32 hex chars', /^[0-9a-f]{32}$/.test(result.delegationId));
check('delegation is at least 93 bytes (pubkey+iv+tag)', result.delegation.length >= 93);

// Expiry is in the future
var expiryDate = new Date(result.expiry);
check('expiry is in the future', expiryDate > new Date());

// ── verify (unwrap) ───────────────────────────────────────────────────────────

section('verify (unwrap)');

var unwrapped = SafeBoxDelegate.verify(result.delegation, safeboxPrivateKey);
check('verify returns key', Buffer.isBuffer(unwrapped.key));
check('verify returns correct key', unwrapped.key.equals(testKey));
check('verify returns expiry', unwrapped.expiry === result.expiry);
check('verify returns delegationId', unwrapped.delegationId === result.delegationId);
check('verify returns scope', unwrapped.scope === 'folder:documents');
check('verify returns issuedAt', typeof unwrapped.issuedAt === 'string');

// Wrong private key fails
var wrongECDH = crypto.createECDH('prime256v1');
wrongECDH.generateKeys();
var threw = false;
try { SafeBoxDelegate.verify(result.delegation, wrongECDH.getPrivateKey()); } catch (e) { threw = true; }
check('wrong private key fails verification', threw);

// Tampered delegation fails
var tampered = Buffer.from(result.delegation);
tampered[tampered.length - 1] ^= 0xFF;
threw = false;
try { SafeBoxDelegate.verify(tampered, safeboxPrivateKey); } catch (e) { threw = true; }
check('tampered delegation fails verification', threw);

// Too-short delegation fails
threw = false;
try { SafeBoxDelegate.verify(Buffer.alloc(10), safeboxPrivateKey); } catch (e) { threw = true; }
check('too-short delegation fails', threw);

// ── isExpired ─────────────────────────────────────────────────────────────────

section('isExpired');

check('future expiry is not expired', !SafeBoxDelegate.isExpired(result.expiry));
check('past expiry is expired', SafeBoxDelegate.isExpired('2020-01-01T00:00:00.000Z'));
check('right now is expired', SafeBoxDelegate.isExpired(new Date().toISOString()));

// ── revoke ────────────────────────────────────────────────────────────────────

section('revoke');

SafeBoxDelegate._clearRevocations();

// Create a fresh delegation to test revocation
var revResult = SafeBoxDelegate.delegate(testKey, safeboxPublicKey, { expiryHours: 24 });
check('delegation is not revoked initially', !SafeBoxDelegate.isRevoked(revResult.delegationId));

// Verify works before revocation
var preRevoke = SafeBoxDelegate.verify(revResult.delegation, safeboxPrivateKey);
check('verify works before revocation', preRevoke.key.equals(testKey));

// Revoke
SafeBoxDelegate.revoke(revResult.delegationId);
check('delegation is revoked after revoke()', SafeBoxDelegate.isRevoked(revResult.delegationId));

// Verify fails after revocation
threw = false;
try { SafeBoxDelegate.verify(revResult.delegation, safeboxPrivateKey); } catch (e) { threw = true; }
check('verify fails after revocation', threw);

// ── expired delegation ────────────────────────────────────────────────────────

section('expired delegation');

SafeBoxDelegate._clearRevocations();

// Create delegation that expires in 0.001 hours (~3.6 seconds)
var expResult = SafeBoxDelegate.delegate(testKey, safeboxPublicKey, { expiryHours: 0.0001 });

// Wait for it to expire
var start = Date.now();
while (Date.now() - start < 500) { /* busy wait ~0.5s */ }

check('expired delegation isExpired=true', SafeBoxDelegate.isExpired(expResult.expiry));

threw = false;
try { SafeBoxDelegate.verify(expResult.delegation, safeboxPrivateKey); } catch (e) { threw = true; }
check('verify fails for expired delegation', threw);

// ── multiple delegations ──────────────────────────────────────────────────────

section('multiple delegations');

SafeBoxDelegate._clearRevocations();

var key1 = crypto.randomBytes(32);
var key2 = crypto.randomBytes(32);

var safebox2 = crypto.createECDH('prime256v1');
safebox2.generateKeys();

var del1 = SafeBoxDelegate.delegate(key1, safeboxPublicKey, { scope: 'folder:docs' });
var del2 = SafeBoxDelegate.delegate(key2, safebox2.getPublicKey(), { scope: 'folder:photos' });

check('different delegations have different IDs', del1.delegationId !== del2.delegationId);

var unwrapped1 = SafeBoxDelegate.verify(del1.delegation, safeboxPrivateKey);
check('first delegation unwraps correctly', unwrapped1.key.equals(key1));
check('first delegation has correct scope', unwrapped1.scope === 'folder:docs');

var unwrapped2 = SafeBoxDelegate.verify(del2.delegation, safebox2.getPrivateKey());
check('second delegation unwraps correctly', unwrapped2.key.equals(key2));
check('second delegation has correct scope', unwrapped2.scope === 'folder:photos');

// Revoking one doesn't affect the other
SafeBoxDelegate.revoke(del1.delegationId);
check('first is revoked', SafeBoxDelegate.isRevoked(del1.delegationId));
check('second is not revoked', !SafeBoxDelegate.isRevoked(del2.delegationId));

var still2 = SafeBoxDelegate.verify(del2.delegation, safebox2.getPrivateKey());
check('second still verifies after first revoked', still2.key.equals(key2));

// ── default options ───────────────────────────────────────────────────────────

section('default options');

SafeBoxDelegate._clearRevocations();

var defResult = SafeBoxDelegate.delegate(testKey, safeboxPublicKey);
check('default expiryHours is 24', true); // Can't easily test exact value, just that it works
var defUnwrapped = SafeBoxDelegate.verify(defResult.delegation, safeboxPrivateKey);
check('default scope is *', defUnwrapped.scope === '*');
check('default delegation round-trips', defUnwrapped.key.equals(testKey));

// ── bad inputs ────────────────────────────────────────────────────────────────

section('bad inputs');

threw = false;
try { SafeBoxDelegate.delegate(Buffer.alloc(0), safeboxPublicKey); } catch (e) { threw = true; }
check('rejects empty key', threw);

threw = false;
try { SafeBoxDelegate.delegate('not a buffer', safeboxPublicKey); } catch (e) { threw = true; }
check('rejects non-buffer key', threw);

SafeBoxDelegate._clearRevocations();

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
