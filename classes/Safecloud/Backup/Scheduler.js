'use strict';
/**
 * Safecloud Backup — Scheduler
 *
 * Manages periodic full-directory rescans, bandwidth throttling, and
 * sync scheduling (only sync during configured hours). Works with the
 * Agent to enforce rate limits on uploads and downloads.
 *
 * @module Safecloud/Backup/Scheduler
 */

var os = require('os');

/**
 * @class Scheduler
 *
 * @param {Object} options
 *   @param {Number}  [options.rescanIntervalMs=3600000]  Full rescan interval (default 1 hour)
 *   @param {Number}  [options.debounceMs=2000]           Change queue debounce (default 2s)
 *   @param {Object}  [options.schedule]                  Sync schedule
 *     @param {Boolean} [options.schedule.enabled=false]  Whether to restrict sync to a time window
 *     @param {Number}  [options.schedule.startHour=0]    Start hour (0–23, local time)
 *     @param {Number}  [options.schedule.endHour=24]     End hour (0–23, local time)
 *   @param {Object}  [options.bandwidth]                 Bandwidth limits
 *     @param {Number}  [options.bandwidth.uploadKBps=0]      Upload limit KB/s (0 = unlimited)
 *     @param {Number}  [options.bandwidth.downloadKBps=0]    Download limit KB/s (0 = unlimited)
 *     @param {Number}  [options.bandwidth.lanUploadKBps=0]   LAN upload limit KB/s
 *     @param {Number}  [options.bandwidth.lanDownloadKBps=0] LAN download limit KB/s
 *     @param {Boolean} [options.bandwidth.meteredPause=false] Pause on metered connections
 */
function Scheduler(options) {
    options = options || {};

    this._rescanIntervalMs = options.rescanIntervalMs || 3600000;
    this._debounceMs       = options.debounceMs || 2000;
    this._schedule         = options.schedule || { enabled: false, startHour: 0, endHour: 24 };
    this._bandwidth        = options.bandwidth || {};

    this._agent       = null;
    this._rescanTimer = null;
    this._lastRescan  = 0;
    this._running     = false;

    // Token bucket state for bandwidth throttling
    this._uploadTokens   = 0;
    this._downloadTokens = 0;
    this._lastRefill     = Date.now();
}

/**
 * Begin periodic rescan timer and apply bandwidth limits.
 * @method start
 * @param {Agent} agent  The backup agent to control
 */
Scheduler.prototype.start = function start(agent) {
    var self    = this;
    self._agent = agent;
    self._running = true;
    self._lastRescan = Date.now();

    self._rescanTimer = setInterval(function () {
        if (!self._running) { return; }
        if (!self.shouldSync()) { return; }

        self._lastRescan = Date.now();
        agent.syncAll().catch(function (err) {
            if (agent.emit) {
                agent.emit('error', { scheduler: true, error: err });
            }
        });
    }, self._rescanIntervalMs);

    // Don't hold the process open
    if (self._rescanTimer.unref) {
        self._rescanTimer.unref();
    }
};

/**
 * Stop the scheduler.
 * @method stop
 */
Scheduler.prototype.stop = function stop() {
    this._running = false;
    if (this._rescanTimer) {
        clearInterval(this._rescanTimer);
        this._rescanTimer = null;
    }
    this._agent = null;
};

/**
 * Check whether sync should proceed right now based on schedule
 * and metered-connection status.
 * @method shouldSync
 * @return {Boolean}
 */
Scheduler.prototype.shouldSync = function shouldSync() {
    if (!this._running) { return false; }

    // Check schedule window
    if (this._schedule.enabled) {
        var hour = new Date().getHours();
        var start = this._schedule.startHour || 0;
        var end   = this._schedule.endHour || 24;

        if (start < end) {
            // Normal range: e.g. 22–06 wraps, 09–17 doesn't
            if (hour < start || hour >= end) { return false; }
        } else {
            // Wrapped range: e.g. startHour=22, endHour=6
            if (hour < start && hour >= end) { return false; }
        }
    }

    // Check metered connection
    if (this._bandwidth.meteredPause && this.isMetered()) {
        return false;
    }

    return true;
};

/**
 * Throttle a transfer direction. Returns a promise that resolves after
 * the appropriate delay to maintain the configured bandwidth limit.
 *
 * Uses a simple token-bucket approach: tokens refill at the rate limit,
 * consumed by each transfer.
 *
 * @method throttle
 * @param {String} direction  'upload' or 'download'
 * @param {Number} bytes      Number of bytes to transfer
 * @return {Promise}          Resolves when the transfer may proceed
 */
Scheduler.prototype.throttle = function throttle(direction, bytes) {
    var limitKBps = direction === 'upload'
        ? (this._bandwidth.uploadKBps || 0)
        : (this._bandwidth.downloadKBps || 0);

    // 0 = unlimited
    if (!limitKBps) {
        return Promise.resolve();
    }

    var limitBps = limitKBps * 1024;
    var now      = Date.now();
    var elapsed  = (now - this._lastRefill) / 1000;
    this._lastRefill = now;

    // Refill tokens
    var refill = elapsed * limitBps;
    if (direction === 'upload') {
        this._uploadTokens = Math.min(this._uploadTokens + refill, limitBps * 2);
        this._uploadTokens -= bytes;
        if (this._uploadTokens < 0) {
            var delayMs = Math.ceil((-this._uploadTokens / limitBps) * 1000);
            this._uploadTokens = 0;
            return _delay(delayMs);
        }
    } else {
        this._downloadTokens = Math.min(this._downloadTokens + refill, limitBps * 2);
        this._downloadTokens -= bytes;
        if (this._downloadTokens < 0) {
            var delayMs2 = Math.ceil((-this._downloadTokens / limitBps) * 1000);
            this._downloadTokens = 0;
            return _delay(delayMs2);
        }
    }

    return Promise.resolve();
};

/**
 * Detect whether the current network connection is metered.
 * Uses platform heuristics — not perfectly reliable.
 * @method isMetered
 * @return {Boolean}
 */
Scheduler.prototype.isMetered = function isMetered() {
    // Node.js has no native metered-connection API.
    // On macOS/Windows/Linux, detecting this requires platform-specific
    // calls (networksetup, PowerShell, nmcli). For now, return false
    // and let the agent config override via bandwidth.meteredPause.
    //
    // A future version can shell out to:
    //   macOS:   networksetup -getinfo Wi-Fi
    //   Windows: powershell (Get-NetConnectionProfile).IsMetered
    //   Linux:   nmcli -t -f GENERAL.METERED dev show
    return false;
};

/**
 * Milliseconds until the next scheduled rescan.
 * @method nextScanIn
 * @return {Number}
 */
Scheduler.prototype.nextScanIn = function nextScanIn() {
    if (!this._running) { return Infinity; }
    var elapsed = Date.now() - this._lastRescan;
    var remaining = this._rescanIntervalMs - elapsed;
    return Math.max(0, remaining);
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

function _delay(ms) {
    return new Promise(function (resolve) {
        setTimeout(resolve, ms);
    });
}

module.exports = Scheduler;
