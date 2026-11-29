'use strict';
/**
 * Safecloud/Keys/MasterChunk — Layer 2 authorization.
 *
 * Combines the identity root key with a password via HKDF to derive
 * a master chunk key. That key encrypts a sensitive master chunk on
 * the Drops containing the sensitive manifest CID and metadata.
 *
 * N passwords → N master chunk keys → N CIDs → N datasets.
 * The adversary can't enumerate CIDs to discover how many passwords exist.
 *
 * @module Safecloud/Keys/MasterChunk
 */

var crypto = require('crypto');

/**
 * HKDF-SHA256 expand (RFC 5869).
 * @param {Buffer} ikm Input keying material
 * @param {Buffer|string} info Context/application-specific info
 * @param {number} length Output length in bytes
 * @param {Buffer} [salt] Optional salt
 * @returns {Buffer}
 */
function hkdf(ikm, info, length, salt) {
    // Extract
    if (!salt || salt.length === 0) {
        salt = Buffer.alloc(32, 0); // zero-filled salt
    }
    var prk = crypto.createHmac('sha256', salt).update(ikm).digest();

    // Expand
    var infoBuffer = Buffer.isBuffer(info) ? info : Buffer.from(info, 'utf8');
    var n = Math.ceil(length / 32);
    var okm = Buffer.alloc(0);
    var prev = Buffer.alloc(0);

    for (var i = 1; i <= n; i++) {
        var hmac = crypto.createHmac('sha256', prk);
        hmac.update(prev);
        hmac.update(infoBuffer);
        hmac.update(Buffer.from([i]));
        prev = hmac.digest();
        okm = Buffer.concat([okm, prev]);
    }

    return okm.slice(0, length);
}

var MasterChunk = {

    /**
     * Derive a master chunk key from identity root key + password.
     * Uses HKDF-SHA256 with the password as info.
     * @param {Buffer} identityRootKey 32-byte identity root key
     * @param {string} password User password
     * @returns {Buffer} 32-byte master chunk key
     */
    derive: function derive(identityRootKey, password) {
        if (!Buffer.isBuffer(identityRootKey) || identityRootKey.length !== 32) {
            throw new Error('Identity root key must be a 32-byte Buffer');
        }
        if (!password || typeof password !== 'string') {
            throw new Error('Password is required');
        }
        return hkdf(identityRootKey, 'Safecloud/sensitive/' + password, 32);
    },

    /**
     * Compute the CID where this master chunk is stored on the Drops.
     * CID = SHA-256(userId + masterChunkKey). The CID is deterministic
     * so the client can fetch it without storing the mapping.
     * @param {string} userId
     * @param {Buffer} masterChunkKey 32-byte key
     * @returns {string} Hex-encoded CID
     */
    computeCid: function computeCid(userId, masterChunkKey) {
        return crypto.createHash('sha256')
            .update(userId)
            .update(masterChunkKey)
            .digest('hex');
    },

    /**
     * Encrypt a master chunk payload with AES-256-GCM.
     * @param {object} data Payload: { sensitiveManifestCid, metadata, ... }
     * @param {Buffer} masterChunkKey 32-byte key
     * @returns {Buffer} Encrypted data (iv + tag + ciphertext)
     */
    encrypt: function encrypt(data, masterChunkKey) {
        var plaintext = Buffer.from(JSON.stringify(data), 'utf8');
        var iv = crypto.randomBytes(12);
        var cipher = crypto.createCipheriv('aes-256-gcm', masterChunkKey, iv);
        var encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
        var tag = cipher.getAuthTag();
        // Format: [12 bytes iv][16 bytes tag][N bytes ciphertext]
        return Buffer.concat([iv, tag, encrypted]);
    },

    /**
     * Decrypt a master chunk payload.
     * @param {Buffer} encryptedData As returned by encrypt()
     * @param {Buffer} masterChunkKey 32-byte key
     * @returns {object} Decrypted payload
     */
    decrypt: function decrypt(encryptedData, masterChunkKey) {
        if (encryptedData.length < 28) {
            throw new Error('Encrypted data too short');
        }
        var iv = encryptedData.slice(0, 12);
        var tag = encryptedData.slice(12, 28);
        var ciphertext = encryptedData.slice(28);

        var decipher = crypto.createDecipheriv('aes-256-gcm', masterChunkKey, iv);
        decipher.setAuthTag(tag);

        var decrypted;
        try {
            decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        } catch (err) {
            throw new Error('Decryption failed — wrong password or corrupted data');
        }

        return JSON.parse(decrypted.toString('utf8'));
    },

    /**
     * Change the password on a sensitive master chunk.
     * Decrypts with old password, re-encrypts with new password.
     * The underlying data doesn't change — only the envelope.
     * @param {Buffer} identityRootKey
     * @param {string} oldPassword
     * @param {string} newPassword
     * @param {Buffer} encryptedData Current encrypted master chunk
     * @param {string} userId For CID computation
     * @returns {{ newKey: Buffer, newCid: string, newEncrypted: Buffer }}
     */
    changePassword: function changePassword(identityRootKey, oldPassword, newPassword, encryptedData, userId) {
        var oldKey = MasterChunk.derive(identityRootKey, oldPassword);
        var payload = MasterChunk.decrypt(encryptedData, oldKey);

        var newKey = MasterChunk.derive(identityRootKey, newPassword);
        var newEncrypted = MasterChunk.encrypt(payload, newKey);
        var newCid = MasterChunk.computeCid(userId, newKey);

        return {
            newKey: newKey,
            newCid: newCid,
            newEncrypted: newEncrypted
        };
    },

    /**
     * Exposed for testing / reuse.
     */
    hkdf: hkdf
};

module.exports = MasterChunk;
