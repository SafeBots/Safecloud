'use strict';
/**
 * Safecloud Backup — Linux Watcher
 *
 * Uses chokidar for file watching on Linux, which wraps inotify.
 *
 * inotify limitations:
 *   - Per-user watch limit: /proc/sys/fs/inotify/max_user_watches
 *     (default 8192 on many distros, 65536 on some).
 *   - Each watched directory consumes one watch. A tree with 100K+
 *     directories may exceed the limit.
 *   - To increase: echo 524288 | sudo tee /proc/sys/fs/inotify/max_user_watches
 *
 * For very large directory trees (>100K files), fanotify is the better
 * choice — it watches an entire mount point with a single fd and
 * requires no per-directory watches. However, fanotify requires
 * CAP_SYS_ADMIN and is not available through chokidar. A future
 * version of this module may add a fanotify backend via a native
 * addon for large-scale backup scenarios.
 *
 * Install: npm install chokidar
 *
 * @module Safecloud/Backup/Watcher/linux
 */

var EventEmitter = require('events');
var path         = require('path');
var fs           = require('fs');

var _chokidar = null;

function _getChokidar() {
    if (_chokidar) { return _chokidar; }
    try {
        _chokidar = require('chokidar');
    } catch (e) {
        throw new Error(
            'Safecloud Linux watcher requires chokidar. ' +
            'Run: npm install chokidar  ' +
            '(cross-platform file watcher using inotify on Linux). ' +
            'Original: ' + e.message
        );
    }
    return _chokidar;
}

/**
 * @class LinuxWatcher
 * @extends EventEmitter
 *
 * @param {String} watchPath  Directory to watch
 * @param {Object} [options]
 *   @param {Array} [options.ignore]  Patterns to ignore
 */
function LinuxWatcher(watchPath, options) {
    EventEmitter.call(this);

    this._watchPath = path.resolve(watchPath);
    this._options   = options || {};
    this._ignore    = options && options.ignore || [];
    this._watcher   = null;
    this._running   = false;
}

LinuxWatcher.prototype = Object.create(EventEmitter.prototype);
LinuxWatcher.prototype.constructor = LinuxWatcher;

/**
 * Start watching.
 * @method start
 */
LinuxWatcher.prototype.start = function start() {
    var self     = this;
    var chokidar = _getChokidar();
    self._running = true;

    // Warn about large directories
    _countDirs(self._watchPath, function (count) {
        if (count > 100000) {
            console.warn(
                '[Safecloud/Watcher/linux] Watching ' + count + ' directories. ' +
                'inotify may hit the per-user watch limit ' +
                '(fs.inotify.max_user_watches). Consider increasing it or ' +
                'using fanotify for large-scale backup.'
            );
        }
    });

    var ignored = [/[\/\\]\.safecloud[\/\\]/].concat(
        self._ignore.map(function (pattern) {
            return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        })
    );

    self._watcher = chokidar.watch(self._watchPath, {
        persistent:     true,
        ignoreInitial:  true,
        followSymlinks: false,
        usePolling:     false,     // inotify is native, no polling needed
        ignored:        ignored,
        depth:          undefined  // recursive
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
LinuxWatcher.prototype.stop = function stop() {
    this._running = false;
    if (this._watcher) {
        this._watcher.close();
        this._watcher = null;
    }
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Quick async count of directories under a path (non-blocking, best-effort).
 * @private
 */
function _countDirs(rootPath, callback) {
    var count = 0;
    var pending = 1;

    function walk(dir) {
        fs.readdir(dir, { withFileTypes: true }, function (err, entries) {
            if (err) {
                if (--pending === 0) { callback(count); }
                return;
            }
            entries.forEach(function (entry) {
                if (entry.isDirectory()) {
                    count++;
                    pending++;
                    walk(path.join(dir, entry.name));
                }
            });
            if (--pending === 0) { callback(count); }
        });
    }

    walk(rootPath);
}

module.exports = LinuxWatcher;
