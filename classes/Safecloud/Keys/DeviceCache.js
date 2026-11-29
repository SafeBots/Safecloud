'use strict';
/**
 * Safecloud/Keys/DeviceCache — Platform-native identity root key cache.
 *
 * After authentication, the identity root key is cached so the user
 * doesn't re-authenticate on every sync. The cache expires after a
 * configurable timeout (default 24 hours).
 *
 * Storage: ~/.safecloud/device-cache.enc — encrypted with a machine-
 * specific key derived from hostname + username via HKDF.
 *
 * Platform-native integrations (Secure Enclave, TPM, libsecret) are
 * handled by the OS Keychain adapter in Identity.js. This module
 * provides the portable fallback and the expiry logic.
 *
 * @module Safecloud/Keys/DeviceCache
 */

var crypto = require('crypto');
var fs     = require('fs');
var path   = require('path');
var os     = require('os');

var DEFAULT_PATH = path.join(os.homedir(), '.safecloud', 'device-cache.enc');
var DEFAULT_AUTO_LOCK_MINUTES = 1440; // 24 hours

/**
 * Derive a machine-specific key from hostname + username.
 * This isn't high-security — it prevents casual reading of the cache
 * file, not a targeted attack. The real protection is the OS-level
 * file permissions and the auto-lock timeout.
 */
function machineKey() {
    var material = os.hostname() + ':' + os.userInfo().username + ':safecloud-device-cache';
    return crypto.createHash('sha256').update(material).digest();
}

var DeviceCache = {

    /**
     * Store the identity root key in the device cache.
     * @param {Buffer} identityRootKey 32-byte key
     * @param {object} [options]
     * @param {number} [options.autoLockMinutes] Minutes until auto-lock (default 1440 = 24h)
     * @param {string} [options.label] Human-readable label for this cache entry
     * @param {string} [options.path] Override cache file path
     * @returns {{ path: string, expiresAt: string }}
     */
    store: function store(identityRootKey, options) {
        options = options || {};
        var filePath = options.path || DEFAULT_PATH;
        var autoLockMinutes = options.autoLockMinutes || DEFAULT_AUTO_LOCK_MINUTES;

        if (!Buffer.isBuffer(identityRootKey) || identityRootKey.length !== 32) {
            throw new Error('Identity root key must be a 32-byte Buffer');
        }

        var key = machineKey();
        var iv = crypto.randomBytes(12);
        var cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

        var expiresAt = new Date(Date.now() + autoLockMinutes * 60 * 1000).toISOString();

        var payload = JSON.stringify({
            identityRootKey: identityRootKey.toString('hex'),
            storedAt: new Date().toISOString(),
            expiresAt: expiresAt,
            label: options.label || 'default'
        });

        var encrypted = Buffer.concat([
            cipher.update(Buffer.from(payload, 'utf8')),
            cipher.final()
        ]);
        var tag = cipher.getAuthTag();

        var envelope = {
            version: 1,
            iv: iv.toString('hex'),
            tag: tag.toString('hex'),
            encrypted: encrypted.toString('hex')
        };

        var dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(filePath, JSON.stringify(envelope), 'utf8');

        // Set restrictive permissions (owner only)
        try { fs.chmodSync(filePath, 0o600); } catch (e) { /* Windows */ }

        return { path: filePath, expiresAt: expiresAt };
    },

    /**
     * Retrieve the cached identity root key.
     * Returns null if not cached, expired, or corrupted.
     * @param {object} [options]
     * @param {string} [options.path] Override cache file path
     * @returns {Buffer|null} 32-byte key or null
     */
    retrieve: function retrieve(options) {
        options = options || {};
        var filePath = options.path || DEFAULT_PATH;

        if (!fs.existsSync(filePath)) {
            return null;
        }

        try {
            var envelope = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            var key = machineKey();
            var iv = Buffer.from(envelope.iv, 'hex');
            var tag = Buffer.from(envelope.tag, 'hex');
            var encrypted = Buffer.from(envelope.encrypted, 'hex');

            var decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
            decipher.setAuthTag(tag);
            var decrypted = Buffer.concat([
                decipher.update(encrypted),
                decipher.final()
            ]);

            var payload = JSON.parse(decrypted.toString('utf8'));

            // Check expiry
            if (new Date(payload.expiresAt) <= new Date()) {
                DeviceCache.clear(options);
                return null;
            }

            return Buffer.from(payload.identityRootKey, 'hex');
        } catch (err) {
            // Corrupted or wrong machine — clear it
            DeviceCache.clear(options);
            return null;
        }
    },

    /**
     * Clear the device cache (delete the file).
     * @param {object} [options]
     * @param {string} [options.path] Override cache file path
     */
    clear: function clear(options) {
        options = options || {};
        var filePath = options.path || DEFAULT_PATH;
        if (fs.existsSync(filePath)) {
            // Overwrite before delete
            try {
                var stat = fs.statSync(filePath);
                fs.writeFileSync(filePath, crypto.randomBytes(stat.size));
            } catch (e) { /* best effort */ }
            try { fs.unlinkSync(filePath); } catch (e) { /* best effort */ }
        }
    },

    /**
     * Check if the cached key has expired.
     * @param {object} [options]
     * @param {string} [options.path] Override cache file path
     * @returns {boolean} true if expired or no cache exists
     */
    isExpired: function isExpired(options) {
        options = options || {};
        var filePath = options.path || DEFAULT_PATH;

        if (!fs.existsSync(filePath)) {
            return true;
        }

        try {
            var envelope = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            var key = machineKey();
            var iv = Buffer.from(envelope.iv, 'hex');
            var tag = Buffer.from(envelope.tag, 'hex');
            var encrypted = Buffer.from(envelope.encrypted, 'hex');

            var decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
            decipher.setAuthTag(tag);
            var decrypted = Buffer.concat([
                decipher.update(encrypted),
                decipher.final()
            ]);
            var payload = JSON.parse(decrypted.toString('utf8'));

            return new Date(payload.expiresAt) <= new Date();
        } catch (err) {
            return true;
        }
    }
};

module.exports = DeviceCache;
