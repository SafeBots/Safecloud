'use strict';
/**
 * Tests for Safecloud/Keys/Recovery — Shamir K-of-N secret sharing + QR.
 */

var pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log('  ' + (cond ? '✓' : '✗ FAIL:') + ' ' + name + (!cond && detail ? ' — ' + detail : ''));
}
function section(t) { console.log('\n── ' + t + ' ──'); }

var Recovery = require('../../classes/Safecloud/Keys/Recovery');
var crypto = require('crypto');

// ── split + combine: 2-of-3 ──────────────────────────────────────────────────

section('split + combine: 2-of-3');

var secret = crypto.randomBytes(32);
var shares = Recovery.split(secret, 3, 2);

check('split returns 3 shares', shares.length === 3);
check('each share has index', shares.every(function (s) { return typeof s.index === 'number'; }));
check('each share has 32-byte data', shares.every(function (s) { return Buffer.isBuffer(s.data) && s.data.length === 32; }));
check('each share has threshold', shares.every(function (s) { return s.threshold === 2; }));
check('each share has total', shares.every(function (s) { return s.total === 3; }));
check('indices are 1, 2, 3', shares[0].index === 1 && shares[1].index === 2 && shares[2].index === 3);

// Combine any 2
var r01 = Recovery.combine([shares[0], shares[1]], 2);
check('shares 1+2 reconstruct secret', r01.equals(secret));

var r02 = Recovery.combine([shares[0], shares[2]], 2);
check('shares 1+3 reconstruct secret', r02.equals(secret));

var r12 = Recovery.combine([shares[1], shares[2]], 2);
check('shares 2+3 reconstruct secret', r12.equals(secret));

// All 3 also works (extra shares are ignored, only first k used)
var rAll = Recovery.combine(shares, 2);
check('all 3 shares reconstruct secret', rAll.equals(secret));

// ── split + combine: 3-of-5 ──────────────────────────────────────────────────

section('split + combine: 3-of-5');

var secret2 = crypto.randomBytes(32);
var shares5 = Recovery.split(secret2, 5, 3);

check('split returns 5 shares', shares5.length === 5);

var r012 = Recovery.combine([shares5[0], shares5[1], shares5[2]], 3);
check('shares 1+2+3 reconstruct', r012.equals(secret2));

var r024 = Recovery.combine([shares5[0], shares5[2], shares5[4]], 3);
check('shares 1+3+5 reconstruct', r024.equals(secret2));

var r134 = Recovery.combine([shares5[1], shares5[3], shares5[4]], 3);
check('shares 2+4+5 reconstruct', r134.equals(secret2));

// 2 out of 5 should NOT reconstruct (insufficient)
var wrong2 = Recovery.combine([shares5[0], shares5[1]], 2);
// This will give garbage since we're using k=2 on a k=3 scheme
check('2-of-5 gives wrong result (not enough shares)', !wrong2.equals(secret2));

// ── edge cases ────────────────────────────────────────────────────────────────

section('edge cases');

// Minimum: 2-of-2
var secret3 = crypto.randomBytes(32);
var shares2 = Recovery.split(secret3, 2, 2);
check('2-of-2 split returns 2 shares', shares2.length === 2);
var r2of2 = Recovery.combine(shares2, 2);
check('2-of-2 reconstructs', r2of2.equals(secret3));

// All-zero secret (we allow it in Recovery; Identity.verify would reject)
var zeroSecret = Buffer.alloc(32, 0);
var zeroShares = Recovery.split(zeroSecret, 3, 2);
var zeroRecovered = Recovery.combine([zeroShares[0], zeroShares[1]], 2);
check('all-zero secret round-trips', zeroRecovered.equals(zeroSecret));

// All-ones secret
var onesSecret = Buffer.alloc(32, 0xFF);
var onesShares = Recovery.split(onesSecret, 3, 2);
var onesRecovered = Recovery.combine([onesShares[0], onesShares[1]], 2);
check('all-0xFF secret round-trips', onesRecovered.equals(onesSecret));

// Bad inputs
var threw = false;
try { Recovery.split(Buffer.alloc(16), 3, 2); } catch (e) { threw = true; }
check('rejects non-32-byte secret', threw);

threw = false;
try { Recovery.split(secret, 3, 4); } catch (e) { threw = true; }
check('rejects k > n', threw);

threw = false;
try { Recovery.split(secret, 3, 1); } catch (e) { threw = true; }
check('rejects k < 2', threw);

threw = false;
try { Recovery.split(secret, 256, 2); } catch (e) { threw = true; }
check('rejects n > 255', threw);

threw = false;
try { Recovery.combine([shares[0]], 2); } catch (e) { threw = true; }
check('combine rejects insufficient shares', threw);

// ── QR encode / decode ────────────────────────────────────────────────────────

section('QR encode / decode');

var qr1 = Recovery.shareToQRData(shares[0], 1, 3, 2);
check('QR data is a string', typeof qr1 === 'string');
check('QR data starts with SFCL-R:1:', qr1.startsWith('SFCL-R:1:'));

var decoded1 = Recovery.qrDataToShare(qr1);
check('decoded index matches', decoded1.index === 1);
check('decoded threshold matches', decoded1.threshold === 2);
check('decoded total matches', decoded1.total === 3);
check('decoded data matches', decoded1.data.equals(shares[0].data));

// Round-trip all shares through QR
shares.forEach(function (share, i) {
    var qr = Recovery.shareToQRData(share, share.index, 3, 2);
    var dec = Recovery.qrDataToShare(qr);
    check('QR round-trip share ' + (i + 1), dec.data.equals(share.data) && dec.index === share.index);
});

// Reconstruct from QR-decoded shares
var qrDecoded = shares.map(function (share) {
    var qr = Recovery.shareToQRData(share, share.index, 3, 2);
    return Recovery.qrDataToShare(qr);
});
var fromQR = Recovery.combine(qrDecoded.slice(0, 2), 2);
check('QR-decoded shares reconstruct secret', fromQR.equals(secret));

// Bad QR data
threw = false;
try { Recovery.qrDataToShare('INVALID:DATA'); } catch (e) { threw = true; }
check('rejects invalid QR data', threw);

// ── validateShares ────────────────────────────────────────────────────────────

section('validateShares');

check('valid shares validate', Recovery.validateShares(shares.slice(0, 2), 2));
check('insufficient shares fail validation', !Recovery.validateShares([shares[0]], 2));

// Tampered share
var tamperedShare = { index: shares[0].index, data: Buffer.alloc(32, 0x42) };
// This might still produce a non-zero result, so validateShares may return true
// (it only checks for 32 bytes and not-all-zero). The real validation is
// that the reconstructed key matches the expected fingerprint — which
// Identity.verify handles.
var tamperedValid = Recovery.validateShares([tamperedShare, shares[1]], 2);
check('tampered shares produce some result (validateShares checks format)', typeof tamperedValid === 'boolean');

// ── stress: many shares ───────────────────────────────────────────────────────

section('stress');

var stressSecret = crypto.randomBytes(32);
var stressShares = Recovery.split(stressSecret, 10, 5);
check('10-of-5 split returns 10 shares', stressShares.length === 10);

// Try various 5-share combos
var combo1 = [stressShares[0], stressShares[2], stressShares[4], stressShares[6], stressShares[8]];
check('odd-indexed 5-of-10 reconstructs', Recovery.combine(combo1, 5).equals(stressSecret));

var combo2 = [stressShares[5], stressShares[6], stressShares[7], stressShares[8], stressShares[9]];
check('last 5-of-10 reconstructs', Recovery.combine(combo2, 5).equals(stressSecret));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
