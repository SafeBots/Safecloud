(function (Q, $) {

/**
 * @module Safecloud
 */

/**
 * Sync dashboard — main panel for Safecloud 4.2 file sync and backup.
 *
 * Two-column layout: synced folders on the left, connected devices on the
 * right.  Each folder card shows name, local path, sync status, last sync
 * time, storage used, shared-with avatars, and a folder-type badge.  Each
 * device card shows name, OS icon, connection state, transfer rates, and
 * shared folders.
 *
 * @class Safecloud syncDashboard
 * @constructor
 * @param {Object} [options]
 *   @param {Array}   [options.folders]       Initial folder configs
 *   @param {Array}   [options.devices]       Initial device list
 *   @param {Boolean} [options.paused]        Whether sync is globally paused
 *   @param {Q.Event} [options.onFolderAdd]   Fired when a folder is added
 *   @param {Q.Event} [options.onFolderRemove] Fired when a folder is removed
 *   @param {Q.Event} [options.onSync]        Fired when sync completes
 */
Q.Tool.define('Safecloud/syncDashboard', function (options) {
    var tool  = this;
    var state = tool.state;

    tool.text.syncDashboard = Q.extend({
        Title:        'Safecloud Sync',
        Folders:      'Folders',
        Devices:      'Devices',
        AddFolder:    'Add Folder',
        SyncNow:      'Sync Now',
        Pause:        'Pause',
        Resume:       'Resume',
        UpToDate:     'Up to date',
        Syncing:      'Syncing',
        Paused:       'Paused',
        Error:        'Error',
        Conflict:     'Conflict',
        LastSync:     'Last sync',
        Storage:      'Storage',
        SharedWith:   'Shared with',
        Connected:    'Connected',
        Disconnected: 'Disconnected',
        LastSeen:     'Last seen',
        Upload:       'Upload',
        Download:     'Download',
        NoFolders:    'No folders synced yet',
        NoDevices:    'No devices connected',
        Remove:       'Remove',
        Settings:     'Settings',
        Sync:         'Sync',
        Publish:      'Publish',
        Mirror:       'Mirror',
        Backup:       'Backup'
    }, tool.text.syncDashboard || {});

    tool.refresh();
},

{
    folders:       [],
    devices:       [],
    paused:        null,

    onFolderAdd:   new Q.Event(),
    onFolderRemove: new Q.Event(),
    onSync:        new Q.Event()
},

{
    /**
     * Render the full dashboard.
     * @method refresh
     */
    refresh: function () {
        var tool  = this;
        var state = tool.state;
        var text  = tool.text.syncDashboard;
        var $te   = $(tool.element);

        $te.addClass('Safecloud-syncDashboard');

        var html = '<div class="Safecloud-syncDashboard-header">'
            + '<h2>' + text.Title + '</h2>'
            + '<div class="Safecloud-syncDashboard-actions">'
            + '<button class="Safecloud-syncDashboard-btn Sc-addFolder">' + text.AddFolder + '</button>'
            + '<button class="Safecloud-syncDashboard-btn Sc-syncNow">' + text.SyncNow + '</button>'
            + '<button class="Safecloud-syncDashboard-btn Sc-pauseResume">'
            + (state.paused ? text.Resume : text.Pause)
            + '</button>'
            + '</div></div>'
            + '<div class="Safecloud-syncDashboard-columns">'
            + '<div class="Safecloud-syncDashboard-col Sc-folders">'
            + '<h3>' + text.Folders + '</h3>'
            + '<div class="Sc-folders-list"></div>'
            + '</div>'
            + '<div class="Safecloud-syncDashboard-col Sc-devices">'
            + '<h3>' + text.Devices + '</h3>'
            + '<div class="Sc-devices-list"></div>'
            + '</div></div>';

        $te.html(html);

        tool._renderFolders();
        tool._renderDevices();

        // ── Wire events ───────────────────────────────────────────
        $te.find('.Sc-addFolder').on(Q.Pointer.fastclick, function () {
            tool.addFolder();
        });
        $te.find('.Sc-syncNow').on(Q.Pointer.fastclick, function () {
            tool.syncNow();
        });
        $te.find('.Sc-pauseResume').on(Q.Pointer.fastclick, function () {
            if (state.paused) { tool.resume(); }
            else { tool.pause(); }
        });
    },

    /**
     * @method _renderFolders
     * @private
     */
    _renderFolders: function () {
        var tool  = this;
        var state = tool.state;
        var text  = tool.text.syncDashboard;
        var $list = $(tool.element).find('.Sc-folders-list');

        if (!state.folders || !state.folders.length) {
            $list.html('<div class="Sc-empty">' + text.NoFolders + '</div>');
            return;
        }

        var html = '';
        state.folders.forEach(function (f) {
            var statusClass = 'Sc-status-' + (f.state || 'ok');
            var statusLabel = {
                ok: text.UpToDate, syncing: text.Syncing,
                paused: text.Paused, error: text.Error,
                conflict: text.Conflict
            }[f.state || 'ok'] || text.UpToDate;
            var typeLabel = {
                sync: text.Sync, publish: text.Publish,
                mirror: text.Mirror, backup: text.Backup
            }[f.folderType || 'sync'] || text.Sync;

            html += '<div class="Sc-folder-card" data-folder-id="' + Q.htmlEncode(f.folderId) + '">'
                + '<div class="Sc-folder-header">'
                + '<span class="Sc-folder-name">' + Q.htmlEncode(f.name || f.folderId) + '</span>'
                + '<span class="Sc-badge Sc-type-badge">' + typeLabel + '</span>'
                + '<span class="Sc-badge ' + statusClass + '">' + statusLabel + '</span>'
                + '</div>'
                + '<div class="Sc-folder-path">' + Q.htmlEncode(f.path || '') + '</div>'
                + '<div class="Sc-folder-meta">';

            if (f.lastSync) {
                html += '<span>' + text.LastSync + ': '
                    + new Date(f.lastSync).toLocaleString() + '</span>';
            }
            if (f.storageUsed) {
                html += '<span>' + text.Storage + ': ' + tool._formatBytes(f.storageUsed) + '</span>';
            }
            html += '</div>';

            if (f.sharedWith && f.sharedWith.length) {
                html += '<div class="Sc-folder-shared">'
                    + '<span class="Sc-shared-label">' + text.SharedWith + ':</span>';
                f.sharedWith.forEach(function (u) {
                    html += '<span class="Sc-avatar" title="' + Q.htmlEncode(u.name || u.userId) + '">'
                        + Q.htmlEncode((u.name || u.userId || '?').charAt(0).toUpperCase())
                        + '</span>';
                });
                html += '</div>';
            }

            html += '<div class="Sc-folder-actions">'
                + '<button class="Sc-folder-btn Sc-settings" data-folder-id="' + Q.htmlEncode(f.folderId) + '">' + text.Settings + '</button>'
                + '<button class="Sc-folder-btn Sc-remove" data-folder-id="' + Q.htmlEncode(f.folderId) + '">' + text.Remove + '</button>'
                + '</div></div>';
        });

        $list.html(html);

        $list.find('.Sc-settings').on(Q.Pointer.fastclick, function () {
            var folderId = $(this).attr('data-folder-id');
            Q.Dialogs.push({
                title: text.Settings,
                className: 'Safecloud-folderSettings-dialog',
                content: '<div class="Sc-folderSettings-container"></div>',
                onActivate: function (dialog) {
                    $(dialog).find('.Sc-folderSettings-container')
                        .tool('Safecloud/folderSettings', { folderId: folderId })
                        .activate();
                }
            });
        });

        $list.find('.Sc-remove').on(Q.Pointer.fastclick, function () {
            var folderId = $(this).attr('data-folder-id');
            tool.removeFolder(folderId);
        });
    },

    /**
     * @method _renderDevices
     * @private
     */
    _renderDevices: function () {
        var tool  = this;
        var state = tool.state;
        var text  = tool.text.syncDashboard;
        var $list = $(tool.element).find('.Sc-devices-list');

        if (!state.devices || !state.devices.length) {
            $list.html('<div class="Sc-empty">' + text.NoDevices + '</div>');
            return;
        }

        var html = '';
        state.devices.forEach(function (d) {
            var connClass = d.connected ? 'Sc-connected' : 'Sc-disconnected';
            var connLabel = d.connected ? text.Connected : text.Disconnected;

            html += '<div class="Sc-device-card">'
                + '<div class="Sc-device-header">'
                + '<span class="Sc-device-icon">' + tool._osIcon(d.os) + '</span>'
                + '<span class="Sc-device-name">' + Q.htmlEncode(d.name || d.deviceId) + '</span>'
                + '<span class="Sc-badge ' + connClass + '">' + connLabel + '</span>'
                + '</div>';

            if (d.connected && (d.uploadRate || d.downloadRate)) {
                html += '<div class="Sc-device-rates">'
                    + '<span>' + text.Upload + ': ' + tool._formatRate(d.uploadRate) + '</span>'
                    + '<span>' + text.Download + ': ' + tool._formatRate(d.downloadRate) + '</span>'
                    + '</div>';
            } else if (!d.connected && d.lastSeen) {
                html += '<div class="Sc-device-lastseen">'
                    + text.LastSeen + ': ' + new Date(d.lastSeen).toLocaleString()
                    + '</div>';
            }

            if (d.sharedFolders && d.sharedFolders.length) {
                html += '<div class="Sc-device-folders">'
                    + d.sharedFolders.map(function (f) {
                        return '<span class="Sc-badge Sc-folder-ref">' + Q.htmlEncode(f) + '</span>';
                    }).join('')
                    + '</div>';
            }

            html += '</div>';
        });

        $list.html(html);
    },

    /**
     * Prompt to add a new synced folder.
     * @method addFolder
     * @param {Object} [config]  Pre-filled config
     */
    addFolder: function (config) {
        var tool  = this;
        var state = tool.state;

        // If no config given, show a dialog to pick folder
        if (!config) {
            Q.Dialogs.push({
                title: tool.text.syncDashboard.AddFolder,
                className: 'Safecloud-addFolder-dialog',
                content: '<div class="Sc-addFolder-form">'
                    + '<label>Folder path<br/><input type="text" class="Sc-path" placeholder="/path/to/folder" /></label>'
                    + '<label>Label<br/><input type="text" class="Sc-label" placeholder="My Documents" /></label>'
                    + '<label>Type<br/><select class="Sc-type">'
                    + '<option value="sync">Sync</option>'
                    + '<option value="publish">Publish</option>'
                    + '<option value="mirror">Mirror</option>'
                    + '<option value="backup">Backup</option>'
                    + '</select></label>'
                    + '<button class="Safecloud-syncDashboard-btn Sc-confirm-add">Add</button>'
                    + '</div>',
                onActivate: function (dialog) {
                    $(dialog).find('.Sc-confirm-add').on(Q.Pointer.fastclick, function () {
                        var path  = $(dialog).find('.Sc-path').val();
                        var label = $(dialog).find('.Sc-label').val();
                        var type  = $(dialog).find('.Sc-type').val();
                        if (path) {
                            tool.addFolder({
                                path: path,
                                name: label || path.split('/').pop(),
                                folderType: type,
                                folderId: Q.normalize(path)
                            });
                            Q.Dialogs.pop();
                        }
                    });
                }
            });
            return;
        }

        state.folders.push(config);
        tool._renderFolders();
        Q.handle(state.onFolderAdd, tool, [config]);
    },

    /**
     * Remove a synced folder.
     * @method removeFolder
     * @param {String} folderId
     */
    removeFolder: function (folderId) {
        var tool  = this;
        var state = tool.state;

        state.folders = state.folders.filter(function (f) {
            return f.folderId !== folderId;
        });
        tool._renderFolders();
        Q.handle(state.onFolderRemove, tool, [folderId]);
    },

    /**
     * Trigger an immediate sync of all folders.
     * @method syncNow
     */
    syncNow: function () {
        var tool = this;
        Q.handle(tool.state.onSync, tool, []);
        Q.req('Safecloud/sync', 'result', function () {
            tool.refresh();
        }, { method: 'post' });
    },

    /**
     * Pause all sync.
     * @method pause
     */
    pause: function () {
        this.state.paused = true;
        $(this.element).find('.Sc-pauseResume')
            .text(this.text.syncDashboard.Resume);
    },

    /**
     * Resume sync.
     * @method resume
     */
    resume: function () {
        this.state.paused = null;
        $(this.element).find('.Sc-pauseResume')
            .text(this.text.syncDashboard.Pause);
    },

    /**
     * @method _formatBytes
     * @private
     */
    _formatBytes: function (bytes) {
        if (!bytes) { return '0 B'; }
        var units = ['B', 'KB', 'MB', 'GB', 'TB'];
        var i = Math.floor(Math.log(bytes) / Math.log(1024));
        return (bytes / Math.pow(1024, i)).toFixed(1) + ' ' + units[i];
    },

    /**
     * @method _formatRate
     * @private
     */
    _formatRate: function (kbps) {
        if (!kbps) { return '0 KB/s'; }
        if (kbps >= 1024) {
            return (kbps / 1024).toFixed(1) + ' MB/s';
        }
        return kbps.toFixed(0) + ' KB/s';
    },

    /**
     * @method _osIcon
     * @private
     */
    _osIcon: function (os) {
        var icons = { darwin: '\u{1F4BB}', win32: '\u{1F5A5}', linux: '\u{1F427}' };
        return icons[os] || '\u{1F4BB}';
    }
});

})(Q, Q.jQuery);
