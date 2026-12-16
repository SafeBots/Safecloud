/**
 * Inter.Watcher — Chilling-effect consensus via hash attestation
 *
 * Watchers are Level 1 execution nodes that:
 *   - Attest to Activity head hashes (never see plaintext)
 *   - Cannot distinguish legitimate requests from cross-audits
 *   - Face game-theoretic incentive: equivocation is always irrational
 *   - Proof-of-corruption = two conflicting attestations for same (activity, index)
 *
 * The chilling effect:
 *   - Watchers can't tell if requestor is cross-auditing them
 *   - Any inconsistent response risks exposure via comparison
 *   - Rational strategy: always report truthfully
 *   - Equivocation → stake forfeiture + permanent removal
 *
 * Key properties:
 *   - Privacy by default: watchers see only hashes, never state
 *   - Stake-weighted assignment: higher stake = more attestation opportunities
 *   - Zero-sum incentives: forfeited stakes go to proof submitter + other watchers
 */

import Hash from './Hash.js';
import Crypto from './Crypto.js';
import { KnowledgeTracker } from './KnowledgeChain.js';
import { FinalityTracker, Colour } from './Finality.js';
import { EpochManager, Swarm } from './Epoch.js';

// ══════════════════════════════════════════════════════════════════════════════
// Types
// ══════════════════════════════════════════════════════════════════════════════

/**
 * @typedef {Object} SignedAttestation
 * @property {string} watcherId - Watcher's public identifier
 * @property {string} activityId - Activity being attested
 * @property {string} headHash - Hash of the head action
 * @property {number} headIndex - Index of the head action
 * @property {string} stateHash - Hash of current state (optional privacy layer)
 * @property {number} timestamp - When attestation was created
 * @property {string} nonce - Unique identifier for this attestation
 * @property {Object} signature - Cryptographic signature
 */

/**
 * @typedef {Object} EquivocationProof
 * @property {string} watcherId - The equivocating watcher
 * @property {SignedAttestation} attestation1 - First attestation
 * @property {SignedAttestation} attestation2 - Conflicting attestation
 * @property {string} proofHash - Hash of this proof (for deduplication)
 * @property {number} detectedAt - When equivocation was detected
 */

/**
 * @typedef {Object} ChallengeRequest
 * @property {string} activityId - Activity to challenge
 * @property {string} requesterId - Anonymous or pseudonymous requester
 * @property {number} timestamp - When challenge was issued
 * @property {string} nonce - Unique challenge identifier
 */

/**
 * @typedef {Object} ChallengeResponse
 * @property {string} challengeNonce - References the challenge
 * @property {SignedAttestation} attestation - The watcher's attestation
 */

// ══════════════════════════════════════════════════════════════════════════════
// Watcher Class
// ══════════════════════════════════════════════════════════════════════════════

export class Watcher {
  /**
   * Create a new watcher
   * @param {Object} opts
   * @param {string} [opts.id] - Watcher identifier (derived from public key if not provided)
   * @param {Uint8Array} opts.secret - Watcher's private key
   * @param {Uint8Array} [opts.publicKey] - Watcher's public key
   * @param {string} [opts.format] - Signature algorithm (default: ES256)
   * @param {number} [opts.stake] - Initial Intercoin stake
   */
  constructor(opts = {}) {
    if (!opts.secret) {
      throw new Error('Inter.Watcher: secret (private key) is required');
    }

    this.secret = opts.secret;
    this.publicKey = opts.publicKey || null;
    this.format = opts.format || 'ES256';
    this.stake = opts.stake || 0;

    // Generate ID from public key if not provided
    this.id = opts.id || (this.publicKey
      ? Hash.hash(this.publicKey).slice(0, 16)
      : Hash.hash({ secret: Array.from(opts.secret), time: Date.now() }).slice(0, 16));

    // Track attested activities: activityId -> { headHash, headIndex, lastAttestation }
    this.attestedActivities = new Map();

    // Knowledge chain tracking (Lamport-clock style provenance)
    this.knowledgeTracker = new KnowledgeTracker({
      watcherId: this.id,
      secret: this.secret,
      format: this.format
    });

    // Role within swarm (leader earns X, non-leader earns privilege only)
    this.role = 'non-leader';  // 'leader' | 'non-leader'
    this.swarmId = null;
    this.epochJoined = null;

    // Statistics
    this.stats = {
      attestationsIssued: 0,
      challengesAnswered: 0,
      rewardsEarned: 0,
      gossipReceived: 0,
      gossipSent: 0
    };

    // Status
    this.active = true;
    this.removedAt = null;
    this.removalReason = null;
  }

  /**
   * Create a signed attestation for an activity
   * @param {Object} activity - The activity to attest
   * @returns {Promise<SignedAttestation>}
   */
  async attest(activity) {
    if (!this.active) {
      throw new Error('Inter.Watcher: Cannot attest - watcher is inactive');
    }

    const { hash: headHash, index: headIndex } = activity.getHead();
    const stateHash = Hash.hash(activity.state);
    const timestamp = Date.now();
    const nonce = Hash.hash({ watcher: this.id, activity: activity.id, time: timestamp, random: Math.random() }).slice(0, 16);

    // Record direct observation in knowledge chain
    this.knowledgeTracker.recordDirectObservation(activity.id, headHash, headIndex);

    // Get knowledge chain for this activity
    const knowledgeChain = this.knowledgeTracker.getKnowledge(activity.id);

    // Create attestation data with knowledge chain (Lamport-clock provenance)
    const attestationData = {
      watcherId: this.id,
      activityId: activity.id,
      headHash,
      headIndex,
      stateHash,
      timestamp,
      nonce,
      lamportTime: this.knowledgeTracker.lamportTime,
      knowledgeChain: knowledgeChain ? {
        finalHash: knowledgeChain.finalHash,
        sequence: knowledgeChain.sequence,
        linksCount: knowledgeChain.links.length
      } : null
    };

    // Sign the attestation
    const message = Hash.canonicalize(attestationData);
    const signature = await Crypto.sign(
      new TextEncoder().encode(message),
      this.secret,
      this.format
    );

    const attestation = {
      ...attestationData,
      signature: {
        algorithm: this.format,
        bytes: Array.from(signature)
      }
    };

    // Update tracked state (this is what we're committed to)
    this.attestedActivities.set(activity.id, {
      headHash,
      headIndex,
      lastAttestation: attestation
    });

    this.stats.attestationsIssued++;

    return attestation;
  }

  /**
   * Respond to a challenge (anonymous verification request)
   * @param {ChallengeRequest} challenge
   * @param {Object} activity - Current state of the activity
   * @returns {Promise<ChallengeResponse>}
   */
  async answerChallenge(challenge, activity) {
    if (!this.active) {
      throw new Error('Inter.Watcher: Cannot answer challenge - watcher is inactive');
    }

    // Create fresh attestation for the challenge
    const attestation = await this.attest(activity);

    this.stats.challengesAnswered++;

    return {
      challengeNonce: challenge.nonce,
      attestation
    };
  }

  /**
   * Check if watcher has attested to an activity
   * @param {string} activityId
   * @returns {boolean}
   */
  hasAttested(activityId) {
    return this.attestedActivities.has(activityId);
  }

  /**
   * Get last known state for an activity
   * @param {string} activityId
   * @returns {{ headHash: string, headIndex: number, lastAttestation: SignedAttestation } | null}
   */
  getAttestedState(activityId) {
    return this.attestedActivities.get(activityId) || null;
  }

  /**
   * Add stake
   * @param {number} amount
   */
  addStake(amount) {
    if (amount <= 0) {
      throw new Error('Inter.Watcher: Stake amount must be positive');
    }
    this.stake += amount;
  }

  /**
   * Forfeit stake (called when equivocation is proven)
   * @returns {number} Forfeited amount
   */
  forfeitStake() {
    const forfeited = this.stake;
    this.stake = 0;
    this.active = false;
    this.removedAt = Date.now();
    this.removalReason = 'equivocation';
    return forfeited;
  }

  /**
   * Record reward earned
   * @param {number} amount
   */
  recordReward(amount) {
    this.stats.rewardsEarned += amount;
  }

  /**
   * Receive gossip from another watcher
   * Updates knowledge chain with transitive knowledge
   * @param {SignedAttestation} attestation - Another watcher's attestation
   * @returns {{ accepted: boolean, conflict?: Object }}
   */
  receiveGossip(attestation) {
    if (!this.active) {
      return { accepted: false, reason: 'inactive' };
    }

    // Incorporate knowledge from the gossip
    const result = this.knowledgeTracker.incorporateKnowledge(attestation);
    this.stats.gossipReceived++;

    return result;
  }

  /**
   * Get watchers we've heard from (for eclipse detection)
   * @returns {string[]}
   */
  getHeardFrom() {
    return this.knowledgeTracker.getHeardFromList();
  }

  /**
   * Check if we can deny knowledge of a watcher
   * (Used for eclipse attack detection)
   * @param {string} watcherId
   * @returns {boolean} True if we CANNOT deny knowing them
   */
  cannotDeny(watcherId) {
    return this.knowledgeTracker.cannotDenyKnowing(watcherId);
  }

  /**
   * Build a signed answer to a query (includes knowledge chain)
   * @param {string} activityId
   * @returns {Promise<Object|null>}
   */
  async buildSignedAnswer(activityId) {
    return this.knowledgeTracker.buildAnswer(activityId);
  }

  /**
   * Assign to a swarm
   * @param {string} swarmId
   * @param {string} role - 'leader' or 'non-leader'
   * @param {number} epoch
   */
  assignToSwarm(swarmId, role, epoch) {
    this.swarmId = swarmId;
    this.role = role;
    this.epochJoined = epoch;
  }

  /**
   * Check if this watcher is a leader
   * @returns {boolean}
   */
  isLeader() {
    return this.role === 'leader';
  }

  /**
   * Get watcher status
   */
  getStatus() {
    return {
      id: this.id,
      active: this.active,
      stake: this.stake,
      role: this.role,
      swarmId: this.swarmId,
      epochJoined: this.epochJoined,
      attestedCount: this.attestedActivities.size,
      heardFromCount: this.getHeardFrom().length,
      lamportTime: this.knowledgeTracker.lamportTime,
      stats: { ...this.stats },
      removedAt: this.removedAt,
      removalReason: this.removalReason
    };
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// Watcher Registry
// ══════════════════════════════════════════════════════════════════════════════

export class WatcherRegistry {
  /**
   * @param {Object} opts
   * @param {number} [opts.minWatchersPerActivity=3] - Minimum watchers per activity
   * @param {number} [opts.minStake=0] - Minimum stake to register
   * @param {number} [opts.epochDuration] - Epoch duration in ms
   * @param {Function} [opts.onEquivocation] - Called when equivocation is detected
   * @param {Function} [opts.onReward] - Called when rewards are distributed
   * @param {Function} [opts.onEpochChange] - Called on epoch transition
   */
  constructor(opts = {}) {
    this.watchers = new Map();  // watcherId -> Watcher
    this.assignments = new Map();  // activityId -> Set<watcherId>
    this.attestationStore = new Map();  // `${activityId}:${headIndex}` -> Map<watcherId, attestation>

    this.minWatchersPerActivity = opts.minWatchersPerActivity ?? 3;
    this.minStake = opts.minStake ?? 0;

    // Epoch management
    this.epochManager = new EpochManager({
      epochDuration: opts.epochDuration,
      minSwarmSize: opts.minWatchersPerActivity,
      onEpochChange: opts.onEpochChange
    });

    // Finality trackers per activity: activityId -> FinalityTracker
    this.finalityTrackers = new Map();

    // Hooks
    this.onEquivocation = opts.onEquivocation || null;
    this.onReward = opts.onReward || null;

    // Equivocation proofs (for deduplication)
    this.equivocationProofs = new Map();  // proofHash -> EquivocationProof
  }

  /**
   * Register a watcher
   * @param {Watcher} watcher
   */
  register(watcher) {
    if (this.watchers.has(watcher.id)) {
      throw new Error(`Inter.WatcherRegistry: Watcher '${watcher.id}' already registered`);
    }
    if (watcher.stake < this.minStake) {
      throw new Error(`Inter.WatcherRegistry: Insufficient stake (min: ${this.minStake})`);
    }
    this.watchers.set(watcher.id, watcher);
    return this;
  }

  /**
   * Unregister a watcher
   * @param {string} watcherId
   */
  unregister(watcherId) {
    this.watchers.delete(watcherId);

    // Remove from all assignments
    for (const [activityId, watcherSet] of this.assignments) {
      watcherSet.delete(watcherId);
    }

    return this;
  }

  /**
   * Get a watcher by ID
   * @param {string} watcherId
   * @returns {Watcher|undefined}
   */
  get(watcherId) {
    return this.watchers.get(watcherId);
  }

  /**
   * List all watcher IDs
   * @returns {string[]}
   */
  list() {
    return Array.from(this.watchers.keys());
  }

  /**
   * Get active watchers (not removed for equivocation)
   * @returns {Watcher[]}
   */
  getActiveWatchers() {
    return Array.from(this.watchers.values()).filter(w => w.active);
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Activity Assignment (DHT-style)
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Assign watchers to an activity based on stake-weighted selection
   * @param {string} activityId
   * @param {number} [count] - Number of watchers to assign
   * @returns {string[]} Assigned watcher IDs
   */
  assign(activityId, count = this.minWatchersPerActivity) {
    const activeWatchers = this.getActiveWatchers();
    if (activeWatchers.length === 0) {
      return [];
    }

    // Calculate total stake
    const totalStake = activeWatchers.reduce((sum, w) => sum + w.stake, 0);
    if (totalStake === 0) {
      // If no stake, use uniform distribution
      const selected = activeWatchers.slice(0, count).map(w => w.id);
      this.assignments.set(activityId, new Set(selected));
      return selected;
    }

    // Stake-weighted selection using deterministic hash-based ordering
    // This provides DHT-like consistent assignment
    const scored = activeWatchers.map(w => {
      const hash = Hash.hash({ watcher: w.id, activity: activityId });
      // Weight by stake: higher stake = lower score (better)
      const baseScore = parseInt(hash.slice(7, 15), 16);
      const weightedScore = baseScore / (1 + Math.log1p(w.stake));
      return { watcher: w, score: weightedScore };
    });

    // Sort by score and take top N
    scored.sort((a, b) => a.score - b.score);
    const selected = scored.slice(0, count).map(s => s.watcher.id);

    this.assignments.set(activityId, new Set(selected));
    return selected;
  }

  /**
   * Get watchers assigned to an activity
   * @param {string} activityId
   * @returns {string[]}
   */
  getAssignedWatchers(activityId) {
    const assigned = this.assignments.get(activityId);
    return assigned ? Array.from(assigned) : [];
  }

  /**
   * Check if a watcher is assigned to an activity
   * @param {string} watcherId
   * @param {string} activityId
   * @returns {boolean}
   */
  isAssigned(watcherId, activityId) {
    const assigned = this.assignments.get(activityId);
    return assigned ? assigned.has(watcherId) : false;
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Attestation Verification
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Verify an attestation's signature
   * @param {SignedAttestation} attestation
   * @returns {Promise<boolean>}
   */
  async verifyAttestation(attestation) {
    const watcher = this.watchers.get(attestation.watcherId);
    if (!watcher || !watcher.publicKey) {
      return false;
    }

    // Reconstruct signed data (everything except signature)
    const { signature, ...attestationData } = attestation;
    const message = Hash.canonicalize(attestationData);

    return Crypto.verify(
      new TextEncoder().encode(message),
      new Uint8Array(signature.bytes),
      watcher.publicKey,
      signature.algorithm
    );
  }

  /**
   * Store an attestation and check for equivocation
   * @param {SignedAttestation} attestation
   * @returns {Promise<{ stored: boolean, equivocation?: EquivocationProof }>}
   */
  async storeAttestation(attestation) {
    const key = `${attestation.activityId}:${attestation.headIndex}`;

    // Get or create attestation map for this activity:index
    if (!this.attestationStore.has(key)) {
      this.attestationStore.set(key, new Map());
    }
    const indexMap = this.attestationStore.get(key);

    // Check for existing attestation from this watcher
    const existing = indexMap.get(attestation.watcherId);
    if (existing) {
      // Check if it conflicts (different headHash for same index)
      if (existing.headHash !== attestation.headHash) {
        const proof = this.createEquivocationProof(existing, attestation);
        await this.handleEquivocation(proof);
        return { stored: false, equivocation: proof };
      }
      // Same attestation, no need to store again
      return { stored: false };
    }

    // Store the attestation
    indexMap.set(attestation.watcherId, attestation);
    return { stored: true };
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Equivocation Detection
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Detect equivocation between two attestations
   * @param {SignedAttestation} a1
   * @param {SignedAttestation} a2
   * @returns {EquivocationProof|null}
   */
  detectEquivocation(a1, a2) {
    // Must be from same watcher
    if (a1.watcherId !== a2.watcherId) {
      return null;
    }

    // Must be for same activity and index
    if (a1.activityId !== a2.activityId || a1.headIndex !== a2.headIndex) {
      return null;
    }

    // Must have different headHash (this IS equivocation)
    if (a1.headHash === a2.headHash) {
      return null;
    }

    return this.createEquivocationProof(a1, a2);
  }

  /**
   * Create an equivocation proof
   * @param {SignedAttestation} a1
   * @param {SignedAttestation} a2
   * @returns {EquivocationProof}
   */
  createEquivocationProof(a1, a2) {
    // Canonicalize order for consistent proofHash
    const [first, second] = a1.timestamp <= a2.timestamp ? [a1, a2] : [a2, a1];

    const proofHash = Hash.hash({
      watcherId: first.watcherId,
      activityId: first.activityId,
      headIndex: first.headIndex,
      hash1: first.headHash,
      hash2: second.headHash
    });

    return {
      watcherId: first.watcherId,
      attestation1: first,
      attestation2: second,
      proofHash,
      detectedAt: Date.now()
    };
  }

  /**
   * Submit an equivocation proof
   * @param {EquivocationProof} proof
   * @returns {Promise<{ accepted: boolean, reason?: string }>}
   */
  async submitEquivocationProof(proof) {
    // Check if already processed
    if (this.equivocationProofs.has(proof.proofHash)) {
      return { accepted: false, reason: 'Already processed' };
    }

    // Verify both attestations are validly signed
    const [valid1, valid2] = await Promise.all([
      this.verifyAttestation(proof.attestation1),
      this.verifyAttestation(proof.attestation2)
    ]);

    if (!valid1 || !valid2) {
      return { accepted: false, reason: 'Invalid signature(s)' };
    }

    // Verify they actually conflict
    const detected = this.detectEquivocation(proof.attestation1, proof.attestation2);
    if (!detected) {
      return { accepted: false, reason: 'Not an equivocation' };
    }

    // Process the equivocation
    await this.handleEquivocation(proof);

    return { accepted: true };
  }

  /**
   * Distribute forfeited stake to proof submitter and other watchers
   * @param {number} amount
   * @param {EquivocationProof} proof
   */
  distributeForfeiture(amount, proof) {
    const activeWatchers = this.getActiveWatchers();
    if (activeWatchers.length === 0) return;

    // 50% to proof submitter (simulated), 50% to remaining watchers
    const submitterShare = amount * 0.5;
    const watcherShare = amount * 0.5;

    // Distribute to watchers proportionally by stake
    const totalStake = activeWatchers.reduce((sum, w) => sum + w.stake, 0);
    if (totalStake === 0) {
      // Equal distribution if no stakes
      const perWatcher = watcherShare / activeWatchers.length;
      for (const w of activeWatchers) {
        w.recordReward(perWatcher);
      }
    } else {
      for (const w of activeWatchers) {
        const share = (w.stake / totalStake) * watcherShare;
        w.recordReward(share);
      }
    }

    if (this.onReward) {
      this.onReward({
        type: 'forfeiture_distribution',
        amount,
        submitterShare,
        watcherShare,
        proof
      });
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Challenge Protocol (Chilling Effect)
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Issue a challenge to watchers for an activity
   * @param {string} activityId
   * @param {Object} activity - Current activity state
   * @returns {Promise<{ responses: ChallengeResponse[], equivocations: EquivocationProof[] }>}
   */
  async issueChallenge(activityId, activity) {
    const challenge = {
      activityId,
      requesterId: Hash.hash({ random: Math.random(), time: Date.now() }).slice(0, 16),
      timestamp: Date.now(),
      nonce: Hash.hash({ activity: activityId, time: Date.now(), random: Math.random() }).slice(0, 16)
    };

    const assignedIds = this.getAssignedWatchers(activityId);
    const responses = [];
    const equivocations = [];

    for (const watcherId of assignedIds) {
      const watcher = this.watchers.get(watcherId);
      if (!watcher || !watcher.active) continue;

      try {
        const response = await watcher.answerChallenge(challenge, activity);
        responses.push(response);

        // Store and check for equivocation
        const result = await this.storeAttestation(response.attestation);
        if (result.equivocation) {
          equivocations.push(result.equivocation);
        }
      } catch (err) {
        // Watcher failed to respond - could be tracked for reliability scoring
      }
    }

    return { responses, equivocations };
  }

  /**
   * Cross-audit: Check all stored attestations for a given activity:index
   * @param {string} activityId
   * @param {number} headIndex
   * @returns {EquivocationProof[]}
   */
  crossAudit(activityId, headIndex) {
    const key = `${activityId}:${headIndex}`;
    const indexMap = this.attestationStore.get(key);
    if (!indexMap || indexMap.size < 2) {
      return [];
    }

    // Compare all pairs of attestations
    const attestations = Array.from(indexMap.values());
    const equivocations = [];

    // Group by headHash to find inconsistencies
    const byHash = new Map();
    for (const a of attestations) {
      if (!byHash.has(a.headHash)) {
        byHash.set(a.headHash, []);
      }
      byHash.get(a.headHash).push(a);
    }

    // If more than one hash exists, we have equivocating history
    // But equivocation means same watcher, different hash
    // This cross-audit finds if any watcher gave different answers
    // For now, we've already caught those during storeAttestation

    return equivocations;
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Statistics
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Get registry statistics
   */
  getStats() {
    const watchers = Array.from(this.watchers.values());
    const active = watchers.filter(w => w.active);
    const totalStake = active.reduce((sum, w) => sum + w.stake, 0);
    const totalAttestations = watchers.reduce((sum, w) => sum + w.stats.attestationsIssued, 0);

    return {
      totalWatchers: watchers.length,
      activeWatchers: active.length,
      removedWatchers: watchers.length - active.length,
      totalStake,
      totalAttestations,
      totalEquivocationProofs: this.equivocationProofs.size,
      assignedActivities: this.assignments.size,
      epoch: this.epochManager.currentEpoch,
      swarmCount: this.epochManager.swarms.size
    };
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Epoch and Swarm Management
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Advance to next epoch and shuffle swarms
   * @param {Object[]} activities - Activities to assign swarms to
   * @param {string} [newSeed] - Seed for new epoch (from RANDAO)
   * @returns {Object} Epoch info
   */
  advanceEpoch(activities, newSeed = null) {
    // Advance epoch
    const epochInfo = this.epochManager.advanceEpoch(newSeed);

    // Get active watchers for assignment
    const activeWatchers = this.getActiveWatchers().map(w => ({
      id: w.id,
      stake: w.stake
    }));

    // Assign swarms via VRF
    this.epochManager.assignSwarms(activeWatchers, activities);

    // Update watcher assignments
    for (const swarm of this.epochManager.swarms.values()) {
      for (const [watcherId, member] of swarm.members) {
        const watcher = this.watchers.get(watcherId);
        if (watcher) {
          watcher.assignToSwarm(swarm.id, member.role, epochInfo.epoch);
        }
      }
    }

    // Reset finality trackers for new epoch
    for (const tracker of this.finalityTrackers.values()) {
      const swarm = this.epochManager.getSwarmForActivity(tracker.activityId);
      if (swarm) {
        tracker.epochReset(swarm.size);
      }
    }

    return epochInfo;
  }

  /**
   * Get current epoch info
   * @returns {Object}
   */
  getEpochInfo() {
    return this.epochManager.getEpochInfo();
  }

  /**
   * Get swarm for an activity
   * @param {string} activityId
   * @returns {Swarm|undefined}
   */
  getSwarmForActivity(activityId) {
    return this.epochManager.getSwarmForActivity(activityId);
  }

  /**
   * Get or create finality tracker for an activity
   * @param {string} activityId
   * @param {number} headIndex
   * @returns {FinalityTracker}
   */
  getFinalityTracker(activityId, headIndex) {
    const key = `${activityId}:${headIndex}`;
    if (!this.finalityTrackers.has(key)) {
      const swarm = this.epochManager.getSwarmForActivity(activityId);
      const swarmSize = swarm?.size || this.minWatchersPerActivity;
      this.finalityTrackers.set(key, new FinalityTracker({
        swarmSize,
        activityId,
        headIndex
      }));
    }
    return this.finalityTrackers.get(key);
  }

  /**
   * Get colour (finality state) for an activity
   * @param {string} activityId
   * @param {number} headIndex
   * @returns {string} 'green' | 'yellow' | 'red'
   */
  getColour(activityId, headIndex) {
    const tracker = this.finalityTrackers.get(`${activityId}:${headIndex}`);
    return tracker?.colour || Colour.YELLOW;
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Self-Healing Integration
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Handle equivocation with swarm self-healing
   * @param {EquivocationProof} proof
   */
  async handleEquivocation(proof) {
    // Store proof
    this.equivocationProofs.set(proof.proofHash, proof);

    // Find and punish the watcher
    const watcher = this.watchers.get(proof.watcherId);
    if (watcher && watcher.active) {
      const forfeited = watcher.forfeitStake();

      // Eject from swarm (triggers self-healing)
      const swarm = this.epochManager.getSwarmForWatcher(proof.watcherId);
      if (swarm) {
        swarm.ejectMember(proof.watcherId, 'equivocation');

        // Update finality trackers for activities in this swarm
        for (const activityId of swarm.activities) {
          for (const [key, tracker] of this.finalityTrackers) {
            if (tracker.activityId === activityId) {
              tracker.recordPoC(proof);

              // If swarm can still reach consensus, we self-healed
              if (!swarm.canReachConsensus()) {
                // Swarm is compromised - all activities go Red
                tracker.forceRed();
              }
            }
          }
        }
      }

      // Distribute forfeited stake
      if (forfeited > 0) {
        this.distributeForfeiture(forfeited, proof);
      }
    }

    // Call hook
    if (this.onEquivocation) {
      this.onEquivocation(proof);
    }
  }

  /**
   * Gossip an attestation to all watchers in the same swarm
   * @param {SignedAttestation} attestation
   * @returns {{ delivered: number, conflicts: Object[] }}
   */
  gossipToSwarm(attestation) {
    const swarm = this.epochManager.getSwarmForActivity(attestation.activityId);
    if (!swarm) {
      return { delivered: 0, conflicts: [] };
    }

    let delivered = 0;
    const conflicts = [];

    for (const watcherId of swarm.getActiveMembers()) {
      if (watcherId === attestation.watcherId) continue;

      const watcher = this.watchers.get(watcherId);
      if (!watcher || !watcher.active) continue;

      const result = watcher.receiveGossip(attestation);
      if (result.accepted) {
        delivered++;
      } else if (result.conflict) {
        conflicts.push(result.conflict);
      }
    }

    return { delivered, conflicts };
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// Attestation Utilities
// ══════════════════════════════════════════════════════════════════════════════

/**
 * Create a challenge request
 * @param {string} activityId
 * @returns {ChallengeRequest}
 */
export function createChallenge(activityId) {
  return {
    activityId,
    requesterId: Hash.hash({ random: Math.random(), time: Date.now() }).slice(0, 16),
    timestamp: Date.now(),
    nonce: Hash.hash({ activity: activityId, time: Date.now(), random: Math.random() }).slice(0, 16)
  };
}

/**
 * Verify that an attestation matches expected activity state
 * @param {SignedAttestation} attestation
 * @param {Object} activity
 * @returns {boolean}
 */
export function attestationMatchesActivity(attestation, activity) {
  const { hash: headHash, index: headIndex } = activity.getHead();
  return (
    attestation.activityId === activity.id &&
    attestation.headHash === headHash &&
    attestation.headIndex === headIndex
  );
}

/**
 * Calculate consensus from multiple attestations
 * @param {SignedAttestation[]} attestations
 * @returns {{ consensus: { headHash: string, headIndex: number } | null, agreement: number, dissent: SignedAttestation[] }}
 */
export function calculateConsensus(attestations) {
  if (attestations.length === 0) {
    return { consensus: null, agreement: 0, dissent: [] };
  }

  // Group by headHash
  const groups = new Map();
  for (const a of attestations) {
    const key = a.headHash;
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key).push(a);
  }

  // Find majority
  let majorityHash = null;
  let majorityCount = 0;
  for (const [hash, group] of groups) {
    if (group.length > majorityCount) {
      majorityHash = hash;
      majorityCount = group.length;
    }
  }

  const majorityGroup = groups.get(majorityHash);
  const dissent = attestations.filter(a => a.headHash !== majorityHash);

  return {
    consensus: {
      headHash: majorityHash,
      headIndex: majorityGroup[0].headIndex
    },
    agreement: majorityCount / attestations.length,
    dissent
  };
}

// ══════════════════════════════════════════════════════════════════════════════
// Default Export
// ══════════════════════════════════════════════════════════════════════════════

export default {
  Watcher,
  WatcherRegistry,
  createChallenge,
  attestationMatchesActivity,
  calculateConsensus
};
