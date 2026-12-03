(function (Q, $) {

/**
 * @module Safecloud
 */

/**
 * Device list tool — shows connected devices with sync status.
 *
 * @class Safecloud deviceList
 * @constructor
 * @param {Object} [options]
 *   @param {Array}   [options.devices]     Initial device list
 *   @param {Q.Event} [options.onRemove]    Fired when a device is removed
 *   @param {Q.Event} [options.onRename]    Fired when a device is renamed
 */
Q.Tool.define('Safecloud/deviceList', function (options) {
    var tool = this;

    tool.text.deviceList = Q.extend({
        Title:          'Connected Devices',
        Connected:      'Connected',
        Disconnected:   'Disconnected',
        LastSeen:       'Last seen',
        Upload:         'Upload',
        Download:       'Download',
        SharedFolders:  'Shared folders',
        Rename:         'Rename',
        Remove:         'Remove',
        NoDevices:      'No devices connected',
        ThisDevice:     'This device'
    }, tool.text.deviceList || {});

    tool.refresh();
},

{
    devices:   [],
    onRemove:  new Q.Event(),
    onRename:  new Q.Event()
},

{
    /**
     * Render the device list.
     * @method refresh
     */
    refresh: function () {
        var tool  = this;
        var state = tool.state;
        var text  = tool.text.deviceList;
        var $te   = $(tool.element);

        $te.addClass('Safecloud-deviceList');

        if (!state.devices || !state.devices.length) {
            $te.html('<div class="Sc-dl-empty">' + text.NoDevices + '</div>');
            return;
        }

        var html = '';
        state.devices.forEach(function (d) {
            var connClass = d.connected ? 'Sc-connected' : 'Sc-disconnected';
            var connLabel = d.connected ? text.Connected : text.Disconnected;
            var osIcons = { darwin: '\u{1F4BB}', win32: '\u{1F5A5}', linux: '\u{1F427}' };
            var osIcon  = osIcons[d.os] || '\u{1F4BB}';

            html += '<div class="Sc-dl-card" data-device-id="' + Q.htmlEncode(d.deviceId) + '">'
                + '<div class="Sc-dl-header">'
                + '<span class="Sc-dl-os">' + osIcon + '</span>'
                + '<span class="Sc-dl-name">' + Q.htmlEncode(d.name || d.deviceId) + '</span>';

            if (d.isLocal) {
                html += '<span class="Sc-badge Sc-dl-local">' + text.ThisDevice + '</span>';
            }

            html += '<span class="Sc-badge ' + connClass + '">' + connLabel + '</span>'
                + '</div>';

            if (d.connected) {
                html += '<div class="Sc-dl-rates">';
                if (d.uploadRate) {
                    html += '<div class="Sc-dl-rate">'
                        + '<span class="Sc-dl-rate-label">' + text.Upload + '</span>'
                        + '<div class="Sc-dl-meter"><div class="Sc-dl-meter-fill" style="width:'
                        + Math.min(100, (d.uploadRate / 10240) * 100) + '%"></div></div>'
                        + '<span class="Sc-dl-rate-val">' + tool._formatRate(d.uploadRate) + '</span>'
                        + '</div>';
                }
                if (d.downloadRate) {
                    html += '<div class="Sc-dl-rate">'
                        + '<span class="Sc-dl-rate-label">' + text.Download + '</span>'
                        + '<div class="Sc-dl-meter"><div class="Sc-dl-meter-fill" style="width:'
                        + Math.min(100, (d.downloadRate / 10240) * 100) + '%"></div></div>'
                        + '<span class="Sc-dl-rate-val">' + tool._formatRate(d.downloadRate) + '</span>'
                        + '</div>';
                }
                html += '</div>';
            } else if (d.lastSeen) {
                html += '<div class="Sc-dl-lastseen">'
                    + text.LastSeen + ': ' + new Date(d.lastSeen).toLocaleString()
                    + '</div>';
            }

            if (d.sharedFolders && d.sharedFolders.length) {
                html += '<div class="Sc-dl-folders">'
                    + '<span class="Sc-dl-folders-label">' + text.SharedFolders + ':</span> '
                    + d.sharedFolders.map(function (f) {
                        return '<span class="Sc-badge Sc-dl-folder-ref">' + Q.htmlEncode(f) + '</span>';
                    }).join(' ')
                    + '</div>';
            }

            if (!d.isLocal) {
                html += '<div class="Sc-dl-actions">'
                    + '<button class="Sc-dl-btn Sc-dl-rename" data-device-id="' + Q.htmlEncode(d.deviceId) + '">'
                    + text.Rename + '</button>'
                    + '<button class="Sc-dl-btn Sc-dl-remove" data-device-id="' + Q.htmlEncode(d.deviceId) + '">'
                    + text.Remove + '</button>'
                    + '</div>';
            }

            html += '</div>';
        });

        $te.html(html);

        $te.find('.Sc-dl-rename').on(Q.Pointer.fastclick, function () {
            var deviceId = $(this).attr('data-device-id');
            var current  = state.devices.filter(function (d) {
                return d.deviceId === deviceId;
            })[0];
            var name = prompt('Device name:', current ? current.name : '');
            if (name) { tool.renameDevice(deviceId, name); }
        });

        $te.find('.Sc-dl-remove').on(Q.Pointer.fastclick, function () {
            tool.removeDevice($(this).attr('data-device-id'));
        });
    },

    /**
     * Remove a device.
     * @method removeDevice
     * @param {String} deviceId
     */
    removeDevice: function (deviceId) {
        var tool  = this;
        var state = tool.state;

        state.devices = state.devices.filter(function (d) {
            return d.deviceId !== deviceId;
        });
        tool.refresh();
        Q.handle(state.onRemove, tool, [deviceId]);
    },

    /**
     * Rename a device.
     * @method renameDevice
     * @param {String} deviceId
     * @param {String} name
     */
    renameDevice: function (deviceId, name) {
        var tool  = this;
        var state = tool.state;

        state.devices.forEach(function (d) {
            if (d.deviceId === deviceId) { d.name = name; }
        });
        tool.refresh();
        Q.handle(state.onRename, tool, [deviceId, name]);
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
    }
});

})(Q, Q.jQuery);
