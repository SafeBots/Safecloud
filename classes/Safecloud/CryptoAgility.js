'use strict';
/**
 * CryptoAgility — Dispatch layer for swappable asymmetric cryptographic primitives.
 *
 * Enables post-quantum migration by abstracting signature and key-encapsulation
 * operations behind a scheme identifier. Callers pass a scheme string
 * ('ed25519', 'ml-dsa-65', 'ecdh-p256', etc.) and the module dispatches to
 * the correct implementation.
 *
 * Hybrid mode runs multiple schemes in parallel for gradual migration:
 * hybridSign produces one signature per scheme, hybridVerify accepts if ANY
 * signature is valid, so old and new clients interoperate during a transition.
 *
 * The pinned @noble/post-quantum package provides ML-DSA-65, ML-KEM-768
 * and SLH-DSA. Safecloud's "sphincs-sha2-256f" scheme selects the standard
 * FIPS 205 SLH-DSA-SHA2-256f interface. Pre-standard SPHINCS+ formats are
 * outside this profile. Ed25519 and ECDH-P256 use Node's crypto module.
 *
 * @module Safecloud/CryptoAgility
 */

var crypto = require('crypto');

// ─── Lazy PQ imports ────────────────────────────────────────────────────────

var _mlDsa = null;
var _mlKem = null;
var _sphincs = null;

function _loadMlDsa() {
    if (_mlDsa) { return _mlDsa; }
    try {
        _mlDsa = require('@noble/post-quantum/ml-dsa.js');
    } catch (e) {
        throw new Error('ml-dsa-65 not available (check the locked @noble/post-quantum installation)', { cause: e });
    }
    return _mlDsa;
}

function _loadMlKem() {
    if (_mlKem) { return _mlKem; }
    try {
        _mlKem = require('@noble/post-quantum/ml-kem.js');
    } catch (e) {
        throw new Error('ml-kem-768 not available (check the locked @noble/post-quantum installation)', { cause: e });
    }
    return _mlKem;
}

function _loadSphincs() {
    if (_sphincs) { return _sphincs; }
    try {
        _sphincs = require('@noble/post-quantum/slh-dsa.js');
    } catch (e) {
        throw new Error('sphincs-sha2-256f not available (check the locked @noble/post-quantum installation)', { cause: e });
    }
    return _sphincs;
}

// ─── Scheme registry ────────────────────────────────────────────────────────

var SCHEMES = {
    // Signatures
    'ed25519': {
        type: 'sign', family: 'ec', pqSafe: false,
        pubKeySize: 32, privKeySize: 32, sigSize: 64
    },
    'ml-dsa-65': {
        type: 'sign', family: 'lattice', pqSafe: true,
        pubKeySize: 1952, privKeySize: 4032, sigSize: 3309
    },
    'sphincs-sha2-256f': {
        type: 'sign', family: 'hash', pqSafe: true,
        pubKeySize: 64, privKeySize: 128, sigSize: 49856
    },

    // KEMs
    'ecdh-p256': {
        type: 'kem', family: 'ec', pqSafe: false,
        pubKeySize: 65, privKeySize: 32, ctSize: 65
    },
    'ml-kem-768': {
        type: 'kem', family: 'lattice', pqSafe: true,
        pubKeySize: 1184, privKeySize: 2400, ctSize: 1088
    }
};

// ─── Key URI parsing ────────────────────────────────────────────────────────

var KEY_URI_RE = /^data:key\/([a-z0-9._-]+);(hex|base64),(.+)$/i;

// ─── CryptoAgility module ───────────────────────────────────────────────────

var CryptoAgility = {};

CryptoAgility.SCHEMES = SCHEMES;

// ─── Key generation ─────────────────────────────────────────────────────────

/**
 * Generate a keypair for the given scheme.
 * @param {string} scheme
 * @return {Object} { publicKey: Buffer, privateKey: Buffer, scheme: string }
 */
CryptoAgility.generateKeyPair = function (scheme) {
    if (!SCHEMES[scheme]) {
        throw new Error('CryptoAgility: unknown scheme "' + scheme + '"');
    }

    if (scheme === 'ed25519') {
        var kp = crypto.generateKeyPairSync('ed25519');
        var pubDer = kp.publicKey.export({ type: 'spki', format: 'der' });
        var privDer = kp.privateKey.export({ type: 'pkcs8', format: 'der' });
        // Ed25519 SPKI DER has a 12-byte prefix before the 32-byte key
        var pubRaw = pubDer.slice(pubDer.length - 32);
        // Ed25519 PKCS8 DER has a 16-byte prefix, then 2-byte length, then 32-byte key
        var privRaw = privDer.slice(privDer.length - 32);
        return { publicKey: Buffer.from(pubRaw), privateKey: Buffer.from(privRaw), scheme: scheme };
    }

    if (scheme === 'ecdh-p256') {
        var ecdh = crypto.createECDH('prime256v1');
        ecdh.generateKeys();
        return {
            publicKey: Buffer.from(ecdh.getPublicKey()),
            privateKey: Buffer.from(ecdh.getPrivateKey()),
            scheme: scheme
        };
    }

    if (scheme === 'ml-dsa-65') {
        var mlDsa = _loadMlDsa();
        var keys = mlDsa.ml_dsa65.keygen();
        return {
            publicKey: Buffer.from(keys.publicKey),
            privateKey: Buffer.from(keys.secretKey),
            scheme: scheme
        };
    }

    if (scheme === 'ml-kem-768') {
        var mlKem = _loadMlKem();
        var kemKeys = mlKem.ml_kem768.keygen();
        return {
            publicKey: Buffer.from(kemKeys.publicKey),
            privateKey: Buffer.from(kemKeys.secretKey),
            scheme: scheme
        };
    }

    if (scheme === 'sphincs-sha2-256f') {
        var sphincs = _loadSphincs();
        var sKeys = sphincs.slh_dsa_sha2_256f.keygen();
        return {
            publicKey: Buffer.from(sKeys.publicKey),
            privateKey: Buffer.from(sKeys.secretKey),
            scheme: scheme
        };
    }

    throw new Error('CryptoAgility: keygen not implemented for "' + scheme + '"');
};

// ─── Signing ────────────────────────────────────────────────────────────────

/**
 * Sign data with the given scheme.
 * @param {Buffer|string} data
 * @param {Buffer} privateKey — raw private key bytes
 * @param {string} scheme
 * @return {Object} { signature: Buffer, scheme: string }
 */
CryptoAgility.sign = function (data, privateKey, scheme) {
    if (!SCHEMES[scheme] || SCHEMES[scheme].type !== 'sign') {
        throw new Error('CryptoAgility: "' + scheme + '" is not a signing scheme');
    }

    var buf = Buffer.isBuffer(data) ? data : Buffer.from(data);

    if (scheme === 'ed25519') {
        // Reconstruct a KeyObject from raw 32-byte private key
        var pkcs8Prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
        var privDer = Buffer.concat([pkcs8Prefix, privateKey]);
        var keyObj = crypto.createPrivateKey({ key: privDer, format: 'der', type: 'pkcs8' });
        var sig = crypto.sign(null, buf, keyObj);
        return { signature: Buffer.from(sig), scheme: scheme };
    }

    if (scheme === 'ml-dsa-65') {
        var mlDsa = _loadMlDsa();
        var mlSig = mlDsa.ml_dsa65.sign(buf, privateKey);
        return { signature: Buffer.from(mlSig), scheme: scheme };
    }

    if (scheme === 'sphincs-sha2-256f') {
        var sphincs = _loadSphincs();
        var sSig = sphincs.slh_dsa_sha2_256f.sign(buf, privateKey);
        return { signature: Buffer.from(sSig), scheme: scheme };
    }

    throw new Error('CryptoAgility: sign not implemented for "' + scheme + '"');
};

/**
 * Verify a signature.
 * @param {Buffer|string} data
 * @param {Buffer} signature
 * @param {Buffer} publicKey — raw public key bytes
 * @param {string} scheme
 * @return {boolean}
 */
CryptoAgility.verify = function (data, signature, publicKey, scheme) {
    if (!SCHEMES[scheme] || SCHEMES[scheme].type !== 'sign') {
        throw new Error('CryptoAgility: "' + scheme + '" is not a signing scheme');
    }

    var buf = Buffer.isBuffer(data) ? data : Buffer.from(data);

    if (scheme === 'ed25519') {
        // Reconstruct a KeyObject from raw 32-byte public key
        var spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex');
        var pubDer = Buffer.concat([spkiPrefix, publicKey]);
        try {
            var keyObj = crypto.createPublicKey({ key: pubDer, format: 'der', type: 'spki' });
            return crypto.verify(null, buf, keyObj, signature);
        } catch (e) {
            return false;
        }
    }

    if (scheme === 'ml-dsa-65') {
        var mlDsa = _loadMlDsa();
        try {
            return mlDsa.ml_dsa65.verify(signature, buf, publicKey);
        } catch (e) {
            return false;
        }
    }

    if (scheme === 'sphincs-sha2-256f') {
        var sphincs = _loadSphincs();
        try {
            return sphincs.slh_dsa_sha2_256f.verify(signature, buf, publicKey);
        } catch (e) {
            return false;
        }
    }

    throw new Error('CryptoAgility: verify not implemented for "' + scheme + '"');
};

// ─── KEM (Key Encapsulation) ────────────────────────────────────────────────

/**
 * Encapsulate a shared secret to a recipient's public key.
 * @param {Buffer} recipientPubKey
 * @param {string} scheme
 * @return {Object} { sharedSecret: Buffer, ciphertext: Buffer, scheme: string }
 */
CryptoAgility.encapsulate = function (recipientPubKey, scheme) {
    if (!SCHEMES[scheme] || SCHEMES[scheme].type !== 'kem') {
        throw new Error('CryptoAgility: "' + scheme + '" is not a KEM scheme');
    }

    if (scheme === 'ecdh-p256') {
        // Generate ephemeral keypair, do ECDH, derive shared secret
        var ephemeral = crypto.createECDH('prime256v1');
        ephemeral.generateKeys();
        var shared = ephemeral.computeSecret(recipientPubKey);
        // Shared secret = HKDF of the raw ECDH output
        var sharedSecret = Buffer.from(
            crypto.hkdfSync('sha256', shared, Buffer.alloc(0), Buffer.from('ecdh-p256-kem'), 32)
        );
        return {
            sharedSecret: sharedSecret,
            ciphertext: Buffer.from(ephemeral.getPublicKey()), // ephemeral public key IS the ciphertext
            scheme: scheme
        };
    }

    if (scheme === 'ml-kem-768') {
        var mlKem = _loadMlKem();
        var result = mlKem.ml_kem768.encapsulate(recipientPubKey);
        return {
            sharedSecret: Buffer.from(result.sharedSecret),
            ciphertext: Buffer.from(result.cipherText),
            scheme: scheme
        };
    }

    throw new Error('CryptoAgility: encapsulate not implemented for "' + scheme + '"');
};

/**
 * Decapsulate a shared secret using a private key.
 * @param {Buffer} ciphertext
 * @param {Buffer} privateKey
 * @param {string} scheme
 * @return {Buffer} sharedSecret
 */
CryptoAgility.decapsulate = function (ciphertext, privateKey, scheme) {
    if (!SCHEMES[scheme] || SCHEMES[scheme].type !== 'kem') {
        throw new Error('CryptoAgility: "' + scheme + '" is not a KEM scheme');
    }

    if (scheme === 'ecdh-p256') {
        // ciphertext is the ephemeral public key
        var ecdh = crypto.createECDH('prime256v1');
        ecdh.setPrivateKey(privateKey);
        var shared = ecdh.computeSecret(ciphertext);
        return Buffer.from(
            crypto.hkdfSync('sha256', shared, Buffer.alloc(0), Buffer.from('ecdh-p256-kem'), 32)
        );
    }

    if (scheme === 'ml-kem-768') {
        var mlKem = _loadMlKem();
        var ss = mlKem.ml_kem768.decapsulate(ciphertext, privateKey);
        return Buffer.from(ss);
    }

    throw new Error('CryptoAgility: decapsulate not implemented for "' + scheme + '"');
};

// ─── Hybrid mode ────────────────────────────────────────────────────────────

/**
 * Sign data with multiple schemes (for gradual migration).
 * @param {Buffer|string} data
 * @param {Array} keys — [{ privateKey: Buffer, scheme: string }]
 * @return {Object} { signatures: [{ sig: Buffer, scheme: string }] }
 */
CryptoAgility.hybridSign = function (data, keys) {
    if (!keys || !keys.length) {
        throw new Error('CryptoAgility.hybridSign: at least one key required');
    }
    var signatures = [];
    for (var i = 0; i < keys.length; i++) {
        var result = CryptoAgility.sign(data, keys[i].privateKey, keys[i].scheme);
        signatures.push({ sig: result.signature, scheme: result.scheme });
    }
    return { signatures: signatures };
};

/**
 * Verify data against multiple signatures. Returns true if ANY signature is valid.
 * This enables graceful migration: old clients produce ed25519 sigs, new clients
 * produce ml-dsa-65 sigs, verifiers accept either.
 *
 * @param {Buffer|string} data
 * @param {Array} signatures — [{ sig: Buffer, scheme: string }]
 * @param {Array} keys — [{ publicKey: Buffer, scheme: string }]
 * @return {boolean}
 */
CryptoAgility.hybridVerify = function (data, signatures, keys) {
    if (!signatures || !signatures.length) { return false; }
    if (!keys || !keys.length) { return false; }

    for (var i = 0; i < signatures.length; i++) {
        var sigEntry = signatures[i];
        // Find a matching key for this scheme
        for (var j = 0; j < keys.length; j++) {
            if (keys[j].scheme === sigEntry.scheme) {
                try {
                    if (CryptoAgility.verify(data, sigEntry.sig, keys[j].publicKey, sigEntry.scheme)) {
                        return true;
                    }
                } catch (e) {
                    // Scheme not available or error — skip, try next
                }
            }
        }
    }
    return false;
};

/**
 * Encapsulate to multiple recipients/schemes (for hybrid KEM).
 * Each scheme produces its own sharedSecret. The caller picks which to use
 * (typically the first successful decapsulation on the other end).
 *
 * @param {Array} recipientKeys — [{ publicKey: Buffer, scheme: string }]
 * @return {Object} { encapsulations: [{ ct: Buffer, scheme: string, sharedSecret: Buffer }] }
 */
CryptoAgility.hybridEncapsulate = function (recipientKeys) {
    if (!recipientKeys || !recipientKeys.length) {
        throw new Error('CryptoAgility.hybridEncapsulate: at least one key required');
    }
    var encapsulations = [];
    for (var i = 0; i < recipientKeys.length; i++) {
        var result = CryptoAgility.encapsulate(recipientKeys[i].publicKey, recipientKeys[i].scheme);
        encapsulations.push({
            ct: result.ciphertext,
            scheme: result.scheme,
            sharedSecret: result.sharedSecret
        });
    }
    return { encapsulations: encapsulations };
};

/**
 * Decapsulate from multiple encapsulations. Returns the first successful shared secret.
 * @param {Array} encapsulations — [{ ct: Buffer, scheme: string }]
 * @param {Array} keys — [{ privateKey: Buffer, scheme: string }]
 * @return {Buffer} sharedSecret
 */
CryptoAgility.hybridDecapsulate = function (encapsulations, keys) {
    if (!encapsulations || !encapsulations.length) {
        throw new Error('CryptoAgility.hybridDecapsulate: at least one encapsulation required');
    }
    for (var i = 0; i < encapsulations.length; i++) {
        var enc = encapsulations[i];
        for (var j = 0; j < keys.length; j++) {
            if (keys[j].scheme === enc.scheme) {
                try {
                    return CryptoAgility.decapsulate(enc.ct, keys[j].privateKey, enc.scheme);
                } catch (e) {
                    // Try next
                }
            }
        }
    }
    throw new Error('CryptoAgility.hybridDecapsulate: no encapsulation could be decapsulated');
};

// ─── Key URI ────────────────────────────────────────────────────────────────

/**
 * Parse a data: key URI into scheme and raw bytes.
 * Format: data:key/<scheme>;hex,<hexchars> or data:key/<scheme>;base64,<b64>
 *
 * @param {string} uri
 * @return {Object} { scheme: string, keyBytes: Buffer }
 */
CryptoAgility.parseKeyURI = function (uri) {
    var match = KEY_URI_RE.exec(uri);
    if (!match) {
        throw new Error('CryptoAgility.parseKeyURI: invalid key URI format');
    }
    var scheme = match[1];
    var encoding = match[2].toLowerCase();
    var payload = match[3];

    if (!SCHEMES[scheme]) {
        throw new Error('CryptoAgility.parseKeyURI: unknown scheme "' + scheme + '"');
    }

    var keyBytes;
    if (encoding === 'hex') {
        keyBytes = Buffer.from(payload, 'hex');
    } else if (encoding === 'base64') {
        keyBytes = Buffer.from(payload, 'base64');
    } else {
        throw new Error('CryptoAgility.parseKeyURI: unsupported encoding "' + encoding + '"');
    }

    return { scheme: scheme, keyBytes: keyBytes };
};

/**
 * Format a key as a data: URI.
 * Ed25519 uses hex encoding, PQ schemes use base64 (shorter for large keys).
 *
 * @param {string} scheme
 * @param {Buffer} keyBytes
 * @return {string}
 */
CryptoAgility.formatKeyURI = function (scheme, keyBytes) {
    if (!SCHEMES[scheme]) {
        throw new Error('CryptoAgility.formatKeyURI: unknown scheme "' + scheme + '"');
    }
    // Ed25519 uses hex (compact for 32 bytes, matches existing OCP format)
    // PQ schemes use base64 (much shorter than hex for large keys)
    var encoding = (scheme === 'ed25519' || scheme === 'ecdh-p256') ? 'hex' : 'base64';
    var payload = keyBytes.toString(encoding);
    return 'data:key/' + scheme + ';' + encoding + ',' + payload;
};

// ─── Scheme info ────────────────────────────────────────────────────────────

/**
 * Get information about a scheme.
 * @param {string} scheme
 * @return {Object} { type, family, pqSafe, sigSize, pubKeySize, privKeySize }
 */
CryptoAgility.getSchemeInfo = function (scheme) {
    var info = SCHEMES[scheme];
    if (!info) {
        throw new Error('CryptoAgility: unknown scheme "' + scheme + '"');
    }
    return {
        type: info.type,
        family: info.family,
        pqSafe: info.pqSafe,
        pubKeySize: info.pubKeySize,
        privKeySize: info.privKeySize,
        sigSize: info.sigSize || null,
        ctSize: info.ctSize || null
    };
};

/**
 * List available schemes of a given type.
 * @param {string} [type] — 'sign' or 'kem'. Omit for all.
 * @return {string[]}
 */
CryptoAgility.listSchemes = function (type) {
    var result = [];
    var names = Object.keys(SCHEMES);
    for (var i = 0; i < names.length; i++) {
        if (!type || SCHEMES[names[i]].type === type) {
            result.push(names[i]);
        }
    }
    return result;
};

/**
 * Check if a scheme is post-quantum safe.
 * @param {string} scheme
 * @return {boolean}
 */
CryptoAgility.isPQSafe = function (scheme) {
    var info = SCHEMES[scheme];
    if (!info) {
        throw new Error('CryptoAgility: unknown scheme "' + scheme + '"');
    }
    return info.pqSafe;
};

module.exports = CryptoAgility;
