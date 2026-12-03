'use strict';
/**
 * Safecloud Backup — macOS Watcher
 *
 * Uses the `fsevents` npm package (native macOS FSEvents binding).
 * FSEvents is recursive by default and low-CPU — the same API
 * Time Machine uses for its file monitoring.
 *
 * Install: npm install fsevents
 * (macOS only — the package is a no-op / unavailable on other platforms)
 *
 * Event coalescing: FSEvents delivers coalesced events, meaning multiple
 * rapid changes to the same file may arrive as a single event. This is
 * the desired behavior for the backup agent, since the change queue
 * debounces anyway.
 *
 * @module Safecloud/Backup/Watcher/macos
 */

var EventEmitter = require('events');
var path         = require('path');

var _fsevents = null;

function _getFsevents() {
    if (_fsevents) { return _fsevents; }
    try {
        _fsevents = require('fsevents');
    } catch (e) {
        throw new Error(
            'Safecloud macOS watcher requires the fsevents package. ' +
            'Run: npm install fsevents  ' +
            '(macOS only, provides native FSEvents bindings). ' +
            'Original: ' + e.message
        );
    }
    return _fsevents;
}

/**
 * @class MacOSWatcher
 * @extends EventEmitter
 *
 * @param {String} watchPath  Directory to watch
 * @param {Object} [options]
 *   @param {Array} [options.ignore]  Patterns to ignore
 */
function MacOSWatcher(watchPath, options) {
    EventEmitter.call(this);

    this._watchPath = path.resolve(watchPath);
    this._options   = options || {};
    this._ignore    = options && options.ignore || [];
    this._watcher   = null;
    this._running   = false;
}

MacOSWatcher.prototype = Object.create(EventEmitter.prototype);
MacOSWatcher.prototype.constructor = MacOSWatcher;

/**
 * Start watching.
 * @method start
 */
MacOSWatcher.prototype.start = function start() {
    var self      = this;
    var fsevents  = _getFsevents();
    self._running = true;

    self._watcher = fsevents.watch(self._watchPath, function (filePath, flags, id) {
        if (!self._running) { return; }

        var relPath = path.relative(self._watchPath, filePath);
        if (!relPath || relPath.startsWith('..')) { return; }

        // Ignore check
        for (var i = 0; i < self._ignore.length; i++) {
            if (relPath.indexOf(self._ignore[i]) !== -1) { return; }
        }

        // .safecloud internal directory
        if (relPath.startsWith('.safecloud')) { return; }

        var eventType = _flagsToEventType(flags, fsevents);
        self.emit('change', eventType, relPath);
    });
};

/**
 * Stop watching.
 * @method stop
 */
MacOSWatcher.prototype.stop = function stop() {
    this._running = false;
    if (this._watcher) {
        // fsevents.watch returns a stop function in newer versions,
        // or an object with .stop() in older ones
        if (typeof this._watcher === 'function') {
            this._watcher();
        } else if (this._watcher.stop) {
            this._watcher.stop();
        }
        this._watcher = null;
    }
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Map FSEvents flags to standard event types.
 * @private
 */
function _flagsToEventType(flags, fsevents) {
    // fsevents constants
    var CREATED  = fsevents.Constants && fsevents.Constants.ItemCreated;
    var REMOVED  = fsevents.Constants && fsevents.Constants.ItemRemoved;
    var RENAMED  = fsevents.Constants && fsevents.Constants.ItemRenamed;

    if (CREATED && (flags & CREATED)) { return 'add'; }
    if (REMOVED && (flags & REMOVED)) { return 'delete'; }
    if (RENAMED && (flags & RENAMED)) { return 'rename'; }
    return 'change';
}

module.exports = MacOSWatcher;
