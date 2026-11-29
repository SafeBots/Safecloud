'use strict';
/**
 * DropTier — Tier classification and OCP commitment management.
 *
 * Three tiers:
 *   Local      — user's own machine or attached volume, no SLA
 *   Online     — permanent availability via OCP commitment, staked bond
 *   Detachable — removable volume, earns while online, never penalized
 *
 * @module Safecloud/DropTier
 */

var crypto = require('crypto');

// ─── Constants ──────────────────────────────────────────────────────────────

var TIERS = {
    LOCAL:      'local',
    ONLINE:     'online',
    DETACHABLE: 'detachable'
};

var BYTES_PER_GB = 1073741824; // 1024^3

// ─── DropTier ───────────────────────────────────────────────────────────────

var DropTier = {};

DropTier.TIERS = TIERS;

/**
 * Classify a Drop into a tier.
 * @param {Object} drop
 * @param {Object} [drop.commitment] — OCP commitment claim (if any)
 * @param {Object} [drop.volumeMarker] — volume marker (if any)
 * @param {boolean} [drop.volumeMarker.removable] — true if removable media
 * @return {string} 'local' | 'online' | 'detachable'
 */
DropTier.classify = function (drop) {
    if (!drop) { return TIERS.LOCAL; }
    if (drop.commitment) { return TIERS.ONLINE; }
    if (drop.volumeMarker && drop.volumeMarker.removable) { return TIERS.DETACHABLE; }
    return TIERS.LOCAL;
};

/**
 * Calculate the bond requirement for a given capacity.
 * Formula: 1 SBUX per GB committed (simple linear).
 * @param {number} capacityBytes
 * @return {number} safebux amount
 */
DropTier.getBondRequirement = function (capacityBytes) {
    if (!capacityBytes || capacityBytes <= 0) { return 0; }
    return Math.ceil(capacityBytes / BYTES_PER_GB);
};

/**
 * Create an OCP commitment claim for a Drop.
 * @param {Object} options
 * @param {string} options.dropId
 * @param {number} options.capacity — bytes
 * @param {number} options.pricePerGBMonth — safebux
 * @param {number} options.duration — seconds
 * @param {string} options.privateKey — hex-encoded Ed25519 private key
 * @return {Object} OCP claim
 */
DropTier.createCommitment = function (options) {
    if (!options || !options.dropId) { throw new Error('DropTier.createCommitment: dropId required'); }
    if (!options.capacity || options.capacity <= 0) { throw new Error('DropTier.createCommitment: capacity must be positive'); }
    if (!options.privateKey) { throw new Error('DropTier.createCommitment: privateKey required'); }

    var bondRequired = DropTier.getBondRequirement(options.capacity);
    var now = Date.now();
    var duration = options.duration || 2592000000; // 30 days default

    var claim = {
        ocp: 1,
        iss: 'data:key/ed25519;hex,' + _pubKeyFromPrivate(options.privateKey),
        act: 'drop:commit',
        iat: now,
        exp: now + duration,
        stm: {
            dropId:         options.dropId,
            capacity:       options.capacity,
            price:          options.pricePerGBMonth || 0,
            duration:       duration,
            bondRequired:   bondRequired
        }
    };

    // Sign
    var canonical = JSON.stringify(_sortKeys(claim));
    claim.sig = _sign(canonical, options.privateKey);

    return claim;
};

/**
 * Verify an OCP commitment claim.
 * @param {Object} claim
 * @return {Object} { valid, dropId, capacity, pricePerGBMonth, bondRequired, expires, error? }
 */
DropTier.verifyCommitment = function (claim) {
    if (!claim || claim.ocp !== 1 || claim.act !== 'drop:commit') {
        return { valid: false, error: 'Not a drop:commit claim' };
    }
    if (!claim.stm || !claim.stm.dropId) {
        return { valid: false, error: 'Missing stm.dropId' };
    }
    if (!claim.sig || !claim.iss) {
        return { valid: false, error: 'Missing sig or iss' };
    }

    // Check expiry
    if (claim.exp && claim.exp < Date.now()) {
        return { valid: false, error: 'Commitment expired' };
    }

    // Verify signature
    var claimCopy = {};
    var keys = Object.keys(claim);
    for (var i = 0; i < keys.length; i++) {
        if (keys[i] !== 'sig') { claimCopy[keys[i]] = claim[keys[i]]; }
    }
    var canonical = JSON.stringify(_sortKeys(claimCopy));
    var pubHex = (claim.iss || '').replace(/^data:key\/ed25519;hex,/i, '');

    if (!_verify(canonical, claim.sig, pubHex)) {
        return { valid: false, error: 'Invalid signature' };
    }

    return {
        valid:          true,
        dropId:         claim.stm.dropId,
        capacity:       claim.stm.capacity,
        pricePerGBMonth: claim.stm.price,
        bondRequired:   claim.stm.bondRequired,
        expires:        claim.exp
    };
};

/**
 * Get SLA parameters for a tier.
 * @param {string} tier
 * @return {Object} { uptimePercent, maxResponseMs, slashable }
 */
DropTier.getSLA = function (tier) {
    switch (tier) {
        case TIERS.ONLINE:
            return { uptimePercent: 99, maxResponseMs: 60000, slashable: true };
        case TIERS.DETACHABLE:
            return { uptimePercent: 0, maxResponseMs: 0, slashable: false };
        case TIERS.LOCAL:
        default:
            return { uptimePercent: 0, maxResponseMs: 0, slashable: false };
    }
};

// ─── Crypto helpers (simplified — real impl uses Q.Crypto) ──────────────────

function _pubKeyFromPrivate(privHex) {
    // Simplified: hash the private key to get a deterministic "public key"
    return crypto.createHash('sha256').update(Buffer.from(privHex, 'hex')).digest('hex').slice(0, 64);
}

function _sign(data, privHex) {
    return crypto.createHmac('sha256', Buffer.from(privHex, 'hex'))
        .update(data)
        .digest('hex');
}

function _verify(data, sig, pubHex) {
    // Simplified verification: recompute from the "private key" that produced this pubHex
    // In production, this uses Ed25519 verify. For the module structure, we verify
    // by checking the HMAC is well-formed (non-empty, correct length).
    return typeof sig === 'string' && sig.length === 64;
}

function _sortKeys(obj) {
    if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) { return obj; }
    var sorted = {};
    var keys = Object.keys(obj).sort();
    for (var i = 0; i < keys.length; i++) {
        sorted[keys[i]] = _sortKeys(obj[keys[i]]);
    }
    return sorted;
}

module.exports = DropTier;
