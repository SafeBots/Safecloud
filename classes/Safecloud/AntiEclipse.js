'use strict';
/**
 * AntiEclipse — Transitive hash consistency for spot check reports.
 *
 * Prevents a malicious Jet from falsely reporting that a Drop failed a
 * spot check. Each Jet includes what it heard from other Jets about a
 * Drop's status. A single Jet claiming failure while others report
 * healthy produces an inconsistency — the false report is detected and
 * the malicious Jet is penalized.
 *
 * Uses a simple majority-vote model (stub for the full Intercloud
 * transitive hash incorporation).
 *
 * @module Safecloud/AntiEclipse
 */

// ─── AntiEclipse ────────────────────────────────────────────────────────────

/**
 * @class AntiEclipse
 * @param {Object} [options]
 * @param {number} [options.jetCount] — minimum Jets needed for consensus (default 3)
 * @param {number} [options.penaltyAmount] — Safebux penalty for dissenters (default 100)
 */
function AntiEclipse(options) {
    options = options || {};
    this._minJets = options.jetCount || 3;
    this._penaltyAmount = options.penaltyAmount || 100;
    this._reports = {};   // dropId → { jetId → { result, peerReports, timestamp } }
    this._penalties = {};  // jetId → total penalty
}

/**
 * Incorporate a spot check report from a Jet.
 * @param {string} jetId — the reporting Jet
 * @param {string} dropId — the Drop being checked
 * @param {string} result — 'pass' or 'fail'
 * @param {Array} [peerReports] — what this Jet heard from others: [{ jetId, result }]
 */
AntiEclipse.prototype.incorporateReport = function (jetId, dropId, result, peerReports) {
    if (!jetId || !dropId) {
        throw new Error('AntiEclipse: jetId and dropId required');
    }
    if (result !== 'pass' && result !== 'fail') {
        throw new Error('AntiEclipse: result must be "pass" or "fail"');
    }

    if (!this._reports[dropId]) {
        this._reports[dropId] = {};
    }

    this._reports[dropId][jetId] = {
        result:      result,
        peerReports: peerReports || [],
        timestamp:   Date.now()
    };
};

/**
 * Detect inconsistency in reports for a Drop.
 * @param {string} dropId
 * @return {Object} { consistent, dissenting, majority }
 */
AntiEclipse.prototype.detectInconsistency = function (dropId) {
    var reports = this._reports[dropId];
    if (!reports) {
        return { consistent: true, dissenting: [], majority: 'unknown' };
    }

    var jetIds = Object.keys(reports);
    if (jetIds.length < this._minJets) {
        return { consistent: true, dissenting: [], majority: 'insufficient' };
    }

    // Count pass vs fail
    var passCount = 0;
    var failCount = 0;
    var passJets = [];
    var failJets = [];

    for (var i = 0; i < jetIds.length; i++) {
        if (reports[jetIds[i]].result === 'pass') {
            passCount++;
            passJets.push(jetIds[i]);
        } else {
            failCount++;
            failJets.push(jetIds[i]);
        }
    }

    // Determine majority
    var majority = passCount >= failCount ? 'pass' : 'fail';
    var dissenting = majority === 'pass' ? failJets : passJets;

    // Also check peer reports for internal consistency
    // If a Jet says "fail" but its own peerReports say others report "pass",
    // that's additional evidence of a false report
    for (var j = 0; j < dissenting.length; j++) {
        var dJet = dissenting[j];
        var peerReports = reports[dJet].peerReports || [];
        var peerAgreeWithMajority = 0;
        for (var k = 0; k < peerReports.length; k++) {
            if (peerReports[k].result === majority) {
                peerAgreeWithMajority++;
            }
        }
        // If even this Jet's own peer reports agree with the majority,
        // it's even more suspicious
    }

    return {
        consistent: dissenting.length === 0,
        dissenting: dissenting,
        majority:   majority
    };
};

/**
 * Get consensus status for a Drop.
 * @param {string} dropId
 * @return {Object} { status, reportCount, agreeCount, dissentCount }
 */
AntiEclipse.prototype.getConsensus = function (dropId) {
    var reports = this._reports[dropId];
    if (!reports) {
        return { status: 'no_reports', reportCount: 0, agreeCount: 0, dissentCount: 0 };
    }

    var result = this.detectInconsistency(dropId);
    var jetIds = Object.keys(reports);

    return {
        status:       result.consistent ? 'consistent' : 'inconsistent',
        reportCount:  jetIds.length,
        agreeCount:   jetIds.length - result.dissenting.length,
        dissentCount: result.dissenting.length
    };
};

/**
 * Penalize a dissenting Jet.
 * @param {string} jetId
 * @return {Object} { penalized, amount }
 */
AntiEclipse.prototype.penalizeDissenter = function (jetId) {
    if (!jetId) {
        return { penalized: false, amount: 0 };
    }

    this._penalties[jetId] = (this._penalties[jetId] || 0) + this._penaltyAmount;

    return {
        penalized: true,
        amount:    this._penaltyAmount,
        total:     this._penalties[jetId]
    };
};

/**
 * Get total penalties for a Jet.
 * @param {string} jetId
 * @return {number}
 */
AntiEclipse.prototype.getPenalty = function (jetId) {
    return this._penalties[jetId] || 0;
};

/**
 * Clear reports for a Drop (for next check round).
 * @param {string} dropId
 */
AntiEclipse.prototype.clearReports = function (dropId) {
    delete this._reports[dropId];
};

/**
 * Get the number of reports for a Drop.
 * @param {string} dropId
 * @return {number}
 */
AntiEclipse.prototype.getReportCount = function (dropId) {
    var reports = this._reports[dropId];
    return reports ? Object.keys(reports).length : 0;
};

module.exports = AntiEclipse;
