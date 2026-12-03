'use strict';
/**
 * Safecloud Desktop — Lightweight system tray
 *
 * Optional tray icon that degrades gracefully if no tray library is
 * available. Without a library, status is logged to the console.
 * For full tray support, install the `systray2` npm package.
 *
 * @module desktop/tray
 */

var _tray = null;
var _hasTrayLib = false;
var _SysTray = null;
var _status = 'disconnected';
var _onAction = null;

// Try to load systray2, fall back to console logging
try {
    _SysTray = require('systray2').default || require('systray2');
    _hasTrayLib = true;
} catch (e) {
    _hasTrayLib = false;
}

var STATUS_LABELS = {
    'syncing':       'Syncing...',
    'up-to-date':   'Up to date',
    'paused':        'Paused',
    'error':         'Error',
    'disconnected':  'Disconnected'
};

var Tray = {};

/**
 * Create the system tray icon.
 *
 * @param {object} options
 * @param {function} options.onAction - callback(action) for menu clicks
 *   actions: 'sync-now', 'pause', 'resume', 'settings', 'restore', 'quit'
 * @param {number} options.port - local server port for settings/restore URLs
 */
Tray.create = function (options) {
    options = options || {};
    _onAction = options.onAction || function () {};

    if (!_hasTrayLib) {
        console.log('[Safecloud] Tray: no tray library found (install systray2 for tray icon)');
        console.log('[Safecloud] Status: ' + STATUS_LABELS[_status]);
        return;
    }

    try {
        _tray = new _SysTray({
            menu: {
                icon: '',
                title: 'Safecloud',
                tooltip: 'Safecloud — ' + STATUS_LABELS[_status],
                items: _buildMenuItems(options.port)
            },
            debug: false,
            copyDir: false
        });

        _tray.onClick(function (action) {
            var item = action.item;
            if (item && item.safecloud_action) {
                if (_onAction) {
                    _onAction(item.safecloud_action);
                }
            }
        });
    } catch (e) {
        console.log('[Safecloud] Tray: failed to create (' + e.message + ')');
        _hasTrayLib = false;
    }
};

/**
 * Update tray icon and tooltip.
 * @param {string} status - 'syncing' | 'up-to-date' | 'paused' | 'error' | 'disconnected'
 * @param {string} [detail] - optional detail string (e.g. "Syncing 3 files...")
 */
Tray.update = function (status, detail) {
    _status = status;
    var label = detail || STATUS_LABELS[status] || status;

    if (!_hasTrayLib || !_tray) {
        console.log('[Safecloud] Status: ' + label);
        return;
    }

    try {
        _tray.sendAction({
            type: 'update-menu',
            menu: {
                icon: '',
                title: 'Safecloud',
                tooltip: 'Safecloud — ' + label,
                items: _buildMenuItems()
            }
        });
    } catch (e) {
        console.log('[Safecloud] Tray update failed: ' + e.message);
    }
};

/**
 * Remove the tray icon and clean up.
 */
Tray.destroy = function () {
    if (_tray) {
        try {
            _tray.kill(false);
        } catch (e) {}
        _tray = null;
    }
    _status = 'disconnected';
};

/**
 * @returns {boolean} whether a tray library is available
 */
Tray.isAvailable = function () {
    return _hasTrayLib;
};

/**
 * @returns {string} current status
 */
Tray.getStatus = function () {
    return _status;
};

// ─── Internal ────────────────────────────────────────────────────────────────

function _buildMenuItems(port) {
    var isPaused = _status === 'paused';

    return [
        {
            title: STATUS_LABELS[_status] || _status,
            tooltip: 'Current status',
            enabled: false
        },
        { title: '─────────', enabled: false },
        {
            title: 'Sync Now',
            tooltip: 'Trigger immediate sync',
            enabled: _status !== 'disconnected',
            safecloud_action: 'sync-now'
        },
        {
            title: isPaused ? 'Resume' : 'Pause',
            tooltip: isPaused ? 'Resume syncing' : 'Pause syncing',
            enabled: true,
            safecloud_action: isPaused ? 'resume' : 'pause'
        },
        { title: '─────────', enabled: false },
        {
            title: 'Settings...',
            tooltip: 'Open settings in browser',
            enabled: true,
            safecloud_action: 'settings'
        },
        {
            title: 'Restore...',
            tooltip: 'Open restore browser',
            enabled: true,
            safecloud_action: 'restore'
        },
        { title: '─────────', enabled: false },
        {
            title: 'Quit',
            tooltip: 'Quit Safecloud',
            enabled: true,
            safecloud_action: 'quit'
        }
    ];
}

module.exports = Tray;
