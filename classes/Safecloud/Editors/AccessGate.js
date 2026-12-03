'use strict';
/**
 * AccessGate — maps Streams access levels to Editors capabilities.
 *
 * Streams readLevel determines what a user can do in a shared folder:
 *
 *   none    — cannot see the folder exists
 *   see     — can see folder name and participant list
 *   content — can browse manifest (file names, sizes) but NOT decrypt
 *   edit    — full read + write: decrypt, modify, add, delete
 *   admin   — edit + invite/remove participants, change permissions
 *
 * For the Editors integration:
 *
 *   content — file name, who is editing, word count visible.
 *             "Edit" button disabled; shows "Request Access" instead.
 *             No HKDF delegation received, so no decryption possible.
 *
 *   edit    — delegation received via Q.Crypto.HKDF.delegate().
 *             Editor opens normally, Yjs syncs via encrypted Streams.
 *
 *   admin   — edit + "Manage Access" button for invite/remove/permissions.
 *
 * The readLevel gates what the Jet serves. A user at "content" can see
 * the manifest but receives no .delegate() call, so they cannot derive
 * file keys. A user at "edit" receives a delegation of the folderKey.
 *
 * @module Safecloud/Editors/AccessGate
 */

// Numeric equivalents for comparison (matches Streams convention)
var LEVELS = {
    none:    0,
    see:     10,
    content: 20,
    edit:    30,
    admin:   40
};

var AccessGate = {

    /**
     * Numeric level constants, exported for external comparison.
     * @property LEVELS
     * @type {Object}
     */
    LEVELS: LEVELS,

    /**
     * Check what a user can do with a file in a shared folder.
     *
     * @method check
     * @param  {Object}  opts
     * @param  {string}  opts.readLevel     The user's Streams readLevel
     *                                      ('none','see','content','edit','admin')
     * @param  {boolean} [opts.hasDelegation]  Whether the user has received
     *                                         an HKDF key delegation for this folder
     * @return {Object}  capabilities
     * @return {boolean} capabilities.canView           Can see folder name / participant list
     * @return {boolean} capabilities.canBrowse         Can browse file names and sizes
     * @return {boolean} capabilities.canEdit           Can open files in the editor
     * @return {boolean} capabilities.canAdmin          Can manage participants and permissions
     * @return {boolean} capabilities.canRequestAccess  Should show "Request Access" button
     * @return {string}  capabilities.reason            Human-readable explanation
     * @return {number}  capabilities.numericLevel      Numeric level for comparison
     */
    check: function check(opts) {
        opts = opts || {};
        var level = (opts.readLevel || 'none').toLowerCase();
        var hasDelegation = !!opts.hasDelegation;
        var numeric = LEVELS[level];

        if (numeric === undefined) {
            return {
                canView: false, canBrowse: false, canEdit: false,
                canAdmin: false, canRequestAccess: false,
                reason: 'unknown level: ' + level, numericLevel: -1
            };
        }

        if (level === 'none') {
            return {
                canView: false, canBrowse: false, canEdit: false,
                canAdmin: false, canRequestAccess: false,
                reason: 'no access', numericLevel: numeric
            };
        }

        if (level === 'see') {
            return {
                canView: true, canBrowse: false, canEdit: false,
                canAdmin: false, canRequestAccess: true,
                reason: 'can see folder only', numericLevel: numeric
            };
        }

        if (level === 'content') {
            return {
                canView: true, canBrowse: true, canEdit: false,
                canAdmin: false, canRequestAccess: true,
                reason: 'can browse files but not decrypt', numericLevel: numeric
            };
        }

        if (level === 'edit') {
            return {
                canView: true, canBrowse: true,
                canEdit: hasDelegation,
                canAdmin: false,
                canRequestAccess: !hasDelegation,
                reason: hasDelegation ? 'full access' : 'delegation pending',
                numericLevel: numeric
            };
        }

        // admin
        return {
            canView: true, canBrowse: true,
            canEdit: hasDelegation,
            canAdmin: true,
            canRequestAccess: !hasDelegation,
            reason: hasDelegation ? 'admin access' : 'admin, delegation pending',
            numericLevel: numeric
        };
    },

    /**
     * Derive the UI widget state for a file from its access capabilities.
     *
     * Returns an object whose keys are widget names. Each widget has:
     *   visible  — whether to render the widget at all
     *   enabled  — whether the widget accepts interaction
     *   label    — the display text
     *
     * @method uiState
     * @param  {Object} capabilities  Return value of AccessGate.check()
     * @return {Object} widgets keyed by name
     */
    uiState: function uiState(capabilities) {
        capabilities = capabilities || {};
        return {
            editButton: {
                visible: !!capabilities.canBrowse,
                enabled: !!capabilities.canEdit,
                label: capabilities.canEdit ? 'Edit' : 'Request Access'
            },
            previewButton: {
                visible: !!capabilities.canBrowse,
                enabled: !!capabilities.canEdit, // preview requires decryption
                label: 'Preview'
            },
            exportButton: {
                visible: !!capabilities.canEdit,
                enabled: !!capabilities.canEdit,
                label: 'Export'
            },
            manageAccessButton: {
                visible: !!capabilities.canAdmin,
                enabled: !!capabilities.canAdmin,
                label: 'Manage Access'
            },
            presenceIndicator: {
                visible: !!capabilities.canView,
                enabled: true
            }
        };
    },

    /**
     * Check whether a numeric or string level meets a minimum threshold.
     *
     * @method meetsLevel
     * @param  {string|number} userLevel     The user's level
     * @param  {string|number} requiredLevel The minimum level needed
     * @return {boolean}
     */
    meetsLevel: function meetsLevel(userLevel, requiredLevel) {
        var uNum = typeof userLevel === 'number' ? userLevel : (LEVELS[String(userLevel).toLowerCase()] || 0);
        var rNum = typeof requiredLevel === 'number' ? requiredLevel : (LEVELS[String(requiredLevel).toLowerCase()] || 0);
        return uNum >= rNum;
    }
};

module.exports = AccessGate;
