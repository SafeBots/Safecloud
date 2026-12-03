'use strict';
/**
 * SpotCheck — Challenge/verify/slash for Drop health monitoring.
 *
 * Jets periodically challenge random CIDs on each Drop. The Drop must
 * return HMAC(chunk, nonce) within 60 seconds to prove possession.
 *
 * Slashing schedule:
 *   1st failure: warning, no slash
 *   2nd within 1 hour: 1% of bond
 *   3rd within 1 hour: 5%, status → 'degraded'
 *   Continued: 5% per failure, 'unreliable' after 20% total
 *   24 hours clean: reset counter
 *
 * @module Safecloud/SpotCheck
 */

var crypto = require('crypto');

// ─── Constants ──────────────────────────────────────────────────────────────

var CHALLENGE_TIMEOUT_MS = 60000;       // 60 seconds
var FAILURE_WINDOW_MS    = 3600000;     // 1 hour
var CLEAN_WINDOW_MS      = 86400000;    // 24 hours
var DEGRADED_THRESHOLD   = 0.20;        // 20% total slashed → unreliable

// ─── SpotCheck ──────────────────────────────────────────────────────────────

/**
 * @class SpotCheck
 * @param {Object} [options]
 * @param {Object} [options.drops] — initial drop state map: dropId → { bond, ... }
 */
function SpotCheck(options) {
    options = options || {};
    this._drops = {};

    // Initialize from provided drops
    if (options.drops) {
        var ids = Object.keys(options.drops);
        for (var i = 0; i < ids.length; i++) {
            var d = options.drops[ids[i]];
            this._drops[ids[i]] = {
                bond:           d.bond || 0,
                failureCount:   d.failureCount || 0,
                totalSlashed:   d.totalSlashed || 0,
                lastCheck:      d.lastCheck || 0,
                lastFailure:    d.lastFailure || 0,
                status:         d.status || 'healthy',
                failures:       d.failures || []  // timestamps of recent failures
            };
        }
    }

    this._pendingChallenges = {}; // challengeId → { dropId, cid, nonce, deadline }
}

/**
 * Register a Drop for monitoring.
 * @param {string} dropId
 * @param {number} bond — Safebux bond amount
 */
SpotCheck.prototype.registerDrop = function (dropId, bond) {
    this._drops[dropId] = {
        bond:           bond || 0,
        failureCount:   0,
        totalSlashed:   0,
        lastCheck:      0,
        lastFailure:    0,
        status:         'healthy',
        failures:       []
    };
};

/**
 * Issue a challenge to a Drop.
 * @param {string} dropId
 * @param {string} cid — the CID to challenge
 * @return {Object} { challengeId, nonce, deadline }
 */
SpotCheck.prototype.challenge = function (dropId, cid) {
    if (!this._drops[dropId]) {
        throw new Error('SpotCheck: unknown dropId ' + dropId);
    }

    var nonce = crypto.randomBytes(32);
    var deadline = Date.now() + CHALLENGE_TIMEOUT_MS;
    var challengeId = crypto.randomBytes(16).toString('hex');

    this._pendingChallenges[challengeId] = {
        dropId:   dropId,
        cid:      cid,
        nonce:    nonce,
        deadline: deadline
    };

    return {
        challengeId: challengeId,
        nonce:       nonce,
        deadline:    deadline
    };
};

/**
 * Verify a Drop's response to a challenge.
 * @param {Buffer} chunk — the actual chunk data
 * @param {Buffer} nonce — the challenge nonce
 * @param {string} expectedCid — expected SHA-256 CID of the chunk
 * @return {boolean}
 */
SpotCheck.prototype.verify = function (chunk, nonce, expectedCid) {
    if (!Buffer.isBuffer(chunk) || !Buffer.isBuffer(nonce)) { return false; }
    if (!expectedCid) { return false; }

    // Verify the chunk matches the expected CID
    var actualCid = crypto.createHash('sha256').update(chunk).digest('hex');
    if (actualCid !== expectedCid) { return false; }

    // The HMAC is verifiable (proves the Drop computed it from the real chunk + nonce)
    // In production, the Drop sends HMAC(chunk, nonce) and the Jet verifies.
    // Here we just confirm the chunk is authentic.
    return true;
};

/**
 * Record the result of a spot check.
 * @param {string} dropId
 * @param {boolean} passed
 * @return {Object} { failureCount, slashAmount, status, warning }
 */
SpotCheck.prototype.recordResult = function (dropId, passed) {
    var drop = this._drops[dropId];
    if (!drop) { throw new Error('SpotCheck: unknown dropId ' + dropId); }

    var now = Date.now();
    drop.lastCheck = now;

    if (passed) {
        // Check if we should reset after clean window
        this.resetOnCleanWindow(dropId);
        return {
            failureCount: drop.failureCount,
            slashAmount:  0,
            status:       drop.status,
            warning:      false
        };
    }

    // Failed — record failure
    drop.failureCount++;
    drop.lastFailure = now;

    // Prune old failures outside the window
    drop.failures.push(now);
    drop.failures = drop.failures.filter(function (t) {
        return now - t < FAILURE_WINDOW_MS;
    });

    var recentFailures = drop.failures.length;
    var slashAmount = 0;
    var warning = false;

    if (recentFailures === 1) {
        // 1st failure: warning only
        warning = true;
    } else if (recentFailures === 2) {
        // 2nd within 1 hour: 1% of current bond
        slashAmount = Math.ceil(drop.bond * 0.01);
    } else {
        // 3rd+: 5% of current bond each
        slashAmount = Math.ceil(drop.bond * 0.05);
    }

    if (slashAmount > 0) {
        drop.totalSlashed += slashAmount;
        drop.bond = Math.max(0, drop.bond - slashAmount);
    }

    // Status transitions
    if (recentFailures >= 3) {
        drop.status = 'degraded';
    }
    if (drop.bond > 0 && drop.totalSlashed / (drop.totalSlashed + drop.bond) >= DEGRADED_THRESHOLD) {
        drop.status = 'unreliable';
    }
    if (drop.bond <= 0) {
        drop.status = 'unreliable';
    }

    return {
        failureCount: drop.failureCount,
        slashAmount:  slashAmount,
        status:       drop.status,
        warning:      warning
    };
};

/**
 * Get health info for a Drop.
 * @param {string} dropId
 * @return {Object} { status, failureCount, totalSlashed, bondRemaining, lastCheck }
 */
SpotCheck.prototype.getDropHealth = function (dropId) {
    var drop = this._drops[dropId];
    if (!drop) { return null; }

    return {
        status:        drop.status,
        failureCount:  drop.failureCount,
        totalSlashed:  drop.totalSlashed,
        bondRemaining: drop.bond,
        lastCheck:     drop.lastCheck
    };
};

/**
 * Reset failure counter if 24 hours have passed since last failure.
 * @param {string} dropId
 * @return {boolean} true if reset occurred
 */
SpotCheck.prototype.resetOnCleanWindow = function (dropId) {
    var drop = this._drops[dropId];
    if (!drop) { return false; }

    var now = Date.now();
    if (drop.lastFailure > 0 && now - drop.lastFailure >= CLEAN_WINDOW_MS) {
        drop.failureCount = 0;
        drop.failures = [];
        if (drop.bond > 0) {
            drop.status = 'healthy';
        }
        return true;
    }
    return false;
};

module.exports = SpotCheck;
