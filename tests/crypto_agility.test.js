'use strict';
/**
 * Tests for CryptoAgility — scheme dispatch, hybrid mode, key URIs.
 */

var CryptoAgility = require('../classes/Safecloud/CryptoAgility');

var pass = 0;
var fail = 0;

function check(name, cond) {
    if (cond) {
        pass++;
        console.log('  ✓ ' + name);
    } else {
        fail++;
        console.log('  ✗ ' + name);
    }
}

function section(name) {
    console.log('\n── ' + name + ' ──');
}

// ─── Ed25519 (always available) ─────────────────────────────────────────────

section('Ed25519 — generateKeyPair');

var ed1 = CryptoAgility.generateKeyPair('ed25519');
check('returns publicKey buffer', Buffer.isBuffer(ed1.publicKey));
check('publicKey is 32 bytes', ed1.publicKey.length === 32);
check('returns privateKey buffer', Buffer.isBuffer(ed1.privateKey));
check('privateKey is 32 bytes', ed1.privateKey.length === 32);
check('scheme is ed25519', ed1.scheme === 'ed25519');

section('Ed25519 — sign');

var testData = Buffer.from('Hello, Safecloud!');
var sig1 = CryptoAgility.sign(testData, ed1.privateKey, 'ed25519');
check('sign returns signature buffer', Buffer.isBuffer(sig1.signature));
check('signature is 64 bytes', sig1.signature.length === 64);
check('scheme is ed25519', sig1.scheme === 'ed25519');

section('Ed25519 — verify');

check('verify accepts valid signature', CryptoAgility.verify(testData, sig1.signature, ed1.publicKey, 'ed25519'));

var tampered = Buffer.from('Hello, Tampered!');
check('verify rejects tampered data', !CryptoAgility.verify(tampered, sig1.signature, ed1.publicKey, 'ed25519'));

var ed2 = CryptoAgility.generateKeyPair('ed25519');
check('verify rejects wrong key', !CryptoAgility.verify(testData, sig1.signature, ed2.publicKey, 'ed25519'));

// Sign with string input
var sigStr = CryptoAgility.sign('string input', ed1.privateKey, 'ed25519');
check('sign accepts string input', Buffer.isBuffer(sigStr.signature));
check('verify string input', CryptoAgility.verify('string input', sigStr.signature, ed1.publicKey, 'ed25519'));

// ─── ECDH P-256 (always available) ─────────────────────────────────────────

section('ECDH P-256 — generateKeyPair');

var ecdh1 = CryptoAgility.generateKeyPair('ecdh-p256');
check('returns publicKey buffer', Buffer.isBuffer(ecdh1.publicKey));
check('publicKey is 65 bytes (uncompressed)', ecdh1.publicKey.length === 65);
check('returns privateKey buffer', Buffer.isBuffer(ecdh1.privateKey));
check('scheme is ecdh-p256', ecdh1.scheme === 'ecdh-p256');

section('ECDH P-256 — encapsulate/decapsulate');

var enc1 = CryptoAgility.encapsulate(ecdh1.publicKey, 'ecdh-p256');
check('encapsulate returns sharedSecret', Buffer.isBuffer(enc1.sharedSecret));
check('sharedSecret is 32 bytes', enc1.sharedSecret.length === 32);
check('encapsulate returns ciphertext', Buffer.isBuffer(enc1.ciphertext));
check('ciphertext is 65 bytes (ephemeral pubkey)', enc1.ciphertext.length === 65);
check('scheme is ecdh-p256', enc1.scheme === 'ecdh-p256');

var dec1 = CryptoAgility.decapsulate(enc1.ciphertext, ecdh1.privateKey, 'ecdh-p256');
check('decapsulate returns sharedSecret', Buffer.isBuffer(dec1));
check('decapsulated matches encapsulated', dec1.equals(enc1.sharedSecret));

// Different recipients get different ciphertexts
var ecdh2 = CryptoAgility.generateKeyPair('ecdh-p256');
var enc2 = CryptoAgility.encapsulate(ecdh2.publicKey, 'ecdh-p256');
check('different recipients get different ciphertexts', !enc1.ciphertext.equals(enc2.ciphertext));
check('different recipients get different sharedSecrets', !enc1.sharedSecret.equals(enc2.sharedSecret));

// Wrong key fails
var ecdh3 = CryptoAgility.generateKeyPair('ecdh-p256');
var wrongDec = null;
try {
    wrongDec = CryptoAgility.decapsulate(enc1.ciphertext, ecdh3.privateKey, 'ecdh-p256');
} catch (e) {
    wrongDec = null;
}
check('decapsulate with wrong key produces different secret', wrongDec === null || !wrongDec.equals(enc1.sharedSecret));

// ─── Hybrid sign ────────────────────────────────────────────────────────────

section('Hybrid sign');

var hybridData = Buffer.from('hybrid test data');

// Single scheme
var hs1 = CryptoAgility.hybridSign(hybridData, [{ privateKey: ed1.privateKey, scheme: 'ed25519' }]);
check('hybridSign with one key produces one signature', hs1.signatures.length === 1);
check('signature has correct scheme', hs1.signatures[0].scheme === 'ed25519');

// Two schemes (both ed25519 with different keys for testing)
var hs2 = CryptoAgility.hybridSign(hybridData, [
    { privateKey: ed1.privateKey, scheme: 'ed25519' },
    { privateKey: ed2.privateKey, scheme: 'ed25519' }
]);
check('hybridSign with two keys produces two signatures', hs2.signatures.length === 2);
check('signatures are different', !hs2.signatures[0].sig.equals(hs2.signatures[1].sig));

section('Hybrid verify');

// First sig valid
var hv1 = CryptoAgility.hybridVerify(hybridData, hs1.signatures, [
    { publicKey: ed1.publicKey, scheme: 'ed25519' }
]);
check('hybridVerify returns true if first sig valid', hv1);

// Two sigs, verify with keys that match second
var hv2 = CryptoAgility.hybridVerify(hybridData, hs2.signatures, [
    { publicKey: ed2.publicKey, scheme: 'ed25519' }
]);
check('hybridVerify returns true if second sig valid', hv2);

// All invalid
var ed3 = CryptoAgility.generateKeyPair('ed25519');
var hv3 = CryptoAgility.hybridVerify(hybridData, hs1.signatures, [
    { publicKey: ed3.publicKey, scheme: 'ed25519' }
]);
check('hybridVerify returns false if all invalid', !hv3);

// Empty signatures
check('hybridVerify returns false for empty sigs', !CryptoAgility.hybridVerify(hybridData, [], [{ publicKey: ed1.publicKey, scheme: 'ed25519' }]));

// Empty keys
check('hybridVerify returns false for empty keys', !CryptoAgility.hybridVerify(hybridData, hs1.signatures, []));

section('Hybrid encapsulate/decapsulate');

var he1 = CryptoAgility.hybridEncapsulate([{ publicKey: ecdh1.publicKey, scheme: 'ecdh-p256' }]);
check('hybridEncapsulate with one key produces one encapsulation', he1.encapsulations.length === 1);
check('encapsulation has scheme', he1.encapsulations[0].scheme === 'ecdh-p256');
check('encapsulation has ciphertext', Buffer.isBuffer(he1.encapsulations[0].ct));
check('encapsulation has sharedSecret', Buffer.isBuffer(he1.encapsulations[0].sharedSecret));

var hd1 = CryptoAgility.hybridDecapsulate(
    [{ ct: he1.encapsulations[0].ct, scheme: 'ecdh-p256' }],
    [{ privateKey: ecdh1.privateKey, scheme: 'ecdh-p256' }]
);
check('hybridDecapsulate returns sharedSecret', Buffer.isBuffer(hd1));
check('hybridDecapsulate matches encapsulated', hd1.equals(he1.encapsulations[0].sharedSecret));

// Two encapsulations, first fails, second succeeds
var he2 = CryptoAgility.hybridEncapsulate([
    { publicKey: ecdh1.publicKey, scheme: 'ecdh-p256' },
    { publicKey: ecdh2.publicKey, scheme: 'ecdh-p256' }
]);
check('two encapsulations produced', he2.encapsulations.length === 2);
// Decapsulate with second key only
var hd2 = CryptoAgility.hybridDecapsulate(
    [
        { ct: he2.encapsulations[0].ct, scheme: 'ecdh-p256' },
        { ct: he2.encapsulations[1].ct, scheme: 'ecdh-p256' }
    ],
    [{ privateKey: ecdh2.privateKey, scheme: 'ecdh-p256' }]
);
check('hybridDecapsulate picks successful decapsulation', Buffer.isBuffer(hd2));

// ─── Key URI ────────────────────────────────────────────────────────────────

section('Key URI — parse');

var edUri = 'data:key/ed25519;hex,' + ed1.publicKey.toString('hex');
var parsed1 = CryptoAgility.parseKeyURI(edUri);
check('parseKeyURI ed25519 scheme', parsed1.scheme === 'ed25519');
check('parseKeyURI ed25519 keyBytes match', parsed1.keyBytes.equals(ed1.publicKey));

// Base64 format for PQ
var fakeMLKey = Buffer.alloc(1952, 0xAB);
var mlUri = 'data:key/ml-dsa-65;base64,' + fakeMLKey.toString('base64');
var parsed2 = CryptoAgility.parseKeyURI(mlUri);
check('parseKeyURI ml-dsa-65 scheme', parsed2.scheme === 'ml-dsa-65');
check('parseKeyURI ml-dsa-65 keyBytes match', parsed2.keyBytes.equals(fakeMLKey));

// Unknown scheme
var unknownThrew = false;
try {
    CryptoAgility.parseKeyURI('data:key/unknown-scheme;hex,aabb');
} catch (e) {
    unknownThrew = e.message.indexOf('unknown scheme') !== -1;
}
check('parseKeyURI rejects unknown scheme', unknownThrew);

// Invalid format
var invalidThrew = false;
try {
    CryptoAgility.parseKeyURI('not-a-uri');
} catch (e) {
    invalidThrew = true;
}
check('parseKeyURI rejects invalid format', invalidThrew);

section('Key URI — format');

var formatted1 = CryptoAgility.formatKeyURI('ed25519', ed1.publicKey);
check('formatKeyURI ed25519 starts with data:key/ed25519;hex,', formatted1.indexOf('data:key/ed25519;hex,') === 0);

// Round-trip
var rt = CryptoAgility.parseKeyURI(formatted1);
check('formatKeyURI → parseKeyURI round-trip scheme', rt.scheme === 'ed25519');
check('formatKeyURI → parseKeyURI round-trip bytes', rt.keyBytes.equals(ed1.publicKey));

// PQ key uses base64
var formatted2 = CryptoAgility.formatKeyURI('ml-dsa-65', fakeMLKey);
check('formatKeyURI ml-dsa-65 uses base64', formatted2.indexOf(';base64,') !== -1);

// ─── Scheme info ────────────────────────────────────────────────────────────

section('Scheme info');

var edInfo = CryptoAgility.getSchemeInfo('ed25519');
check('ed25519 type is sign', edInfo.type === 'sign');
check('ed25519 family is ec', edInfo.family === 'ec');
check('ed25519 not pqSafe', edInfo.pqSafe === false);
check('ed25519 pubKeySize is 32', edInfo.pubKeySize === 32);
check('ed25519 sigSize is 64', edInfo.sigSize === 64);

var ecdhInfo = CryptoAgility.getSchemeInfo('ecdh-p256');
check('ecdh-p256 type is kem', ecdhInfo.type === 'kem');
check('ecdh-p256 family is ec', ecdhInfo.family === 'ec');

var mlInfo = CryptoAgility.getSchemeInfo('ml-dsa-65');
check('ml-dsa-65 type is sign', mlInfo.type === 'sign');
check('ml-dsa-65 family is lattice', mlInfo.family === 'lattice');
check('ml-dsa-65 is pqSafe', mlInfo.pqSafe === true);

section('listSchemes');

var signSchemes = CryptoAgility.listSchemes('sign');
check('listSchemes(sign) includes ed25519', signSchemes.indexOf('ed25519') !== -1);
check('listSchemes(sign) includes ml-dsa-65', signSchemes.indexOf('ml-dsa-65') !== -1);
check('listSchemes(sign) includes sphincs', signSchemes.indexOf('sphincs-sha2-256f') !== -1);
check('listSchemes(sign) does not include ecdh-p256', signSchemes.indexOf('ecdh-p256') === -1);

var kemSchemes = CryptoAgility.listSchemes('kem');
check('listSchemes(kem) includes ecdh-p256', kemSchemes.indexOf('ecdh-p256') !== -1);
check('listSchemes(kem) includes ml-kem-768', kemSchemes.indexOf('ml-kem-768') !== -1);
check('listSchemes(kem) does not include ed25519', kemSchemes.indexOf('ed25519') === -1);

var allSchemes = CryptoAgility.listSchemes();
check('listSchemes() returns all 5', allSchemes.length === 5);

section('isPQSafe');

check('ed25519 is not PQ safe', CryptoAgility.isPQSafe('ed25519') === false);
check('ecdh-p256 is not PQ safe', CryptoAgility.isPQSafe('ecdh-p256') === false);
check('ml-dsa-65 is PQ safe', CryptoAgility.isPQSafe('ml-dsa-65') === true);
check('ml-kem-768 is PQ safe', CryptoAgility.isPQSafe('ml-kem-768') === true);
check('sphincs-sha2-256f is PQ safe', CryptoAgility.isPQSafe('sphincs-sha2-256f') === true);

// ─── Error handling ─────────────────────────────────────────────────────────

section('Error handling');

var unknownScheme = false;
try { CryptoAgility.generateKeyPair('rsa-2048'); } catch (e) { unknownScheme = true; }
check('generateKeyPair rejects unknown scheme', unknownScheme);

var wrongType1 = false;
try { CryptoAgility.sign(testData, ed1.privateKey, 'ecdh-p256'); } catch (e) { wrongType1 = true; }
check('sign rejects KEM scheme', wrongType1);

var wrongType2 = false;
try { CryptoAgility.encapsulate(ecdh1.publicKey, 'ed25519'); } catch (e) { wrongType2 = true; }
check('encapsulate rejects sign scheme', wrongType2);

var emptyHybrid = false;
try { CryptoAgility.hybridSign(testData, []); } catch (e) { emptyHybrid = true; }
check('hybridSign rejects empty keys', emptyHybrid);

var emptyDecap = false;
try { CryptoAgility.hybridDecapsulate([], []); } catch (e) { emptyDecap = true; }
check('hybridDecapsulate rejects empty encapsulations', emptyDecap);

// The PQ dependency is locked in this repository. A missing export or a
// failed operation must fail this suite, including the hybrid test.
var mlDsa65 = require('@noble/post-quantum/ml-dsa.js').ml_dsa65;
var mlKem768 = require('@noble/post-quantum/ml-kem.js').ml_kem768;
var slhDsa = require('@noble/post-quantum/slh-dsa.js').slh_dsa_sha2_256f;

// ML-DSA-65
section('ML-DSA-65 sign/verify');
var mlKp = CryptoAgility.generateKeyPair('ml-dsa-65');
check('ml-dsa-65 publicKey size', mlKp.publicKey.length === 1952);
check('ml-dsa-65 privateKey size', mlKp.privateKey.length === 4032);

var mlSig = CryptoAgility.sign(testData, mlKp.privateKey, 'ml-dsa-65');
check('ml-dsa-65 signature produced', Buffer.isBuffer(mlSig.signature));
check('ml-dsa-65 verify valid', CryptoAgility.verify(testData, mlSig.signature, mlKp.publicKey, 'ml-dsa-65'));
check('ml-dsa-65 verify rejects tampered', !CryptoAgility.verify(tampered, mlSig.signature, mlKp.publicKey, 'ml-dsa-65'));

// Hybrid with Ed25519 + ML-DSA-65
section('Hybrid Ed25519 + ML-DSA-65');
var hybridSigs = CryptoAgility.hybridSign(testData, [
    { privateKey: ed1.privateKey, scheme: 'ed25519' },
    { privateKey: mlKp.privateKey, scheme: 'ml-dsa-65' }
]);
check('hybrid produces two signatures', hybridSigs.signatures.length === 2);

// Verify with only ML-DSA key (ed25519 key doesn't match)
var mlOnly = CryptoAgility.hybridVerify(testData, hybridSigs.signatures, [
    { publicKey: ed3.publicKey, scheme: 'ed25519' },   // wrong ed25519 key
    { publicKey: mlKp.publicKey, scheme: 'ml-dsa-65' } // correct ml-dsa key
]);
check('hybridVerify accepts if only ml-dsa-65 valid', mlOnly);

section('ML-KEM-768 encapsulate/decapsulate');
var kemKp = CryptoAgility.generateKeyPair('ml-kem-768');
check('ml-kem-768 publicKey size', kemKp.publicKey.length === 1184);

var kemEnc = CryptoAgility.encapsulate(kemKp.publicKey, 'ml-kem-768');
check('ml-kem-768 encapsulate returns sharedSecret', Buffer.isBuffer(kemEnc.sharedSecret));
check('ml-kem-768 encapsulate returns ciphertext', Buffer.isBuffer(kemEnc.ciphertext));

var kemDec = CryptoAgility.decapsulate(kemEnc.ciphertext, kemKp.privateKey, 'ml-kem-768');
check('ml-kem-768 decapsulate matches', kemDec.equals(kemEnc.sharedSecret));

check('ML-KEM-768 SDK decapsulates Safecloud ciphertext',
    kemEnc.sharedSecret.equals(mlKem768.decapsulate(kemEnc.ciphertext, kemKp.privateKey)));
var external = mlKem768.encapsulate(kemKp.publicKey);
check('Safecloud decapsulates ML-KEM-768 SDK ciphertext',
    CryptoAgility.decapsulate(external.cipherText, kemKp.privateKey, 'ml-kem-768').equals(external.sharedSecret));
check('ML-KEM-768 sizes match registry',
    kemKp.privateKey.length === CryptoAgility.SCHEMES['ml-kem-768'].privKeySize &&
    kemEnc.ciphertext.length === CryptoAgility.SCHEMES['ml-kem-768'].ctSize);

section('Signature interoperability with the pinned FIPS 204 and 205 interfaces');
function testSignature(scheme, implementation, keys, result) {
    var info = CryptoAgility.getSchemeInfo(scheme);
    check(scheme + ' keys match registry',
        keys.publicKey.length === info.pubKeySize && keys.privateKey.length === info.privKeySize);
    check(scheme + ' signature matches registry', result.signature.length === info.sigSize);
    check(scheme + ' pinned implementation verifies Safecloud signature',
        implementation.verify(result.signature, testData, keys.publicKey));
    var sig = implementation.sign(testData, keys.privateKey);
    check(scheme + ' Safecloud verifies standard signature',
        CryptoAgility.verify(testData, sig, keys.publicKey, scheme));
    check(scheme + ' rejects changed message',
        !CryptoAgility.verify(tampered, sig, keys.publicKey, scheme));
    check(scheme + ' rejects truncated signature',
        !CryptoAgility.verify(testData, sig.subarray(1), keys.publicKey, scheme));
}
testSignature('ml-dsa-65', mlDsa65, mlKp, mlSig);
var hashScheme = 'sphincs-sha2-256f';
var hashKp = CryptoAgility.generateKeyPair(hashScheme);
testSignature(hashScheme, slhDsa, hashKp, CryptoAgility.sign(testData, hashKp.privateKey, hashScheme));

// ─── Summary ────────────────────────────────────────────────────────────────

console.log('\n══════════════════════════════════════════════════');
console.log('CryptoAgility: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
