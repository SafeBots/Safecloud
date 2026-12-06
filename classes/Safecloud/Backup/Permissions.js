'use strict';
/**
 * Safecloud Backup — Permissions
 *
 * Cross-platform permissions detection and guided elevation.
 * Checks what the backup agent can actually read on each OS,
 * detects Full Disk Access on macOS, and provides deep-link
 * URLs to open the correct system settings pane.
 *
 * Usage:
 *   var Permissions = require('./Permissions');
 *   var perm = new Permissions();
 *   var status = perm.check();
 *   // → { platform, mode, fullDiskAccess, inaccessible, settingsUrl, instructions }
 *
 * @module Safecloud/Backup/Permissions
 */

var fs   = require('fs');
var path = require('path');
var os   = require('os');
var cp   = require('child_process');

function Permissions(options) {
    this._platform = options && options.platform || process.platform;
    this._probePaths = options && options.probePaths || null;
}

// ─── Platform detection ─────────────────────────────────────────────────────

/**
 * Detect the current backup permission level.
 * @return {Object} { platform, mode, fullDiskAccess, elevated, inaccessible[], settingsUrl, settingsCommand, instructions }
 */
Permissions.prototype.check = function check() {
    var result = {
        platform:        this._platform,
        mode:            'selected',    // 'selected' | 'profile' | 'fullSystem'
        fullDiskAccess:  null,          // true/false/null (null = not applicable)
        elevated:        false,
        inaccessible:    [],
        settingsUrl:     null,
        settingsCommand: null,
        instructions:    null
    };

    if (this._platform === 'darwin') {
        this._checkMacOS(result);
    } else if (this._platform === 'win32') {
        this._checkWindows(result);
    } else if (this._platform === 'linux') {
        this._checkLinux(result);
    }

    return result;
};

// ─── macOS ──────────────────────────────────────────────────────────────────

/**
 * Probe paths that require Full Disk Access on macOS.
 * If we can read them, FDA is granted. If not, it isn't.
 * @private
 */
Permissions.MACOS_FDA_PROBES = [
    // ~/Library/Mail requires FDA since Mojave
    function () { return path.join(os.homedir(), 'Library', 'Mail'); },
    // ~/Library/Messages requires FDA
    function () { return path.join(os.homedir(), 'Library', 'Messages'); },
    // Safari data requires FDA
    function () { return path.join(os.homedir(), 'Library', 'Safari'); }
];

/**
 * Common macOS profile directories that may trigger individual folder prompts.
 * @private
 */
Permissions.MACOS_PROFILE_DIRS = [
    'Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Movies'
];

Permissions.prototype._checkMacOS = function _checkMacOS(result) {
    // Check Full Disk Access by probing protected paths
    var probes = this._probePaths || Permissions.MACOS_FDA_PROBES;
    var fdaPassed = false;
    var fdaFailed = false;

    for (var i = 0; i < probes.length; i++) {
        var probePath = typeof probes[i] === 'function' ? probes[i]() : probes[i];
        try {
            fs.accessSync(probePath, fs.constants.R_OK);
            fdaPassed = true;
        } catch (e) {
            if (e.code === 'EACCES' || e.code === 'EPERM') {
                fdaFailed = true;
                result.inaccessible.push({ path: probePath, reason: 'full_disk_access_required' });
            }
            // ENOENT means the directory doesn't exist (user has no Mail, etc.) — not a permission issue
        }
    }

    result.fullDiskAccess = fdaPassed && !fdaFailed;

    // Check profile directories
    for (var j = 0; j < Permissions.MACOS_PROFILE_DIRS.length; j++) {
        var dir = path.join(os.homedir(), Permissions.MACOS_PROFILE_DIRS[j]);
        try {
            fs.accessSync(dir, fs.constants.R_OK);
        } catch (e) {
            if (e.code === 'EACCES' || e.code === 'EPERM') {
                result.inaccessible.push({ path: dir, reason: 'folder_permission_required' });
            }
        }
    }

    // Settings deep link
    result.settingsUrl = 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles';
    result.settingsCommand = 'open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"';
    result.instructions = 'Open System Settings → Privacy & Security → Full Disk Access → enable Safecloud';

    // Detect if we're running elevated (root)
    result.elevated = process.getuid && process.getuid() === 0;
};

/**
 * Open the macOS Full Disk Access settings pane.
 * @return {boolean} true if the command was launched
 */
Permissions.prototype.openMacOSSettings = function openMacOSSettings() {
    if (this._platform !== 'darwin') return false;
    try {
        cp.execSync('open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"');
        return true;
    } catch (e) {
        // Try AppleScript as fallback — this can bring the pane to front
        try {
            cp.execSync('osascript -e \'tell application "System Preferences" to reveal anchor "Privacy_AllFiles" of pane id "com.apple.preference.security"\' -e \'tell application "System Preferences" to activate\'');
            return true;
        } catch (e2) {
            return false;
        }
    }
};

// ─── Windows ────────────────────────────────────────────────────────────────

Permissions.prototype._checkWindows = function _checkWindows(result) {
    result.fullDiskAccess = null; // not applicable on Windows

    // Check if running with backup privileges
    // On Windows, SeBackupPrivilege lets you read any file
    try {
        var whoami = cp.execSync('whoami /priv', { encoding: 'utf8', timeout: 5000 });
        result.elevated = whoami.indexOf('SeBackupPrivilege') !== -1 &&
                          whoami.indexOf('Enabled') !== -1;
    } catch (e) {
        // Not on Windows or whoami unavailable
        result.elevated = false;
    }

    // Check if running as admin
    if (!result.elevated) {
        try {
            var net = cp.execSync('net session 2>&1', { encoding: 'utf8', timeout: 5000 });
            result.elevated = net.indexOf('denied') === -1;
        } catch (e) {
            result.elevated = false;
        }
    }

    // Settings — open Windows Backup settings
    result.settingsUrl = 'ms-settings:backup';
    result.settingsCommand = 'start ms-settings:backup';
    result.instructions = 'Run the Safecloud agent as a Windows Service with backup operator privileges, or right-click and "Run as administrator"';
};

/**
 * Check if VSS (Volume Shadow Copy Service) is available.
 * @return {boolean}
 */
Permissions.prototype.checkVSS = function checkVSS() {
    if (this._platform !== 'win32') return false;
    try {
        cp.execSync('vssadmin list providers', { encoding: 'utf8', timeout: 5000 });
        return true;
    } catch (e) {
        return false;
    }
};

// ─── Linux ──────────────────────────────────────────────────────────────────

Permissions.prototype._checkLinux = function _checkLinux(result) {
    result.fullDiskAccess = null; // not applicable on Linux

    // Check if running as root
    result.elevated = process.getuid && process.getuid() === 0;

    // Check if we have CAP_DAC_READ_SEARCH (read any file) or CAP_SYS_ADMIN (fanotify)
    if (!result.elevated) {
        try {
            var caps = cp.execSync('getpcaps ' + process.pid, { encoding: 'utf8', timeout: 5000 });
            result.elevated = caps.indexOf('cap_dac_read_search') !== -1 ||
                              caps.indexOf('cap_sys_admin') !== -1;
        } catch (e) {
            // getpcaps not available
        }
    }

    // Check fanotify availability (requires CAP_SYS_ADMIN or CAP_PERFMON on 5.13+)
    result.fanotifyAvailable = false;
    try {
        fs.accessSync('/proc/self/fd', fs.constants.R_OK);
        // The actual fanotify_init syscall is what matters, but we can't test it without calling it
        result.fanotifyAvailable = result.elevated;
    } catch (e) {}

    // Probe common protected directories
    var protectedDirs = ['/root', '/etc/shadow', '/var/log/auth.log'];
    for (var i = 0; i < protectedDirs.length; i++) {
        try {
            fs.accessSync(protectedDirs[i], fs.constants.R_OK);
        } catch (e) {
            if (e.code === 'EACCES' || e.code === 'EPERM') {
                result.inaccessible.push({ path: protectedDirs[i], reason: 'root_required' });
            }
        }
    }

    result.settingsCommand = 'sudo systemctl enable safecloud-agent && sudo systemctl start safecloud-agent';
    result.instructions = 'Install the Safecloud agent as a systemd service with backup capabilities: sudo safecloud-agent install';
};

// ─── Summary ────────────────────────────────────────────────────────────────

/**
 * Get a human-readable protection status.
 * @return {Object} { protected, total, percentage, unprotectedPaths[] }
 */
Permissions.prototype.protectionStatus = function protectionStatus(folders) {
    var total = 0;
    var protected_ = 0;
    var unprotected = [];

    for (var i = 0; i < folders.length; i++) {
        total++;
        var folderPath = folders[i].path || folders[i];
        try {
            fs.accessSync(folderPath, fs.constants.R_OK);
            protected_++;
        } catch (e) {
            unprotected.push({ path: folderPath, code: e.code });
        }
    }

    return {
        protected:        protected_,
        total:            total,
        percentage:       total > 0 ? Math.round(protected_ / total * 100) : 0,
        unprotectedPaths: unprotected
    };
};

module.exports = Permissions;
