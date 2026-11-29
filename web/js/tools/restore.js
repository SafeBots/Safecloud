(function (Q, $) {

/**
 * @module Safecloud
 */

/**
 * Restore tool — browse and restore files from backup versions.
 *
 * Shows a timeline slider of backup snapshots at the top, a file browser
 * tree below, and a preview panel on the right.  Supports bulk selection
 * and restore with progress tracking.
 *
 * @class Safecloud restore
 * @constructor
 * @param {Object} [options]
 *   @param {String}  [options.folderId]        Folder stream to restore from
 *   @param {Array}   [options.versions]        Pre-loaded version list
 *   @param {Number}  [options.currentOrdinal]  Currently selected version ordinal
 *   @param {Array}   [options.selectedPaths]   Pre-selected paths for bulk restore
 *   @param {Q.Event} [options.onRestore]       Fired after restore completes
 */
Q.Tool.define('Safecloud/restore', function (options) {
    var tool  = this;
    var state = tool.state;

    tool.text.restore = Q.extend({
        Title:          'Restore',
        Timeline:       'Timeline',
        Files:          'Files',
        Preview:        'Preview',
        RestoreFile:    'Restore',
        RestoreFolder:  'Restore folder',
        RestoreSelected: 'Restore selected',
        ViewVersions:   'View versions',
        SelectDest:     'Choose destination',
        Restoring:      'Restoring…',
        Restored:       'Restored',
        NoVersions:     'No backup versions found',
        SelectVersion:  'Select a version to browse',
        Name:           'Name',
        Size:           'Size',
        Modified:       'Modified',
        Cancel:         'Cancel',
        Progress:       'Progress'
    }, tool.text.restore || {});

    tool._tree = null;
    tool.refresh();
},

{
    folderId:        null,
    versions:        [],
    currentOrdinal:  null,
    selectedPaths:   [],
    onRestore:       new Q.Event()
},

{
    refresh: function () {
        var tool  = this;
        var state = tool.state;
        var text  = tool.text.restore;
        var $te   = $(tool.element);

        $te.addClass('Safecloud-restore');

        var html = '<div class="Sc-re-timeline">'
            + '<h3>' + text.Timeline + '</h3>'
            + '<div class="Sc-re-slider-wrap">'
            + '<input type="range" class="Sc-re-slider" min="0" max="0" value="0" />'
            + '<div class="Sc-re-dots"></div>'
            + '<div class="Sc-re-date"></div>'
            + '</div></div>'
            + '<div class="Sc-re-main">'
            + '<div class="Sc-re-browser">'
            + '<div class="Sc-re-browser-header">'
            + '<h3>' + text.Files + '</h3>'
            + '<button class="Safecloud-syncDashboard-btn Sc-re-restore-sel" disabled>'
            + text.RestoreSelected + '</button>'
            + '</div>'
            + '<div class="Sc-re-tree"></div>'
            + '</div>'
            + '<div class="Sc-re-preview">'
            + '<h3>' + text.Preview + '</h3>'
            + '<div class="Sc-re-preview-content">' + text.SelectVersion + '</div>'
            + '</div></div>'
            + '<div class="Sc-re-progress" style="display:none">'
            + '<div class="Sc-re-progress-bar"><div class="Sc-re-progress-fill"></div></div>'
            + '<span class="Sc-re-progress-text"></span>'
            + '</div>';

        $te.html(html);

        if (state.versions && state.versions.length) {
            tool._setupTimeline();
        } else {
            tool.loadVersions();
        }

        $te.find('.Sc-re-slider').on('input', function () {
            var idx = parseInt(this.value, 10);
            if (state.versions[idx]) {
                tool.selectVersion(state.versions[idx].ordinal);
            }
        });

        $te.find('.Sc-re-restore-sel').on(Q.Pointer.fastclick, function () {
            if (state.selectedPaths.length) {
                state.selectedPaths.forEach(function (p) {
                    tool.restoreFile(p);
                });
            }
        });
    },

    /**
     * Load available versions from Streams.
     * @method loadVersions
     */
    loadVersions: function () {
        var tool  = this;
        var state = tool.state;

        Q.req('Safecloud/sync', 'versions', function (err, data) {
            if (err) { return; }
            state.versions = data.slots.versions || [];
            tool._setupTimeline();
        }, {
            fields: { folderId: state.folderId, action: 'listVersions' }
        });
    },

    /**
     * @method _setupTimeline
     * @private
     */
    _setupTimeline: function () {
        var tool  = this;
        var state = tool.state;
        var $te   = $(tool.element);

        if (!state.versions.length) {
            $te.find('.Sc-re-tree').html(
                '<div class="Sc-empty">' + tool.text.restore.NoVersions + '</div>'
            );
            return;
        }

        var $slider = $te.find('.Sc-re-slider');
        $slider.attr('max', state.versions.length - 1);
        $slider.val(state.versions.length - 1);

        var $dots = $te.find('.Sc-re-dots');
        $dots.empty();
        state.versions.forEach(function (v, i) {
            var $dot = $('<span class="Sc-re-dot"></span>')
                .attr('data-index', i)
                .attr('title', new Date(v.timestamp).toLocaleString());
            $dots.append($dot);
        });

        // Select latest by default
        tool.selectVersion(state.versions[state.versions.length - 1].ordinal);
    },

    /**
     * Select a version and browse its contents.
     * @method selectVersion
     * @param {Number} ordinal
     */
    selectVersion: function (ordinal) {
        var tool  = this;
        var state = tool.state;
        state.currentOrdinal = ordinal;

        var version = state.versions.filter(function (v) {
            return v.ordinal === ordinal;
        })[0];

        if (version) {
            $(tool.element).find('.Sc-re-date')
                .text(new Date(version.timestamp).toLocaleString());
        }

        tool.browseVersion(ordinal);
    },

    /**
     * Fetch and display the file tree for a version.
     * @method browseVersion
     * @param {Number} ordinal
     */
    browseVersion: function (ordinal) {
        var tool = this;

        Q.req('Safecloud/sync', 'tree', function (err, data) {
            if (err) { return; }
            tool._tree = data.slots.tree;
            tool._renderTree(tool._tree);
        }, {
            fields: {
                folderId: tool.state.folderId,
                action: 'browseVersion',
                ordinal: ordinal
            }
        });
    },

    /**
     * @method _renderTree
     * @private
     */
    _renderTree: function (node, depth) {
        var tool = this;
        var text = tool.text.restore;
        depth = depth || 0;

        if (!node) { return ''; }

        var $tree = (depth === 0)
            ? $(tool.element).find('.Sc-re-tree')
            : null;
        var html = '';

        if (node.children) {
            // Directory
            html += '<div class="Sc-re-dir" style="padding-left:' + (depth * 16) + 'px">'
                + '<span class="Sc-re-dir-icon">&#x1F4C1;</span>'
                + '<span class="Sc-re-name">' + Q.htmlEncode(node.name || '/') + '</span>'
                + '<button class="Sc-re-btn" data-path="' + Q.htmlEncode(node.path || '/') + '" data-type="folder">'
                + text.RestoreFolder + '</button>'
                + '</div>';

            var self = this;
            node.children.forEach(function (child) {
                html += self._renderTree(child, depth + 1);
            });
        } else {
            // File
            html += '<div class="Sc-re-file" style="padding-left:' + (depth * 16) + 'px">'
                + '<label class="Sc-re-check">'
                + '<input type="checkbox" class="Sc-re-sel" data-path="' + Q.htmlEncode(node.path) + '" />'
                + '</label>'
                + '<span class="Sc-re-name Sc-re-file-name" data-path="' + Q.htmlEncode(node.path) + '">'
                + Q.htmlEncode(node.name) + '</span>'
                + '<span class="Sc-re-size">' + tool._formatBytes(node.size) + '</span>'
                + '<span class="Sc-re-mtime">'
                + (node.mtime ? new Date(node.mtime).toLocaleDateString() : '')
                + '</span>'
                + '<button class="Sc-re-btn" data-path="' + Q.htmlEncode(node.path) + '" data-type="file">'
                + text.RestoreFile + '</button>'
                + '</div>';
        }

        if ($tree) {
            $tree.html(html);

            $tree.find('.Sc-re-btn').on(Q.Pointer.fastclick, function () {
                var p = $(this).attr('data-path');
                var t = $(this).attr('data-type');
                if (t === 'folder') { tool.restoreFolder(p); }
                else { tool.restoreFile(p); }
            });

            $tree.find('.Sc-re-file-name').on(Q.Pointer.fastclick, function () {
                tool.previewFile($(this).attr('data-path'));
            });

            $tree.find('.Sc-re-sel').on('change', function () {
                var p = $(this).attr('data-path');
                var state = tool.state;
                if (this.checked) {
                    if (state.selectedPaths.indexOf(p) < 0) {
                        state.selectedPaths.push(p);
                    }
                } else {
                    state.selectedPaths = state.selectedPaths.filter(function (x) {
                        return x !== p;
                    });
                }
                $(tool.element).find('.Sc-re-restore-sel')
                    .prop('disabled', !state.selectedPaths.length);
            });
        }

        return html;
    },

    /**
     * Restore a single file.
     * @method restoreFile
     * @param {String} path  Relative path within the backup
     */
    restoreFile: function (path) {
        var tool = this;
        Q.req('Safecloud/sync', 'result', function (err, data) {
            if (err) { return; }
            Q.handle(tool.state.onRestore, tool, [path, data.slots.result]);
        }, {
            method: 'post',
            fields: {
                folderId: tool.state.folderId,
                action: 'restoreFile',
                ordinal: tool.state.currentOrdinal,
                path: path
            }
        });
    },

    /**
     * Restore an entire folder.
     * @method restoreFolder
     * @param {String} path
     */
    restoreFolder: function (path) {
        var tool = this;
        Q.req('Safecloud/sync', 'result', function (err, data) {
            if (err) { return; }
            Q.handle(tool.state.onRestore, tool, [path, data.slots.result]);
        }, {
            method: 'post',
            fields: {
                folderId: tool.state.folderId,
                action: 'restoreFolder',
                ordinal: tool.state.currentOrdinal,
                path: path
            }
        });
    },

    /**
     * Preview a file in the right panel.
     * @method previewFile
     * @param {String} path
     */
    previewFile: function (path) {
        var tool = this;
        var $preview = $(tool.element).find('.Sc-re-preview-content');

        $preview.html('<div class="Sc-loading">Loading preview…</div>');

        Q.req('Safecloud/sync', 'preview', function (err, data) {
            if (err) {
                $preview.html('<div class="Sc-empty">Preview unavailable</div>');
                return;
            }
            var p = data.slots.preview;
            var ext = path.split('.').pop().toLowerCase();

            if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'].indexOf(ext) >= 0) {
                $preview.html('<img src="data:image/' + ext + ';base64,' + p.base64 + '" />');
            } else if (['txt', 'md', 'json', 'js', 'css', 'html', 'csv', 'log'].indexOf(ext) >= 0) {
                $preview.html('<pre class="Sc-re-text-preview">' + Q.htmlEncode(p.text || '') + '</pre>');
            } else if (ext === 'pdf') {
                $preview.html('<iframe class="Sc-re-pdf-preview" src="data:application/pdf;base64,' + p.base64 + '"></iframe>');
            } else {
                $preview.html('<div class="Sc-empty">'
                    + Q.htmlEncode(path.split('/').pop()) + ' (' + tool._formatBytes(p.size) + ')'
                    + '</div>');
            }
        }, {
            fields: {
                folderId: tool.state.folderId,
                action: 'previewFile',
                ordinal: tool.state.currentOrdinal,
                path: path
            }
        });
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
    }
});

})(Q, Q.jQuery);
