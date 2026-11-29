'use strict';
/**
 * StorageMarket — Drop selection and cold migration.
 *
 * Drops post their available capacity and price-per-GB-month in OCP claims.
 * Clients pick Drops by price, latency, geography, and reputation (spot
 * check pass rate). No auction — a sorted list. The OCP claim is the offer,
 * the Streams message is the acceptance, the Safebux stake is the enforcement.
 *
 * @module Safecloud/StorageMarket
 */

var BYTES_PER_GB = 1073741824;

// ─── StorageMarket ──────────────────────────────────────────────────────────

/**
 * @class StorageMarket
 * @param {Object} [options]
 * @param {Object} [options.drops] — map: dropId → { capacity, pricePerGBMonth, latencyMs, region, reputation }
 * @param {number} [options.defaultLatencyThreshold] — ms (default 5000)
 * @param {number} [options.defaultMinReputation] — 0–1 (default 0.8)
 */
function StorageMarket(options) {
    options = options || {};
    this._drops = {};
    this._defaultLatencyThreshold = options.defaultLatencyThreshold || 5000;
    this._defaultMinReputation = options.defaultMinReputation || 0.8;

    if (options.drops) {
        var ids = Object.keys(options.drops);
        for (var i = 0; i < ids.length; i++) {
            this._drops[ids[i]] = options.drops[ids[i]];
        }
    }
}

/**
 * Add or update a Drop in the market.
 * @param {string} dropId
 * @param {Object} info — { capacity, pricePerGBMonth, latencyMs, region, reputation }
 */
StorageMarket.prototype.addDrop = function (dropId, info) {
    this._drops[dropId] = info;
};

/**
 * Remove a Drop from the market.
 * @param {string} dropId
 */
StorageMarket.prototype.removeDrop = function (dropId) {
    delete this._drops[dropId];
};

/**
 * List Drops sorted and filtered.
 * @param {Object} [options]
 * @param {string} [options.sortBy] — 'price'|'latency'|'reputation' (default 'price')
 * @param {string} [options.region] — filter by region
 * @param {number} [options.minReputation] — minimum reputation (0–1)
 * @param {number} [options.maxLatency] — maximum latency in ms
 * @param {number} [options.minCapacity] — minimum available capacity in bytes
 * @return {Array} [{ dropId, capacity, pricePerGBMonth, latencyMs, region, reputation }]
 */
StorageMarket.prototype.listDrops = function (options) {
    options = options || {};
    var sortBy = options.sortBy || 'price';
    var ids = Object.keys(this._drops);
    var result = [];

    for (var i = 0; i < ids.length; i++) {
        var d = this._drops[ids[i]];
        if (!d) { continue; }

        // Filter
        if (options.region && d.region !== options.region) { continue; }
        if (options.minReputation && (d.reputation || 0) < options.minReputation) { continue; }
        if (options.maxLatency && (d.latencyMs || 0) > options.maxLatency) { continue; }
        if (options.minCapacity && (d.capacity || 0) < options.minCapacity) { continue; }

        result.push({
            dropId:         ids[i],
            capacity:       d.capacity || 0,
            pricePerGBMonth: d.pricePerGBMonth || 0,
            latencyMs:      d.latencyMs || 0,
            region:         d.region || '',
            reputation:     d.reputation || 0
        });
    }

    // Sort
    result.sort(function (a, b) {
        if (sortBy === 'latency') { return a.latencyMs - b.latencyMs; }
        if (sortBy === 'reputation') { return b.reputation - a.reputation; }
        // Default: price ascending
        return a.pricePerGBMonth - b.pricePerGBMonth;
    });

    return result;
};

/**
 * Select optimal Drops for storing data.
 * @param {number} sizeBytes — total data size
 * @param {number} [replicationFactor] — default 3
 * @return {Array} [dropId] — selected Drops
 */
StorageMarket.prototype.selectDrops = function (sizeBytes, replicationFactor) {
    replicationFactor = replicationFactor || 3;

    var candidates = this.listDrops({
        minCapacity:    sizeBytes,
        minReputation:  this._defaultMinReputation,
        maxLatency:     this._defaultLatencyThreshold,
        sortBy:         'price'
    });

    // If not enough candidates meeting thresholds, relax requirements
    if (candidates.length < replicationFactor) {
        candidates = this.listDrops({
            minCapacity: sizeBytes,
            sortBy:      'price'
        });
    }

    var selected = [];
    var regions = {};

    // Prefer geographic diversity
    for (var i = 0; i < candidates.length && selected.length < replicationFactor; i++) {
        var c = candidates[i];
        // Skip if we already have a Drop in this region (unless we need more)
        if (c.region && regions[c.region] && selected.length < replicationFactor - 1) {
            continue;
        }
        selected.push(c.dropId);
        if (c.region) { regions[c.region] = true; }
    }

    // Fill remaining from any region
    if (selected.length < replicationFactor) {
        for (var j = 0; j < candidates.length && selected.length < replicationFactor; j++) {
            if (selected.indexOf(candidates[j].dropId) === -1) {
                selected.push(candidates[j].dropId);
            }
        }
    }

    return selected;
};

/**
 * Estimate monthly cost for storing data.
 * @param {number} sizeGB
 * @param {number} [replicationFactor] — default 3
 * @return {Object} { monthly, annual, perDrop, drops }
 */
StorageMarket.prototype.getCostEstimate = function (sizeGB, replicationFactor) {
    replicationFactor = replicationFactor || 3;
    var sizeBytes = sizeGB * BYTES_PER_GB;
    var selected = this.selectDrops(sizeBytes, replicationFactor);

    var totalMonthly = 0;
    var drops = [];

    for (var i = 0; i < selected.length; i++) {
        var d = this._drops[selected[i]];
        var cost = d ? d.pricePerGBMonth * sizeGB : 0;
        totalMonthly += cost;
        drops.push({ dropId: selected[i], monthly: cost });
    }

    return {
        monthly: totalMonthly,
        annual:  totalMonthly * 12,
        perDrop: selected.length > 0 ? totalMonthly / selected.length : 0,
        drops:   drops
    };
};

/**
 * Identify cold data for migration to cheaper Drops.
 * @param {Array} manifests — [{ cid, lastAccessed (timestamp), dropId, sizeBytes }]
 * @param {number} maxAgeDays — age threshold for cold classification
 * @return {Object} { toMigrate: [{ cid, fromDrop, toDrop, savings }] }
 */
StorageMarket.prototype.migrateCold = function (manifests, maxAgeDays) {
    var now = Date.now();
    var maxAgeMs = maxAgeDays * 86400000;
    var toMigrate = [];

    // Find cheapest Drops
    var cheapest = this.listDrops({ sortBy: 'price' });
    if (!cheapest.length) { return { toMigrate: [] }; }

    for (var i = 0; i < manifests.length; i++) {
        var m = manifests[i];
        if (!m.lastAccessed || now - m.lastAccessed < maxAgeMs) { continue; }

        var currentDrop = this._drops[m.dropId];
        if (!currentDrop) { continue; }

        // Find a cheaper alternative
        for (var j = 0; j < cheapest.length; j++) {
            var candidate = cheapest[j];
            if (candidate.dropId === m.dropId) { continue; }

            var candidateInfo = this._drops[candidate.dropId];
            if (!candidateInfo) { continue; }

            if (candidateInfo.pricePerGBMonth < currentDrop.pricePerGBMonth) {
                var sizeGB = (m.sizeBytes || 0) / BYTES_PER_GB;
                var savings = (currentDrop.pricePerGBMonth - candidateInfo.pricePerGBMonth) * sizeGB;
                toMigrate.push({
                    cid:      m.cid,
                    fromDrop: m.dropId,
                    toDrop:   candidate.dropId,
                    savings:  savings
                });
                break;
            }
        }
    }

    return { toMigrate: toMigrate };
};

/**
 * Get market statistics.
 * @return {Object} { avgPrice, medianPrice, totalCapacity, dropCount }
 */
StorageMarket.prototype.getMarketStats = function () {
    var ids = Object.keys(this._drops);
    if (!ids.length) {
        return { avgPrice: 0, medianPrice: 0, totalCapacity: 0, dropCount: 0 };
    }

    var prices = [];
    var totalCapacity = 0;

    for (var i = 0; i < ids.length; i++) {
        var d = this._drops[ids[i]];
        if (d) {
            prices.push(d.pricePerGBMonth || 0);
            totalCapacity += d.capacity || 0;
        }
    }

    prices.sort(function (a, b) { return a - b; });
    var avg = 0;
    for (var j = 0; j < prices.length; j++) { avg += prices[j]; }
    avg = avg / prices.length;

    var median;
    var mid = Math.floor(prices.length / 2);
    if (prices.length % 2 === 0) {
        median = (prices[mid - 1] + prices[mid]) / 2;
    } else {
        median = prices[mid];
    }

    return {
        avgPrice:      avg,
        medianPrice:   median,
        totalCapacity: totalCapacity,
        dropCount:     ids.length
    };
};

module.exports = StorageMarket;
