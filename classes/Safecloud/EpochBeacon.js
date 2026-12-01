'use strict';

/**
 * classes/Safecloud/EpochBeacon.js — RANDAO commit/reveal randomness beacon
 *
 * Provides Sybil-resistant DHT position randomization for JetSwarm Mode 2.
 *
 * Protocol per epoch:
 *   1. COMMIT — each Jet generates a 32-byte secret, broadcasts
 *      SHA-256(secret) as its commitment.
 *   2. REVEAL — after all commits are collected (or a timeout), each Jet
 *      broadcasts its secret. Peers verify SHA-256(secret) === commitment.
 *   3. FINALIZE — epochRandomness = XOR of all verified reveals.
 *      Each Jet's DHT position = SHA-256(noisePublicKey ∥ epochRandomness ∥ networkId).
 *
 * An "epoch proof" bundles { epochNum, epochRandomness, commitments, reveals }
 * so any peer can verify the derivation.
 *
 * Jets that commit but do not reveal are excluded from the XOR and marked
 * as non-participants. Tampered reveals (hash mismatch) are rejected and
 * the Jet is marked dishonest.
 *
 * @module Safecloud/EpochBeacon
 */

var crypto = require('crypto');

// ─── Constants ───────────────────────────────────────────────────────────────

var DEFAULT_EPOCH_DURATION_MS = 300000; // 5 minutes
var DEFAULT_NETWORK_ID       = 'safecloud:jet:v1';
var PHASE_IDLE               = 'idle';
var PHASE_COMMIT             = 'commit';
var PHASE_REVEAL             = 'reveal';
var PHASE_FINALIZED          = 'finalized';

// ─── Module state ────────────────────────────────────────────────────────────

var _jetId            = null;
var _networkId        = DEFAULT_NETWORK_ID;
var _epochDurationMs  = DEFAULT_EPOCH_DURATION_MS;
var _epochs           = {};   // epochNum → epoch record
var _initialized      = false;
var _dishonestJets    = {};   // jetId → { epochNum, reason }

/**
 * Epoch record schema:
 * {
 *   epochNum:        Number,
 *   phase:           'idle' | 'commit' | 'reveal' | 'finalized',
 *   commitments:     { jetId: hexString },     // SHA-256(secret)
 *   reveals:         { jetId: hexString },     // raw secret hex
 *   verified:        { jetId: Boolean },       // true if reveal matches commitment
 *   epochRandomness: hexString | null,         // XOR of all verified reveals
 *   startedAt:       Number,
 *   finalizedAt:     Number | null,
 *   mySecret:        Buffer | null,            // this Jet's secret (not shared in proof)
 *   myCommitment:    String | null,            // SHA-256(mySecret)
 *   nonParticipants: [jetId],                  // committed but did not reveal
 * }
 */

// ─── EpochBeacon module ──────────────────────────────────────────────────────

var EpochBeacon = module.exports = {};

/**
 * Initialize the beacon.
 * @param {Object} options
 * @param {string} options.jetId — this Jet's identifier
 * @param {string} [options.networkId] — network identifier
 * @param {number} [options.epochDurationMs] — epoch length in ms (default 300000)
 */
EpochBeacon.init = function (options) {
    if (!options || !options.jetId) {
        throw new Error('EpochBeacon.init: jetId is required');
    }
    _jetId           = options.jetId;
    _networkId       = options.networkId || DEFAULT_NETWORK_ID;
    _epochDurationMs = options.epochDurationMs || DEFAULT_EPOCH_DURATION_MS;
    _epochs          = {};
    _dishonestJets   = {};
    _initialized     = true;
};

/**
 * Start a new epoch — generate this Jet's secret and commitment.
 * @param {number} epochNum
 * @return {Object} { epochNum, commitment, jetId }
 */
EpochBeacon.startEpoch = function (epochNum) {
    if (!_initialized) throw new Error('EpochBeacon: not initialized');
    if (typeof epochNum !== 'number') throw new Error('EpochBeacon.startEpoch: epochNum must be a number');
    if (_epochs[epochNum]) throw new Error('EpochBeacon: epoch ' + epochNum + ' already started');

    var secret = crypto.randomBytes(32);
    var commitment = crypto.createHash('sha256').update(secret).digest('hex');

    _epochs[epochNum] = {
        epochNum:        epochNum,
        phase:           PHASE_COMMIT,
        commitments:     {},
        reveals:         {},
        verified:        {},
        epochRandomness: null,
        startedAt:       Date.now(),
        finalizedAt:     null,
        mySecret:        secret,
        myCommitment:    commitment,
        nonParticipants: []
    };

    // Add own commitment
    _epochs[epochNum].commitments[_jetId] = commitment;

    return {
        epochNum:   epochNum,
        commitment: commitment,
        jetId:      _jetId
    };
};

/**
 * Record a peer's commitment.
 * @param {number} epochNum
 * @param {string} jetId — the committing Jet
 * @param {string} commitment — SHA-256 hex of the peer's secret
 * @return {Object} { accepted: boolean, reason: string|null }
 */
EpochBeacon.addCommitment = function (epochNum, jetId, commitment) {
    if (!_initialized) return { accepted: false, reason: 'not initialized' };

    var epoch = _epochs[epochNum];
    if (!epoch) return { accepted: false, reason: 'unknown epoch' };
    if (epoch.phase !== PHASE_COMMIT) return { accepted: false, reason: 'not in commit phase' };
    if (!jetId || !commitment) return { accepted: false, reason: 'missing jetId or commitment' };
    if (typeof commitment !== 'string' || commitment.length !== 64) {
        return { accepted: false, reason: 'commitment must be 64-char hex' };
    }

    // Reject duplicates
    if (epoch.commitments[jetId]) {
        return { accepted: false, reason: 'duplicate commitment from ' + jetId };
    }

    epoch.commitments[jetId] = commitment;
    return { accepted: true, reason: null };
};

/**
 * Transition epoch to reveal phase. Call after collecting commitments.
 * @param {number} epochNum
 */
EpochBeacon.enterRevealPhase = function (epochNum) {
    var epoch = _epochs[epochNum];
    if (!epoch) throw new Error('EpochBeacon: unknown epoch ' + epochNum);
    if (epoch.phase !== PHASE_COMMIT) throw new Error('EpochBeacon: epoch ' + epochNum + ' not in commit phase');
    epoch.phase = PHASE_REVEAL;
};

/**
 * Get this Jet's secret for the given epoch (to broadcast during reveal).
 * @param {number} epochNum
 * @return {string} hex-encoded secret
 */
EpochBeacon.reveal = function (epochNum) {
    if (!_initialized) throw new Error('EpochBeacon: not initialized');
    var epoch = _epochs[epochNum];
    if (!epoch) throw new Error('EpochBeacon: unknown epoch ' + epochNum);
    if (!epoch.mySecret) throw new Error('EpochBeacon: no secret for epoch ' + epochNum);
    return epoch.mySecret.toString('hex');
};

/**
 * Record a peer's reveal and verify it against their commitment.
 * @param {number} epochNum
 * @param {string} jetId — the revealing Jet
 * @param {string} secret — hex-encoded secret
 * @return {Object} { accepted: boolean, verified: boolean, reason: string|null }
 */
EpochBeacon.addReveal = function (epochNum, jetId, secret) {
    if (!_initialized) return { accepted: false, verified: false, reason: 'not initialized' };

    var epoch = _epochs[epochNum];
    if (!epoch) return { accepted: false, verified: false, reason: 'unknown epoch' };
    if (epoch.phase !== PHASE_REVEAL) return { accepted: false, verified: false, reason: 'not in reveal phase' };
    if (!jetId || !secret) return { accepted: false, verified: false, reason: 'missing jetId or secret' };

    // Must have a commitment
    var commitment = epoch.commitments[jetId];
    if (!commitment) return { accepted: false, verified: false, reason: 'no commitment from ' + jetId };

    // Reject duplicate reveals
    if (epoch.reveals[jetId]) {
        return { accepted: false, verified: false, reason: 'duplicate reveal from ' + jetId };
    }

    // Verify: SHA-256(secret) must equal commitment
    var secretBuf = Buffer.from(secret, 'hex');
    var hash = crypto.createHash('sha256').update(secretBuf).digest('hex');
    var verified = (hash === commitment);

    epoch.reveals[jetId] = secret;
    epoch.verified[jetId] = verified;

    if (!verified) {
        _dishonestJets[jetId] = { epochNum: epochNum, reason: 'reveal hash mismatch' };
    }

    return { accepted: true, verified: verified, reason: verified ? null : 'hash mismatch: tampered reveal' };
};

/**
 * Finalize the epoch — compute epochRandomness from XOR of all verified reveals.
 * Jets that committed but did not reveal are marked as non-participants.
 * @param {number} epochNum
 * @return {Object} { epochRandomness, participantCount, nonParticipants, dishonest }
 */
EpochBeacon.finalize = function (epochNum) {
    if (!_initialized) throw new Error('EpochBeacon: not initialized');
    var epoch = _epochs[epochNum];
    if (!epoch) throw new Error('EpochBeacon: unknown epoch ' + epochNum);
    if (epoch.phase === PHASE_FINALIZED) throw new Error('EpochBeacon: epoch ' + epochNum + ' already finalized');

    // Find non-participants (committed but no verified reveal)
    var commitJets = Object.keys(epoch.commitments);
    var nonParticipants = [];
    var dishonest = [];

    for (var i = 0; i < commitJets.length; i++) {
        var jid = commitJets[i];
        if (!epoch.reveals[jid]) {
            nonParticipants.push(jid);
        } else if (epoch.verified[jid] === false) {
            dishonest.push(jid);
        }
    }
    epoch.nonParticipants = nonParticipants;

    // XOR all verified reveals
    var xorResult = Buffer.alloc(32, 0); // start with 32 zero bytes
    var participantCount = 0;
    var revealJets = Object.keys(epoch.reveals);

    for (var r = 0; r < revealJets.length; r++) {
        var rJid = revealJets[r];
        if (epoch.verified[rJid] !== true) continue; // skip unverified/dishonest
        var revealBuf = Buffer.from(epoch.reveals[rJid], 'hex');
        for (var b = 0; b < 32; b++) {
            xorResult[b] ^= revealBuf[b];
        }
        participantCount++;
    }

    epoch.epochRandomness = xorResult.toString('hex');
    epoch.phase = PHASE_FINALIZED;
    epoch.finalizedAt = Date.now();

    return {
        epochRandomness:  epoch.epochRandomness,
        participantCount: participantCount,
        nonParticipants:  nonParticipants,
        dishonest:        dishonest
    };
};

/**
 * Compute a Jet's DHT node ID for a finalized epoch.
 * nodeId = SHA-256(noisePublicKey ∥ epochRandomness ∥ networkId)
 *
 * @param {number} epochNum
 * @param {string|Buffer} noisePublicKey — hex or Buffer
 * @param {string} [networkId] — override network id
 * @return {string} hex node ID
 */
EpochBeacon.computeNodeId = function (epochNum, noisePublicKey, networkId) {
    var epoch = _epochs[epochNum];
    if (!epoch) throw new Error('EpochBeacon: unknown epoch ' + epochNum);
    if (epoch.phase !== PHASE_FINALIZED) throw new Error('EpochBeacon: epoch ' + epochNum + ' not finalized');

    var keyBuf = Buffer.isBuffer(noisePublicKey) ? noisePublicKey : Buffer.from(noisePublicKey, 'hex');
    var randBuf = Buffer.from(epoch.epochRandomness, 'hex');
    var nid = networkId || _networkId;

    return crypto.createHash('sha256')
        .update(keyBuf)
        .update(randBuf)
        .update(nid)
        .digest('hex');
};

/**
 * Generate an epoch proof that any peer can verify.
 * @param {number} epochNum
 * @return {Object} epoch proof
 */
EpochBeacon.epochProof = function (epochNum) {
    var epoch = _epochs[epochNum];
    if (!epoch) throw new Error('EpochBeacon: unknown epoch ' + epochNum);
    if (epoch.phase !== PHASE_FINALIZED) throw new Error('EpochBeacon: epoch ' + epochNum + ' not finalized');

    // Build ordered commitments and reveals (only verified ones)
    var commitments = [];
    var reveals = [];
    var jetIds = Object.keys(epoch.commitments).sort();

    for (var i = 0; i < jetIds.length; i++) {
        var jid = jetIds[i];
        commitments.push({ jetId: jid, commitment: epoch.commitments[jid] });
        if (epoch.reveals[jid] && epoch.verified[jid] === true) {
            reveals.push({ jetId: jid, secret: epoch.reveals[jid] });
        }
    }

    return {
        epochNum:        epochNum,
        epochRandomness: epoch.epochRandomness,
        commitments:     commitments,
        reveals:         reveals,
        nonParticipants: epoch.nonParticipants || [],
        networkId:       _networkId
    };
};

/**
 * Verify an epoch proof received from a peer.
 * Checks:
 *   1. Each reveal's SHA-256 matches its commitment
 *   2. XOR of all verified reveals equals epochRandomness
 *   3. (Optional) a specific Jet's nodeId is derived correctly
 *
 * @param {Object} proof — { epochNum, epochRandomness, commitments, reveals, networkId }
 * @param {string|Buffer} [noisePublicKey] — if provided, also verify nodeId derivation
 * @param {string} [networkId] — override for nodeId check
 * @return {Object} { valid: boolean, reason: string|null, nodeId: string|null }
 */
EpochBeacon.verifyEpochProof = function (proof, noisePublicKey, networkId) {
    if (!proof) return { valid: false, reason: 'no proof provided', nodeId: null };
    if (!proof.commitments || !proof.reveals) return { valid: false, reason: 'proof missing commitments or reveals', nodeId: null };
    if (!proof.epochRandomness) return { valid: false, reason: 'proof missing epochRandomness', nodeId: null };

    // Build commitment index
    var commitIndex = {};
    for (var c = 0; c < proof.commitments.length; c++) {
        commitIndex[proof.commitments[c].jetId] = proof.commitments[c].commitment;
    }

    // Verify each reveal against its commitment and compute XOR
    var xorResult = Buffer.alloc(32, 0);
    var verifiedCount = 0;

    for (var r = 0; r < proof.reveals.length; r++) {
        var rev = proof.reveals[r];
        var expectedCommitment = commitIndex[rev.jetId];
        if (!expectedCommitment) {
            return { valid: false, reason: 'reveal from ' + rev.jetId + ' has no matching commitment', nodeId: null };
        }

        var secretBuf = Buffer.from(rev.secret, 'hex');
        var hash = crypto.createHash('sha256').update(secretBuf).digest('hex');
        if (hash !== expectedCommitment) {
            return { valid: false, reason: 'reveal from ' + rev.jetId + ' does not match commitment', nodeId: null };
        }

        for (var b = 0; b < 32; b++) {
            xorResult[b] ^= secretBuf[b];
        }
        verifiedCount++;
    }

    // Check computed randomness matches claimed
    var computedRandomness = xorResult.toString('hex');
    if (computedRandomness !== proof.epochRandomness) {
        return { valid: false, reason: 'computed epochRandomness does not match proof', nodeId: null };
    }

    // Optionally verify a nodeId derivation
    var nodeId = null;
    if (noisePublicKey) {
        var keyBuf = Buffer.isBuffer(noisePublicKey) ? noisePublicKey : Buffer.from(noisePublicKey, 'hex');
        var nid = networkId || proof.networkId || _networkId;
        nodeId = crypto.createHash('sha256')
            .update(keyBuf)
            .update(xorResult)
            .update(nid)
            .digest('hex');
    }

    return { valid: true, reason: null, nodeId: nodeId };
};

/**
 * Get the current state of an epoch.
 * @param {number} epochNum
 * @return {Object|null}
 */
EpochBeacon.currentEpoch = function (epochNum) {
    var epoch = _epochs[epochNum];
    if (!epoch) return null;

    return {
        epochNum:        epoch.epochNum,
        phase:           epoch.phase,
        commitmentCount: Object.keys(epoch.commitments).length,
        revealCount:     Object.keys(epoch.reveals).length,
        verifiedCount:   Object.keys(epoch.verified).filter(function (k) { return epoch.verified[k] === true; }).length,
        epochRandomness: epoch.epochRandomness,
        startedAt:       epoch.startedAt,
        finalizedAt:     epoch.finalizedAt,
        nonParticipants: epoch.nonParticipants || []
    };
};

/**
 * Check if a Jet has been marked dishonest.
 * @param {string} jetId
 * @return {Object|null} { epochNum, reason } or null
 */
EpochBeacon.isDishonest = function (jetId) {
    return _dishonestJets[jetId] || null;
};

/**
 * Get all dishonest jets.
 * @return {Object} jetId → { epochNum, reason }
 */
EpochBeacon.dishonestJets = function () {
    return JSON.parse(JSON.stringify(_dishonestJets));
};

/**
 * Get diagnostics.
 * @return {Object}
 */
EpochBeacon.stats = function () {
    var epochNums = Object.keys(_epochs);
    return {
        initialized:    _initialized,
        jetId:          _jetId,
        networkId:      _networkId,
        epochCount:     epochNums.length,
        epochs:         epochNums.map(function (n) {
            var e = _epochs[n];
            return {
                epochNum:        e.epochNum,
                phase:           e.phase,
                commitments:     Object.keys(e.commitments).length,
                reveals:         Object.keys(e.reveals).length,
                epochRandomness: e.epochRandomness ? e.epochRandomness.slice(0, 16) + '…' : null
            };
        }),
        dishonestCount: Object.keys(_dishonestJets).length
    };
};

/**
 * Reset module state (for testing).
 */
EpochBeacon.reset = function () {
    _jetId           = null;
    _networkId       = DEFAULT_NETWORK_ID;
    _epochDurationMs = DEFAULT_EPOCH_DURATION_MS;
    _epochs          = {};
    _dishonestJets   = {};
    _initialized     = false;
};
