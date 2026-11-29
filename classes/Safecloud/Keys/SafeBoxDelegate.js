'use strict';
/**
 * Safecloud/Keys/SafeBoxDelegate — Attestation-verified delegation to TEE enclaves.
 *
 * Keys can be temporarily delegated to a SafeBox (TEE enclave) for
 * server-side operations (serving chunks while you're offline). The
 * delegation is encrypted to the SafeBox's public key via ECDH and
 * carries an expiry timestamp.
 *
 * The existing Safecloud/Attestation/ module handles verification of
 * the TEE attestation report. This module handles the key wrapping
 * and expiry logic.
 *
 * @module Safecloud/Keys/SafeBoxDelegate
 */

var crypto = require('crypto');

// In-memory revocation list (in production, stored on the Drops
// as Streams messages of type Safecloud/delegation/revoke).
var _revoked = {};

var SafeBoxDelegate = {

    /**
     * Delegate a key to a SafeBox by encrypting it to the SafeBox's
     * ECDH public key.
     *
     * @param {Buffer} key The key to delegate (any length, typically 32 bytes)
     * @param {object} safeboxPublicKey An ECDH public key (KeyObject or {key, format})
     * @param {object} [options]
     * @param {number} [options.expiryHours] Hours until delegation expires (default 24)
     * @param {string} [options.scope] Scope description (e.g. 'folder:abc123')
     * @returns {{ delegation: Buffer, expiry: string, delegationId: string }}
     */
    delegate: function delegate(key, safeboxPublicKey, options) {
        options = options || {};
        var expiryHours = options.expiryHours || 24;
        var scope = options.scope || '*';

        if (!Buffer.isBuffer(key) || key.length === 0) {
            throw new Error('Key must be a non-empty Buffer');
        }

        // Generate ephemeral ECDH key pair
        var ecdh = crypto.createECDH('prime256v1');
        ecdh.generateKeys();

        // Derive shared secret
        var safeboxPubBuf = Buffer.isBuffer(safeboxPublicKey)
            ? safeboxPublicKey
            : safeboxPublicKey.key || safeboxPublicKey;
        var sharedSecret = ecdh.computeSecret(safeboxPubBuf);

        // Derive encryption key from shared secret via HKDF
        var encKey = crypto.createHmac('sha256', sharedSecret)
            .update('SafeBoxDelegate/v1')
            .digest();

        // Build plaintext payload
        var expiry = new Date(Date.now() + expiryHours * 3600 * 1000).toISOString();
        var delegationId = crypto.randomBytes(16).toString('hex');
        var payload = JSON.stringify({
            key: key.toString('hex'),
            expiry: expiry,
            delegationId: delegationId,
            scope: scope,
            issuedAt: new Date().toISOString()
        });

        // Encrypt with AES-256-GCM
        var iv = crypto.randomBytes(12);
        var cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
        var encrypted = Buffer.concat([
            cipher.update(Buffer.from(payload, 'utf8')),
            cipher.final()
        ]);
        var tag = cipher.getAuthTag();

        // Delegation format:
        // [65 bytes ephemeral pubkey][12 bytes iv][16 bytes tag][N bytes ciphertext]
        var ephemeralPub = ecdh.getPublicKey();
        var delegation = Buffer.concat([ephemeralPub, iv, tag, encrypted]);

        return {
            delegation: delegation,
            expiry: expiry,
            delegationId: delegationId
        };
    },

    /**
     * Verify and unwrap a delegation.
     *
     * @param {Buffer} delegation As returned by delegate()
     * @param {object} safeboxPrivateKey The SafeBox's ECDH private key (Buffer or ECDH object)
     * @returns {{ key: Buffer, expiry: string, delegationId: string, scope: string, issuedAt: string }}
     */
    verify: function verify(delegation, safeboxPrivateKey) {
        if (!Buffer.isBuffer(delegation) || delegation.length < 93) {
            throw new Error('Invalid delegation format');
        }

        // Parse delegation
        var ephemeralPub = delegation.slice(0, 65);
        var iv = delegation.slice(65, 77);
        var tag = delegation.slice(77, 93);
        var ciphertext = delegation.slice(93);

        // Compute shared secret
        var ecdh;
        if (Buffer.isBuffer(safeboxPrivateKey)) {
            ecdh = crypto.createECDH('prime256v1');
            ecdh.setPrivateKey(safeboxPrivateKey);
        } else {
            ecdh = safeboxPrivateKey; // already an ECDH object
        }
        var sharedSecret = ecdh.computeSecret(ephemeralPub);

        // Derive decryption key
        var encKey = crypto.createHmac('sha256', sharedSecret)
            .update('SafeBoxDelegate/v1')
            .digest();

        // Decrypt
        var decipher = crypto.createDecipheriv('aes-256-gcm', encKey, iv);
        decipher.setAuthTag(tag);

        var decrypted;
        try {
            decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        } catch (err) {
            throw new Error('Delegation verification failed — wrong key or corrupted');
        }

        var payload = JSON.parse(decrypted.toString('utf8'));

        // Check revocation
        if (_revoked[payload.delegationId]) {
            throw new Error('Delegation has been revoked');
        }

        // Check expiry
        if (new Date(payload.expiry) <= new Date()) {
            throw new Error('Delegation has expired');
        }

        return {
            key: Buffer.from(payload.key, 'hex'),
            expiry: payload.expiry,
            delegationId: payload.delegationId,
            scope: payload.scope,
            issuedAt: payload.issuedAt
        };
    },

    /**
     * Revoke a delegation by ID.
     * @param {string} delegationId
     */
    revoke: function revoke(delegationId) {
        _revoked[delegationId] = true;
    },

    /**
     * Check if a delegation has expired (without full verification).
     * @param {string} expiry ISO timestamp from delegate() result
     * @returns {boolean}
     */
    isExpired: function isExpired(expiry) {
        return new Date(expiry) <= new Date();
    },

    /**
     * Check if a delegation has been revoked.
     * @param {string} delegationId
     * @returns {boolean}
     */
    isRevoked: function isRevoked(delegationId) {
        return !!_revoked[delegationId];
    },

    /**
     * Clear revocation list (for testing).
     * @private
     */
    _clearRevocations: function _clearRevocations() {
        _revoked = {};
    }
};

module.exports = SafeBoxDelegate;
