'use strict';
/**
 * Safecloud/Keys/DuressKeychain — Plausible-deniability keychain (v2 format).
 *
 * Stores up to 4 identity root keys in fixed-size slots, each encrypted
 * with a different passphrase via scrypt + AES-256-GCM. Unused slots
 * are filled with random bytes that are cryptographically indistinguishable
 * from encrypted data.
 *
 * File format (JSON):
 *   {
 *     version: 2,
 *     kdf: "scrypt",
 *     kdfParams: { N, r, p, salt: "hex" },
 *     slots: [
 *       { encrypted: "hex", iv: "hex", tag: "hex" },  // 60 bytes each
 *       { encrypted: "hex", iv: "hex", tag: "hex" },
 *       { encrypted: "hex", iv: "hex", tag: "hex" },
 *       { encrypted: "hex", iv: "hex", tag: "hex" }
 *     ]
 *   }
 *
 * Why this works:
 *
 *   1. Every Safecloud keychain has exactly 4 slots. It's the format.
 *      Having 4 slots is not evidence of a duress key — there are always 4.
 *
 *   2. Each slot is 60 bytes: 12 (iv) + 16 (AES-GCM tag) + 32 (ciphertext).
 *      Random noise has the same structure and length. Encrypted data with
 *      the wrong key is indistinguishable from random bytes.
 *
 *   3. Each passphrase derives a different scrypt key from the same salt.
 *      Only the correct key will pass AES-GCM tag validation on its slot.
 *      Wrong keys fail silently — no oracle.
 *
 *   4. File data lives on remote Drops, not the local disk. The attacker
 *      with physical access to the device sees the keychain file but NOT
 *      the Drops. They can't compare volume sizes or chunk counts.
 *
 *   5. The duress passphrase yields a fully separate identity root key.
 *      Different identity → different master chunks → different CIDs →
 *      different folders, devices, contacts. The decoy dataset is a
 *      complete, internally consistent Safecloud profile.
 *
 * Threat model:
 *   - Attacker has physical access to the device
 *   - Attacker can coerce the user to reveal ONE passphrase
 *   - Attacker does NOT have access to the Drops (remote storage)
 *   - Attacker cannot prove additional passphrases exist
 *
 * @module Safecloud/Keys/DuressKeychain
 */

var crypto = require('crypto');
var fs     = require('fs');
var path   = require('path');
var os     = require('os');

var DEFAULT_PATH = path.join(os.homedir(), '.safecloud', 'keychain.enc');

var SLOT_COUNT = 4;

// scrypt params: N=2^20 (~256MB memory), r=8, p=1
var DEFAULT_KDF_PARAMS = {
    N: 1048576,
    r: 8,
    p: 1
};

// ─── Helpers ───────────────────────────────────────────────────────────────

/**
 * Generate a slot filled with random noise (indistinguishable from real data).
 * @returns {{ encrypted: string, iv: string, tag: string }}
 */
function randomSlot() {
    return {
        encrypted: crypto.randomBytes(32).toString('hex'),
        iv:        crypto.randomBytes(12).toString('hex'),
        tag:       crypto.randomBytes(16).toString('hex')
    };
}

/**
 * Encrypt a 32-byte key into a slot.
 * @param {Buffer} derivedKey 32-byte scrypt-derived key
 * @param {Buffer} identityRootKey 32-byte key to protect
 * @returns {{ encrypted: string, iv: string, tag: string }}
 */
function encryptSlot(derivedKey, identityRootKey) {
    var iv = crypto.randomBytes(12);
    var cipher = crypto.createCipheriv('aes-256-gcm', derivedKey, iv);
    var encrypted = Buffer.concat([
        cipher.update(identityRootKey),
        cipher.final()
    ]);
    var tag = cipher.getAuthTag();
    return {
        encrypted: encrypted.toString('hex'),
        iv:        iv.toString('hex'),
        tag:       tag.toString('hex')
    };
}

/**
 * Try to decrypt a slot. Returns the 32-byte key on success, null on failure.
 * AES-GCM tag validation is the only oracle — it fails for wrong keys and
 * for random noise, with no timing difference.
 * @param {Buffer} derivedKey
 * @param {object} slot
 * @returns {Buffer|null}
 */
function decryptSlot(derivedKey, slot) {
    try {
        var iv        = Buffer.from(slot.iv, 'hex');
        var encrypted = Buffer.from(slot.encrypted, 'hex');
        var tag       = Buffer.from(slot.tag, 'hex');
        var decipher  = crypto.createDecipheriv('aes-256-gcm', derivedKey, iv);
        decipher.setAuthTag(tag);
        var decrypted = Buffer.concat([
            decipher.update(encrypted),
            decipher.final()
        ]);
        return decrypted;
    } catch (err) {
        return null;
    }
}

/**
 * Derive a 32-byte key from passphrase + salt via scrypt.
 * @param {string} passphrase
 * @param {Buffer} salt
 * @param {object} kdfParams
 * @returns {Buffer}
 */
function deriveKey(passphrase, salt, kdfParams) {
    return crypto.scryptSync(
        Buffer.from(passphrase, 'utf8'),
        salt,
        32,
        { N: kdfParams.N, r: kdfParams.r, p: kdfParams.p }
    );
}

// ─── DuressKeychain ────────────────────────────────────────────────────────

var DuressKeychain = {

    SLOT_COUNT: SLOT_COUNT,

    /**
     * Slot indices by role.
     * Slot 0 = primary (real identity)
     * Slot 1 = duress (decoy identity)
     * Slots 2-3 = reserved (future use / noise)
     */
    SLOT_PRIMARY: 0,
    SLOT_DURESS:  1,

    /**
     * Create a new v2 keychain.
     *
     * Initializes all 4 slots with random noise, then encrypts the
     * primary identity root key into slot 0.
     *
     * @param {string} passphrase Primary passphrase
     * @param {Buffer} identityRootKey 32-byte primary identity root key
     * @param {object} [options]
     * @param {string} [options.path] Override file path
     * @param {object} [options.kdfParams] Override scrypt params
     * @returns {{ path: string }}
     */
    create: function create(passphrase, identityRootKey, options) {
        options = options || {};
        var filePath  = options.path || DEFAULT_PATH;
        var kdfParams = options.kdfParams || DEFAULT_KDF_PARAMS;

        if (!passphrase || typeof passphrase !== 'string') {
            throw new Error('Passphrase is required');
        }
        if (!Buffer.isBuffer(identityRootKey) || identityRootKey.length !== 32) {
            throw new Error('Identity root key must be a 32-byte Buffer');
        }

        var salt = crypto.randomBytes(32);
        var derivedKey = deriveKey(passphrase, salt, kdfParams);

        // Initialize all slots with random noise
        var slots = [];
        for (var i = 0; i < SLOT_COUNT; i++) {
            slots.push(randomSlot());
        }

        // Encrypt primary key into slot 0
        slots[DuressKeychain.SLOT_PRIMARY] = encryptSlot(derivedKey, identityRootKey);

        var envelope = {
            version: 2,
            kdf: 'scrypt',
            kdfParams: {
                N: kdfParams.N,
                r: kdfParams.r,
                p: kdfParams.p,
                salt: salt.toString('hex')
            },
            slots: slots
        };

        var dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(filePath, JSON.stringify(envelope, null, 2), 'utf8');

        return { path: filePath };
    },

    /**
     * Open a keychain and decrypt whichever slot matches the passphrase.
     *
     * Tries all 4 slots with the derived key. AES-GCM tag validation
     * determines which slot (if any) matches. Returns the identity root
     * key and slot index.
     *
     * Constant-time behavior: always tries all 4 slots regardless of
     * which one matches, to prevent timing-based slot identification.
     *
     * @param {string} passphrase
     * @param {object} [options]
     * @param {string} [options.path]
     * @returns {{ identityRootKey: Buffer, slot: number, isDuress: boolean }}
     */
    open: function open(passphrase, options) {
        options = options || {};
        var filePath = options.path || DEFAULT_PATH;

        if (!fs.existsSync(filePath)) {
            throw new Error('Keychain file not found: ' + filePath);
        }

        var envelope = JSON.parse(fs.readFileSync(filePath, 'utf8'));

        // Handle v1 → v2 migration transparently
        if (envelope.version === 1) {
            return DuressKeychain._openV1(passphrase, envelope);
        }

        if (envelope.version !== 2) {
            throw new Error('Unsupported keychain version: ' + envelope.version);
        }

        var salt = Buffer.from(envelope.kdfParams.salt, 'hex');
        var derivedKey = deriveKey(passphrase, salt, envelope.kdfParams);

        // Try ALL slots (constant-time: don't short-circuit)
        var matchedKey   = null;
        var matchedSlot  = -1;

        for (var i = 0; i < SLOT_COUNT; i++) {
            var result = decryptSlot(derivedKey, envelope.slots[i]);
            if (result !== null && matchedKey === null) {
                matchedKey  = result;
                matchedSlot = i;
            }
        }

        if (matchedKey === null) {
            throw new Error('Incorrect passphrase or corrupted keychain');
        }

        return {
            identityRootKey: matchedKey,
            slot:            matchedSlot,
            isDuress:        matchedSlot === DuressKeychain.SLOT_DURESS
        };
    },

    /**
     * Set up a duress passphrase with a decoy identity root key.
     *
     * The decoy key should be a real identity root key with its own
     * folders, contacts, and history populated on the Drops. Use
     * DuressKeychain.generateDecoyIdentity() to create one.
     *
     * @param {string} primaryPassphrase To verify ownership
     * @param {string} duressPassphrase The duress passphrase
     * @param {Buffer} decoyIdentityRootKey 32-byte decoy key
     * @param {object} [options]
     * @param {string} [options.path]
     * @returns {{ path: string, duressFingerprint: string }}
     */
    setDuress: function setDuress(primaryPassphrase, duressPassphrase, decoyIdentityRootKey, options) {
        options = options || {};
        var filePath = options.path || DEFAULT_PATH;

        // Verify primary passphrase first
        var primary = DuressKeychain.open(primaryPassphrase, { path: filePath });
        if (primary.slot !== DuressKeychain.SLOT_PRIMARY) {
            throw new Error('Must use primary passphrase to set up duress');
        }

        if (!Buffer.isBuffer(decoyIdentityRootKey) || decoyIdentityRootKey.length !== 32) {
            throw new Error('Decoy identity root key must be a 32-byte Buffer');
        }

        if (duressPassphrase === primaryPassphrase) {
            throw new Error('Duress passphrase must differ from primary passphrase');
        }

        // Read the current envelope
        var envelope = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        var salt = Buffer.from(envelope.kdfParams.salt, 'hex');

        // Derive duress key and encrypt into slot 1
        var duressKey = deriveKey(duressPassphrase, salt, envelope.kdfParams);
        envelope.slots[DuressKeychain.SLOT_DURESS] = encryptSlot(duressKey, decoyIdentityRootKey);

        fs.writeFileSync(filePath, JSON.stringify(envelope, null, 2), 'utf8');

        // Compute fingerprint for display
        var fp = crypto.createHash('sha256').update(decoyIdentityRootKey).digest();
        var parts = [];
        for (var i = 0; i < 8; i++) {
            parts.push(fp[i].toString(16).padStart(2, '0'));
        }

        return {
            path: filePath,
            duressFingerprint: parts.join(':')
        };
    },

    /**
     * Remove the duress passphrase (replace slot 1 with random noise).
     *
     * @param {string} primaryPassphrase To verify ownership
     * @param {object} [options]
     * @param {string} [options.path]
     * @returns {{ path: string }}
     */
    removeDuress: function removeDuress(primaryPassphrase, options) {
        options = options || {};
        var filePath = options.path || DEFAULT_PATH;

        var primary = DuressKeychain.open(primaryPassphrase, { path: filePath });
        if (primary.slot !== DuressKeychain.SLOT_PRIMARY) {
            throw new Error('Must use primary passphrase to remove duress');
        }

        var envelope = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        envelope.slots[DuressKeychain.SLOT_DURESS] = randomSlot();
        fs.writeFileSync(filePath, JSON.stringify(envelope, null, 2), 'utf8');

        return { path: filePath };
    },

    /**
     * Check if a duress passphrase is configured (from the primary passphrase).
     *
     * This is intentionally one-directional: you can verify duress exists
     * from the primary passphrase, but NOT from the duress passphrase.
     * Under coercion, the user enters the duress passphrase and sees a
     * normal-looking Safecloud — no "duress mode" indicator.
     *
     * @param {string} primaryPassphrase
     * @param {string} candidateDuressPassphrase
     * @param {object} [options]
     * @param {string} [options.path]
     * @returns {boolean}
     */
    hasDuress: function hasDuress(primaryPassphrase, candidateDuressPassphrase, options) {
        options = options || {};
        var filePath = options.path || DEFAULT_PATH;

        // Verify caller has primary access
        var primary = DuressKeychain.open(primaryPassphrase, { path: filePath });
        if (primary.slot !== DuressKeychain.SLOT_PRIMARY) {
            return false;
        }

        // Try the candidate duress passphrase
        try {
            var duress = DuressKeychain.open(candidateDuressPassphrase, { path: filePath });
            return duress.slot === DuressKeychain.SLOT_DURESS;
        } catch (err) {
            return false;
        }
    },

    /**
     * Generate a fresh decoy identity root key.
     * The caller should then populate a minimal but plausible dataset
     * on the Drops under this identity.
     * @returns {{ identityRootKey: Buffer, fingerprint: string }}
     */
    generateDecoyIdentity: function generateDecoyIdentity() {
        var key = crypto.randomBytes(32);
        var fp = crypto.createHash('sha256').update(key).digest();
        var parts = [];
        for (var i = 0; i < 8; i++) {
            parts.push(fp[i].toString(16).padStart(2, '0'));
        }
        return {
            identityRootKey: key,
            fingerprint: parts.join(':')
        };
    },

    /**
     * Migrate a v1 keychain to v2 format in place.
     *
     * @param {string} passphrase Primary passphrase
     * @param {object} [options]
     * @param {string} [options.path]
     * @returns {{ path: string, migrated: boolean }}
     */
    migrate: function migrate(passphrase, options) {
        options = options || {};
        var filePath = options.path || DEFAULT_PATH;

        if (!fs.existsSync(filePath)) {
            throw new Error('Keychain file not found: ' + filePath);
        }

        var envelope = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (envelope.version === 2) {
            return { path: filePath, migrated: false };
        }
        if (envelope.version !== 1) {
            throw new Error('Unsupported keychain version: ' + envelope.version);
        }

        // Decrypt v1
        var salt = Buffer.from(envelope.kdfParams.salt, 'hex');
        var derivedKey = deriveKey(passphrase, salt, envelope.kdfParams);
        var iv        = Buffer.from(envelope.iv, 'hex');
        var encrypted = Buffer.from(envelope.encrypted, 'hex');
        var tag       = Buffer.from(envelope.tag, 'hex');

        var decipher = crypto.createDecipheriv('aes-256-gcm', derivedKey, iv);
        decipher.setAuthTag(tag);
        var identityRootKey;
        try {
            identityRootKey = Buffer.concat([
                decipher.update(encrypted),
                decipher.final()
            ]);
        } catch (err) {
            throw new Error('Incorrect passphrase or corrupted v1 keychain');
        }

        // Create v2 with the same salt and kdf params
        var slots = [];
        for (var i = 0; i < SLOT_COUNT; i++) {
            slots.push(randomSlot());
        }
        slots[DuressKeychain.SLOT_PRIMARY] = encryptSlot(derivedKey, identityRootKey);

        var v2Envelope = {
            version: 2,
            kdf: envelope.kdf,
            kdfParams: envelope.kdfParams,
            slots: slots
        };

        fs.writeFileSync(filePath, JSON.stringify(v2Envelope, null, 2), 'utf8');
        return { path: filePath, migrated: true };
    },

    /**
     * Change the primary passphrase (re-encrypts slot 0).
     * @param {string} oldPassphrase
     * @param {string} newPassphrase
     * @param {object} [options]
     * @param {string} [options.path]
     * @returns {{ path: string }}
     */
    changePassphrase: function changePassphrase(oldPassphrase, newPassphrase, options) {
        options = options || {};
        var filePath = options.path || DEFAULT_PATH;

        var result = DuressKeychain.open(oldPassphrase, { path: filePath });
        if (result.slot !== DuressKeychain.SLOT_PRIMARY) {
            throw new Error('Can only change passphrase using the primary passphrase');
        }

        var envelope = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        var salt = Buffer.from(envelope.kdfParams.salt, 'hex');
        var newKey = deriveKey(newPassphrase, salt, envelope.kdfParams);
        envelope.slots[DuressKeychain.SLOT_PRIMARY] = encryptSlot(newKey, result.identityRootKey);

        fs.writeFileSync(filePath, JSON.stringify(envelope, null, 2), 'utf8');
        return { path: filePath };
    },

    /**
     * Destroy the keychain file (overwrite with random, then unlink).
     * @param {object} [options]
     * @param {string} [options.path]
     */
    destroy: function destroy(options) {
        options = options || {};
        var filePath = options.path || DEFAULT_PATH;
        if (fs.existsSync(filePath)) {
            var stat = fs.statSync(filePath);
            var fd = fs.openSync(filePath, 'w');
            var randomData = crypto.randomBytes(stat.size);
            fs.writeSync(fd, randomData, 0, randomData.length, 0);
            fs.closeSync(fd);
            fs.unlinkSync(filePath);
        }
    },

    /**
     * Check if a keychain file exists.
     * @param {object} [options]
     * @param {string} [options.path]
     * @returns {boolean}
     */
    exists: function exists(options) {
        options = options || {};
        return fs.existsSync(options.path || DEFAULT_PATH);
    },

    // ─── Internal ──────────────────────────────────────────────────────────

    /**
     * Handle a v1 envelope transparently (read-only, doesn't migrate).
     * @private
     */
    _openV1: function _openV1(passphrase, envelope) {
        var salt = Buffer.from(envelope.kdfParams.salt, 'hex');
        var derivedKey = deriveKey(passphrase, salt, envelope.kdfParams);
        var iv        = Buffer.from(envelope.iv, 'hex');
        var encrypted = Buffer.from(envelope.encrypted, 'hex');
        var tag       = Buffer.from(envelope.tag, 'hex');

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

        return {
            identityRootKey: decrypted,
            slot:            0,
            isDuress:        false
        };
    }
};

module.exports = DuressKeychain;
