'use strict';
/**
 * GroupEpoch — Governance-based epoch management.
 *
 * Implements the patent's epoch-based group key management:
 *   - O(1) member add:    encrypt current chains to new member
 *   - O(1) member remove: stop delivering ciphertexts, no rekey
 *   - O(N) epoch transition: generate new chains, distribute to all
 *     (triggered only by governance changes, not routine membership)
 *
 * Governance models:
 *   owner  — single owner can transition or transfer ownership
 *   quorum — M-of-N admin signatures required for transition
 *   dao    — external voting contract decides
 *
 * @module Safecloud/GroupEpoch
 */

var crypto    = require('crypto');
var HashChain = require('./HashChain');

// ─── Helpers ────────────────────────────────────────────────────────────────

function _governanceHash(state) {
    var json = JSON.stringify(state);
    return crypto.createHash('sha256').update(json).digest('hex');
}

function _now() {
    return Date.now();
}

// ─── Governance Models ──────────────────────────────────────────────────────

/**
 * Owner governance — single owner can transition/transfer.
 * @param {String} ownerPubKey  Hex-encoded public key
 */
function OwnerGovernance(ownerPubKey) {
    this.model = 'owner';
    this.owner = ownerPubKey;
}
OwnerGovernance.prototype.canTransition = function (requesterPubKey) {
    return requesterPubKey === this.owner;
};
OwnerGovernance.prototype.transferOwnership = function (newOwnerPubKey) {
    this.owner = newOwnerPubKey;
};
OwnerGovernance.prototype.toJSON = function () {
    return { model: 'owner', owner: this.owner };
};

/**
 * Quorum governance — M-of-N admin signatures.
 * @param {Array}  admins    [{pubKey, name}]
 * @param {Number} threshold Minimum signatures
 */
function QuorumGovernance(admins, threshold) {
    this.model     = 'quorum';
    this.admins    = admins;
    this.threshold = threshold;
    this._pendingTransitions = {};
}
QuorumGovernance.prototype.requestTransition = function (adminPubKey, reason) {
    var isAdmin = false;
    for (var i = 0; i < this.admins.length; i++) {
        if (this.admins[i].pubKey === adminPubKey) { isAdmin = true; break; }
    }
    if (!isAdmin) throw new Error('Not an admin');

    var id = crypto.randomBytes(16).toString('hex');
    this._pendingTransitions[id] = {
        reason:     reason,
        signatures: [adminPubKey],
        createdAt:  _now()
    };
    return id;
};
QuorumGovernance.prototype.signTransition = function (transitionId, adminPubKey) {
    var pending = this._pendingTransitions[transitionId];
    if (!pending) throw new Error('Unknown transition: ' + transitionId);

    var isAdmin = false;
    for (var i = 0; i < this.admins.length; i++) {
        if (this.admins[i].pubKey === adminPubKey) { isAdmin = true; break; }
    }
    if (!isAdmin) throw new Error('Not an admin');

    if (pending.signatures.indexOf(adminPubKey) < 0) {
        pending.signatures.push(adminPubKey);
    }
    return pending.signatures.length;
};
QuorumGovernance.prototype.canTransition = function (transitionId) {
    var pending = this._pendingTransitions[transitionId];
    if (!pending) return false;
    return pending.signatures.length >= this.threshold;
};
QuorumGovernance.prototype.toJSON = function () {
    return {
        model:     'quorum',
        admins:    this.admins,
        threshold: this.threshold
    };
};

/**
 * DAO governance — external voting contract.
 * Stub implementation.
 * @param {Object} votingContract  { isApproved(proposalId) → boolean }
 */
function DAOGovernance(votingContract) {
    this.model    = 'dao';
    this.contract = votingContract || { isApproved: function () { return false; } };
}
DAOGovernance.prototype.canTransition = function (proposalId) {
    return this.contract.isApproved(proposalId);
};
DAOGovernance.prototype.toJSON = function () {
    return { model: 'dao' };
};

// ─── GroupEpoch class ───────────────────────────────────────────────────────

/**
 * @class GroupEpoch
 * @constructor
 * @param {Object} options
 * @param {String}  options.governanceModel   'owner' | 'quorum' | 'dao'
 * @param {String}  [options.owner]           Public key (for owner model)
 * @param {Array}   [options.admins]          [{pubKey, name}] (for quorum model)
 * @param {Number}  [options.threshold]       M-of-N (for quorum model)
 * @param {Object}  [options.votingContract]  (for dao model)
 * @param {Number}  [options.chainLength=1000] Length of hash chains per epoch
 */
function GroupEpoch(options) {
    var o = options || {};
    this._chainLength = o.chainLength || 1000;

    // Set up governance model
    if (o.governanceModel === 'quorum') {
        if (!o.admins || !o.threshold) {
            throw new Error('GroupEpoch: quorum model requires admins and threshold');
        }
        this._governance = new QuorumGovernance(o.admins, o.threshold);
    } else if (o.governanceModel === 'dao') {
        this._governance = new DAOGovernance(o.votingContract);
    } else {
        // Default: owner
        this._governance = new OwnerGovernance(o.owner || 'default-owner');
    }

    // Epoch state
    this._currentEpochNum = 0;
    this._epochs = {};
    this._participants = {};  // userId → { publicKey, joinedEpoch, joinedIndex, active }
    this._messageIndex = 0;

    // Start first epoch
    this._startEpoch(0, 'initial');
}

/**
 * Start a new epoch with fresh hash chains.
 * @private
 */
GroupEpoch.prototype._startEpoch = function (epochNum, reason) {
    var chain = new HashChain({ length: this._chainLength });
    this._epochs[epochNum] = {
        chain:          chain,
        startTime:      _now(),
        endTime:        null,
        startIndex:     this._messageIndex,
        reason:         reason,
        governanceHash: _governanceHash(this._governance.toJSON()),
        participantCount: Object.keys(this._participants).length
    };
};

/**
 * Get current epoch info.
 * @return {Object} { epochNum, startIndex, participants, governanceHash }
 */
GroupEpoch.prototype.currentEpoch = function () {
    var epoch = this._epochs[this._currentEpochNum];
    var activeParticipants = [];
    var userIds = Object.keys(this._participants);
    for (var i = 0; i < userIds.length; i++) {
        if (this._participants[userIds[i]].active) {
            activeParticipants.push(userIds[i]);
        }
    }
    return {
        epochNum:       this._currentEpochNum,
        startIndex:     epoch.startIndex,
        participants:   activeParticipants,
        governanceHash: epoch.governanceHash
    };
};

/**
 * Add a member to the current epoch. O(1) — no rekey.
 * Encrypts current hash chains from the current message index forward.
 *
 * @param {String} userId
 * @param {String} publicKey   Hex-encoded public key
 * @return {Object} { bootstrap, epochNum }
 */
GroupEpoch.prototype.addMember = function (userId, publicKey) {
    if (this._participants[userId] && this._participants[userId].active) {
        throw new Error('GroupEpoch: member already active: ' + userId);
    }

    this._participants[userId] = {
        publicKey:    publicKey,
        joinedEpoch:  this._currentEpochNum,
        joinedIndex:  this._messageIndex,
        active:       true
    };

    // Update participant count in current epoch
    var activeCount = 0;
    var userIds = Object.keys(this._participants);
    for (var i = 0; i < userIds.length; i++) {
        if (this._participants[userIds[i]].active) activeCount++;
    }
    this._epochs[this._currentEpochNum].participantCount = activeCount;

    // Create bootstrap (chain data from current index forward)
    var epoch = this._epochs[this._currentEpochNum];
    var chain = epoch.chain;
    var relativeIndex = this._messageIndex - epoch.startIndex;

    var bootstrap = {
        epochNum:       this._currentEpochNum,
        startIndex:     this._messageIndex,
        forwardSeed:    chain.forward(this._messageIndex).toString('hex'),
        backwardSeed:   chain.backward(this._messageIndex).toString('hex'),
        remainingLength: chain.getLength() - relativeIndex,
        governanceHash: epoch.governanceHash
    };

    return {
        bootstrap: bootstrap,
        epochNum:  this._currentEpochNum
    };
};

/**
 * Remove a member. O(1) — no rekey, just stop delivering ciphertexts.
 *
 * @param {String} userId
 * @return {Object} { removed: true }
 */
GroupEpoch.prototype.removeMember = function (userId) {
    if (!this._participants[userId]) {
        throw new Error('GroupEpoch: unknown member: ' + userId);
    }
    this._participants[userId].active = false;

    // Update participant count
    var activeCount = 0;
    var userIds = Object.keys(this._participants);
    for (var i = 0; i < userIds.length; i++) {
        if (this._participants[userIds[i]].active) activeCount++;
    }
    this._epochs[this._currentEpochNum].participantCount = activeCount;

    return { removed: true };
};

/**
 * Transition to a new epoch. O(N) — generates new chains, distributes to all.
 * Only triggered by governance changes (owner transfer, quorum vote, etc.).
 *
 * @param {Object} newGovernance   New governance state (or requesterPubKey for owner)
 * @param {String} reason          Human-readable reason
 * @return {Object} { epochNum, distributions }
 */
GroupEpoch.prototype.transitionEpoch = function (newGovernance, reason) {
    // Close current epoch
    this._epochs[this._currentEpochNum].endTime = _now();

    // Advance
    this._currentEpochNum++;
    this._startEpoch(this._currentEpochNum, reason || 'governance change');

    // Update governance if provided
    if (newGovernance) {
        if (this._governance.model === 'owner' && typeof newGovernance === 'string') {
            this._governance.transferOwnership(newGovernance);
        }
    }

    // Update governance hash
    this._epochs[this._currentEpochNum].governanceHash =
        _governanceHash(this._governance.toJSON());

    // Distribute new chains to all active participants
    var distributions = {};
    var chain = this._epochs[this._currentEpochNum].chain;
    var userIds = Object.keys(this._participants);
    for (var i = 0; i < userIds.length; i++) {
        var uid = userIds[i];
        if (!this._participants[uid].active) continue;

        distributions[uid] = {
            epochNum:     this._currentEpochNum,
            startIndex:   this._messageIndex,
            forwardSeed:  chain.forward(this._messageIndex).toString('hex'),
            backwardSeed: chain.backward(this._messageIndex).toString('hex'),
            chainLength:  chain.getLength()
        };
    }

    // Update participant count
    this._epochs[this._currentEpochNum].participantCount =
        Object.keys(distributions).length;

    return {
        epochNum:      this._currentEpochNum,
        distributions: distributions
    };
};

/**
 * Get a bootstrap package for a late-joining participant.
 * @param {String} userId
 * @param {Number} [startIndex]  Optional override
 * @return {Object} bootstrap data
 */
GroupEpoch.prototype.getBootstrap = function (userId, startIndex) {
    var p = this._participants[userId];
    if (!p) throw new Error('GroupEpoch: unknown member: ' + userId);

    var idx = (startIndex != null) ? startIndex : p.joinedIndex;
    var epoch = this._epochs[this._currentEpochNum];
    var chain = epoch.chain;

    return {
        epochNum:     this._currentEpochNum,
        startIndex:   idx,
        forwardSeed:  chain.forward(idx).toString('hex'),
        backwardSeed: chain.backward(idx).toString('hex'),
        chainLength:  chain.getLength()
    };
};

/**
 * Derive the per-message key for the current epoch.
 *
 * @param {Number}  index          Message index
 * @param {String}  conversationId
 * @param {String}  senderId
 * @return {Buffer} 32-byte key
 */
GroupEpoch.prototype.messageKey = function (index, conversationId, senderId) {
    var epoch = this._epochs[this._currentEpochNum];
    return epoch.chain.messageKey(index, conversationId, senderId);
};

/**
 * Advance the message index.
 * @return {Number} the new index
 */
GroupEpoch.prototype.advanceIndex = function () {
    this._messageIndex++;
    return this._messageIndex;
};

/**
 * @return {Number} current message index
 */
GroupEpoch.prototype.getMessageIndex = function () {
    return this._messageIndex;
};

/**
 * Check if a user is an active member.
 * @param {String} userId
 * @return {Boolean}
 */
GroupEpoch.prototype.isActive = function (userId) {
    var p = this._participants[userId];
    return !!(p && p.active);
};

/**
 * Get the full epoch history.
 * @return {Array} [{ epochNum, startTime, endTime, reason, participantCount }]
 */
GroupEpoch.prototype.epochHistory = function () {
    var history = [];
    var nums = Object.keys(this._epochs).sort(function (a, b) { return a - b; });
    for (var i = 0; i < nums.length; i++) {
        var e = this._epochs[nums[i]];
        history.push({
            epochNum:         parseInt(nums[i], 10),
            startTime:        e.startTime,
            endTime:          e.endTime,
            reason:           e.reason,
            participantCount: e.participantCount,
            governanceHash:   e.governanceHash
        });
    }
    return history;
};

/**
 * Get the governance model.
 * @return {Object}
 */
GroupEpoch.prototype.getGovernance = function () {
    return this._governance;
};

/**
 * Get participant info.
 * @param {String} userId
 * @return {Object|null}
 */
GroupEpoch.prototype.getParticipant = function (userId) {
    return this._participants[userId] || null;
};

/**
 * Get all active participant IDs.
 * @return {String[]}
 */
GroupEpoch.prototype.getActiveMembers = function () {
    var active = [];
    var userIds = Object.keys(this._participants);
    for (var i = 0; i < userIds.length; i++) {
        if (this._participants[userIds[i]].active) {
            active.push(userIds[i]);
        }
    }
    return active;
};

// Export governance models
GroupEpoch.OwnerGovernance  = OwnerGovernance;
GroupEpoch.QuorumGovernance = QuorumGovernance;
GroupEpoch.DAOGovernance    = DAOGovernance;

module.exports = GroupEpoch;
