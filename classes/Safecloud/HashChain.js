'use strict';
/**
 * HashChain — Bidirectional hash-chain key derivation.
 *
 * Implements the patent's forward/backward hash chain protocol:
 *   Forward:  F[0] = seed,  F[i+1] = SHA-256(F[i])
 *   Backward: B[n] = seed2, B[i]   = SHA-256(B[i+1])
 *
 * Per-message key:
 *   K_msg[k] = HKDF(salt=conversationId, IKM=F[k]||B[k],
 *                    info="msg-key-v1"||k||senderId)
 *
 * Security properties:
 *   - Forward secrecy:  revealing F[n] does not expose F[0]..F[n-1]
 *   - Backward secrecy: revealing B[k] does not expose B[k+1]..B[n]
 *   - Bidirectional:    both chains must be compromised to derive keys
 *
 * @module Safecloud/HashChain
 */

var crypto = require('crypto');

// ─── Helpers ────────────────────────────────────────────────────────────────

function _sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest();
}

function _hkdf(ikm, salt, info, len) {
    if (typeof crypto.hkdfSync === 'function') {
        return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));
    }
    // Fallback: manual HKDF-SHA256
    var prk = crypto.createHmac('sha256', salt).update(ikm).digest();
    var t = Buffer.alloc(0);
    var okm = Buffer.alloc(0);
    var i = 1;
    while (okm.length < len) {
        t = crypto.createHmac('sha256', prk)
            .update(Buffer.concat([t, Buffer.from(info), Buffer.from([i])]))
            .digest();
        okm = Buffer.concat([okm, t]);
        i++;
    }
    return okm.slice(0, len);
}

// ─── HashChain class ────────────────────────────────────────────────────────

/**
 * @class HashChain
 * @constructor
 * @param {Object} options
 * @param {Number}  [options.length=100]   Number of elements
 * @param {Buffer}  [options.forwardSeed]  256-bit seed for forward chain
 * @param {Buffer}  [options.backwardSeed] 256-bit seed for backward chain
 * @param {Number}  [options.startIndex=0] Starting index (for late-joining)
 */
function HashChain(options) {
    var o = options || {};
    this._length     = o.length || 100;
    this._startIndex = o.startIndex || 0;

    var fSeed = o.forwardSeed  || crypto.randomBytes(32);
    var bSeed = o.backwardSeed || crypto.randomBytes(32);

    // Pre-compute forward chain: F[0]=fSeed, F[i+1]=SHA-256(F[i])
    var chainLen = this._length;
    this._forward = new Array(chainLen);
    this._forward[0] = Buffer.from(fSeed);
    for (var i = 1; i < chainLen; i++) {
        this._forward[i] = _sha256(this._forward[i - 1]);
    }

    // Pre-compute backward chain: B[n-1]=bSeed, B[i]=SHA-256(B[i+1])
    this._backward = new Array(chainLen);
    this._backward[chainLen - 1] = Buffer.from(bSeed);
    for (var j = chainLen - 2; j >= 0; j--) {
        this._backward[j] = _sha256(this._backward[j + 1]);
    }

    // Store seeds for bootstrap
    this._forwardSeed  = Buffer.from(fSeed);
    this._backwardSeed = Buffer.from(bSeed);
}

/**
 * Get the forward chain element at the given index.
 * @param {Number} index
 * @return {Buffer} 32-byte hash
 */
HashChain.prototype.forward = function (index) {
    var adjusted = index - this._startIndex;
    if (adjusted < 0 || adjusted >= this._length) {
        throw new Error('HashChain: index ' + index + ' out of range');
    }
    return this._forward[adjusted];
};

/**
 * Get the backward chain element at the given index.
 * @param {Number} index
 * @return {Buffer} 32-byte hash
 */
HashChain.prototype.backward = function (index) {
    var adjusted = index - this._startIndex;
    if (adjusted < 0 || adjusted >= this._length) {
        throw new Error('HashChain: index ' + index + ' out of range');
    }
    return this._backward[adjusted];
};

/**
 * Derive a per-message encryption key.
 * K_msg[k] = HKDF(salt=conversationId, IKM=F[k]||B[k],
 *                  info="msg-key-v1"||k||senderId)
 *
 * @param {Number} index       Message index
 * @param {String} conversationId
 * @param {String} senderId
 * @return {Buffer} 32-byte key
 */
HashChain.prototype.messageKey = function (index, conversationId, senderId) {
    var f = this.forward(index);
    var b = this.backward(index);
    var ikm  = Buffer.concat([f, b]);
    var salt = Buffer.from(conversationId || '', 'utf8');
    var info = 'msg-key-v1|' + index + '|' + (senderId || '');
    return _hkdf(ikm, salt, info, 32);
};

/**
 * @return {Number} chain length
 */
HashChain.prototype.getLength = function () {
    return this._length;
};

/**
 * @return {Number} starting index
 */
HashChain.prototype.getStartIndex = function () {
    return this._startIndex;
};

/**
 * @return {Buffer} forward seed (F[0])
 */
HashChain.prototype.getForwardSeed = function () {
    return this._forwardSeed;
};

/**
 * @return {Buffer} backward seed (B[n-1])
 */
HashChain.prototype.getBackwardSeed = function () {
    return this._backwardSeed;
};

/**
 * Convert to sparse representation for storage.
 * Stores every Nth element to reduce memory.
 *
 * @param {Number} interval  Checkpoint interval (e.g. 100)
 * @return {Object} { interval, length, startIndex, checkpoints }
 */
HashChain.prototype.toSparse = function (interval) {
    interval = interval || 100;
    var checkpoints = [];
    for (var i = 0; i < this._length; i += interval) {
        checkpoints.push({
            index: i + this._startIndex,
            forward:  this._forward[i].toString('hex'),
            backward: this._backward[i].toString('hex')
        });
    }
    // Always include last element
    var last = this._length - 1;
    if (last % interval !== 0) {
        checkpoints.push({
            index: last + this._startIndex,
            forward:  this._forward[last].toString('hex'),
            backward: this._backward[last].toString('hex')
        });
    }
    return {
        interval:   interval,
        length:     this._length,
        startIndex: this._startIndex,
        checkpoints: checkpoints
    };
};

/**
 * Reconstruct a HashChain from sparse representation.
 * Derives intermediate elements on demand.
 *
 * @static
 * @param {Object} sparse  From toSparse()
 * @return {HashChain}
 */
HashChain.fromSparse = function (sparse) {
    var len        = sparse.length;
    var startIndex = sparse.startIndex || 0;
    var cps        = sparse.checkpoints;
    var interval   = sparse.interval;

    // Build index of checkpoints
    var cpMap = {};
    for (var c = 0; c < cps.length; c++) {
        cpMap[cps[c].index - startIndex] = cps[c];
    }

    // Reconstruct forward chain
    var forward = new Array(len);
    for (var fi = 0; fi < len; fi++) {
        if (cpMap[fi]) {
            forward[fi] = Buffer.from(cpMap[fi].forward, 'hex');
        } else {
            // Derive from previous
            forward[fi] = _sha256(forward[fi - 1]);
        }
    }

    // Reconstruct backward chain
    var backward = new Array(len);
    for (var bi = len - 1; bi >= 0; bi--) {
        if (cpMap[bi]) {
            backward[bi] = Buffer.from(cpMap[bi].backward, 'hex');
        } else {
            // Derive from next
            backward[bi] = _sha256(backward[bi + 1]);
        }
    }

    // Build a chain object manually
    var chain = Object.create(HashChain.prototype);
    chain._length       = len;
    chain._startIndex   = startIndex;
    chain._forward      = forward;
    chain._backward     = backward;
    chain._forwardSeed  = forward[0];
    chain._backwardSeed = backward[len - 1];
    return chain;
};

/**
 * Create a pair of seeds for a new conversation.
 *
 * @static
 * @param {Number} length  Chain length
 * @return {Object} { forwardSeed, backwardSeed, length }
 */
HashChain.createPair = function (length) {
    length = length || 10000;
    return {
        forwardSeed:  crypto.randomBytes(32),
        backwardSeed: crypto.randomBytes(32),
        length:       length
    };
};

/**
 * Create an encrypted bootstrap package for a recipient.
 * Uses AES-256-GCM with an ephemeral key encrypted to recipientPubKey.
 *
 * @static
 * @param {Object} recipientPubKey  Node crypto public key object or PEM string
 * @param {HashChain} chain         The chain to bootstrap
 * @param {Number} startIndex       Start index for late-joining (0 = full access)
 * @return {Object} { encryptedData, encryptedKey, iv, authTag, startIndex, length }
 */
HashChain.bootstrap = function (recipientPubKey, chain, startIndex) {
    startIndex = startIndex || 0;
    var adjusted = startIndex - chain._startIndex;
    if (adjusted < 0) adjusted = 0;

    // Collect the chain data from startIndex onward.
    // Forward seed = F[adjusted] — derive forward from there.
    // Backward seed = B[lastIndex] — derive backward from the end of the sub-chain.
    var subLength = chain._length - adjusted;
    var lastAdjusted = chain._length - 1;
    var payload = {
        startIndex: startIndex,
        length:     subLength,
        forwardSeed:  chain._forward[adjusted].toString('hex'),
        backwardSeed: chain._backward[lastAdjusted].toString('hex')
    };
    var plaintext = Buffer.from(JSON.stringify(payload), 'utf8');

    // Ephemeral AES key
    var ephemeralKey = crypto.randomBytes(32);
    var iv = crypto.randomBytes(12);
    var cipher = crypto.createCipheriv('aes-256-gcm', ephemeralKey, iv);
    var enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    var authTag = cipher.getAuthTag();

    // Encrypt ephemeral key to recipient
    var encryptedKey = crypto.publicEncrypt({
        key: recipientPubKey,
        padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256'
    }, ephemeralKey);

    return {
        encryptedData: enc.toString('base64'),
        encryptedKey:  encryptedKey.toString('base64'),
        iv:            iv.toString('hex'),
        authTag:       authTag.toString('hex'),
        startIndex:    startIndex,
        chainLength:   payload.length
    };
};

/**
 * Decrypt a bootstrap package and reconstruct a HashChain.
 *
 * @static
 * @param {Object} privateKey  Node crypto private key object or PEM string
 * @param {Object} pkg         From HashChain.bootstrap()
 * @return {HashChain}
 */
HashChain.unbundle = function (privateKey, pkg) {
    // Decrypt ephemeral key
    var ephemeralKey = crypto.privateDecrypt({
        key: privateKey,
        padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256'
    }, Buffer.from(pkg.encryptedKey, 'base64'));

    // Decrypt payload
    var iv = Buffer.from(pkg.iv, 'hex');
    var authTag = Buffer.from(pkg.authTag, 'hex');
    var decipher = crypto.createDecipheriv('aes-256-gcm', ephemeralKey, iv);
    decipher.setAuthTag(authTag);
    var dec = Buffer.concat([
        decipher.update(Buffer.from(pkg.encryptedData, 'base64')),
        decipher.final()
    ]);

    var payload = JSON.parse(dec.toString('utf8'));

    // Reconstruct the chain from the seeds
    return new HashChain({
        length:       payload.length,
        startIndex:   payload.startIndex,
        forwardSeed:  Buffer.from(payload.forwardSeed, 'hex'),
        backwardSeed: Buffer.from(payload.backwardSeed, 'hex')
    });
};

/**
 * Zero out all chain data from memory.
 */
HashChain.prototype.destroy = function () {
    for (var i = 0; i < this._forward.length; i++) {
        if (this._forward[i]) this._forward[i].fill(0);
        if (this._backward[i]) this._backward[i].fill(0);
    }
    if (this._forwardSeed) this._forwardSeed.fill(0);
    if (this._backwardSeed) this._backwardSeed.fill(0);
    this._forward = [];
    this._backward = [];
};

module.exports = HashChain;
