'use strict';
/**
 * Safecloud Archive — Volume mount/unmount watcher.
 *
 * Detects when volumes are mounted or unmounted and checks for
 * .safecloud-volume markers. Emits 'mount', 'unmount', and
 * 'archive-detected' events.
 *
 * Platform detection:
 *   macOS:   polls /Volumes every 2 seconds
 *   Windows: polls logical drives via child_process
 *   Linux:   watches /proc/mounts via fs.watchFile
 *
 * @module Safecloud/Archive/VolumeWatcher
 */

var EventEmitter = require('events');
var fs           = require('fs');
var path         = require('path');
var os           = require('os');
var Volume       = require('./Volume');

// ─── VolumeWatcher ──────────────────────────────────────────────────────────

function VolumeWatcher(opts) {
    EventEmitter.call(this);
    opts = opts || {};
    this._pollInterval = opts.pollInterval || 2000;
    this._timer = null;
    this._watcher = null;
    this._knownVolumes = {};
    this._platform = opts.platform || os.platform();
    this._running = false;
}

VolumeWatcher.prototype = Object.create(EventEmitter.prototype);
VolumeWatcher.prototype.constructor = VolumeWatcher;

/**
 * Start watching for volume events.
 */
VolumeWatcher.prototype.start = function () {
    if (this._running) return;
    this._running = true;

    var self = this;

    if (self._platform === 'darwin') {
        self._startMacOS();
    } else if (self._platform === 'win32') {
        self._startWindows();
    } else {
        self._startLinux();
    }
};

/**
 * Stop watching.
 */
VolumeWatcher.prototype.stop = function () {
    this._running = false;
    if (this._timer) {
        clearInterval(this._timer);
        this._timer = null;
    }
    if (this._watcher) {
        try { fs.unwatchFile(this._watcher); } catch (e) {}
        this._watcher = null;
    }
};

// ─── macOS ──────────────────────────────────────────────────────────────────

VolumeWatcher.prototype._startMacOS = function () {
    var self = this;
    var volumesDir = '/Volumes';

    // Initial scan
    self._scanDirectory(volumesDir);

    // Poll
    self._timer = setInterval(function () {
        self._scanDirectory(volumesDir);
    }, self._pollInterval);
};

// ─── Windows ────────────────────────────────────────────────────────────────

VolumeWatcher.prototype._startWindows = function () {
    var self = this;

    // Initial scan of drive letters
    self._scanDrives();

    // Poll
    self._timer = setInterval(function () {
        self._scanDrives();
    }, self._pollInterval);
};

VolumeWatcher.prototype._scanDrives = function () {
    var self = this;
    var currentVolumes = {};

    // Check common drive letters
    var letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (var i = 0; i < letters.length; i++) {
        var drivePath = letters[i] + ':\\';
        try {
            fs.accessSync(drivePath, fs.constants.F_OK);
            currentVolumes[drivePath] = true;
        } catch (e) {
            // Drive doesn't exist
        }
    }

    self._diffVolumes(currentVolumes);
};

// ─── Linux ──────────────────────────────────────────────────────────────────

VolumeWatcher.prototype._startLinux = function () {
    var self = this;
    var mountsFile = '/proc/mounts';

    // Initial scan
    self._scanMounts(mountsFile);

    // Watch for changes
    self._watcher = mountsFile;
    fs.watchFile(mountsFile, { interval: self._pollInterval }, function () {
        self._scanMounts(mountsFile);
    });
};

VolumeWatcher.prototype._scanMounts = function (mountsFile) {
    var self = this;
    var currentVolumes = {};

    try {
        var contents = fs.readFileSync(mountsFile, 'utf8');
        var lines = contents.split('\n');
        for (var i = 0; i < lines.length; i++) {
            var parts = lines[i].split(' ');
            if (parts.length < 2) continue;
            var mountPoint = parts[1];
            // Skip system mounts
            if (mountPoint === '/' || mountPoint.startsWith('/proc')
                || mountPoint.startsWith('/sys') || mountPoint.startsWith('/dev')
                || mountPoint.startsWith('/run') || mountPoint.startsWith('/snap')) {
                continue;
            }
            // Include /media, /mnt, and /home paths
            if (mountPoint.startsWith('/media') || mountPoint.startsWith('/mnt')
                || mountPoint.startsWith('/home')) {
                currentVolumes[mountPoint] = true;
            }
        }
    } catch (e) {
        // Can't read /proc/mounts — not on Linux or permission issue
    }

    self._diffVolumes(currentVolumes);
};

// ─── Shared ─────────────────────────────────────────────────────────────────

VolumeWatcher.prototype._scanDirectory = function (dir) {
    var self = this;
    var currentVolumes = {};

    try {
        var entries = fs.readdirSync(dir);
        for (var i = 0; i < entries.length; i++) {
            var fullPath = path.join(dir, entries[i]);
            try {
                var stat = fs.statSync(fullPath);
                if (stat.isDirectory()) {
                    currentVolumes[fullPath] = true;
                }
            } catch (e) {
                // Permission denied or stale mount
            }
        }
    } catch (e) {
        // Directory doesn't exist
    }

    self._diffVolumes(currentVolumes);
};

VolumeWatcher.prototype._diffVolumes = function (currentVolumes) {
    var self = this;
    var currentKeys = Object.keys(currentVolumes);
    var knownKeys = Object.keys(self._knownVolumes);

    // Detect new mounts
    for (var i = 0; i < currentKeys.length; i++) {
        var vol = currentKeys[i];
        if (!self._knownVolumes[vol]) {
            self.emit('mount', vol);
            // Check for .safecloud-volume marker
            var marker = Volume.readMarker(vol);
            if (marker) {
                self.emit('archive-detected', vol, marker);
            }
        }
    }

    // Detect unmounts
    for (var j = 0; j < knownKeys.length; j++) {
        var known = knownKeys[j];
        if (!currentVolumes[known]) {
            self.emit('unmount', known);
        }
    }

    self._knownVolumes = currentVolumes;
};

/**
 * Get the list of currently known volumes.
 * @returns {string[]}
 */
VolumeWatcher.prototype.getKnownVolumes = function () {
    return Object.keys(this._knownVolumes);
};

module.exports = VolumeWatcher;
