(function (Q, $) {

/**
 * @module Safecloud
 */

/**
 * Per-folder settings dialog for Safecloud sync.
 *
 * Tabbed interface: General, Sharing, Ignore, Versioning, Advanced.
 *
 * @class Safecloud folderSettings
 * @constructor
 * @param {Object} [options]
 *   @param {String}  [options.folderId]  The folder stream to configure
 *   @param {String}  [options.tab]       Active tab on open (general/sharing/ignore/versioning/advanced)
 *   @param {Q.Event} [options.onSave]    Fired after settings are saved
 */
Q.Tool.define('Safecloud/folderSettings', function (options) {
    var tool  = this;
    var state = tool.state;

    tool.text.folderSettings = Q.extend({
        General:        'General',
        Sharing:        'Sharing',
        Ignore:         'Ignore',
        Versioning:     'Versioning',
        Advanced:       'Advanced',
        Label:          'Label',
        LocalPath:      'Local path',
        FolderType:     'Folder type',
        Sync:           'Sync',
        Publish:        'Publish',
        Mirror:         'Mirror',
        Backup:         'Backup',
        SyncDesc:       'Bidirectional sync between all devices',
        PublishDesc:    'This device is the authority',
        MirrorDesc:     'Remote changes applied locally',
        BackupDesc:     'Versioned mirror, every state kept',
        InviteEmail:    'Invite by email',
        Permission:     'Permission',
        View:           'View',
        Edit:           'Edit',
        Admin:          'Admin',
        Invite:         'Invite',
        Participants:   'Participants',
        Remove:         'Remove',
        IgnorePatterns: 'Ignore patterns',
        IgnoreHint:     'One pattern per line, gitignore syntax',
        Strategy:       'Strategy',
        None:           'None',
        Simple:         'Simple',
        Staggered:      'Staggered',
        Continuous:     'Continuous',
        KeepLast:       'Keep last N versions',
        SelectiveSync:  'Selective sync',
        RescanInterval: 'Rescan interval (minutes)',
        Save:           'Save',
        Saved:          'Saved'
    }, tool.text.folderSettings || {});

    tool._folderConfig = {};
    tool.refresh();
},

{
    folderId:  null,
    tab:       'general',
    onSave:    new Q.Event()
},

{
    refresh: function () {
        var tool  = this;
        var state = tool.state;
        var text  = tool.text.folderSettings;
        var $te   = $(tool.element);

        $te.addClass('Safecloud-folderSettings');

        var tabs = ['general', 'sharing', 'ignore', 'versioning', 'advanced'];
        var tabLabels = {
            general: text.General, sharing: text.Sharing,
            ignore: text.Ignore, versioning: text.Versioning,
            advanced: text.Advanced
        };

        var html = '<div class="Sc-fs-tabs">';
        tabs.forEach(function (t) {
            var active = (t === state.tab) ? ' Sc-fs-tab-active' : '';
            html += '<button class="Sc-fs-tab' + active + '" data-tab="' + t + '">'
                + tabLabels[t] + '</button>';
        });
        html += '</div><div class="Sc-fs-body"></div>'
            + '<div class="Sc-fs-footer">'
            + '<button class="Safecloud-syncDashboard-btn Sc-fs-save">' + text.Save + '</button>'
            + '<span class="Sc-fs-status"></span>'
            + '</div>';

        $te.html(html);

        $te.find('.Sc-fs-tab').on(Q.Pointer.fastclick, function () {
            tool.switchTab($(this).attr('data-tab'));
        });

        $te.find('.Sc-fs-save').on(Q.Pointer.fastclick, function () {
            tool.save();
        });

        tool._renderTab(state.tab);
    },

    /**
     * Switch to a different tab.
     * @method switchTab
     * @param {String} tab
     */
    switchTab: function (tab) {
        var tool = this;
        tool.state.tab = tab;
        $(tool.element).find('.Sc-fs-tab').removeClass('Sc-fs-tab-active');
        $(tool.element).find('.Sc-fs-tab[data-tab="' + tab + '"]')
            .addClass('Sc-fs-tab-active');
        tool._renderTab(tab);
    },

    /**
     * @method _renderTab
     * @private
     */
    _renderTab: function (tab) {
        var tool = this;
        var text = tool.text.folderSettings;
        var $body = $(tool.element).find('.Sc-fs-body');
        var cfg  = tool._folderConfig;
        var html = '';

        switch (tab) {
        case 'general':
            html = '<div class="Sc-fs-field">'
                + '<label>' + text.Label + '</label>'
                + '<input type="text" class="Sc-fs-input Sc-fs-label" value="' + Q.htmlEncode(cfg.label || '') + '" />'
                + '</div>'
                + '<div class="Sc-fs-field">'
                + '<label>' + text.LocalPath + '</label>'
                + '<input type="text" class="Sc-fs-input Sc-fs-path" value="' + Q.htmlEncode(cfg.path || '') + '" readonly />'
                + '</div>'
                + '<div class="Sc-fs-field">'
                + '<label>' + text.FolderType + '</label>'
                + '<div class="Sc-fs-type-options">';
            ['sync', 'publish', 'mirror', 'backup'].forEach(function (t) {
                var checked = (cfg.folderType === t || (!cfg.folderType && t === 'sync'))
                    ? ' checked' : '';
                var desc = {
                    sync: text.SyncDesc, publish: text.PublishDesc,
                    mirror: text.MirrorDesc, backup: text.BackupDesc
                }[t];
                var label = { sync: text.Sync, publish: text.Publish,
                    mirror: text.Mirror, backup: text.Backup }[t];
                html += '<label class="Sc-fs-radio">'
                    + '<input type="radio" name="folderType" value="' + t + '"' + checked + ' /> '
                    + '<strong>' + label + '</strong> — ' + desc
                    + '</label>';
            });
            html += '</div></div>';
            break;

        case 'sharing':
            html = '<div class="Sc-fs-field">'
                + '<label>' + text.InviteEmail + '</label>'
                + '<div class="Sc-fs-invite-row">'
                + '<input type="email" class="Sc-fs-input Sc-fs-email" placeholder="user@example.com" />'
                + '<select class="Sc-fs-input Sc-fs-perm">'
                + '<option value="edit">' + text.Edit + '</option>'
                + '<option value="view">' + text.View + '</option>'
                + '<option value="admin">' + text.Admin + '</option>'
                + '</select>'
                + '<button class="Sc-fs-invite-btn">' + text.Invite + '</button>'
                + '</div></div>'
                + '<div class="Sc-fs-field">'
                + '<label>' + text.Participants + '</label>'
                + '<div class="Sc-fs-participants">';

            (cfg.participants || []).forEach(function (p) {
                html += '<div class="Sc-fs-participant">'
                    + '<span class="Sc-avatar">' + Q.htmlEncode((p.name || p.userId || '?').charAt(0).toUpperCase()) + '</span>'
                    + '<span class="Sc-fs-pname">' + Q.htmlEncode(p.name || p.userId) + '</span>'
                    + '<span class="Sc-badge">' + Q.htmlEncode(p.level || 'edit') + '</span>'
                    + '<button class="Sc-fs-remove-p" data-user="' + Q.htmlEncode(p.userId) + '">' + text.Remove + '</button>'
                    + '</div>';
            });
            html += '</div></div>';

            setTimeout(function () {
                $(tool.element).find('.Sc-fs-invite-btn').on(Q.Pointer.fastclick, function () {
                    var email = $(tool.element).find('.Sc-fs-email').val();
                    var level = $(tool.element).find('.Sc-fs-perm').val();
                    if (email) { tool.invite(email, level); }
                });
                $(tool.element).find('.Sc-fs-remove-p').on(Q.Pointer.fastclick, function () {
                    tool.removeParticipant($(this).attr('data-user'));
                });
            }, 0);
            break;

        case 'ignore':
            html = '<div class="Sc-fs-field">'
                + '<label>' + text.IgnorePatterns + '</label>'
                + '<p class="Sc-fs-hint">' + text.IgnoreHint + '</p>'
                + '<textarea class="Sc-fs-input Sc-fs-ignore">'
                + Q.htmlEncode(cfg.ignorePatterns || '')
                + '</textarea></div>';
            break;

        case 'versioning':
            html = '<div class="Sc-fs-field">'
                + '<label>' + text.Strategy + '</label>'
                + '<div class="Sc-fs-type-options">';
            ['none', 'simple', 'staggered', 'continuous'].forEach(function (s) {
                var checked = (cfg.versioningStrategy === s) ? ' checked' : '';
                if (!cfg.versioningStrategy && s === 'staggered') { checked = ' checked'; }
                var label = { none: text.None, simple: text.Simple,
                    staggered: text.Staggered, continuous: text.Continuous }[s];
                html += '<label class="Sc-fs-radio">'
                    + '<input type="radio" name="versioning" value="' + s + '"' + checked + ' /> '
                    + label + '</label>';
            });
            html += '</div></div>'
                + '<div class="Sc-fs-field Sc-fs-simple-opts">'
                + '<label>' + text.KeepLast + '</label>'
                + '<input type="number" class="Sc-fs-input Sc-fs-keep" value="'
                + (cfg.versioningKeep || 5) + '" min="1" max="100" />'
                + '</div>';
            break;

        case 'advanced':
            html = '<div class="Sc-fs-field">'
                + '<label>' + text.RescanInterval + '</label>'
                + '<input type="number" class="Sc-fs-input Sc-fs-rescan" value="'
                + ((cfg.rescanIntervalMs || 3600000) / 60000)
                + '" min="1" />'
                + '</div>';
            break;
        }

        $body.html(html);
    },

    /**
     * Save the current settings.
     * @method save
     */
    save: function () {
        var tool = this;
        var text = tool.text.folderSettings;
        var cfg  = tool._folderConfig;

        cfg.label = $(tool.element).find('.Sc-fs-label').val() || cfg.label;
        cfg.folderType = $(tool.element).find('input[name=folderType]:checked').val() || cfg.folderType;
        cfg.ignorePatterns = $(tool.element).find('.Sc-fs-ignore').val() || cfg.ignorePatterns;
        cfg.versioningStrategy = $(tool.element).find('input[name=versioning]:checked').val() || cfg.versioningStrategy;
        cfg.versioningKeep = parseInt($(tool.element).find('.Sc-fs-keep').val(), 10) || cfg.versioningKeep;

        var rescan = parseInt($(tool.element).find('.Sc-fs-rescan').val(), 10);
        if (rescan) { cfg.rescanIntervalMs = rescan * 60000; }

        $(tool.element).find('.Sc-fs-status').text(text.Saved);
        setTimeout(function () {
            $(tool.element).find('.Sc-fs-status').text('');
        }, 2000);

        Q.handle(tool.state.onSave, tool, [cfg]);
    },

    /**
     * Invite a user by email.
     * @method invite
     * @param {String} email
     * @param {String} level  'view', 'edit', or 'admin'
     */
    invite: function (email, level) {
        var tool = this;
        var cfg  = tool._folderConfig;

        if (!cfg.participants) { cfg.participants = []; }
        cfg.participants.push({ userId: email, name: email, level: level || 'edit' });

        if (tool.state.tab === 'sharing') {
            tool._renderTab('sharing');
        }
    },

    /**
     * Remove a participant.
     * @method removeParticipant
     * @param {String} userId
     */
    removeParticipant: function (userId) {
        var tool = this;
        var cfg  = tool._folderConfig;

        if (cfg.participants) {
            cfg.participants = cfg.participants.filter(function (p) {
                return p.userId !== userId;
            });
        }
        if (tool.state.tab === 'sharing') {
            tool._renderTab('sharing');
        }
    }
});

})(Q, Q.jQuery);
