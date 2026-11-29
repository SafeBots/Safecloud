'use strict';
/**
 * Safecloud/Keys/Keychain — Cross-platform Safecloud Keychain.
 *
 * Stores the identity root key encrypted with a master passphrase
 * using scrypt key derivation + AES-256-GCM. The encrypted keychain
 * file lives at ~/.safecloud/keychain.enc and can be synced between
 * machines via regular Safecloud sync.
 *
 * File format (JSON):
 *   {
 *     version: 1,
 *     kdf: "scrypt",
 *     kdfParams: { N: 1048576, r: 8, p: 1, salt: "hex" },
 *     encrypted: "hex",
 *     iv: "hex",
 *     tag: "hex"
 *   }
 *
 * @module Safecloud/Keys/Keychain
 */

var crypto = require('crypto');
var fs     = require('fs');
var path   = require('path');
var os     = require('os');

var DEFAULT_PATH = path.join(os.homedir(), '.safecloud', 'keychain.enc');

// scrypt params: N=2^20 (~256MB memory), r=8, p=1
var DEFAULT_KDF_PARAMS = {
    N: 1048576,
    r: 8,
    p: 1
};

var Keychain = {

    /**
     * Create a new keychain file.
     * @param {string} passphrase Master passphrase
     * @param {Buffer} identityRootKey 32-byte key to protect
     * @param {object} [options]
     * @param {string} [options.path] Override file path
     * @param {object} [options.kdfParams] Override scrypt params
     * @returns {{ path: string }}
     */
    create: function create(passphrase, identityRootKey, options) {
        options = options || {};
        var filePath = options.path || DEFAULT_PATH;
        var kdfParams = options.kdfParams || DEFAULT_KDF_PARAMS;

        if (!passphrase || typeof passphrase !== 'string') {
            throw new Error('Passphrase is required');
        }
        if (!Buffer.isBuffer(identityRootKey) || identityRootKey.length !== 32) {
            throw new Error('Identity root key must be a 32-byte Buffer');
        }

        var salt = crypto.randomBytes(32);
        var derivedKey = crypto.scryptSync(
            Buffer.from(passphrase, 'utf8'),
            salt,
            32,
            { N: kdfParams.N, r: kdfParams.r, p: kdfParams.p }
        );

        var iv = crypto.randomBytes(12);
        var cipher = crypto.createCipheriv('aes-256-gcm', derivedKey, iv);
        var encrypted = Buffer.concat([
            cipher.update(identityRootKey),
            cipher.final()
        ]);
        var tag = cipher.getAuthTag();

        var envelope = {
            version: 1,
            kdf: 'scrypt',
            kdfParams: {
                N: kdfParams.N,
                r: kdfParams.r,
                p: kdfParams.p,
                salt: salt.toString('hex')
            },
            encrypted: encrypted.toString('hex'),
            iv: iv.toString('hex'),
            tag: tag.toString('hex')
        };

        var dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(filePath, JSON.stringify(envelope, null, 2), 'utf8');

        return { path: filePath };
    },

    /**
     * Open a keychain file and decrypt the identity root key.
     * @param {string} passphrase
     * @param {object} [options]
     * @param {string} [options.path] Override file path
     * @returns {Buffer} 32-byte identity root key
     */
    open: function open(passphrase, options) {
        options = options || {};
        var filePath = options.path || DEFAULT_PATH;

        if (!fs.existsSync(filePath)) {
            throw new Error('Keychain file not found: ' + filePath);
        }

        var envelope = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (envelope.version !== 1) {
            throw new Error('Unsupported keychain version: ' + envelope.version);
        }

        var salt = Buffer.from(envelope.kdfParams.salt, 'hex');
        var derivedKey = crypto.scryptSync(
            Buffer.from(passphrase, 'utf8'),
            salt,
            32,
            { N: envelope.kdfParams.N, r: envelope.kdfParams.r, p: envelope.kdfParams.p }
        );

        var iv = Buffer.from(envelope.iv, 'hex');
        var encrypted = Buffer.from(envelope.encrypted, 'hex');
        var tag = Buffer.from(envelope.tag, 'hex');

        var decipher = crypto.createDecipheriv('aes-256-gcm', derivedKey, iv);
        decipher.setAuthTag(tag);

        var decrypted;
        try {
            decrypted = Buffer.concat([
                decipher.update(encrypted),
                decipher.final()
            ]);
        } catch (err) {
            throw new Error('Incorrect passphrase or corrupted keychain');
        }

        return decrypted;
    },

    /**
     * Change the master passphrase on a keychain file.
     * @param {string} oldPassphrase
     * @param {string} newPassphrase
     * @param {object} [options]
     * @param {string} [options.path] Override file path
     * @returns {{ path: string }}
     */
    changePassphrase: function changePassphrase(oldPassphrase, newPassphrase, options) {
        var key = Keychain.open(oldPassphrase, options);
        return Keychain.create(newPassphrase, key, options);
    },

    /**
     * Check if a keychain file exists.
     * @param {object} [options]
     * @param {string} [options.path] Override file path
     * @returns {boolean}
     */
    exists: function exists(options) {
        options = options || {};
        var filePath = options.path || DEFAULT_PATH;
        return fs.existsSync(filePath);
    },

    /**
     * Destroy the keychain file (overwrite with random bytes, then delete).
     * @param {object} [options]
     * @param {string} [options.path] Override file path
     */
    destroy: function destroy(options) {
        options = options || {};
        var filePath = options.path || DEFAULT_PATH;
        if (fs.existsSync(filePath)) {
            var stat = fs.statSync(filePath);
            // Overwrite with random bytes before unlinking
            var fd = fs.openSync(filePath, 'w');
            var randomData = crypto.randomBytes(stat.size);
            fs.writeSync(fd, randomData, 0, randomData.length, 0);
            fs.closeSync(fd);
            fs.unlinkSync(filePath);
        }
    }
};

module.exports = Keychain;
