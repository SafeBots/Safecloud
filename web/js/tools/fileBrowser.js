(function (Q, $) {

/**
 * @module Safecloud
 */

/**
 * Finder-like file browser for Safecloud archives and synced folders.
 *
 * Two view modes: column view (macOS Finder-style, horizontal columns per
 * directory level) and list view (Explorer-style, sortable table with
 * expandable folder rows).  A preview panel on the right shows file info
 * and inline previews (images, text, PDF, audio) decrypted on the fly
 * via API calls to the local binary.  A drive panel on the left lists
 * detected volumes and their archives.
 *
 * @class Safecloud fileBrowser
 * @constructor
 * @param {Object} [options]
 *   @param {String}  [options.archivePath]   Path to a .safecloud archive to open initially
 *   @param {String}  [options.viewMode]      'columns' or 'list' (default: 'columns')
 *   @param {String}  [options.currentPath]   Initial path within the archive tree
 *   @param {Object}  [options.selectedFile]  Currently selected file node
 *   @param {String}  [options.searchQuery]   Active search filter
 *   @param {Array}   [options.volumes]       Known volumes and archives
 *   @param {Array}   [options.history]       Navigation history stack
 *   @param {Number}  [options.historyIndex]  Current position in history
 *   @param {String}  [options.sortBy]        List view sort column: 'name', 'size', 'modified', 'type'
 *   @param {Boolean} [options.sortDescending] Sort direction
 *   @param {Q.Event} [options.onFileSelect]  Fired when a file is selected
 *   @param {Q.Event} [options.onFileOpen]    Fired when a file is opened (double-click)
 *   @param {Q.Event} [options.onExport]      Fired when files are exported (dragged out)
 *   @param {Q.Event} [options.onImport]      Fired when files are imported (dragged in)
 *   @param {Q.Event} [options.onShare]       Fired when a subtree is shared
 */
Q.Tool.define('Safecloud/fileBrowser', function (options) {
    var tool  = this;
    var state = tool.state;

    tool.text.fileBrowser = Q.extend({
        Title:          'File Browser',
        Columns:        'Columns',
        List:           'List',
        Back:           'Back',
        Forward:        'Forward',
        Search:         'Search files…',
        NoResults:      'No files match your search',
        EmptyFolder:    'This folder is empty',
        EmptyArchive:   'This archive is empty',
        Open:           'Open',
        Preview:        'Preview',
        Export:         'Export',
        CopyCid:        'Copy CID',
        ViewVersions:   'View Versions',
        Share:          'Share',
        Import:         'Import',
        Unlock:         'Unlock',
        Locked:         'Locked',
        Unlocked:       'Unlocked',
        Public:         'Public',
        Size:           'Size',
        Modified:       'Modified',
        Name:           'Name',
        Type:           'Type',
        Files:          'files',
        Drives:         'Drives',
        CloudArchives:  'Cloud Archives',
        CidCopied:      'CID copied to clipboard',
        DropToImport:   'Drop files to import',
        DragToExport:   'Drag to export'
    }, tool.text.fileBrowser || {});

    // Navigation history
    if (!state.history) {
        state.history = [state.currentPath];
        state.historyIndex = 0;
    }

    tool.refresh();

    // Keyboard shortcuts
    $(tool.element).attr('tabindex', 0).on('keydown.fileBrowser', function (e) {
        tool._handleKeydown(e);
    });
},

{
    archivePath:    null,
    viewMode:       'columns',
    currentPath:    '/',
    selectedFile:   null,
    searchQuery:    '',
    volumes:        [],
    history:        null,
    historyIndex:   0,
    sortBy:         'name',
    sortDescending: null,
    treeData:       null,

    onFileSelect:   new Q.Event(),
    onFileOpen:     new Q.Event(),
    onExport:       new Q.Event(),
    onImport:       new Q.Event(),
    onShare:        new Q.Event()
},

{
    /**
     * Render the full file browser.
     * @method refresh
     */
    refresh: function () {
        var tool  = this;
        var state = tool.state;
        var t     = tool.text.fileBrowser;

        var html = '<div class="Safecloud_fileBrowser_container">'
            + tool._renderDrivePanel()
            + '<div class="Safecloud_fileBrowser_main">'
            +   tool._renderToolbar()
            +   '<div class="Safecloud_fileBrowser_content">'
            +     tool._renderBrowserPane()
            +     tool._renderPreviewPanel()
            +   '</div>'
            + '</div>'
            + '</div>';

        $(tool.element).html(html);
        tool._bindEvents();
        tool._setupDragDrop();
    },

    // ── Drive panel (left sidebar) ──────────────────────────────────────

    /**
     * Render the drive/volume panel.
     * @method _renderDrivePanel
     * @return {String}
     */
    _renderDrivePanel: function () {
        var tool    = this;
        var state   = tool.state;
        var t       = tool.text.fileBrowser;
        var volumes = state.volumes || [];

        var items = '';
        for (var i = 0; i < volumes.length; i++) {
            var vol = volumes[i];
            var archives = vol.archives || [];
            items += '<div class="Safecloud_fileBrowser_volume">'
                + '<div class="Safecloud_fileBrowser_volumeHeader">'
                + Q.Tool.htmlentities(vol.name || vol.volumeId)
                + '</div>';
            for (var j = 0; j < archives.length; j++) {
                var arc = archives[j];
                var lockIcon = arc.unlocked ? '🔓' : (arc.isPublic ? '🌐' : '🔒');
                items += '<div class="Safecloud_fileBrowser_archive'
                    + (arc.path === state.archivePath ? ' selected' : '') + '"'
                    + ' data-archive-path="' + Q.Tool.htmlentities(arc.path) + '">'
                    + '<span class="Safecloud_fileBrowser_lockIcon">' + lockIcon + '</span>'
                    + '<span class="Safecloud_fileBrowser_archiveName">' + Q.Tool.htmlentities(arc.name || arc.path) + '</span>'
                    + '<span class="Safecloud_fileBrowser_archiveMeta">'
                    + tool._formatSize(arc.sizeBytes || 0)
                    + (arc.fileCount ? ' · ' + arc.fileCount + ' ' + t.Files : '')
                    + '</span>'
                    + '</div>';
            }
            items += '</div>';
        }

        return '<div class="Safecloud_fileBrowser_drivePanel">'
            + '<div class="Safecloud_fileBrowser_drivePanelTitle">' + t.Drives + '</div>'
            + items
            + '</div>';
    },

    // ── Toolbar ─────────────────────────────────────────────────────────

    /**
     * Render the toolbar: nav buttons, breadcrumb, view toggle, search.
     * @method _renderToolbar
     * @return {String}
     */
    _renderToolbar: function () {
        var tool  = this;
        var state = tool.state;
        var t     = tool.text.fileBrowser;

        var backDisabled  = state.historyIndex <= 0 ? ' disabled' : '';
        var fwdDisabled   = state.historyIndex >= (state.history || []).length - 1 ? ' disabled' : '';
        var columnsActive = state.viewMode === 'columns' ? ' active' : '';
        var listActive    = state.viewMode === 'list' ? ' active' : '';

        // Breadcrumb
        var parts = (state.currentPath || '/').split('/').filter(Boolean);
        var crumbs = '<span class="Safecloud_fileBrowser_crumb" data-path="/">/</span>';
        var accumulated = '';
        for (var i = 0; i < parts.length; i++) {
            accumulated += '/' + parts[i];
            crumbs += '<span class="Safecloud_fileBrowser_crumbSep">/</span>'
                + '<span class="Safecloud_fileBrowser_crumb" data-path="'
                + Q.Tool.htmlentities(accumulated) + '">'
                + Q.Tool.htmlentities(parts[i]) + '</span>';
        }

        return '<div class="Safecloud_fileBrowser_toolbar">'
            + '<button class="Safecloud_fileBrowser_navBtn back' + backDisabled + '" title="' + t.Back + '">◀</button>'
            + '<button class="Safecloud_fileBrowser_navBtn forward' + fwdDisabled + '" title="' + t.Forward + '">▶</button>'
            + '<div class="Safecloud_fileBrowser_breadcrumb">' + crumbs + '</div>'
            + '<div class="Safecloud_fileBrowser_toolbarRight">'
            +   '<input class="Safecloud_fileBrowser_search" type="text" placeholder="' + t.Search + '"'
            +     ' value="' + Q.Tool.htmlentities(state.searchQuery || '') + '">'
            +   '<div class="Safecloud_fileBrowser_viewToggle">'
            +     '<button class="Safecloud_fileBrowser_viewBtn columns' + columnsActive + '" title="' + t.Columns + '">☰</button>'
            +     '<button class="Safecloud_fileBrowser_viewBtn list' + listActive + '" title="' + t.List + '">≡</button>'
            +   '</div>'
            + '</div>'
            + '</div>';
    },

    // ── Browser pane (columns or list) ──────────────────────────────────

    /**
     * Render the main browser pane based on viewMode.
     * @method _renderBrowserPane
     * @return {String}
     */
    _renderBrowserPane: function () {
        var tool  = this;
        var state = tool.state;

        if (state.viewMode === 'columns') {
            return tool._renderColumnView();
        }
        return tool._renderListView();
    },

    /**
     * Column view: one column per directory level.
     * @method _renderColumnView
     * @return {String}
     */
    _renderColumnView: function () {
        var tool  = this;
        var state = tool.state;
        var tree  = state.treeData;
        var t     = tool.text.fileBrowser;

        if (!tree) {
            return '<div class="Safecloud_fileBrowser_columns">'
                + '<div class="Safecloud_fileBrowser_empty">' + t.EmptyArchive + '</div>'
                + '</div>';
        }

        // Walk from root to currentPath, building one column per level
        var parts   = (state.currentPath || '/').split('/').filter(Boolean);
        var columns = [];
        var node    = tree;

        // Root column
        columns.push(tool._renderColumn(node.children || [], '/', parts[0] || null));

        // Each path segment adds a column
        var pathSoFar = '';
        for (var i = 0; i < parts.length; i++) {
            pathSoFar += '/' + parts[i];
            var child = tool._findChild(node, parts[i]);
            if (!child || !child.children) break;
            node = child;
            var selectedNext = parts[i + 1] || null;
            columns.push(tool._renderColumn(node.children, pathSoFar, selectedNext));
        }

        return '<div class="Safecloud_fileBrowser_columns">'
            + columns.join('')
            + '</div>';
    },

    /**
     * Render a single column of items.
     * @method _renderColumn
     * @param {Array}  children     Child nodes
     * @param {String} parentPath   Path of this column's parent
     * @param {String} selectedName Name of the selected child (if any)
     * @return {String}
     */
    _renderColumn: function (children, parentPath, selectedName) {
        var tool = this;
        var items = tool._filterAndSort(children);

        if (items.length === 0) {
            return '<div class="Safecloud_fileBrowser_column">'
                + '<div class="Safecloud_fileBrowser_empty">'
                + tool.text.fileBrowser.EmptyFolder + '</div></div>';
        }

        var rows = '';
        for (var i = 0; i < items.length; i++) {
            var item     = items[i];
            var isDir    = !!(item.children);
            var name     = (item.name || '').replace(/\/$/, '');
            var icon     = tool._fileIcon(name, isDir);
            var selected = (name === selectedName) ? ' selected' : '';
            var itemPath = parentPath === '/' ? '/' + name : parentPath + '/' + name;

            rows += '<div class="Safecloud_fileBrowser_item' + selected + '"'
                + ' data-path="' + Q.Tool.htmlentities(itemPath) + '"'
                + ' data-is-dir="' + isDir + '"'
                + ' draggable="true">'
                + '<span class="Safecloud_fileBrowser_icon">' + icon + '</span>'
                + '<span class="Safecloud_fileBrowser_name">' + Q.Tool.htmlentities(name) + '</span>'
                + (isDir ? '<span class="Safecloud_fileBrowser_arrow">▸</span>' : '')
                + '</div>';
        }

        return '<div class="Safecloud_fileBrowser_column">' + rows + '</div>';
    },

    /**
     * List view: sortable table.
     * @method _renderListView
     * @return {String}
     */
    _renderListView: function () {
        var tool  = this;
        var state = tool.state;
        var tree  = state.treeData;
        var t     = tool.text.fileBrowser;

        if (!tree) {
            return '<div class="Safecloud_fileBrowser_list">'
                + '<div class="Safecloud_fileBrowser_empty">' + t.EmptyArchive + '</div>'
                + '</div>';
        }

        // Navigate to current directory
        var node = tool._nodeAtPath(tree, state.currentPath);
        var children = node ? (node.children || []) : [];
        var items = tool._filterAndSort(children);

        var sortIcon = function (col) {
            if (state.sortBy !== col) return '';
            return state.sortDescending ? ' ▼' : ' ▲';
        };

        var header = '<div class="Safecloud_fileBrowser_listHeader">'
            + '<span class="Safecloud_fileBrowser_listCol name" data-sort="name">'
            +   t.Name + sortIcon('name') + '</span>'
            + '<span class="Safecloud_fileBrowser_listCol size" data-sort="size">'
            +   t.Size + sortIcon('size') + '</span>'
            + '<span class="Safecloud_fileBrowser_listCol modified" data-sort="modified">'
            +   t.Modified + sortIcon('modified') + '</span>'
            + '<span class="Safecloud_fileBrowser_listCol type" data-sort="type">'
            +   t.Type + sortIcon('type') + '</span>'
            + '</div>';

        var rows = '';
        for (var i = 0; i < items.length; i++) {
            var item  = items[i];
            var isDir = !!(item.children);
            var name  = (item.name || '').replace(/\/$/, '');
            var icon  = tool._fileIcon(name, isDir);
            var size  = isDir ? '—' : tool._formatSize(item.size || 0);
            var mod   = item.mtime ? new Date(item.mtime * 1000).toLocaleDateString() : '—';
            var ext   = isDir ? 'Folder' : tool._fileExtension(name);
            var itemPath = state.currentPath === '/'
                ? '/' + name
                : state.currentPath + '/' + name;
            var selected = (state.selectedFile && state.selectedFile.name === item.name)
                ? ' selected' : '';

            rows += '<div class="Safecloud_fileBrowser_listRow' + selected + '"'
                + ' data-path="' + Q.Tool.htmlentities(itemPath) + '"'
                + ' data-is-dir="' + isDir + '"'
                + ' draggable="true">'
                + '<span class="Safecloud_fileBrowser_listCol name">'
                +   (isDir ? '<span class="Safecloud_fileBrowser_expandTriangle">▶</span>' : '')
                +   '<span class="Safecloud_fileBrowser_icon">' + icon + '</span>'
                +   Q.Tool.htmlentities(name)
                + '</span>'
                + '<span class="Safecloud_fileBrowser_listCol size">' + size + '</span>'
                + '<span class="Safecloud_fileBrowser_listCol modified">' + mod + '</span>'
                + '<span class="Safecloud_fileBrowser_listCol type">' + ext + '</span>'
                + '</div>';
        }

        return '<div class="Safecloud_fileBrowser_list">' + header + rows + '</div>';
    },

    // ── Preview panel ───────────────────────────────────────────────────

    /**
     * Render the preview panel.
     * @method _renderPreviewPanel
     * @return {String}
     */
    _renderPreviewPanel: function () {
        var tool  = this;
        var state = tool.state;
        var t     = tool.text.fileBrowser;
        var file  = state.selectedFile;

        if (!file) {
            return '<div class="Safecloud_fileBrowser_preview empty">'
                + '<div class="Safecloud_fileBrowser_previewPlaceholder">'
                + 'Select a file to preview'
                + '</div></div>';
        }

        var name = (file.name || '').replace(/\/$/, '');
        var icon = tool._fileIcon(name, false);
        var ext  = tool._fileExtension(name).toLowerCase();

        var previewContent = '';
        if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp'].indexOf(ext) >= 0) {
            previewContent = '<div class="Safecloud_fileBrowser_previewImage">'
                + '<img data-src="' + Q.Tool.htmlentities(file.cid || '') + '" alt="' + Q.Tool.htmlentities(name) + '">'
                + '</div>';
        } else if (['txt', 'md', 'json', 'js', 'css', 'html', 'xml', 'yml', 'yaml', 'csv', 'log', 'sh', 'py', 'rb', 'go', 'rs', 'c', 'h', 'cpp'].indexOf(ext) >= 0) {
            previewContent = '<pre class="Safecloud_fileBrowser_previewText" data-cid="'
                + Q.Tool.htmlentities(file.cid || '') + '">Loading…</pre>';
        } else if (ext === 'pdf') {
            previewContent = '<div class="Safecloud_fileBrowser_previewPdf">'
                + '<object data-src="' + Q.Tool.htmlentities(file.cid || '') + '" type="application/pdf">'
                + 'PDF preview not available'
                + '</object></div>';
        } else if (['mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a'].indexOf(ext) >= 0) {
            previewContent = '<audio class="Safecloud_fileBrowser_previewAudio" controls'
                + ' data-src="' + Q.Tool.htmlentities(file.cid || '') + '"></audio>';
        } else {
            previewContent = '<div class="Safecloud_fileBrowser_previewGeneric">'
                + '<span class="Safecloud_fileBrowser_previewIcon">' + icon + '</span>'
                + '</div>';
        }

        var actions = '<div class="Safecloud_fileBrowser_previewActions">'
            + '<button class="Safecloud_fileBrowser_actionBtn open">' + t.Open + '</button>'
            + '<button class="Safecloud_fileBrowser_actionBtn export">' + t.Export + '</button>'
            + '<button class="Safecloud_fileBrowser_actionBtn copyCid">' + t.CopyCid + '</button>'
            + '<button class="Safecloud_fileBrowser_actionBtn versions">' + t.ViewVersions + '</button>'
            + '<button class="Safecloud_fileBrowser_actionBtn share">' + t.Share + '</button>'
            + '</div>';

        return '<div class="Safecloud_fileBrowser_preview">'
            + previewContent
            + '<div class="Safecloud_fileBrowser_previewMeta">'
            +   '<div class="Safecloud_fileBrowser_previewName">' + Q.Tool.htmlentities(name) + '</div>'
            +   '<div class="Safecloud_fileBrowser_previewDetail">'
            +     t.Size + ': ' + tool._formatSize(file.size || 0)
            +   '</div>'
            +   (file.mtime
                  ? '<div class="Safecloud_fileBrowser_previewDetail">'
                    + t.Modified + ': ' + new Date(file.mtime * 1000).toLocaleString()
                    + '</div>'
                  : '')
            +   (file.cid
                  ? '<div class="Safecloud_fileBrowser_previewDetail Safecloud_fileBrowser_cidLine">'
                    + 'CID: <code>' + Q.Tool.htmlentities(file.cid.substring(0, 16)) + '…</code>'
                    + '</div>'
                  : '')
            + '</div>'
            + actions
            + '</div>';
    },

    // ── Event binding ───────────────────────────────────────────────────

    /**
     * Bind DOM events.
     * @method _bindEvents
     */
    _bindEvents: function () {
        var tool  = this;
        var state = tool.state;
        var $el   = $(tool.element);

        // Archive selection (drive panel)
        $el.on('click.fileBrowser', '.Safecloud_fileBrowser_archive', function () {
            var path = $(this).attr('data-archive-path');
            state.archivePath = path;
            state.currentPath = '/';
            state.selectedFile = null;
            tool._loadArchive(path);
        });

        // Item click (column view & list view)
        $el.on('click.fileBrowser', '.Safecloud_fileBrowser_item, .Safecloud_fileBrowser_listRow', function () {
            var itemPath = $(this).attr('data-path');
            var isDir    = $(this).attr('data-is-dir') === 'true';

            if (isDir) {
                tool._navigate(itemPath);
            } else {
                var node = tool._nodeAtPath(state.treeData, itemPath);
                state.selectedFile = node;
                Q.handle(state.onFileSelect, tool, [node]);
                tool.refresh();
            }
        });

        // Double-click (open)
        $el.on('dblclick.fileBrowser', '.Safecloud_fileBrowser_item, .Safecloud_fileBrowser_listRow', function () {
            var itemPath = $(this).attr('data-path');
            var isDir    = $(this).attr('data-is-dir') === 'true';
            if (!isDir) {
                var node = tool._nodeAtPath(state.treeData, itemPath);
                Q.handle(state.onFileOpen, tool, [node]);
            }
        });

        // Nav buttons
        $el.on('click.fileBrowser', '.Safecloud_fileBrowser_navBtn.back', function () {
            if (state.historyIndex > 0) {
                state.historyIndex--;
                state.currentPath = state.history[state.historyIndex];
                state.selectedFile = null;
                tool.refresh();
            }
        });
        $el.on('click.fileBrowser', '.Safecloud_fileBrowser_navBtn.forward', function () {
            if (state.historyIndex < state.history.length - 1) {
                state.historyIndex++;
                state.currentPath = state.history[state.historyIndex];
                state.selectedFile = null;
                tool.refresh();
            }
        });

        // Breadcrumb clicks
        $el.on('click.fileBrowser', '.Safecloud_fileBrowser_crumb', function () {
            var crumbPath = $(this).attr('data-path');
            tool._navigate(crumbPath);
        });

        // View toggle
        $el.on('click.fileBrowser', '.Safecloud_fileBrowser_viewBtn.columns', function () {
            state.viewMode = 'columns';
            tool.refresh();
        });
        $el.on('click.fileBrowser', '.Safecloud_fileBrowser_viewBtn.list', function () {
            state.viewMode = 'list';
            tool.refresh();
        });

        // Search
        $el.on('input.fileBrowser', '.Safecloud_fileBrowser_search', function () {
            state.searchQuery = $(this).val();
            tool.refresh();
        });

        // List header sort
        $el.on('click.fileBrowser', '.Safecloud_fileBrowser_listHeader .Safecloud_fileBrowser_listCol', function () {
            var col = $(this).attr('data-sort');
            if (state.sortBy === col) {
                state.sortDescending = !state.sortDescending;
            } else {
                state.sortBy = col;
                state.sortDescending = false;
            }
            tool.refresh();
        });

        // Context menu
        $el.on('contextmenu.fileBrowser', '.Safecloud_fileBrowser_item, .Safecloud_fileBrowser_listRow', function (e) {
            e.preventDefault();
            var itemPath = $(this).attr('data-path');
            var node     = tool._nodeAtPath(state.treeData, itemPath);
            tool._showContextMenu(e.pageX, e.pageY, node);
        });

        // Preview action buttons
        $el.on('click.fileBrowser', '.Safecloud_fileBrowser_actionBtn.open', function () {
            if (state.selectedFile) {
                Q.handle(state.onFileOpen, tool, [state.selectedFile]);
            }
        });
        $el.on('click.fileBrowser', '.Safecloud_fileBrowser_actionBtn.export', function () {
            if (state.selectedFile) {
                Q.handle(state.onExport, tool, [state.selectedFile]);
            }
        });
        $el.on('click.fileBrowser', '.Safecloud_fileBrowser_actionBtn.copyCid', function () {
            if (state.selectedFile && state.selectedFile.cid) {
                tool._copyToClipboard(state.selectedFile.cid);
            }
        });
        $el.on('click.fileBrowser', '.Safecloud_fileBrowser_actionBtn.share', function () {
            if (state.selectedFile) {
                Q.handle(state.onShare, tool, [state.selectedFile]);
            }
        });
    },

    // ── Drag and drop ───────────────────────────────────────────────────

    /**
     * Set up drag and drop.
     * @method _setupDragDrop
     */
    _setupDragDrop: function () {
        var tool  = this;
        var state = tool.state;
        var $el   = $(tool.element);
        var $main = $el.find('.Safecloud_fileBrowser_main');

        // Drag out (export)
        $el.on('dragstart.fileBrowser', '[draggable]', function (e) {
            var itemPath = $(this).attr('data-path');
            e.originalEvent.dataTransfer.setData('text/plain', itemPath);
            e.originalEvent.dataTransfer.effectAllowed = 'copy';
        });

        // Drop in (import)
        $main.on('dragover.fileBrowser', function (e) {
            e.preventDefault();
            e.originalEvent.dataTransfer.dropEffect = 'copy';
            $main.addClass('drag-over');
        });
        $main.on('dragleave.fileBrowser', function () {
            $main.removeClass('drag-over');
        });
        $main.on('drop.fileBrowser', function (e) {
            e.preventDefault();
            $main.removeClass('drag-over');
            var files = e.originalEvent.dataTransfer.files;
            if (files && files.length) {
                Q.handle(state.onImport, tool, [files, state.currentPath]);
            }
        });
    },

    // ── Keyboard shortcuts ──────────────────────────────────────────────

    /**
     * Handle keyboard shortcuts.
     * @method _handleKeydown
     * @param {Event} e
     */
    _handleKeydown: function (e) {
        var tool  = this;
        var state = tool.state;

        // Space: preview
        if (e.keyCode === 32 && state.selectedFile) {
            e.preventDefault();
            Q.handle(state.onFileOpen, tool, [state.selectedFile]);
        }
        // Enter: open
        if (e.keyCode === 13 && state.selectedFile) {
            e.preventDefault();
            Q.handle(state.onFileOpen, tool, [state.selectedFile]);
        }
        // Backspace: go up
        if (e.keyCode === 8 && state.currentPath !== '/') {
            e.preventDefault();
            var parts = state.currentPath.split('/').filter(Boolean);
            parts.pop();
            var parentPath = '/' + parts.join('/');
            tool._navigate(parentPath || '/');
        }
        // Cmd/Ctrl+F: focus search
        if (e.keyCode === 70 && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            $(tool.element).find('.Safecloud_fileBrowser_search').focus();
        }
    },

    // ── Context menu ────────────────────────────────────────────────────

    /**
     * Show context menu at position.
     * @method _showContextMenu
     * @param {Number} x
     * @param {Number} y
     * @param {Object} node
     */
    _showContextMenu: function (x, y, node) {
        var tool = this;
        var t    = tool.text.fileBrowser;

        // Remove any existing context menu
        $('.Safecloud_fileBrowser_contextMenu').remove();

        var items = [
            { label: t.Open,         action: 'open' },
            { label: t.Preview,      action: 'preview' },
            { label: t.Export,        action: 'export' },
            { label: t.CopyCid,      action: 'copyCid' },
            { label: t.ViewVersions, action: 'versions' },
            { label: t.Share,        action: 'share' }
        ];

        var html = '<div class="Safecloud_fileBrowser_contextMenu" style="left:' + x + 'px;top:' + y + 'px;">';
        for (var i = 0; i < items.length; i++) {
            html += '<div class="Safecloud_fileBrowser_contextItem" data-action="' + items[i].action + '">'
                + items[i].label + '</div>';
        }
        html += '</div>';

        $('body').append(html);

        $('.Safecloud_fileBrowser_contextItem').on('click', function () {
            var action = $(this).attr('data-action');
            tool._handleContextAction(action, node);
            $('.Safecloud_fileBrowser_contextMenu').remove();
        });

        // Close on click outside
        $(document).one('click.contextMenu', function () {
            $('.Safecloud_fileBrowser_contextMenu').remove();
        });
    },

    /**
     * Handle context menu action.
     * @method _handleContextAction
     * @param {String} action
     * @param {Object} node
     */
    _handleContextAction: function (action, node) {
        var tool  = this;
        var state = tool.state;

        switch (action) {
            case 'open':
                Q.handle(state.onFileOpen, tool, [node]);
                break;
            case 'preview':
                state.selectedFile = node;
                Q.handle(state.onFileSelect, tool, [node]);
                tool.refresh();
                break;
            case 'export':
                Q.handle(state.onExport, tool, [node]);
                break;
            case 'copyCid':
                if (node && node.cid) {
                    tool._copyToClipboard(node.cid);
                }
                break;
            case 'share':
                Q.handle(state.onShare, tool, [node]);
                break;
        }
    },

    // ── Navigation ──────────────────────────────────────────────────────

    /**
     * Navigate to a path, updating history.
     * @method _navigate
     * @param {String} path
     */
    _navigate: function (path) {
        var tool  = this;
        var state = tool.state;

        // Trim history forward from current position
        state.history = state.history.slice(0, state.historyIndex + 1);
        state.history.push(path);
        state.historyIndex = state.history.length - 1;

        state.currentPath  = path;
        state.selectedFile = null;
        tool.refresh();
    },

    /**
     * Load an archive (fetch manifest from binary API).
     * @method _loadArchive
     * @param {String} archivePath
     */
    _loadArchive: function (archivePath) {
        var tool = this;

        // In production: fetch from localhost API
        // POST /api/archive/open?path=<archivePath>
        // For now, emit event and expect data via setState
        Q.handle(tool.state.onFileOpen, tool, [{ type: 'archive', path: archivePath }]);
    },

    // ── Helpers ──────────────────────────────────────────────────────────

    /**
     * Find a child node by name.
     * @method _findChild
     * @param {Object} node
     * @param {String} name
     * @return {Object|null}
     */
    _findChild: function (node, name) {
        var children = node.children || [];
        for (var i = 0; i < children.length; i++) {
            var childName = (children[i].name || '').replace(/\/$/, '');
            if (childName === name) return children[i];
        }
        return null;
    },

    /**
     * Walk tree to a path.
     * @method _nodeAtPath
     * @param {Object} tree
     * @param {String} path
     * @return {Object|null}
     */
    _nodeAtPath: function (tree, path) {
        if (!tree || path === '/') return tree;
        var parts = path.split('/').filter(Boolean);
        var node  = tree;
        for (var i = 0; i < parts.length; i++) {
            node = this._findChild(node, parts[i]);
            if (!node) return null;
        }
        return node;
    },

    /**
     * Filter children by search query and sort.
     * @method _filterAndSort
     * @param {Array} children
     * @return {Array}
     */
    _filterAndSort: function (children) {
        var tool  = this;
        var state = tool.state;
        var query = (state.searchQuery || '').toLowerCase();

        var items = children;
        if (query) {
            items = items.filter(function (c) {
                var name = (c.name || '').toLowerCase();
                return name.indexOf(query) >= 0;
            });
        }

        // Sort: directories first, then by sortBy
        items = items.slice().sort(function (a, b) {
            var aDir = !!(a.children);
            var bDir = !!(b.children);
            if (aDir !== bDir) return aDir ? -1 : 1;

            var cmp = 0;
            switch (state.sortBy) {
                case 'size':
                    cmp = (a.size || 0) - (b.size || 0);
                    break;
                case 'modified':
                    cmp = (a.mtime || 0) - (b.mtime || 0);
                    break;
                case 'type':
                    cmp = tool._fileExtension(a.name || '').localeCompare(tool._fileExtension(b.name || ''));
                    break;
                default: // name
                    cmp = (a.name || '').localeCompare(b.name || '');
            }
            return state.sortDescending ? -cmp : cmp;
        });

        return items;
    },

    /**
     * Get a file icon based on extension.
     * @method _fileIcon
     * @param {String} name
     * @param {Boolean} isDir
     * @return {String}
     */
    _fileIcon: function (name, isDir) {
        if (isDir) return '📁'; // folder
        var ext = this._fileExtension(name).toLowerCase();
        var map = {
            'jpg': '🖼', 'jpeg': '🖼', 'png': '🖼',
            'gif': '🖼', 'webp': '🖼', 'svg': '🖼', 'bmp': '🖼',
            'mp3': '🎵', 'wav': '🎵', 'ogg': '🎵',
            'flac': '🎵', 'aac': '🎵', 'm4a': '🎵',
            'mp4': '🎬', 'mkv': '🎬', 'avi': '🎬',
            'mov': '🎬', 'webm': '🎬',
            'zip': '📦', 'tar': '📦', 'gz': '📦',
            'rar': '📦', '7z': '📦',
            'js': '💻', 'ts': '💻', 'py': '💻',
            'go': '💻', 'rs': '💻', 'c': '💻',
            'cpp': '💻', 'h': '💻', 'rb': '💻',
            'sh': '💻', 'php': '💻',
            'pdf': '📄',
            'doc': '📄', 'docx': '📄',
            'xls': '📄', 'xlsx': '📄',
            'ppt': '📄', 'pptx': '📄'
        };
        return map[ext] || '📄'; // default: page
    },

    /**
     * Get file extension.
     * @method _fileExtension
     * @param {String} name
     * @return {String}
     */
    _fileExtension: function (name) {
        var parts = (name || '').split('.');
        if (parts.length < 2) return '';
        return parts[parts.length - 1];
    },

    /**
     * Format byte size.
     * @method _formatSize
     * @param {Number} bytes
     * @return {String}
     */
    _formatSize: function (bytes) {
        if (bytes === 0) return '0 B';
        var units = ['B', 'KB', 'MB', 'GB', 'TB'];
        var i = Math.floor(Math.log(bytes) / Math.log(1024));
        if (i >= units.length) i = units.length - 1;
        var val = bytes / Math.pow(1024, i);
        return val.toFixed(i === 0 ? 0 : 1) + ' ' + units[i];
    },

    /**
     * Copy text to clipboard.
     * @method _copyToClipboard
     * @param {String} text
     */
    _copyToClipboard: function (text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).catch(function () {});
        }
    }
});

})(Q, Q.jQuery);
