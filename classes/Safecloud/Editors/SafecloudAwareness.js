'use strict';
/**
 * SafecloudAwareness — encrypted cursor/presence sync for Editors.
 *
 * Wraps Yjs-style awareness state with Safecloud encryption so that
 * cursor positions, selection ranges, typing indicators, and user
 * presence travel over Streams ephemeral messages as ciphertext.
 *
 * Usage:
 *
 *   var awareness = SafecloudAwareness.create(sharedFolder, 'alice', 'Alice M.');
 *
 *   // Local edits — update state, then encrypt and send:
 *   awareness.setCursor(42, 0);
 *   awareness.setTyping(true);
 *   var payload = awareness.encryptState();
 *   socket.emit('Streams/ephemeral', { data: payload, clientID: myId });
 *
 *   // Incoming from another participant:
 *   socket.on('Streams/ephemeral', function (msg) {
 *       awareness.decryptState(msg.data, msg.clientID);
 *   });
 *
 *   // File browser presence indicator:
 *   var who = awareness.getPresenceSummary();
 *   // → [{ userId: 'bob', name: 'Bob', color: '#4ECDC4', typing: true }]
 *
 * Cursor colors are deterministic: the same userId always produces the
 * same color, computed from a hash of the userId string modulo the
 * palette length.
 *
 * @module Safecloud/Editors/SafecloudAwareness
 */

var crypto = require('crypto');

/**
 * 15-color palette for cursor decorations.
 * Chosen for legibility against both light and dark editor backgrounds.
 * @type {string[]}
 */
var CURSOR_COLORS = [
    '#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4', '#FFEAA7',
    '#DDA0DD', '#98D8C8', '#F7DC6F', '#BB8FCE', '#85C1E9',
    '#F8C471', '#82E0AA', '#F1948A', '#AED6F1', '#D7BDE2'
];

/**
 * Compute a deterministic palette index from a userId string.
 * Sums char codes modulo palette length.
 * @param  {string} uid
 * @return {number}
 */
function _colorIndex(uid) {
    var idx = 0;
    for (var i = 0; i < uid.length; i++) {
        idx = (idx + uid.charCodeAt(i)) % CURSOR_COLORS.length;
    }
    return idx;
}

var SafecloudAwareness = {

    /**
     * Exported palette so callers can render decorations in the same
     * colors without importing the array separately.
     * @property CURSOR_COLORS
     * @type {string[]}
     */
    CURSOR_COLORS: CURSOR_COLORS,

    /**
     * Create an encrypted awareness instance for one document session.
     *
     * @method create
     * @param  {Object} sharedFolder  SharedFolder instance (needs deriveKey,
     *                                encrypt, decrypt methods)
     * @param  {string} userId        Current user's ID
     * @param  {string} userName      Display name
     * @return {Object} awareness wrapper — see instance methods below
     */
    create: function create(sharedFolder, userId, userName) {
        if (!sharedFolder || typeof sharedFolder.deriveKey !== 'function') {
            throw new Error('SafecloudAwareness: sharedFolder must have deriveKey, encrypt, decrypt');
        }
        if (!userId) {
            throw new Error('SafecloudAwareness: userId is required');
        }

        // ── Derived key for awareness encryption ─────────────────────────
        // All participants derive the same key from the folderKey so they
        // can decrypt each other's awareness updates. The purpose string
        // "awareness" is fixed by convention.
        var awarenessKey = sharedFolder.deriveKey('awareness');
        var awarenessIv  = crypto.createHash('md5')
            .update('awareness-iv')
            .digest()
            .slice(0, 12);

        // ── Deterministic color ──────────────────────────────────────────
        var userColor = CURSOR_COLORS[_colorIndex(userId)];

        // ── State ────────────────────────────────────────────────────────
        var localState = {
            user: { id: userId, name: userName || userId, color: userColor },
            cursor: null,
            selection: null,
            typing: false,
            lastActive: Date.now()
        };

        var remoteStates = {};  // clientId → decrypted state object
        var listeners    = [];  // onChange callbacks

        function _notify(clientId, state) {
            for (var i = 0; i < listeners.length; i++) {
                try {
                    listeners[i](clientId, state, remoteStates);
                } catch (e) {
                    // Listener errors must not break the awareness loop
                }
            }
        }

        // ── Instance ─────────────────────────────────────────────────────
        return {

            // ── Read-only properties ─────────────────────────────────────

            /** The local user's assigned cursor color. */
            color: userColor,

            /** The userId this instance was created for. */
            userId: userId,

            // ── State getters ────────────────────────────────────────────

            /**
             * All currently known remote awareness states.
             * @return {Object} clientId → state
             */
            getStates: function getStates() {
                return remoteStates;
            },

            /**
             * The local awareness state object (mutable reference).
             * @return {Object}
             */
            getLocalState: function getLocalState() {
                return localState;
            },

            // ── Local state setters ──────────────────────────────────────

            /**
             * Update the local cursor position.
             * @param {number} index   Character offset
             * @param {number} [length]  Selection length from index (0 = caret)
             */
            setCursor: function setCursor(index, length) {
                localState.cursor = { index: index, length: length || 0 };
                localState.lastActive = Date.now();
            },

            /**
             * Update the local selection as an anchor/head pair.
             * @param {number} anchor  Start of selection
             * @param {number} head    End of selection (can be < anchor)
             */
            setSelection: function setSelection(anchor, head) {
                localState.selection = { anchor: anchor, head: head };
                localState.lastActive = Date.now();
            },

            /**
             * Set the typing indicator.
             * @param {boolean} isTyping
             */
            setTyping: function setTyping(isTyping) {
                localState.typing = !!isTyping;
                localState.lastActive = Date.now();
            },

            /**
             * Clear cursor, selection, and typing (e.g. on disconnect or blur).
             */
            clearLocal: function clearLocal() {
                localState.cursor    = null;
                localState.selection = null;
                localState.typing    = false;
            },

            // ── Encryption ───────────────────────────────────────────────

            /**
             * Encrypt the current local state for transport.
             * The caller sends the returned buffer via Streams/ephemeral.
             * @return {Buffer} ciphertext
             */
            encryptState: function encryptState() {
                var json = JSON.stringify(localState);
                var buf  = Buffer.from(json, 'utf8');
                return sharedFolder.encrypt(buf, awarenessKey, awarenessIv);
            },

            /**
             * Decrypt an incoming awareness update from another participant.
             * Stores the state in remoteStates and notifies listeners.
             *
             * @param  {Buffer|Uint8Array} encrypted  Ciphertext from Streams/ephemeral
             * @param  {string}            clientId   Sender's client identifier
             * @return {Object}            The decrypted awareness state
             */
            decryptState: function decryptState(encrypted, clientId) {
                var decrypted = sharedFolder.decrypt(
                    Buffer.from(encrypted),
                    awarenessKey,
                    awarenessIv
                );
                var state = JSON.parse(decrypted.toString('utf8'));
                remoteStates[clientId] = state;
                _notify(clientId, state);
                return state;
            },

            // ── Participant management ───────────────────────────────────

            /**
             * Remove a participant (e.g. when they disconnect).
             * Notifies listeners with a null state.
             * @param {string} clientId
             */
            removeClient: function removeClient(clientId) {
                delete remoteStates[clientId];
                _notify(clientId, null);
            },

            /**
             * Remove participants whose lastActive is older than maxAge ms.
             * @param  {number} maxAgeMs  Default 120000 (2 minutes)
             * @return {string[]}         Client IDs that were removed
             */
            pruneStale: function pruneStale(maxAgeMs) {
                maxAgeMs = maxAgeMs || 120000;
                var now     = Date.now();
                var removed = [];
                var keys    = Object.keys(remoteStates);
                for (var i = 0; i < keys.length; i++) {
                    var s = remoteStates[keys[i]];
                    if (s && s.lastActive && (now - s.lastActive) > maxAgeMs) {
                        delete remoteStates[keys[i]];
                        removed.push(keys[i]);
                        _notify(keys[i], null);
                    }
                }
                return removed;
            },

            // ── Listeners ────────────────────────────────────────────────

            /**
             * Register a callback fired when any remote state changes.
             * @param {Function} fn  (clientId, state, allStates) => void
             */
            onChange: function onChange(fn) {
                if (typeof fn === 'function') listeners.push(fn);
            },

            /**
             * Unregister a previously registered callback.
             * @param {Function} fn
             */
            offChange: function offChange(fn) {
                listeners = listeners.filter(function (f) { return f !== fn; });
            },

            // ── Summaries ────────────────────────────────────────────────

            /**
             * Summarise current presence for the file browser UI.
             * @return {Array} [{ userId, name, color, typing, lastActive }]
             */
            getPresenceSummary: function getPresenceSummary() {
                var result = [];
                var keys   = Object.keys(remoteStates);
                for (var i = 0; i < keys.length; i++) {
                    var s = remoteStates[keys[i]];
                    if (s && s.user) {
                        result.push({
                            userId:     s.user.id,
                            name:       s.user.name,
                            color:      s.user.color,
                            typing:     s.typing,
                            lastActive: s.lastActive
                        });
                    }
                }
                return result;
            },

            /**
             * Get a count of active participants (for badges / indicators).
             * @return {number}
             */
            getActiveCount: function getActiveCount() {
                return Object.keys(remoteStates).length;
            },

            // ── Color utilities ──────────────────────────────────────────

            /**
             * Assign a deterministic color to any userId.
             * Useful for the file browser when the awareness instance
             * is not yet created but participant colors are needed.
             * @param  {string} uid
             * @return {string} hex color
             */
            colorForUser: function colorForUser(uid) {
                return CURSOR_COLORS[_colorIndex(uid || '')];
            }
        };
    },

    /**
     * Static version of colorForUser — no instance needed.
     * @method colorForUser
     * @static
     * @param  {string} uid
     * @return {string} hex color
     */
    colorForUser: function colorForUser(uid) {
        return CURSOR_COLORS[_colorIndex(uid || '')];
    }
};

module.exports = SafecloudAwareness;
