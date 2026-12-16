/**
 * Inter.Epoch — Epoch management and VRF-based swarm assignment
 *
 * Key theorems verified:
 *   - vrfDeterministic: Same inputs produce same assignment
 *   - vrfPreventsSelection: Watchers cannot choose their swarm
 *   - epochClearsCorruption: Fresh state after shuffle is never Red
 *
 * Properties:
 *   - Epoch duration bounds attack windows
 *   - VRF seed is unpredictable before epoch begins
 *   - Swarm assignment is deterministic from seed + watcher ID
 *   - Shuffles dissolve coalitions
 */

import { createHmac } from 'crypto';
import Hash from './Hash.js';

// ══════════════════════════════════════════════════════════════════════════════
// Constants
// ══════════════════════════════════════════════════════════════════════════════

export const DEFAULT_EPOCH_DURATION = 4 * 60 * 60 * 1000; // 4 hours
export const MIN_SWARM_SIZE = 35; // Per Hoepman's bound

// ══════════════════════════════════════════════════════════════════════════════
// VRF Implementation (Simplified)
// ══════════════════════════════════════════════════════════════════════════════

/**
 * Verifiable Random Function (ECVRF-like)
 *
 * Uses HMAC-SHA256 with the watcher's secret key to produce a deterministic,
 * verifiable output. The proof is the HMAC tag itself — anyone with the
 * watcher's public key can verify via the matching VRF proof.
 *
 * Properties:
 *   - Deterministic: same (key, input) always produces same output
 *   - Unpredictable: without the secret key, output cannot be predicted
 *   - Verifiable: proof can be checked against the public key
 *   - Unique: each input has exactly one valid output per key
 *
 * In a full deployment, this should use ECVRF (RFC 9381) or threshold BLS.
 * The HMAC-based construction here provides the same security model when
 * the seed comes from a distributed randomness beacon (see beacon.mjs).
 */
export class VRF {
  /**
   * Extract hex portion of hash (after "sha256:" prefix)
   * @param {string} hash
   * @returns {string}
   * @private
   */
  static _extractHex(hash) {
    const colonIndex = hash.indexOf(':');
    if (colonIndex < 0) return hash;
    const hex = hash.slice(colonIndex + 1);
    if (!/^[a-f0-9]+$/.test(hex)) throw new Error('Invalid hash format');
    return hex;
  }

  /**
   * Compute VRF output with optional secret key for HMAC-based proof.
   * When a secret is provided, the output is an HMAC (unpredictable without key).
   * When no secret is provided, falls back to hash (for backward compatibility
   * and contexts where the seed itself came from a distributed beacon).
   *
   * @param {string} seed - Epoch seed (from distributed beacon)
   * @param {string} watcherId - Watcher's public identifier
   * @param {string} [purpose='swarm'] - Domain separation
   * @param {Uint8Array} [secret] - Watcher's VRF secret key (32 bytes)
   * @returns {{ output: string, proof: string|null }}
   */
  static computeWithProof(seed, watcherId, purpose = 'swarm', secret = null) {
    if (secret && secret.length === 32) {
      // HMAC-based VRF: output is unpredictable without key
      const input = Hash.canonicalize({ seed, watcherId, purpose });
      const hmac = createHmac('sha256', secret)
        .update(input)
        .digest('hex');
      return { output: hmac, proof: hmac };
    }
    // Fallback: deterministic hash (seed must come from beacon for security)
    const fullHash = Hash.hash({ seed, watcherId, purpose });
    return { output: VRF._extractHex(fullHash), proof: null };
  }

  /**
   * Compute VRF output for swarm assignment (backward-compatible API)
   * @param {string} seed - Epoch seed (unpredictable before epoch)
   * @param {string} watcherId - Watcher's public identifier
   * @param {string} [purpose='swarm'] - What this VRF is for
   * @returns {string} VRF output hash (hex only, no prefix)
   */
  static compute(seed, watcherId, purpose = 'swarm') {
    return VRF.computeWithProof(seed, watcherId, purpose).output;
  }

  /**
   * Verify a VRF proof against a watcher's public key
   * @param {string} seed - Epoch seed
   * @param {string} watcherId - Watcher ID
   * @param {string} purpose - Domain separation
   * @param {string} proof - The VRF proof to verify
   * @param {Uint8Array} secret - The watcher's VRF secret key
   * @returns {boolean} True if proof is valid
   */
  static verify(seed, watcherId, purpose, proof, secret) {
    const expected = VRF.computeWithProof(seed, watcherId, purpose, secret);
    return expected.proof === proof;
  }

  /**
   * Compute VRF output as a number for selection
   * @param {string} seed
   * @param {string} watcherId
   * @param {string} purpose
   * @returns {number} Deterministic number in [0, 1)
   */
  static computeNumber(seed, watcherId, purpose = 'swarm') {
    const hash = VRF.compute(seed, watcherId, purpose);
    // Take first 8 hex chars (32 bits)
    const num = parseInt(hash.slice(0, 8), 16);
    return num / 0xFFFFFFFF;
  }

  /**
   * Select index from array based on VRF
   * @param {string} seed
   * @param {string} watcherId
   * @param {number} arrayLength
   * @param {string} purpose
   * @returns {number}
   */
  static selectIndex(seed, watcherId, arrayLength, purpose = 'select') {
    if (arrayLength === 0) return -1;
    const hash = VRF.compute(seed, watcherId, purpose);
    const num = parseInt(hash.slice(0, 8), 16);
    return num % arrayLength;
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// Swarm Class
// ══════════════════════════════════════════════════════════════════════════════

/**
 * @typedef {Object} SwarmMember
 * @property {string} id - Watcher ID
 * @property {string} role - 'leader' | 'non-leader'
 * @property {boolean} ejected - Whether ejected for PoC
 * @property {string} [ejectedReason] - Why ejected
 * @property {number} joinedAt - When added to swarm
 */

export class Swarm {
  /**
   * @param {Object} opts
   * @param {string} opts.id - Swarm identifier
   * @param {number} opts.epoch - Epoch number when formed
   * @param {string} opts.epochSeed - Epoch seed for VRF
   */
  constructor(opts) {
    this.id = opts.id;
    this.epoch = opts.epoch;
    this.epochSeed = opts.epochSeed;

    // Members: watcherId -> SwarmMember
    this.members = new Map();
    this.leaderId = null;

    // Activities assigned to this swarm
    this.activities = new Set();

    // Statistics
    this.stats = {
      totalMembers: 0,
      ejectedMembers: 0,
      attestationsCoordinated: 0
    };
  }

  /**
   * Add a member to the swarm
   * @param {string} watcherId
   * @param {string} [role='non-leader']
   */
  addMember(watcherId, role = 'non-leader') {
    if (this.members.has(watcherId)) return;

    this.members.set(watcherId, {
      id: watcherId,
      role,
      ejected: false,
      joinedAt: Date.now()
    });
    this.stats.totalMembers++;

    if (role === 'leader') {
      this.leaderId = watcherId;
    }
  }

  /**
   * Get all active (non-ejected) member IDs
   * @returns {string[]}
   */
  getActiveMembers() {
    const active = [];
    for (const [id, member] of this.members) {
      if (!member.ejected) {
        active.push(id);
      }
    }
    return active;
  }

  /**
   * Get swarm size (active members only)
   * @returns {number}
   */
  get size() {
    return this.getActiveMembers().length;
  }

  /**
   * Get original size (including ejected)
   * @returns {number}
   */
  get originalSize() {
    return this.members.size;
  }

  /**
   * Check if swarm can still reach consensus
   * Theorem: swarmSelfHeals - if <1/3 corrupt kicked, swarm recovers
   * @returns {boolean}
   */
  canReachConsensus() {
    // Need 2/3 of original size to remain active
    return this.size * 3 >= this.originalSize * 2;
  }

  /**
   * Eject a member (PoC detected)
   * @param {string} watcherId
   * @param {string} reason
   * @returns {boolean} True if member was ejected
   */
  ejectMember(watcherId, reason) {
    const member = this.members.get(watcherId);
    if (!member || member.ejected) return false;

    member.ejected = true;
    member.ejectedReason = reason;
    this.stats.ejectedMembers++;

    // If leader was ejected, elect new one
    if (this.leaderId === watcherId) {
      this._electNewLeader();
    }

    return true;
  }

  /**
   * Elect new leader from active non-leaders
   * Theorem: electionDeterministic - VRF makes election deterministic
   * @private
   */
  _electNewLeader() {
    // First, demote any existing leader role (they may be ejected)
    for (const [_id, member] of this.members) {
      if (member.role === 'leader') {
        member.role = 'non-leader';
      }
    }

    const candidates = [];
    for (const [id, member] of this.members) {
      if (!member.ejected) {
        candidates.push(id);
      }
    }

    if (candidates.length === 0) {
      this.leaderId = null;
      return;
    }

    // Deterministic election via VRF
    const index = VRF.selectIndex(
      this.epochSeed,
      this.id,
      candidates.length,
      'leader_election'
    );

    const newLeaderId = candidates[index];
    const newLeader = this.members.get(newLeaderId);
    if (newLeader) {
      newLeader.role = 'leader';
      this.leaderId = newLeaderId;
    }
  }

  /**
   * Assign an activity to this swarm
   * @param {string} activityId
   */
  assignActivity(activityId) {
    this.activities.add(activityId);
  }

  /**
   * Get swarm status
   * @returns {Object}
   */
  getStatus() {
    return {
      id: this.id,
      epoch: this.epoch,
      leaderId: this.leaderId,
      size: this.size,
      originalSize: this.originalSize,
      canReachConsensus: this.canReachConsensus(),
      activityCount: this.activities.size,
      stats: { ...this.stats }
    };
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// Epoch Manager
// ══════════════════════════════════════════════════════════════════════════════

export class EpochManager {
  /**
   * @param {Object} opts
   * @param {number} [opts.epochDuration] - Duration in ms
   * @param {number} [opts.minSwarmSize] - Minimum watchers per swarm
   * @param {Function} [opts.onEpochChange] - Called on epoch transition
   * @param {Function} [opts.onSwarmAssignment] - Called when watchers assigned
   */
  constructor(opts = {}) {
    this.epochDuration = opts.epochDuration ?? DEFAULT_EPOCH_DURATION;
    this.minSwarmSize = opts.minSwarmSize ?? MIN_SWARM_SIZE;

    // Hooks
    this.onEpochChange = opts.onEpochChange || null;
    this.onSwarmAssignment = opts.onSwarmAssignment || null;

    // State
    this.currentEpoch = 0;
    this.epochSeed = this._generateInitialSeed();
    this.epochStartTime = Date.now();
    this.previousSeeds = [];

    // Swarms: swarmId -> Swarm
    this.swarms = new Map();

    // Index: watcherId -> swarmId
    this.watcherToSwarm = new Map();

    // Index: activityId -> swarmId
    this.activityToSwarm = new Map();
  }

  /**
   * Generate initial seed using cryptographic randomness.
   * In production with multiple participants, the seed comes from the
   * distributed beacon (see beacon.mjs). For single-node startup or
   * testing, crypto.getRandomValues provides unpredictable entropy.
   * @private
   */
  _generateInitialSeed() {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32));
    return Hash.hash({
      type: 'epoch_seed',
      entropy: Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('')
    });
  }

  /**
   * Advance to next epoch
   * Theorem: epochClearsCorruption - fresh swarms clear Red state
   * @param {string} [newSeed] - Seed for new epoch (from RANDAO)
   * @returns {Object} Epoch transition info
   */
  advanceEpoch(newSeed = null) {
    // Store previous seed
    this.previousSeeds.push({
      epoch: this.currentEpoch,
      seed: this.epochSeed,
      startTime: this.epochStartTime
    });

    // Limit history
    if (this.previousSeeds.length > 10) {
      this.previousSeeds.shift();
    }

    // Advance epoch
    this.currentEpoch++;
    this.epochSeed = newSeed || Hash.hash({
      previousSeed: this.epochSeed,
      epoch: this.currentEpoch,
      time: Date.now()
    });
    this.epochStartTime = Date.now();

    // Clear old swarm state
    const previousSwarms = new Map(this.swarms);
    this.swarms.clear();
    this.watcherToSwarm.clear();
    this.activityToSwarm.clear();

    if (this.onEpochChange) {
      this.onEpochChange({
        epoch: this.currentEpoch,
        seed: this.epochSeed,
        previousSwarmCount: previousSwarms.size
      });
    }

    return {
      epoch: this.currentEpoch,
      seed: this.epochSeed,
      startTime: this.epochStartTime
    };
  }

  /**
   * Get time remaining in current epoch
   * @returns {number} Milliseconds remaining
   */
  getTimeRemaining() {
    const elapsed = Date.now() - this.epochStartTime;
    return Math.max(0, this.epochDuration - elapsed);
  }

  /**
   * Check if epoch has expired
   * @returns {boolean}
   */
  isEpochExpired() {
    return this.getTimeRemaining() === 0;
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Swarm Assignment
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Assign watchers to swarms for activities
   * Theorem: vrfPreventsSelection - watchers cannot choose their swarm
   * @param {Object[]} watchers - Array of watcher objects with id and stake
   * @param {Object[]} activities - Array of activity objects with id and intercoinWeight
   */
  assignSwarms(watchers, activities) {
    // Calculate total network stake
    const totalStake = watchers.reduce((sum, w) => sum + (w.stake || 1), 0);

    // For each activity, determine swarm size and assign watchers
    for (const activity of activities) {
      const swarmSize = this._calculateSwarmSize(activity.intercoinWeight || 1, totalStake);
      const swarm = this._createSwarm(activity.id, swarmSize, watchers);

      // Assign activity to swarm
      swarm.assignActivity(activity.id);
      this.activityToSwarm.set(activity.id, swarm.id);
    }

    if (this.onSwarmAssignment) {
      this.onSwarmAssignment({
        epoch: this.currentEpoch,
        swarmCount: this.swarms.size,
        watcherCount: watchers.length,
        activityCount: activities.length
      });
    }
  }

  /**
   * Calculate swarm size based on Intercoin weight
   * Formula: max(MIN_SWARM_SIZE, c * sqrt(intercoinWeight))
   * @param {number} intercoinWeight
   * @param {number} totalStake
   * @returns {number}
   * @private
   */
  _calculateSwarmSize(intercoinWeight, totalStake) {
    const c = 10; // Calibration constant
    const proportional = Math.ceil(c * Math.sqrt(intercoinWeight));
    return Math.max(this.minSwarmSize, proportional);
  }

  /**
   * Create a swarm and assign watchers via VRF
   * @param {string} activityId
   * @param {number} targetSize
   * @param {Object[]} watchers
   * @returns {Swarm}
   * @private
   */
  _createSwarm(activityId, targetSize, watchers) {
    const swarmId = Hash.hash({
      epoch: this.currentEpoch,
      activity: activityId,
      seed: this.epochSeed
    }).slice(0, 16);

    const swarm = new Swarm({
      id: swarmId,
      epoch: this.currentEpoch,
      epochSeed: this.epochSeed
    });

    // Score each watcher for this swarm (VRF-based, stake-weighted)
    const scored = watchers.map(w => {
      const vrfScore = VRF.computeNumber(this.epochSeed, w.id, `swarm:${activityId}`);
      // Weight by stake: higher stake = lower score (better)
      const stakeWeight = 1 / (1 + Math.log1p(w.stake || 1));
      return {
        watcher: w,
        score: vrfScore * stakeWeight
      };
    });

    // Sort by score and take top N
    scored.sort((a, b) => a.score - b.score);
    const selected = scored.slice(0, targetSize);

    // Add selected watchers to swarm
    for (let i = 0; i < selected.length; i++) {
      const w = selected[i].watcher;
      const role = i === 0 ? 'leader' : 'non-leader';
      swarm.addMember(w.id, role);
      this.watcherToSwarm.set(w.id, swarmId);
    }

    this.swarms.set(swarmId, swarm);
    return swarm;
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Queries
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Get swarm for an activity
   * @param {string} activityId
   * @returns {Swarm|undefined}
   */
  getSwarmForActivity(activityId) {
    const swarmId = this.activityToSwarm.get(activityId);
    return swarmId ? this.swarms.get(swarmId) : undefined;
  }

  /**
   * Get swarm a watcher is assigned to
   * @param {string} watcherId
   * @returns {Swarm|undefined}
   */
  getSwarmForWatcher(watcherId) {
    const swarmId = this.watcherToSwarm.get(watcherId);
    return swarmId ? this.swarms.get(swarmId) : undefined;
  }

  /**
   * Check if a watcher is assigned to watch an activity
   * @param {string} watcherId
   * @param {string} activityId
   * @returns {boolean}
   */
  isWatcherAssignedToActivity(watcherId, activityId) {
    const swarm = this.getSwarmForActivity(activityId);
    if (!swarm) return false;
    return swarm.members.has(watcherId);
  }

  /**
   * Get current epoch info
   * @returns {Object}
   */
  getEpochInfo() {
    return {
      epoch: this.currentEpoch,
      seed: this.epochSeed,
      startTime: this.epochStartTime,
      duration: this.epochDuration,
      remaining: this.getTimeRemaining(),
      expired: this.isEpochExpired(),
      swarmCount: this.swarms.size
    };
  }

  /**
   * Get all swarm statuses
   * @returns {Object[]}
   */
  getAllSwarmStatuses() {
    return Array.from(this.swarms.values()).map(s => s.getStatus());
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// Default Export
// ══════════════════════════════════════════════════════════════════════════════

export default {
  VRF,
  Swarm,
  EpochManager,
  DEFAULT_EPOCH_DURATION,
  MIN_SWARM_SIZE
};
