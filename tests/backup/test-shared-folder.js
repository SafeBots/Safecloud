'use strict';
/**
 * Tests for Safecloud/Backup/SharedFolder — HKDF delegation and encryption.
 */
const crypto = require('crypto');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log(`  ${cond ? '✓' : '✗ FAIL:'} ${name}${!cond && detail ? ' — ' + detail : ''}`);
}
function section(t) { console.log('\n── ' + t + ' ──'); }

const SharedFolder = require('../../classes/Safecloud/Backup/SharedFolder');

// ── Mock Q.Crypto for testing ────────────────────────────────────────────────

// Generate test keypairs (P-256 for asymmetric delegation)
var aliceKeys = crypto.generateKeyPairSync('ec', {
    namedCurve: 'P-256',
    publicKeyEncoding:  { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' }
});
var bobKeys = crypto.generateKeyPairSync('ec', {
    namedCurve: 'P-256',
    publicKeyEncoding:  { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' }
});

var syncRoot = crypto.randomBytes(32);

// ── Key derivation consistency ───────────────────────────────────────────────

section('Key derivation');

var sf = new SharedFolder({
    syncRoot: syncRoot,
    folderId: 'test-folder-1'
});

var key1 = sf.deriveKey('docs/report.pdf');
var key2 = sf.deriveKey('docs/report.pdf');
check('deriveKey: same path → same key', key1.equals(key2));

var key3 = sf.deriveKey('docs/notes.txt');
check('deriveKey: different path → different key', !key1.equals(key3));

check('deriveKey: returns 32-byte buffer', key1.length === 32);

// ── Chunk key derivation ─────────────────────────────────────────────────────

section('Chunk key derivation');

var ck0 = sf.deriveChunkKey(key1, 0);
var ck1 = sf.deriveChunkKey(key1, 1);

check('deriveChunkKey: returns object with key and iv',
    ck0 && Buffer.isBuffer(ck0.key) && Buffer.isBuffer(ck0.iv));
check('deriveChunkKey: key is 32 bytes', ck0.key.length === 32);
check('deriveChunkKey: iv is 12 bytes (GCM nonce)', ck0.iv.length === 12);
check('deriveChunkKey: different index → different key', !ck0.key.equals(ck1.key));
check('deriveChunkKey: different index → different iv', !ck0.iv.equals(ck1.iv));

// Same index → same result
var ck0b = sf.deriveChunkKey(key1, 0);
check('deriveChunkKey: same index → same key', ck0.key.equals(ck0b.key));

// ── Manifest key ─────────────────────────────────────────────────────────────

section('Manifest key');

var mk = sf.deriveManifestKey();
check('deriveManifestKey: returns object with key and iv',
    mk && Buffer.isBuffer(mk.key) && Buffer.isBuffer(mk.iv));
check('deriveManifestKey: key is 32 bytes', mk && mk.key.length === 32);
check('deriveManifestKey: different from file keys', mk && !mk.key.equals(key1));
check('deriveManifestKey: consistent', mk && mk.key.equals(sf.deriveManifestKey().key));

// ── Encrypt / Decrypt ────────────────────────────────────────────────────────

section('Encrypt / Decrypt');

var plaintext = Buffer.from('Hello, Safecloud 4.2! This is a test of AES-256-GCM encryption.');
var encKey = sf.deriveKey('test/encrypt.txt');

var ciphertext = sf.encrypt(plaintext, encKey);
check('encrypt: returns a buffer', Buffer.isBuffer(ciphertext));
check('encrypt: ciphertext differs from plaintext', !ciphertext.equals(plaintext));
check('encrypt: ciphertext is longer (IV + tag)', ciphertext.length > plaintext.length);

var decrypted = sf.decrypt(ciphertext, encKey);
check('decrypt: round-trip matches', decrypted.equals(plaintext));

// Wrong key fails
var wrongKey = crypto.randomBytes(32);
var decryptFailed = false;
try { sf.decrypt(ciphertext, wrongKey); } catch (e) { decryptFailed = true; }
check('decrypt: wrong key throws', decryptFailed);

// ── Privacy: different folderKeys → different ciphertext ─────────────────────

section('Cross-user privacy');

var sf2 = new SharedFolder({
    syncRoot: crypto.randomBytes(32), // different user
    folderId: 'test-folder-1'         // same folder ID
});

var key1_user2 = sf2.deriveKey('docs/report.pdf');
check('different syncRoot → different file key', !key1.equals(key1_user2));

var ct1 = sf.encrypt(plaintext, key1);
var ct2 = sf2.encrypt(plaintext, key1_user2);
check('same plaintext, different users → different ciphertext', !ct1.equals(ct2));

// ── Delegation ───────────────────────────────────────────────────────────────
//
// Q.Crypto.HKDF.delegate() does ECDH key agreement + AES-wrap of the folderKey.
// We mock it here to test the SharedFolder integration without requiring Q.Crypto.

section('Delegation (Q.Crypto.HKDF.delegate mock)');

// Build a mock Q.Crypto that uses ECDH to wrap/unwrap the folderKey
var mockCrypto = {
    HKDF: {
        delegate: function (folderKey, recipientPubKeyDer) {
            // ECDH: generate ephemeral keypair, derive shared secret, AES-wrap the folderKey
            var eph = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
            var pubObj = crypto.createPublicKey({ key: Buffer.from(recipientPubKeyDer), format: 'der', type: 'spki' });
            var shared = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: pubObj });
            var wrapKey = crypto.createHash('sha256').update(shared).digest();
            var iv = crypto.randomBytes(12);
            var cipher = crypto.createCipheriv('aes-256-gcm', wrapKey, iv);
            var enc = Buffer.concat([cipher.update(folderKey), cipher.final()]);
            var tag = cipher.getAuthTag();
            var ephPub = eph.publicKey.export({ type: 'spki', format: 'der' });
            // Payload: [ephPubLen(2)] [ephPub] [iv(12)] [tag(16)] [enc]
            var lenBuf = Buffer.alloc(2);
            lenBuf.writeUInt16BE(ephPub.length);
            return Promise.resolve(Buffer.concat([lenBuf, ephPub, iv, tag, enc]));
        },
        accept: function (payload, recipientPrivKeyDer) {
            var ephPubLen = payload.readUInt16BE(0);
            var ephPubDer = payload.slice(2, 2 + ephPubLen);
            var iv  = payload.slice(2 + ephPubLen, 2 + ephPubLen + 12);
            var tag = payload.slice(2 + ephPubLen + 12, 2 + ephPubLen + 28);
            var enc = payload.slice(2 + ephPubLen + 28);
            var ephPub = crypto.createPublicKey({ key: ephPubDer, format: 'der', type: 'spki' });
            var privObj = crypto.createPrivateKey({ key: Buffer.from(recipientPrivKeyDer), format: 'der', type: 'pkcs8' });
            var shared = crypto.diffieHellman({ privateKey: privObj, publicKey: ephPub });
            var wrapKey = crypto.createHash('sha256').update(shared).digest();
            var decipher = crypto.createDecipheriv('aes-256-gcm', wrapKey, iv);
            decipher.setAuthTag(tag);
            var dec = Buffer.concat([decipher.update(enc), decipher.final()]);
            return Promise.resolve(dec);
        }
    }
};

// Create a SharedFolder with mock crypto
var sfDel = new SharedFolder({
    syncRoot: syncRoot,
    folderId: 'test-folder-1',
    crypto: mockCrypto,
    participants: [{ userId: 'bob', publicKey: bobKeys.publicKey }]
});
// Copy folderKey from the non-crypto instance for consistency
sfDel.folderKey = sf.folderKey;

(async function () {
    var payload = await sfDel.delegate(bobKeys.publicKey);
    check('delegate: returns a buffer payload', Buffer.isBuffer(payload));
    check('delegate: payload is non-empty', payload.length > 0);

    var received = await sfDel.acceptDelegation(payload, bobKeys.privateKey);
    check('acceptDelegation: recovers folderKey',
        received && received.equals(sf.folderKey));

    // Wrong private key fails
    var carolKeys = crypto.generateKeyPairSync('ec', {
        namedCurve: 'P-256',
        publicKeyEncoding: { type: 'spki', format: 'der' },
        privateKeyEncoding: { type: 'pkcs8', format: 'der' }
    });
    var delegateFailed = false;
    try { await sfDel.acceptDelegation(payload, carolKeys.privateKey); } catch (e) { delegateFailed = true; }
    check('acceptDelegation: wrong private key fails', delegateFailed);

    // ── Rekey ────────────────────────────────────────────────────────────────

    section('Rekey');

    var oldFolderKey = Buffer.from(sfDel.folderKey);
    var rekeyResult = await sfDel.rekey();

    check('rekey: folderKey changed', !sfDel.folderKey.equals(oldFolderKey));
    check('rekey: returns delegation array', Array.isArray(rekeyResult.delegations));
    check('rekey: one delegation per participant', rekeyResult.delegations.length === 1);

    // Bob can unwrap the new delegation
    var newKey = await sfDel.acceptDelegation(rekeyResult.delegations[0].payload, bobKeys.privateKey);
    check('rekey: Bob receives new folderKey', newKey.equals(sfDel.folderKey));

    // Old file keys are now different
    var newFileKey = sfDel.deriveKey('docs/report.pdf');
    check('rekey: file keys changed', !newFileKey.equals(key1));

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})();
