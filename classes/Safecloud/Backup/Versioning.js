'use strict';
/**
 * Safecloud Backup — Versioning
 *
 * Implements four version-retention strategies:
 *
 *   none       — keep only the latest version
 *   simple     — keep the last N versions (default 5)
 *   staggered  — 1/hour for 24h, 1/day for 30d, 1/week for 52w
 *   continuous  — keep every version (never prune)
 *
 * Each "version" is a Streams message ordinal + timestamp + manifest CID.
 * Since chunks are content-addressed, unchanged files share storage
 * across versions — only the manifest itself is duplicated per version.
 *
 * @module Safecloud/Backup/Versioning
 */

var HOUR = 3600000;
var DAY  = 86400000;
var WEEK = 604800000;

/**
 * @class Versioning
 *
 * @param {Object} options
 * @param {String} options.strategy  'none' | 'simple' | 'staggered' | 'continuous'
 * @param {Object} [options.options]  Strategy-specific config
 *   simple:    { keep: 5 }
 *   staggered: { hourly: 24, daily: 30, weekly: 52 }
 */
function Versioning(options) {
    this.strategy = options.strategy || 'none';
    this.options  = options.options  || {};
    this._versions = []; // [{ordinal, timestamp, manifestCid}]
}

/**
 * Register a new version.
 *
 * @method addVersion
 * @param {Number} ordinal      Streams message ordinal
 * @param {Number} timestamp    Unix timestamp (ms)
 * @param {String} manifestCid  CID of the encrypted manifest
 */
Versioning.prototype.addVersion = function (ordinal, timestamp, manifestCid) {
    this._versions.push({
        ordinal:     ordinal,
        timestamp:   timestamp,
        manifestCid: manifestCid
    });
    // Keep sorted by timestamp descending (newest first)
    this._versions.sort(function (a, b) { return b.timestamp - a.timestamp; });
};

/**
 * Check whether a specific version should be kept under the current strategy.
 *
 * @method shouldKeep
 * @param  {Number} versionTimestamp    Timestamp of the version to check
 * @param  {Array}  allTimestamps       All version timestamps (sorted desc)
 * @return {Boolean}
 */
Versioning.prototype.shouldKeep = function (versionTimestamp, allTimestamps) {
    switch (this.strategy) {
        case 'continuous':
            return true;

        case 'none':
            // Keep only the most recent
            return versionTimestamp === allTimestamps[0];

        case 'simple': {
            var keep = this.options.keep || 5;
            var idx  = allTimestamps.indexOf(versionTimestamp);
            return idx >= 0 && idx < keep;
        }

        case 'staggered':
            return this._shouldKeepStaggered(versionTimestamp, allTimestamps);

        default:
            return true;
    }
};

/**
 * Staggered retention: keep 1 per hour for the last N hours,
 * 1 per day for N days, 1 per week for N weeks.
 * Always keep the newest version.
 *
 * @method _shouldKeepStaggered
 * @private
 */
Versioning.prototype._shouldKeepStaggered = function (ts, allTimestamps) {
    var now       = Date.now();
    var hourly    = this.options.hourly || 24;
    var daily     = this.options.daily  || 30;
    var weekly    = this.options.weekly || 52;
    var age       = now - ts;

    // Always keep the newest
    if (ts === allTimestamps[0]) { return true; }

    // Within hourly window: keep the latest per hour-bucket
    if (age < hourly * HOUR) {
        return _isBucketRepresentative(ts, allTimestamps, HOUR, now);
    }

    // Within daily window: keep the latest per day-bucket
    if (age < daily * DAY) {
        return _isBucketRepresentative(ts, allTimestamps, DAY, now);
    }

    // Within weekly window: keep the latest per week-bucket
    if (age < weekly * WEEK) {
        return _isBucketRepresentative(ts, allTimestamps, WEEK, now);
    }

    // Beyond all windows: discard
    return false;
};

/**
 * Check if `ts` is the most recent timestamp in its time bucket.
 * @private
 */
function _isBucketRepresentative(ts, allTimestamps, bucketSize, now) {
    var bucket = Math.floor((now - ts) / bucketSize);
    var best   = null;

    for (var i = 0; i < allTimestamps.length; i++) {
        var b = Math.floor((now - allTimestamps[i]) / bucketSize);
        if (b === bucket) {
            if (best === null || allTimestamps[i] > best) {
                best = allTimestamps[i];
            }
        }
    }
    return ts === best;
}

/**
 * Determine which versions to remove under the current strategy.
 *
 * @method prune
 * @param  {Array} [versions]  Optional override; defaults to internal list.
 *   Each: {ordinal, timestamp, manifestCid}
 * @return {Array}  Ordinals of versions to remove
 */
Versioning.prototype.prune = function (versions) {
    var list = versions || this._versions;
    if (!list.length) { return []; }

    var timestamps = list.map(function (v) { return v.timestamp; });
    timestamps.sort(function (a, b) { return b - a; }); // descending

    var self = this;
    return list
        .filter(function (v) {
            return !self.shouldKeep(v.timestamp, timestamps);
        })
        .map(function (v) { return v.ordinal; });
};

/**
 * Return all tracked versions, newest first.
 *
 * @method list
 * @return {Array}  [{ordinal, timestamp, manifestCid}]
 */
Versioning.prototype.list = function () {
    return this._versions.slice();
};

module.exports = Versioning;
