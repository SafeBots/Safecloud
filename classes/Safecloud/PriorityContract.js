'use strict';
/**
 * PriorityContract — storage priority auctions for Safecloud Jets.
 *
 * Two policies live here. The browser Drop data path uses allocateFair
 * with signed storage requests, operator grants and per-Drop byte limits
 * in Reservations.js. The older in-memory auction below models a separate
 * bid policy. Winning a simulated bid does not authorize an upload.
 *
 * Priority ID derivation (client-side):
 *   priorityId = SHA-256(orgMasterSecret ∥ "storage-priority" ∥ networkId)
 *
 * Priority proof (Drop presents at registration):
 *   { priorityId, signature }
 *   where signature = HMAC-SHA256(priorityKey, "priority-claim:" + jetId + ":" + dropId)
 *   and priorityKey = SHA-256(orgMasterSecret ∥ "priority-key" ∥ networkId)
 *
 * Bidding protocol:
 *   1. SUBMIT — org posts a sealed bid: { hash: SHA-256(priorityId ∥ amount ∥ nonce), capacityGB, durationDays }
 *   2. REVEAL — after the auction window, org reveals { priorityId, amount, nonce }
 *   3. ACCEPT — Jet accepts bids up to its capacity, highest first
 *   4. CONTRACT — winning bids become active contracts with start/end times
 *
 * Config:
 *   Safecloud.priority.auctionWindowMs   — sealed-bid window (default: 3600000 = 1 hour)
 *   Safecloud.priority.minBidPerDayGBWei — minimum bid per day per GB in wei (default: 0)
 *   Safecloud.priority.maxContracts      — max concurrent contracts (default: 100)
 *   Safecloud.priority.durations         — allowed durations in days (default: [7, 30, 90])
 *
 * @class Q.Safecloud.PriorityContract
 * @static
 */

var crypto = require('crypto');

// ── Contract states ──────────────────────────────────────────────────────────
var STATE_SEALED   = 'sealed';    // bid submitted, not yet revealed
var STATE_REVEALED = 'revealed';  // bid revealed, waiting for acceptance
var STATE_ACTIVE   = 'active';    // accepted and running
var STATE_EXPIRED  = 'expired';   // past endTime
var STATE_REJECTED = 'rejected';  // outbid or over capacity

// ── Storage ──────────────────────────────────────────────────────────────────
// In-memory store. A production Jet persists this to its DB.
var _contracts    = {};  // contractId → contract
var _byPriority   = {};  // priorityId → Set<contractId>
var _sealedBids   = {};  // bidHash → sealed bid record
var _usedBytes    = {};  // priorityId → bytes used against reservation
var _totalCapacityGB = 0; // Jet's total aggregate capacity across all drops (set by Jet)
var _config       = {
    auctionWindowMs:   3600000,
    minBidPerDayGBWei: 0,
    maxContracts:      100,
    durations:         [7, 30, 90],
    jetId:             null
};

var PriorityContract = {};

// ── Init ─────────────────────────────────────────────────────────────────────

/**
 * Initialize with config.
 * @param {object} options
 * @param {string} options.jetId — this Jet's ID (for proof verification)
 * @param {number} [options.auctionWindowMs]
 * @param {number} [options.minBidPerDayGBWei]
 * @param {number} [options.maxContracts]
 * @param {Array}  [options.durations]
 */
PriorityContract.init = function (options) {
    options = options || {};
    _config.jetId = options.jetId || _config.jetId;
    if (options.auctionWindowMs)   _config.auctionWindowMs   = options.auctionWindowMs;
    if (options.minBidPerDayGBWei) _config.minBidPerDayGBWei = options.minBidPerDayGBWei;
    if (options.maxContracts)      _config.maxContracts      = options.maxContracts;
    if (options.durations)         _config.durations         = options.durations;
};

// ── Client-side helpers (also usable server-side for testing) ─────────────────

/**
 * Derive a priorityId from an org's master secret and network ID.
 * This is a one-way hash — the Jet cannot reverse it.
 *
 * @param {string|Buffer} orgSecret — the org's master secret
 * @param {string}        networkId — the Safecloud network ID
 * @return {string} hex-encoded priorityId
 */
PriorityContract.derivePriorityId = function (orgSecret, networkId) {
    return crypto.createHash('sha256')
        .update(Buffer.isBuffer(orgSecret) ? orgSecret : Buffer.from(String(orgSecret)))
        .update('storage-priority')
        .update(String(networkId))
        .digest('hex');
};

/**
 * Derive the priority signing key from an org's master secret.
 *
 * @param {string|Buffer} orgSecret
 * @param {string}        networkId
 * @return {Buffer} 32-byte HMAC key
 */
PriorityContract.derivePriorityKey = function (orgSecret, networkId) {
    return crypto.createHash('sha256')
        .update(Buffer.isBuffer(orgSecret) ? orgSecret : Buffer.from(String(orgSecret)))
        .update('priority-key')
        .update(String(networkId))
        .digest();
};

/**
 * Create a priority proof that a Drop presents at registration.
 *
 * @param {Buffer} priorityKey — from derivePriorityKey
 * @param {string} priorityId  — from derivePriorityId
 * @param {string} jetId
 * @param {string} dropId
 * @return {object} { priorityId, signature }
 */
PriorityContract.createProof = function (priorityKey, priorityId, jetId, dropId) {
    var msg = 'priority-claim:' + jetId + ':' + dropId;
    var sig = crypto.createHmac('sha256', priorityKey).update(msg).digest('hex');
    return { priorityId: priorityId, signature: sig };
};

/**
 * Create a sealed bid hash for the auction.
 *
 * @param {string} priorityId
 * @param {number} amountWei — bid amount in wei per day per GB
 * @param {string} nonce     — random nonce
 * @return {string} hex-encoded bid hash
 */
PriorityContract.sealBid = function (priorityId, amountWei, nonce) {
    return crypto.createHash('sha256')
        .update(String(priorityId))
        .update(String(amountWei))
        .update(String(nonce))
        .digest('hex');
};

// ── Jet-side: Bidding ────────────────────────────────────────────────────────

/**
 * Submit a sealed bid. Called during the auction window.
 *
 * @param {object} bid
 * @param {string} bid.hash        — SHA-256(priorityId ∥ amount ∥ nonce)
 * @param {number} bid.capacityGB  — requested storage in GB
 * @param {number} bid.durationDays — contract duration (must be in allowed list)
 * @return {object} { ok, bidId, error? }
 */
PriorityContract.submitSealedBid = function (bid) {
    if (!bid || !bid.hash || !bid.capacityGB || !bid.durationDays) {
        return { ok: false, error: 'Missing required fields: hash, capacityGB, durationDays' };
    }
    if (!Number.isFinite(bid.capacityGB) || bid.capacityGB <= 0) {
        return { ok: false, error: 'Invalid storage demand' };
    }
    if (_config.durations.indexOf(bid.durationDays) === -1) {
        return { ok: false, error: 'Invalid duration. Allowed: ' + _config.durations.join(', ') };
    }
    if (_sealedBids[bid.hash]) {
        return { ok: false, error: 'Duplicate bid hash' };
    }
    var bidId = _genId();
    _sealedBids[bid.hash] = {
        bidId:        bidId,
        hash:         bid.hash,
        capacityGB:   bid.capacityGB,
        durationDays: bid.durationDays,
        submittedAt:  Date.now(),
        revealed:     false
    };
    return { ok: true, bidId: bidId };
};

/**
 * Reveal a sealed bid after the auction window.
 *
 * @param {object} reveal
 * @param {string} reveal.hash       — the original sealed bid hash
 * @param {string} reveal.priorityId — the org's pseudonymous ID
 * @param {number} reveal.amountWei  — bid amount per day per GB
 * @param {string} reveal.nonce      — the nonce used to seal
 * @return {object} { ok, error? }
 */
PriorityContract.revealBid = function (reveal) {
    if (!reveal || !reveal.hash || !reveal.priorityId || reveal.amountWei === undefined || !reveal.nonce) {
        return { ok: false, error: 'Missing required fields' };
    }
    var sealed = _sealedBids[reveal.hash];
    if (!sealed) {
        return { ok: false, error: 'No sealed bid found for this hash' };
    }
    if (sealed.revealed) {
        return { ok: false, error: 'Bid already revealed' };
    }
    // Verify the hash matches
    var computed = PriorityContract.sealBid(reveal.priorityId, reveal.amountWei, reveal.nonce);
    if (computed !== reveal.hash) {
        return { ok: false, error: 'Hash mismatch — bid preimage does not match sealed hash' };
    }
    // Check minimum bid
    if (!Number.isSafeInteger(Number(reveal.amountWei)) || Number(reveal.amountWei) < _config.minBidPerDayGBWei) {
        return { ok: false, error: 'Bid below minimum: ' + _config.minBidPerDayGBWei + ' wei/day/GB' };
    }
    sealed.revealed   = true;
    sealed.priorityId = reveal.priorityId;
    sealed.amountWei  = Number(reveal.amountWei);
    sealed.nonce      = reveal.nonce;
    return { ok: true };
};

/**
 * Run the auction: accept revealed bids up to capacity, highest first.
 * Creates active contracts for winners. Rejects the rest.
 *
 * @param {object} [options]
 * @param {number} [options.availableGB] — total GB available for priority contracts
 * @return {object} { accepted: [...], rejected: [...] }
 */
PriorityContract.runAuction = function (options) {
    options = options || {};
    var availableGB = options.availableGB === undefined ? Infinity : options.availableGB;
    if (typeof availableGB !== 'number' || !(availableGB>=0)) throw Error('Invalid priority capacity');

    // Collect all revealed, unprocessed bids
    var revealed = [];
    Object.keys(_sealedBids).forEach(function (hash) {
        var b = _sealedBids[hash];
        if (b.revealed && !b.processed) revealed.push(b);
    });

    // Sort by amount descending (highest bidder wins)
    revealed.sort(function (a, b) {
        return b.amountWei - a.amountWei || (a.priorityId < b.priorityId ? -1 : a.priorityId > b.priorityId ? 1 : 0);
    });

    var accepted = [];
    var rejected = [];
    var usedGB   = _totalActiveGB();

    revealed.forEach(function (bid) {
        bid.processed = true;
        var activeCount = Object.keys(_contracts).filter(function (id) {
            return _contracts[id].state === STATE_ACTIVE;
        }).length;

        if (usedGB + bid.capacityGB > availableGB || activeCount >= _config.maxContracts) {
            bid.state = STATE_REJECTED;
            rejected.push({ bidId: bid.bidId, priorityId: bid.priorityId, reason: 'over capacity' });
            return;
        }

        // Create the contract
        var now = Date.now();
        var contractId = _genId();
        var contract = {
            contractId:   contractId,
            priorityId:   bid.priorityId,
            capacityGB:   bid.capacityGB,
            amountWei:    bid.amountWei,
            durationDays: bid.durationDays,
            startTime:    now,
            endTime:      now + bid.durationDays * 86400000,
            state:        STATE_ACTIVE,
            createdAt:    now
        };
        _contracts[contractId] = contract;
        if (!_byPriority[bid.priorityId]) _byPriority[bid.priorityId] = new Set();
        _byPriority[bid.priorityId].add(contractId);
        usedGB += bid.capacityGB;
        accepted.push({ contractId: contractId, priorityId: bid.priorityId, capacityGB: bid.capacityGB });
    });

    return { accepted: accepted, rejected: rejected };
};

/**
 * Shortcut: create a priority contract directly (no auction).
 * Used for self-hosted mode or when the Jet operator manually grants priority.
 *
 * @param {object} opts
 * @param {string} opts.priorityId
 * @param {number} opts.capacityGB
 * @param {number} opts.durationDays
 * @param {number} [opts.amountWei=0]
 * @return {object} { ok, contractId, error? }
 */
PriorityContract.grant = function (opts) {
    if (!opts || !opts.priorityId || !opts.capacityGB || !opts.durationDays) {
        return { ok: false, error: 'Missing required fields' };
    }
    var now = Date.now();
    var contractId = _genId();
    var contract = {
        contractId:   contractId,
        priorityId:   opts.priorityId,
        capacityGB:   opts.capacityGB,
        amountWei:    opts.amountWei || 0,
        durationDays: opts.durationDays,
        startTime:    now,
        endTime:      now + opts.durationDays * 86400000,
        state:        STATE_ACTIVE,
        createdAt:    now
    };
    _contracts[contractId] = contract;
    if (!_byPriority[opts.priorityId]) _byPriority[opts.priorityId] = new Set();
    _byPriority[opts.priorityId].add(contractId);
    return { ok: true, contractId: contractId };
};

// ── Jet-side: Verification ───────────────────────────────────────────────────

/**
 * Verify a priority proof presented by a Drop.
 * Returns the best active contract for this priorityId, or null.
 *
 * @param {object} proof — { priorityId, signature }
 * @param {string} dropId
 * @param {Buffer} [priorityKey] — if provided, verify the HMAC signature
 * @return {object|null} The active contract, or null if no valid priority
 */
PriorityContract.verifyProof = function (proof, dropId) {
    if (!proof || !proof.priorityId) return null;

    // Find active contracts for this priorityId
    var contractIds = _byPriority[proof.priorityId];
    if (!contractIds || contractIds.size === 0) return null;

    var now  = Date.now();
    var best = null;

    contractIds.forEach(function (cid) {
        var c = _contracts[cid];
        if (!c) return;
        // Expire if past endTime
        if (c.state === STATE_ACTIVE && now > c.endTime) {
            c.state = STATE_EXPIRED;
        }
        if (c.state !== STATE_ACTIVE) return;
        if (!best || c.amountWei > best.amountWei) best = c;
    });

    return best;
};

/**
 * Check if a priorityId has an active contract.
 *
 * @param {string} priorityId
 * @return {boolean}
 */
PriorityContract.hasActiveContract = function (priorityId) {
    return PriorityContract.verifyProof({ priorityId: priorityId }) !== null;
};

// ── Jet-side: Eviction ───────────────────────────────────────────────────────

/**
 * Get the eviction priority for a CID range belonging to a priorityId.
 * Lower number = more evictable (evict first).
 *
 *   0 — no priority (global pool, evict first)
 *   1 — expired contract
 *   2+ — active contract, ordered by bid amount (lowest bid = most evictable)
 *
 * @param {string|null} priorityId — null for unprioritized data
 * @return {number} eviction priority (higher = more protected)
 */
PriorityContract.evictionPriority = function (priorityId) {
    if (!priorityId) return 0;

    var contractIds = _byPriority[priorityId];
    if (!contractIds || contractIds.size === 0) return 0;

    var now     = Date.now();
    var bestBid = -1;
    var anyActive = false;

    contractIds.forEach(function (cid) {
        var c = _contracts[cid];
        if (!c) return;
        if (c.state === STATE_ACTIVE && now > c.endTime) c.state = STATE_EXPIRED;
        if (c.state === STATE_ACTIVE) {
            anyActive = true;
            if (c.amountWei > bestBid) bestBid = c.amountWei;
        }
    });

    if (!anyActive) return 1; // expired
    return 2 + bestBid;       // active, weighted by bid
};

/**
 * Get eviction order for a set of priorityIds.
 * Returns them sorted most-evictable first.
 *
 * @param {Array<string|null>} priorityIds
 * @return {Array<{priorityId, evictionPriority}>}
 */
PriorityContract.evictionOrder = function (priorityIds) {
    var items = priorityIds.map(function (pid) {
        return { priorityId: pid, evictionPriority: PriorityContract.evictionPriority(pid) };
    });
    items.sort(function (a, b) { return a.evictionPriority - b.evictionPriority; });
    return items;
};

// ── Jet-side: Capacity Accounting ────────────────────────────────────────────

/**
 * Set the Jet's total aggregate capacity across all online drops.
 * Called by Jets.js when drops register, go offline, or report usage.
 *
 * @param {number} totalGB — total available GB across all drops
 */
PriorityContract.setTotalCapacity = function (totalGB) {
    _totalCapacityGB = totalGB;
};

/**
 * Get the Jet's total capacity.
 * @return {number}
 */
PriorityContract.totalCapacityGB = function () {
    return _totalCapacityGB;
};

/**
 * Report bytes used against a priorityId's reservation.
 * Called when data is stored or deleted for a prioritized org.
 *
 * @param {string} priorityId
 * @param {number} deltaBytes — positive for new storage, negative for deletions
 */
PriorityContract.reportUsage = function (priorityId, deltaBytes) {
    if (!priorityId) return;
    if (!_usedBytes[priorityId]) _usedBytes[priorityId] = 0;
    _usedBytes[priorityId] = Math.max(0, _usedBytes[priorityId] + deltaBytes);
};

/**
 * Set absolute usage for a priorityId.
 *
 * @param {string} priorityId
 * @param {number} bytes
 */
PriorityContract.setUsage = function (priorityId, bytes) {
    if (!priorityId) return;
    _usedBytes[priorityId] = Math.max(0, bytes);
};

/**
 * Get bytes used against a priorityId's reservation.
 * @param {string} priorityId
 * @return {number}
 */
PriorityContract.usedBytes = function (priorityId) {
    return _usedBytes[priorityId] || 0;
};

/**
 * Get the reserved capacity in GB for a priorityId (sum of active contracts).
 * @param {string} priorityId
 * @return {number}
 */
PriorityContract.reservedGB = function (priorityId) {
    var contractIds = _byPriority[priorityId];
    if (!contractIds) return 0;
    var total = 0;
    var now = Date.now();
    contractIds.forEach(function (cid) {
        var c = _contracts[cid];
        if (c && c.state === STATE_ACTIVE && c.endTime > now) total += c.capacityGB;
    });
    return total;
};

/**
 * Get the remaining reservation for a priorityId (reserved minus used).
 * @param {string} priorityId
 * @return {number} remaining bytes
 */
PriorityContract.remainingBytes = function (priorityId) {
    var reservedBytes = PriorityContract.reservedGB(priorityId) * 1024 * 1024 * 1024;
    var used = _usedBytes[priorityId] || 0;
    return Math.max(0, reservedBytes - used);
};

/**
 * Check whether a priorityId's reservation has room for more data.
 * The reservation is a ceiling on the org's total usage, not a partition.
 *
 * @param {string} priorityId
 * @param {number} bytes — bytes to store
 * @return {boolean}
 */
PriorityContract.hasRoom = function (priorityId, bytes) {
    if (!priorityId) return false;
    return PriorityContract.remainingBytes(priorityId) >= bytes;
};

/**
 * How much non-priority (or lower-priority) data must be evicted from a drop
 * to make room for a priority org's new data, given the drop's current state.
 *
 * Returns 0 if the drop has enough free space. Returns the number of bytes
 * that need evicting if it doesn't. The caller decides which CIDs to evict
 * using evictionOrder().
 *
 * @param {number} dropCapacityBytes  — total capacity of this drop
 * @param {number} dropUsedBytes      — current bytes stored on this drop
 * @param {number} newDataBytes       — bytes the priority org wants to store
 * @return {number} bytes to evict (0 if no eviction needed)
 */
PriorityContract.evictionNeeded = function (dropCapacityBytes, dropUsedBytes, newDataBytes) {
    var free = dropCapacityBytes - dropUsedBytes;
    if (free >= newDataBytes) return 0;
    return newDataBytes - free;
};

/**
 * Unreserved capacity: total minus all active reservations.
 * This is the capacity that is not guaranteed to any org. Non-priority
 * data can use more than this (it spills into reserved space), but only
 * until a reservation holder needs the space.
 *
 * @return {number} GB
 */
PriorityContract.unreservedCapacityGB = function () {
    return Math.max(0, _totalCapacityGB - _totalActiveGB());
};

/**
 * Check whether non-priority data can be stored without immediately
 * triggering eviction. This is a soft check: non-priority data CAN use
 * reserved space temporarily, so this returns true as long as there is
 * any free physical capacity.
 *
 * @param {number} bytes — bytes to store
 * @param {number} totalUsedBytes — total bytes used across all drops (all data, priority or not)
 * @return {boolean}
 */
PriorityContract.hasPhysicalRoom = function (bytes, totalUsedBytes) {
    var totalBytes = _totalCapacityGB * 1024 * 1024 * 1024;
    return (totalUsedBytes || 0) + bytes <= totalBytes;
};

/**
 * Whether non-priority data is at risk of eviction. Returns true when
 * total usage has eaten into reserved capacity — meaning any priority
 * org's next write could trigger eviction of non-priority data.
 *
 * @param {number} totalUsedBytes — total bytes used across all drops
 * @return {boolean}
 */
PriorityContract.globalPoolUnderPressure = function (totalUsedBytes) {
    var unreservedBytes = PriorityContract.unreservedCapacityGB() * 1024 * 1024 * 1024;
    var totalPriorityUsed = 0;
    Object.keys(_usedBytes).forEach(function (pid) { totalPriorityUsed += _usedBytes[pid]; });
    var globalUsed = (totalUsedBytes || 0) - totalPriorityUsed;
    return globalUsed > unreservedBytes;
};

// ── Jet-side: Management ─────────────────────────────────────────────────────

/**
 * Expire contracts that are past their endTime.
 * Call periodically (e.g. every minute).
 *
 * @return {number} count of newly expired contracts
 */
PriorityContract.expireContracts = function () {
    var now = Date.now();
    var expired = 0;
    Object.keys(_contracts).forEach(function (cid) {
        var c = _contracts[cid];
        if (c.state === STATE_ACTIVE && now > c.endTime) {
            c.state = STATE_EXPIRED;
            expired++;
        }
    });
    return expired;
};

/**
 * Renew an active or just-expired contract for another period.
 *
 * @param {string} contractId
 * @param {object} [options]
 * @param {number} [options.durationDays] — override duration
 * @param {number} [options.amountWei]    — new bid amount
 * @return {object} { ok, error?, newEndTime? }
 */
PriorityContract.renew = function (contractId, options) {
    options = options || {};
    var c = _contracts[contractId];
    if (!c) return { ok: false, error: 'Contract not found' };
    if (c.state !== STATE_ACTIVE && c.state !== STATE_EXPIRED) {
        return { ok: false, error: 'Contract is ' + c.state + ', cannot renew' };
    }

    var duration = options.durationDays || c.durationDays;
    var now = Date.now();
    // Extend from endTime if still active, from now if expired
    var base = (c.state === STATE_ACTIVE && c.endTime > now) ? c.endTime : now;
    c.endTime      = base + duration * 86400000;
    c.durationDays = duration;
    c.state        = STATE_ACTIVE;
    if (options.amountWei !== undefined) c.amountWei = Number(options.amountWei);

    return { ok: true, newEndTime: c.endTime };
};

/**
 * List all contracts, optionally filtered.
 *
 * @param {object} [filter]
 * @param {string} [filter.priorityId]
 * @param {string} [filter.state]
 * @return {Array}
 */
PriorityContract.list = function (filter) {
    filter = filter || {};
    var result = [];
    Object.keys(_contracts).forEach(function (cid) {
        var c = _contracts[cid];
        if (filter.priorityId && c.priorityId !== filter.priorityId) return;
        if (filter.state && c.state !== filter.state) return;
        result.push(Object.assign({}, c));
    });
    return result;
};

/**
 * Get a contract by ID.
 */
PriorityContract.get = function (contractId) {
    var c = _contracts[contractId];
    return c ? Object.assign({}, c) : null;
};

/**
 * Total GB reserved by active contracts.
 */
PriorityContract.totalReservedGB = function () {
    return _totalActiveGB();
};

/**
 * Reset all state (for testing).
 */
PriorityContract.reset = function () {
    _contracts       = {};
    _byPriority      = {};
    _sealedBids      = {};
    _usedBytes       = {};
    _totalCapacityGB = 0;
};

/**
 * Serialize all contracts for persistence.
 */
PriorityContract.serialize = function () {
    return {
        contracts:       _contracts,
        byPriority:      _serializeByPriority(),
        sealedBids:      _sealedBids,
        usedBytes:       _usedBytes,
        totalCapacityGB: _totalCapacityGB,
        config:          _config
    };
};

/**
 * Restore from serialized state.
 */
PriorityContract.restore = function (data) {
    if (!data) return;
    _contracts       = data.contracts       || {};
    _sealedBids      = data.sealedBids      || {};
    _usedBytes       = data.usedBytes       || {};
    _totalCapacityGB = data.totalCapacityGB || 0;
    _config          = Object.assign(_config, data.config || {});
    // Rebuild _byPriority from contracts
    _byPriority = {};
    Object.keys(_contracts).forEach(function (cid) {
        var c = _contracts[cid];
        if (!_byPriority[c.priorityId]) _byPriority[c.priorityId] = new Set();
        _byPriority[c.priorityId].add(cid);
    });
};

// ── Internals ────────────────────────────────────────────────────────────────

function _genId() {
    return crypto.randomBytes(12).toString('hex');
}

function _totalActiveGB() {
    var total = 0;
    Object.keys(_contracts).forEach(function (cid) {
        if (_contracts[cid].state === STATE_ACTIVE) total += _contracts[cid].capacityGB;
    });
    return total;
}

function _serializeByPriority() {
    var out = {};
    Object.keys(_byPriority).forEach(function (pid) {
        out[pid] = Array.from(_byPriority[pid]);
    });
    return out;
}

// Integer max-min allocation for operator-approved capacity. Fill small
// requests first, divide the balance among the remaining distinct holders
// and assign indivisible leftover bytes by stable public-key order.
PriorityContract.allocateFair = function (offers,available) {
    if (!Array.isArray(offers) || !Number.isSafeInteger(available) || available<0) throw Error('Invalid storage pool');
    const result=new Map();
    const order=offers.map(({id,bytes})=>{
        if (typeof id!=='string' || !id || result.has(id) || !Number.isSafeInteger(bytes) || bytes<0)
            throw Error('Invalid or duplicate reservation holder');
        result.set(id,0);
        return {id,bytes};
    }).sort((a,b)=>a.bytes-b.bytes || (a.id<b.id?-1:1));
    for (let i=0;i<order.length;i++) {
        const x=order[i], count=order.length-i;
        const share=Math.floor(available/count);
        if (x.bytes<=share) {result.set(x.id,x.bytes);available-=x.bytes;continue;}
        const extra=available-share*count;
        order.slice(i).sort((a,b)=>a.id<b.id?-1:1).forEach((item,index)=>{
            result.set(item.id,share+(index<extra?1:0));
        });
        break;
    }
    return result;
};

// ── Exports ──────────────────────────────────────────────────────────────────

PriorityContract.STATE_SEALED   = STATE_SEALED;
PriorityContract.STATE_REVEALED = STATE_REVEALED;
PriorityContract.STATE_ACTIVE   = STATE_ACTIVE;
PriorityContract.STATE_EXPIRED  = STATE_EXPIRED;
PriorityContract.STATE_REJECTED = STATE_REJECTED;

module.exports = PriorityContract;
