'use strict';
/**
 * RestoreRequest — Urgent chunk retrieval with cascade and slashing.
 *
 * When a user needs data:
 *   1. Client sends restore request to Jet with CIDs needed
 *   2. Jet routes to primary Drop(s) — 5-minute deadline
 *   3. Failed Drop: 10% bond slashed immediately
 *   4. Cascade to secondary Drops (replication factor)
 *   5. 1-hour final timeout: full bond for those CIDs slashed
 *
 * @module Safecloud/RestoreRequest
 */

var crypto = require('crypto');

// ─── Constants ──────────────────────────────────────────────────────────────

var PRIMARY_TIMEOUT_MS = 300000;    // 5 minutes
var FINAL_TIMEOUT_MS   = 3600000;   // 1 hour
var PRIMARY_SLASH_RATE = 0.10;      // 10% of bond on primary timeout
var FINAL_SLASH_RATE   = 1.00;      // 100% of bond on final timeout

// ─── RestoreRequest ─────────────────────────────────────────────────────────

/**
 * @class RestoreRequest
 * @param {Object} [options]
 * @param {Object} [options.drops] — drop registry: dropId → { bond }
 * @param {number} [options.replicationFactor] — default 3
 */
function RestoreRequest(options) {
    options = options || {};
    this._drops = options.drops || {};
    this._replicationFactor = options.replicationFactor || 3;
    this._requests = {};
}

/**
 * Create a restore request.
 * @param {Array} cids — array of CID strings needed
 * @param {Object} primaryDrops — map: cid → [dropId] (primary Drops for each CID)
 * @return {Object} { requestId, deadline, drops }
 */
RestoreRequest.prototype.create = function (cids, primaryDrops) {
    if (!cids || !cids.length) {
        throw new Error('RestoreRequest.create: cids required');
    }

    var requestId = crypto.randomBytes(16).toString('hex');
    var now = Date.now();

    var drops = {};
    var allDropIds = {};
    for (var i = 0; i < cids.length; i++) {
        var cid = cids[i];
        drops[cid] = (primaryDrops && primaryDrops[cid]) || [];
        for (var j = 0; j < drops[cid].length; j++) {
            allDropIds[drops[cid][j]] = true;
        }
    }

    this._requests[requestId] = {
        cids:          cids,
        drops:         drops,
        resolved:      {},       // cid → true
        failed:        {},       // dropId → true
        cascaded:      {},       // cid → [dropId]
        slashed:       {},       // dropId → amount
        createdAt:     now,
        deadline:      now + PRIMARY_TIMEOUT_MS,
        finalDeadline: now + FINAL_TIMEOUT_MS
    };

    return {
        requestId: requestId,
        deadline:  now + PRIMARY_TIMEOUT_MS,
        drops:     drops
    };
};

/**
 * Record a Drop's response with chunks.
 * @param {string} requestId
 * @param {string} dropId
 * @param {Array} chunks — array of CID strings the Drop provided
 * @return {Object} { resolved, pending }
 */
RestoreRequest.prototype.onDropResponse = function (requestId, dropId, chunks) {
    var req = this._requests[requestId];
    if (!req) { throw new Error('RestoreRequest: unknown requestId ' + requestId); }

    for (var i = 0; i < chunks.length; i++) {
        if (req.cids.indexOf(chunks[i]) !== -1) {
            req.resolved[chunks[i]] = true;
        }
    }

    var resolved = [];
    var pending = [];
    for (var j = 0; j < req.cids.length; j++) {
        if (req.resolved[req.cids[j]]) {
            resolved.push(req.cids[j]);
        } else {
            pending.push(req.cids[j]);
        }
    }

    return { resolved: resolved, pending: pending };
};

/**
 * Check for timed-out Drops and apply slashing.
 * @param {string} requestId
 * @param {number} [now] — current time (for testing)
 * @return {Object} { timedOut, slashAmount, cascadeTo }
 */
RestoreRequest.prototype.checkTimeout = function (requestId, now) {
    var req = this._requests[requestId];
    if (!req) { throw new Error('RestoreRequest: unknown requestId ' + requestId); }

    now = now || Date.now();
    var timedOut = [];
    var totalSlash = 0;
    var cascadeTo = {};

    // Check primary deadline
    if (now >= req.deadline) {
        // Find unresolved CIDs and their Drops
        for (var i = 0; i < req.cids.length; i++) {
            var cid = req.cids[i];
            if (req.resolved[cid]) { continue; }

            var primaryDrops = req.drops[cid] || [];
            for (var j = 0; j < primaryDrops.length; j++) {
                var dropId = primaryDrops[j];
                if (!req.failed[dropId]) {
                    req.failed[dropId] = true;
                    timedOut.push(dropId);

                    // Slash 10% of bond
                    var bond = (this._drops[dropId] && this._drops[dropId].bond) || 0;
                    var slash = Math.ceil(bond * PRIMARY_SLASH_RATE);
                    if (slash > 0) {
                        req.slashed[dropId] = (req.slashed[dropId] || 0) + slash;
                        totalSlash += slash;
                        if (this._drops[dropId]) {
                            this._drops[dropId].bond = Math.max(0, this._drops[dropId].bond - slash);
                        }
                    }
                }
            }

            // Cascade: for unresolved CIDs, we'd look up secondary Drops
            // (in production, the Jet knows the replication map)
            req.cascaded[cid] = req.cascaded[cid] || [];
        }
    }

    // Check final deadline
    if (now >= req.finalDeadline) {
        for (var k = 0; k < req.cids.length; k++) {
            var cidF = req.cids[k];
            if (req.resolved[cidF]) { continue; }

            var failedDrops = req.drops[cidF] || [];
            for (var m = 0; m < failedDrops.length; m++) {
                var dId = failedDrops[m];
                var remainingBond = (this._drops[dId] && this._drops[dId].bond) || 0;
                if (remainingBond > 0) {
                    req.slashed[dId] = (req.slashed[dId] || 0) + remainingBond;
                    totalSlash += remainingBond;
                    if (this._drops[dId]) {
                        this._drops[dId].bond = 0;
                    }
                }
            }
        }
    }

    return {
        timedOut:    timedOut,
        slashAmount: totalSlash,
        cascadeTo:   req.cascaded
    };
};

/**
 * Get progress of a restore request.
 * @param {string} requestId
 * @return {Object} { total, resolved, pending, failed, cascaded }
 */
RestoreRequest.prototype.getProgress = function (requestId) {
    var req = this._requests[requestId];
    if (!req) { return null; }

    var resolved = 0;
    var pending = 0;
    for (var i = 0; i < req.cids.length; i++) {
        if (req.resolved[req.cids[i]]) { resolved++; }
        else { pending++; }
    }

    return {
        total:    req.cids.length,
        resolved: resolved,
        pending:  pending,
        failed:   Object.keys(req.failed).length,
        cascaded: Object.keys(req.cascaded).length
    };
};

/**
 * Check if a restore request is complete.
 * @param {string} requestId
 * @return {boolean}
 */
RestoreRequest.prototype.isComplete = function (requestId) {
    var req = this._requests[requestId];
    if (!req) { return false; }

    for (var i = 0; i < req.cids.length; i++) {
        if (!req.resolved[req.cids[i]]) { return false; }
    }
    return true;
};

module.exports = RestoreRequest;
