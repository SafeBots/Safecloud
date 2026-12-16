'use strict';
/**
 * ServerDrop.js — filesystem-backed Drop for cloud VMs.
 *
 * Wraps Storage/Filesystem.js into a full Drop node that:
 *   - stores chunks on attached block volumes (EBS, GCP PD, Azure MD)
 *   - tracks storage stats (chunks stored, bytes, capacity)
 *   - tracks Safebux earnings (from spot-check passes and storage time)
 *   - exposes an admin API for the DropAdmin panel
 *   - integrates with Jets.js via Drops.initStorage()
 *
 * This is a shim over the existing Drop code path — it doesn't duplicate
 * any Drop logic. It configures Storage/Filesystem.js as the backend and
 * lets Jets.js route chunk I/O through Drops.putChunks()/getChunks().
 *
 * @class Safecloud_ServerDrop
 */

var fs   = require('fs');
var path = require('path');
var crypto = require('crypto');

/**
 * @method create
 * @static
 * @param {Object}   options
 * @param {String}   options.storageDir     Root directory for chunk storage
 * @param {String}   [options.dropId]       Unique Drop ID (generated if omitted)
 * @param {String}   [options.tier='online']  'local' | 'online' | 'detachable'
 * @param {Number}   [options.capacityBytes] Advertised capacity (default: volume available)
 * @param {Number}   [options.pricePerGBMonth=0]  Safebux price per GB-month
 * @param {Function} [options.log]
 * @return {Object}  { init, stats, earnings, dropId, store }
 */
function create(options) {
    options = options || {};
    var storageDir = options.storageDir;
    var dropId     = options.dropId || 'drop-' + crypto.randomBytes(8).toString('hex');
    var tier       = options.tier || 'online';
    var pricePerGBMonth = options.pricePerGBMonth || 0;
    var log        = options.log || function () {};

    if (!storageDir) { throw new Error('ServerDrop: storageDir is required'); }

    // State
    var state = {
        dropId:         dropId,
        tier:           tier,
        storageDir:     storageDir,
        chunksStored:   0,
        bytesStored:    0,
        capacityBytes:  options.capacityBytes || 0,
        startTime:      Date.now(),
        spotChecks:     { passed: 0, failed: 0 },
        safebuxEarned:  0,
        pricePerGBMonth: pricePerGBMonth,
        status:         'starting'
    };

    // The filesystem backend
    var FilesystemStorage = require('./Storage/Filesystem');
    var store = Object.create(FilesystemStorage);

    /**
     * Initialize the Drop: create storage directory, scan existing chunks.
     * @return {Promise<void>}
     */
    async function init() {
        await store.init({ storageDir: storageDir });

        // Scan for existing chunks
        try {
            var cids = await store.list('');
            state.chunksStored = cids.length;
            // Estimate bytes from file sizes
            var totalBytes = 0;
            for (var i = 0; i < cids.length; i++) {
                try {
                    var filePath = path.join(storageDir, cids[i].slice(0, 2), cids[i] + '.bin');
                    var stat = fs.statSync(filePath);
                    totalBytes += stat.size;
                } catch (e) {}
            }
            state.bytesStored = totalBytes;
        } catch (e) {
            // Empty store
        }

        // Get capacity from filesystem if not set
        if (!state.capacityBytes) {
            try {
                var fsStat = fs.statfsSync(storageDir);
                state.capacityBytes = fsStat.blocks * fsStat.bsize;
            } catch (e) {
                state.capacityBytes = 0;
            }
        }

        state.status = 'running';
        log('ServerDrop: initialized at ' + storageDir +
            ' (' + state.chunksStored + ' chunks, ' +
            _humanBytes(state.bytesStored) + ' stored, ' +
            _humanBytes(state.capacityBytes) + ' capacity)');
    }

    /**
     * A storage wrapper that tracks stats on put/delete.
     * Pass this to Drops.initStorage().
     */
    var trackedStore = {
        get: function (cid) { return store.get(cid); },
        has: function (cid) { return store.has(cid); },
        list: function (prefix) { return store.list(prefix); },
        put: function (cid, buf) {
            return store.put(cid, buf).then(function () {
                state.chunksStored++;
                state.bytesStored += buf.length;
            });
        },
        delete: function (cid) {
            return store.has(cid).then(function (exists) {
                if (!exists) { return; }
                return store.get(cid).then(function (buf) {
                    return store.delete(cid).then(function () {
                        state.chunksStored = Math.max(0, state.chunksStored - 1);
                        if (buf) { state.bytesStored = Math.max(0, state.bytesStored - buf.length); }
                    });
                });
            });
        }
    };

    /**
     * Record a spot-check result.
     * @param {Boolean} passed
     * @param {Number}  [reward=0]  Safebux earned from this check
     */
    function recordSpotCheck(passed, reward) {
        if (passed) {
            state.spotChecks.passed++;
            state.safebuxEarned += (reward || 0);
        } else {
            state.spotChecks.failed++;
        }
    }

    /**
     * Calculate estimated earnings based on storage time and price.
     * @return {Number} estimated Safebux earned from storage alone
     */
    function storageEarnings() {
        var uptimeHours = (Date.now() - state.startTime) / 3600000;
        var gbStored    = state.bytesStored / 1073741824;
        // Pro-rate the monthly price to hours
        return gbStored * state.pricePerGBMonth * (uptimeHours / 730);
    }

    /**
     * Get current stats.
     * @return {Object}
     */
    function stats() {
        return {
            dropId:          state.dropId,
            tier:            state.tier,
            status:          state.status,
            storageDir:      state.storageDir,
            chunksStored:    state.chunksStored,
            bytesStored:     state.bytesStored,
            bytesStoredHuman: _humanBytes(state.bytesStored),
            capacityBytes:   state.capacityBytes,
            capacityHuman:   _humanBytes(state.capacityBytes),
            utilization:     state.capacityBytes ? (state.bytesStored / state.capacityBytes) : 0,
            uptimeMs:        Date.now() - state.startTime,
            spotChecks:      Object.assign({}, state.spotChecks),
            safebuxEarned:   state.safebuxEarned + storageEarnings(),
            pricePerGBMonth: state.pricePerGBMonth
        };
    }

    /**
     * Get the state file path (persisted across restarts).
     */
    function stateFilePath() {
        return path.join(storageDir, '.drop-state.json');
    }

    /**
     * Save state to disk.
     */
    function saveState() {
        try {
            var data = JSON.stringify(state, null, 2);
            fs.writeFileSync(stateFilePath() + '.tmp', data);
            fs.renameSync(stateFilePath() + '.tmp', stateFilePath());
        } catch (e) {
            log('ServerDrop: failed to save state: ' + e.message);
        }
    }

    /**
     * Load state from disk (if exists).
     */
    function loadState() {
        try {
            var data = JSON.parse(fs.readFileSync(stateFilePath(), 'utf8'));
            if (data.dropId) { state.dropId = data.dropId; }
            if (data.safebuxEarned) { state.safebuxEarned = data.safebuxEarned; }
            if (data.spotChecks) { state.spotChecks = data.spotChecks; }
            if (data.pricePerGBMonth != null) { state.pricePerGBMonth = data.pricePerGBMonth; }
            if (data.tier) { state.tier = data.tier; }
            log('ServerDrop: restored state for ' + state.dropId);
        } catch (e) {
            // No previous state
        }
    }

    // Load state on creation
    loadState();

    return {
        init:            init,
        store:           trackedStore,
        stats:           stats,
        recordSpotCheck: recordSpotCheck,
        saveState:       saveState,
        dropId:          dropId,
        state:           state
    };
}

function _humanBytes(n) {
    if (n >= 1099511627776) { return (n / 1099511627776).toFixed(1) + ' TB'; }
    if (n >= 1073741824)    { return (n / 1073741824).toFixed(1) + ' GB'; }
    if (n >= 1048576)       { return (n / 1048576).toFixed(1) + ' MB'; }
    return Math.round(n / 1024) + ' KB';
}

module.exports = { create: create };
