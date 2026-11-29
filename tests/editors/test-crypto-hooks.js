'use strict';
/**
 * Tests for Editors × Safecloud Task 2: SafecloudCrypto hooks.
 *
 * Covers:
 *   - encryptUpdate / decryptUpdate round-trip
 *   - Counter monotonicity and lastCounter exposure
 *   - resetCounter / getCounter
 *   - decryptUpdate requires yjsCounter in instructions
 *   - createAwarenessHooks encrypt/decrypt round-trip
 */

let pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log(`  ${cond ? '✓' : '✗ FAIL:'} ${name}${!cond && detail ? ' — ' + detail : ''}`);
}
function section(t) { console.log('\n── ' + t + ' ──'); }

const SafecloudCrypto = require('../../classes/Safecloud/Editors/SafecloudCrypto');
const crypto = require('crypto');

// ── Mock SharedFolder with real AES-256-GCM ─────────────────────────────────

function realSharedFolder() {
    var folderKey = crypto.randomBytes(32);
    return {
        deriveKey: function (path) {
            return crypto.createHmac('sha256', folderKey).update('file/' + path).digest();
        },
        deriveChunkKey: function (fileKey, index) {
            var material = crypto.createHmac('sha256', fileKey).update('chunk/' + index).digest();
            return { key: material, iv: material.slice(0, 12) };
        },
        encrypt: function (buf, key, iv) {
            var cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
            var enc = Buffer.concat([cipher.update(buf), cipher.final()]);
            var tag = cipher.getAuthTag();
            return Buffer.concat([enc, tag]);
        },
        decrypt: function (buf, key, iv) {
            var decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
            var ciphertext = buf.slice(0, buf.length - 16);
            var tag = buf.slice(buf.length - 16);
            decipher.setAuthTag(tag);
            return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        }
    };
}

// ── Mock Jets (in-memory CID store) ─────────────────────────────────────────

function mockJets() {
    var stored = {};
    var counter = 0;
    return {
        put: function (data) {
            var cid = 'bafy-' + (++counter);
            stored[cid] = data;
            return Promise.resolve(cid);
        },
        get: function (cid) {
            return Promise.resolve(stored[cid] || null);
        },
        stored: stored
    };
}

// ── Tests ───────────────────────────────────────────────────────────────────

(async function () {

    section('createHooks — basic round-trip');

    var sf = realSharedFolder();
    var jets = mockJets();
    var hooks = SafecloudCrypto.createHooks(sf, jets, 'docs/test.md');

    var original = Buffer.from('Hello, Yjs update!');
    var cid = await hooks.encryptUpdate(original);

    check('encryptUpdate returns a CID string', typeof cid === 'string' && cid.startsWith('bafy-'));
    check('lastCounter is 0 after first encrypt', hooks.lastCounter === 0);

    var decrypted = await hooks.decryptUpdate(cid, { yjsCounter: 0 });
    check('decryptUpdate returns Uint8Array', decrypted instanceof Uint8Array);
    check('round-trip matches original', Buffer.from(decrypted).equals(original));

    // ── Counter monotonicity ────────────────────────────────────────────

    section('createHooks — counter monotonicity');

    var cid2 = await hooks.encryptUpdate(Buffer.from('Second update'));
    check('lastCounter is 1 after second encrypt', hooks.lastCounter === 1);

    var cid3 = await hooks.encryptUpdate(Buffer.from('Third update'));
    check('lastCounter is 2 after third encrypt', hooks.lastCounter === 2);
    check('getCounter returns 3 (next value)', hooks.getCounter() === 3);

    // Decrypt second update
    var dec2 = await hooks.decryptUpdate(cid2, { yjsCounter: 1 });
    check('second update decrypts correctly', Buffer.from(dec2).toString() === 'Second update');

    // Decrypt third update
    var dec3 = await hooks.decryptUpdate(cid3, { yjsCounter: 2 });
    check('third update decrypts correctly', Buffer.from(dec3).toString() === 'Third update');

    // ── Wrong counter fails ─────────────────────────────────────────────

    section('createHooks — wrong counter fails decryption');

    try {
        await hooks.decryptUpdate(cid, { yjsCounter: 999 });
        check('wrong counter should throw', false, 'no error thrown');
    } catch (e) {
        check('wrong counter throws crypto error', true);
    }

    // ── Missing yjsCounter ──────────────────────────────────────────────

    section('createHooks — missing yjsCounter');

    try {
        await hooks.decryptUpdate(cid, {});
        check('missing yjsCounter should throw', false, 'no error thrown');
    } catch (e) {
        check('missing yjsCounter throws', e.message.indexOf('yjsCounter') !== -1);
    }

    try {
        await hooks.decryptUpdate(cid);
        check('undefined instructions should throw', false, 'no error thrown');
    } catch (e) {
        check('undefined instructions throws', e.message.indexOf('yjsCounter') !== -1);
    }

    // ── Missing CID ─────────────────────────────────────────────────────

    section('createHooks — missing CID');

    try {
        await hooks.decryptUpdate('nonexistent-cid', { yjsCounter: 0 });
        check('nonexistent CID should throw', false, 'no error thrown');
    } catch (e) {
        check('nonexistent CID throws', e.message.indexOf('chunk not found') !== -1);
    }

    // ── resetCounter ────────────────────────────────────────────────────

    section('createHooks — resetCounter');

    hooks.resetCounter(100);
    check('getCounter returns 100 after reset', hooks.getCounter() === 100);

    var cidAfterReset = await hooks.encryptUpdate(Buffer.from('Post-reset'));
    check('lastCounter is 100 after first post-reset encrypt', hooks.lastCounter === 100);
    check('getCounter is 101 after encrypt', hooks.getCounter() === 101);

    var decAfterReset = await hooks.decryptUpdate(cidAfterReset, { yjsCounter: 100 });
    check('post-reset round-trip works', Buffer.from(decAfterReset).toString() === 'Post-reset');

    hooks.resetCounter();
    check('resetCounter() without arg sets to 0', hooks.getCounter() === 0);

    // ── Different files get different keys ───────────────────────────────

    section('createHooks — key isolation between files');

    var hooksA = SafecloudCrypto.createHooks(sf, jets, 'file-a.md');
    var hooksB = SafecloudCrypto.createHooks(sf, jets, 'file-b.md');

    var data = Buffer.from('Same data, different files');
    var cidA = await hooksA.encryptUpdate(data);
    var cidB = await hooksB.encryptUpdate(data);

    // The CIDs should be different because the encryption keys differ
    var encA = jets.stored[cidA];
    var encB = jets.stored[cidB];
    check('different files produce different ciphertext', !encA.equals(encB));

    // Cross-decrypt should fail
    try {
        await hooksA.decryptUpdate(cidB, { yjsCounter: 0 });
        check('cross-file decrypt should fail', false, 'no error thrown');
    } catch (e) {
        check('cross-file decrypt fails (key isolation)', true);
    }

    // ── Binary data ─────────────────────────────────────────────────────

    section('createHooks — binary data');

    var binaryData = crypto.randomBytes(1024);
    var binaryHooks = SafecloudCrypto.createHooks(sf, jets, 'binary-file');
    var binaryCid = await binaryHooks.encryptUpdate(binaryData);
    var binaryDec = await binaryHooks.decryptUpdate(binaryCid, { yjsCounter: 0 });
    check('binary data round-trip (1024 random bytes)', Buffer.from(binaryDec).equals(binaryData));

    // ── Uint8Array input ────────────────────────────────────────────────

    section('createHooks — Uint8Array input');

    var u8 = new Uint8Array([1, 2, 3, 4, 5]);
    var u8Hooks = SafecloudCrypto.createHooks(sf, jets, 'u8-test');
    var u8Cid = await u8Hooks.encryptUpdate(u8);
    var u8Dec = await u8Hooks.decryptUpdate(u8Cid, { yjsCounter: 0 });
    check('Uint8Array input round-trip', u8Dec.length === 5 && u8Dec[0] === 1 && u8Dec[4] === 5);

    // ── createAwarenessHooks ────────────────────────────────────────────

    section('createAwarenessHooks — round-trip');

    var awarenessHooks = SafecloudCrypto.createAwarenessHooks(sf);
    var awarenessData = { cursor: { index: 42, length: 0 }, user: 'alice', typing: true };

    var encAwareness = awarenessHooks.encrypt(awarenessData);
    check('encrypt returns a Buffer', Buffer.isBuffer(encAwareness));
    check('encrypted is longer than 12 (IV prepended)', encAwareness.length > 12);

    var decAwareness = awarenessHooks.decrypt(encAwareness);
    check('decrypt returns object', typeof decAwareness === 'object');
    check('round-trip cursor matches', decAwareness.cursor.index === 42);
    check('round-trip user matches', decAwareness.user === 'alice');
    check('round-trip typing matches', decAwareness.typing === true);

    // ── Awareness: each message has fresh IV ────────────────────────────

    section('createAwarenessHooks — unique IVs');

    var enc1 = awarenessHooks.encrypt(awarenessData);
    var enc2 = awarenessHooks.encrypt(awarenessData);
    var iv1  = enc1.slice(0, 12);
    var iv2  = enc2.slice(0, 12);
    check('two encryptions produce different IVs', !iv1.equals(iv2));

    // Both should still decrypt correctly
    var d1 = awarenessHooks.decrypt(enc1);
    var d2 = awarenessHooks.decrypt(enc2);
    check('both decrypt to same data', d1.cursor.index === d2.cursor.index);

    // ── Awareness: string input (JSON string) ──────────────────────────

    section('createAwarenessHooks — JSON string input');

    var encStr = awarenessHooks.encrypt('"hello awareness"');
    var decStr = awarenessHooks.decrypt(encStr);
    check('JSON string input round-trip', decStr === 'hello awareness');

    // ── Summary ─────────────────────────────────────────────────────────

    console.log(`\n${'═'.repeat(50)}`);
    console.log(`Crypto hooks: ${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);

})().catch(function (err) {
    console.error('Test error:', err);
    process.exit(1);
});
