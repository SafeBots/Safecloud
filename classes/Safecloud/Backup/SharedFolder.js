'use strict';
/**
 * Safecloud Backup — SharedFolder
 *
 * Multi-party encrypted folder backed by HKDF key delegation.
 * Each folder derives its keys from the user's sync root via HKDF,
 * and shares them with collaborators through Q.Crypto.HKDF.delegate()
 * (asymmetric delegation — the payload is encrypted to the recipient's
 * public key so only they can unwrap the folderKey).
 *
 * Key tree:
 *
 *   syncRoot
 *     └─ HKDF(syncRoot, "folder/" + folderId)  = folderKey
 *         ├─ HKDF(folderKey, "file/" + path)    = fileKey
 *         │   └─ HKDF(fileKey, "chunk/" + idx)  = {key, iv}
 *         └─ HKDF(folderKey, "manifest")        = manifestKey
 *
 * When a participant is removed, the folderKey is rotated and
 * re-delegated to all remaining participants via Streams messages.
 *
 * @module Safecloud/Backup/SharedFolder
 */

var nodeCrypto = require('crypto');

// ─── Internal HKDF helper (Node 16+ has crypto.hkdf) ────────────────────────

function _hkdfSync(ikm, salt, info, length) {
    if (typeof nodeCrypto.hkdfSync === 'function') {
        return Buffer.from(nodeCrypto.hkdfSync('sha256', ikm, salt, info, length));
    }
    // Fallback: extract-then-expand manually
    var prk = nodeCrypto.createHmac('sha256', salt).update(ikm).digest();
    var n   = Math.ceil(length / 32);
    var t   = Buffer.alloc(0);
    var okm = Buffer.alloc(0);
    for (var i = 1; i <= n; i++) {
        t = nodeCrypto.createHmac('sha256', prk)
            .update(Buffer.concat([t, Buffer.from(info), Buffer.from([i])]))
            .digest();
        okm = Buffer.concat([okm, t]);
    }
    return okm.slice(0, length);
}

// ─── SharedFolder ────────────────────────────────────────────────────────────

/**
 * @class SharedFolder
 *
 * @param {Object} options
 * @param {Buffer} options.syncRoot   User's sync root key (derived from WebAuthn PRF)
 * @param {String} options.folderId   Unique folder identifier
 * @param {Object} [options.streams]  Streams client for posting delegations
 * @param {Object} [options.crypto]   Q.Crypto reference (for delegate/accept)
 * @param {Array}  [options.participants]  Current participant list [{userId, publicKey}]
 */
function SharedFolder(options) {
    this.syncRoot     = options.syncRoot;
    this.folderId     = options.folderId;
    this.streams      = options.streams  || null;
    this.crypto       = options.crypto   || null;
    this.participants = options.participants || [];

    // Derive the folder key
    this.folderKey = _hkdfSync(
        this.syncRoot,
        Buffer.alloc(32, 0),          // salt
        'folder/' + this.folderId,    // info
        32                            // 256 bits
    );
}

/**
 * Derive an encryption key for a file within this folder.
 *
 * @method deriveKey
 * @param  {String} relativePath  File path relative to folder root
 * @return {Buffer}  32-byte file key
 */
SharedFolder.prototype.deriveKey = function (relativePath) {
    return _hkdfSync(
        this.folderKey,
        Buffer.alloc(32, 0),
        'file/' + relativePath,
        32
    );
};

/**
 * Derive a chunk encryption key and IV from a file key.
 *
 * @method deriveChunkKey
 * @param  {Buffer} fileKey     32-byte file key
 * @param  {Number} chunkIndex  Zero-based chunk index
 * @return {Object}  { key: Buffer(32), iv: Buffer(12) }
 */
SharedFolder.prototype.deriveChunkKey = function (fileKey, chunkIndex) {
    var material = _hkdfSync(
        fileKey,
        Buffer.alloc(32, 0),
        'chunk/' + chunkIndex,
        44  // 32 key + 12 IV
    );
    return {
        key: material.slice(0, 32),
        iv:  material.slice(32, 44)
    };
};

/**
 * Derive the manifest encryption key and IV.
 *
 * @method deriveManifestKey
 * @return {Object}  { key: Buffer(32), iv: Buffer(12) }
 */
SharedFolder.prototype.deriveManifestKey = function () {
    var material = _hkdfSync(
        this.folderKey,
        Buffer.alloc(32, 0),
        'manifest',
        44
    );
    return {
        key: material.slice(0, 32),
        iv:  material.slice(32, 44)
    };
};

/**
 * Create an asymmetric delegation payload for a recipient.
 *
 * Uses Q.Crypto.HKDF.delegate() to encrypt the folderKey to the
 * recipient's public key.  The returned payload can be posted as a
 * Safecloud/sync/delegate Streams message.
 *
 * @method delegate
 * @param  {Buffer|Uint8Array} recipientPublicKey
 * @return {Promise<Buffer>}  Delegation payload (encrypted to recipient)
 */
SharedFolder.prototype.delegate = function (recipientPublicKey) {
    if (!this.crypto || typeof this.crypto.HKDF !== 'object') {
        return Promise.reject(new Error(
            'SharedFolder.delegate requires Q.Crypto with HKDF.delegate support'
        ));
    }
    return this.crypto.HKDF.delegate(this.folderKey, recipientPublicKey);
};

/**
 * Accept a delegation payload to obtain the folderKey.
 *
 * @method acceptDelegation
 * @param  {Buffer} delegationPayload  From a Safecloud/sync/delegate message
 * @param  {Buffer} privateKey         Recipient's private key
 * @return {Promise<Buffer>}  The unwrapped folderKey
 */
SharedFolder.prototype.acceptDelegation = function (delegationPayload, privateKey) {
    if (!this.crypto || typeof this.crypto.HKDF !== 'object') {
        return Promise.reject(new Error(
            'SharedFolder.acceptDelegation requires Q.Crypto with HKDF.delegate support'
        ));
    }
    var self = this;
    return this.crypto.HKDF.accept(delegationPayload, privateKey)
        .then(function (folderKey) {
            self.folderKey = folderKey;
            return folderKey;
        });
};

/**
 * Rotate the folder key and produce new delegations for all
 * remaining participants.
 *
 * Call this after removing a participant.  Posts a Safecloud/sync/rekey
 * message followed by per-participant Safecloud/sync/delegate messages.
 *
 * @method rekey
 * @return {Promise<Object>}  { newFolderKey, delegations: [{userId, payload}] }
 */
SharedFolder.prototype.rekey = function () {
    var self = this;

    // Generate a fresh folder key (not derived — breaks the HKDF chain
    // so the removed participant cannot re-derive it)
    this.folderKey = nodeCrypto.randomBytes(32);

    var delegations = this.participants.map(function (p) {
        return self.delegate(p.publicKey).then(function (payload) {
            return { userId: p.userId, payload: payload };
        });
    });

    return Promise.all(delegations).then(function (results) {
        return {
            newFolderKey: self.folderKey,
            delegations:  results
        };
    });
};

/**
 * Encrypt a buffer with AES-256-GCM.
 *
 * @method encrypt
 * @param  {Buffer} plaintext
 * @param  {Buffer} key  32 bytes
 * @param  {Buffer} [iv]  12 bytes; random if omitted
 * @return {Buffer}  iv (12) + ciphertext + authTag (16)
 */
// This implementation carries the IV in its encrypted envelope.
SharedFolder.prototype.packedIV = true;
SharedFolder.prototype.encrypt = function (plaintext, key, iv) {
    if (!iv) { iv = nodeCrypto.randomBytes(12); }
    var cipher = nodeCrypto.createCipheriv('aes-256-gcm', key, iv);
    var enc    = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    var tag    = cipher.getAuthTag();
    return Buffer.concat([iv, enc, tag]);
};

/**
 * Decrypt a buffer encrypted with AES-256-GCM.
 *
 * @method decrypt
 * @param  {Buffer} packed  iv (12) + ciphertext + authTag (16)
 * @param  {Buffer} key     32 bytes
 * @param  {Buffer} [ivOverride]  If provided, use this IV instead of reading from packed
 * @return {Buffer}  plaintext
 */
SharedFolder.prototype.decrypt = function (packed, key, ivOverride) {
    var iv, ciphertext, tag;
    if (ivOverride) {
        iv = ivOverride;
        tag = packed.slice(packed.length - 16);
        // encrypt() always prepends the 12-byte IV (iv + ciphertext + authTag).
        // Strip the prepended IV when present; still tolerate raw ciphertext+tag.
        var offset = (packed.length >= 28 && packed.slice(0, 12).equals(ivOverride)) ? 12 : 0;
        ciphertext = packed.slice(offset, packed.length - 16);
    } else {
        iv = packed.slice(0, 12);
        tag = packed.slice(packed.length - 16);
        ciphertext = packed.slice(12, packed.length - 16);
    }
    var decipher = nodeCrypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
};

module.exports = SharedFolder;
