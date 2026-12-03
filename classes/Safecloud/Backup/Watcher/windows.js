'use strict';
/**
 * Safecloud Backup — Windows Watcher
 *
 * Uses chokidar for file watching on Windows, which wraps the native
 * ReadDirectoryChangesW API. Chokidar handles the edge cases around
 * atomic writes, directory creation, and rapid successive changes.
 *
 * For locked files (open in Office, databases, etc.), the backup agent
 * should use Volume Shadow Copy Service (VSS) snapshots to read a
 * consistent copy. VSS integration is handled at the Agent level, not
 * here — this module only watches for changes.
 *
 * Install: npm install chokidar
 *
 * @module Safecloud/Backup/Watcher/windows
 */

var EventEmitter = require('events');
var path         = require('path');

var _chokidar = null;

function _getChokidar() {
    if (_chokidar) { return _chokidar; }
    try {
        _chokidar = require('chokidar');
    } catch (e) {
        throw new Error(
            'Safecloud Windows watcher requires chokidar. ' +
            'Run: npm install chokidar  ' +
            '(cross-platform file watcher using ReadDirectoryChangesW on Windows). ' +
            'Original: ' + e.message
        );
    }
    return _chokidar;
}

/**
 * @class WindowsWatcher
 * @extends EventEmitter
 *
 * @param {String} watchPath  Directory to watch
 * @param {Object} [options]
 *   @param {Array} [options.ignore]  Patterns to ignore
 */
function WindowsWatcher(watchPath, options) {
    EventEmitter.call(this);

    this._watchPath = path.resolve(watchPath);
    this._options   = options || {};
    this._ignore    = options && options.ignore || [];
    this._watcher   = null;
    this._running   = false;
}

WindowsWatcher.prototype = Object.create(EventEmitter.prototype);
WindowsWatcher.prototype.constructor = WindowsWatcher;

/**
 * Start watching.
 * @method start
 */
WindowsWatcher.prototype.start = function start() {
    var self     = this;
    var chokidar = _getChokidar();
    self._running = true;

    var ignored = [/[\/\\]\.safecloud[\/\\]/].concat(
        self._ignore.map(function (pattern) {
            return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        })
    );

    self._watcher = chokidar.watch(self._watchPath, {
        persistent:       true,
        ignoreInitial:    true,
        followSymlinks:   false,
        usePolling:       false,     // ReadDirectoryChangesW is native
        awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 },
        ignored:          ignored,
        depth:            undefined  // recursive
    });

    self._watcher.on('add', function (filePath) {
        if (!self._running) { return; }
        self.emit('change', 'add', path.relative(self._watchPath, filePath));
    });

    self._watcher.on('change', function (filePath) {
        if (!self._running) { return; }
        self.emit('change', 'change', path.relative(self._watchPath, filePath));
    });

    self._watcher.on('unlink', function (filePath) {
        if (!self._running) { return; }
        self.emit('change', 'delete', path.relative(self._watchPath, filePath));
    });

    self._watcher.on('error', function (err) {
        self.emit('error', err);
    });
};

/**
 * Stop watching.
 * @method stop
 */
WindowsWatcher.prototype.stop = function stop() {
    this._running = false;
    if (this._watcher) {
        this._watcher.close();
        this._watcher = null;
    }
};

module.exports = WindowsWatcher;
