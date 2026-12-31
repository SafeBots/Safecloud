'use strict';
/**
 * Safecloud.ChatIndex — Encrypted local search index for chat messages.
 *
 * Maintains an inverted word index across all group chats, stored as an
 * encrypted file in the user's Safecloud data. The index is only usable
 * when the client is unlocked (encryption keys in memory).
 *
 * The index file is AES-256-GCM encrypted with the user's master key.
 * On unlock: decrypt and load into memory.
 * On lock: flush to disk and wipe from memory.
 * On new message: update in-memory index, periodic flush.
 *
 * @module Safecloud/ChatIndex
 */

var crypto = require('crypto');

// ─── Helpers ────────────────────────────────────────────────────────────────

function _tokenize(text) {
    if (!text) return [];
    return text
        .toLowerCase()
        .replace(/[^\w\s]/g, ' ')
        .split(/\s+/)
        .filter(function (w) { return w.length >= 2 && w.length <= 40; });
}

/**
 * Build a text preview with matched terms highlighted.
 * Shows up to 120 chars of context around the first match.
 */
function _buildPreview(text, tokens) {
    if (!text) return '';
    var lower = text.toLowerCase();
    // Find earliest match position
    var firstPos = text.length;
    for (var i = 0; i < tokens.length; i++) {
        var idx = lower.indexOf(tokens[i]);
        if (idx >= 0 && idx < firstPos) firstPos = idx;
    }
    // Extract window around first match
    var start = Math.max(0, firstPos - 30);
    var end = Math.min(text.length, firstPos + 90);
    var snippet = (start > 0 ? '...' : '') + text.substring(start, end) + (end < text.length ? '...' : '');
    // Highlight all matched tokens
    for (var j = 0; j < tokens.length; j++) {
        var re = new RegExp('(' + tokens[j].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi');
        snippet = snippet.replace(re, '<mark>$1</mark>');
    }
    return snippet;
}

function _encrypt(data, key) {
    var iv = crypto.randomBytes(12);
    var cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    var plaintext = Buffer.from(JSON.stringify(data), 'utf8');
    var enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    var tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, enc]);
}

function _decrypt(buf, key) {
    var iv = buf.subarray(0, 12);
    var tag = buf.subarray(12, 28);
    var enc = buf.subarray(28);
    var decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    var dec = Buffer.concat([decipher.update(enc), decipher.final()]);
    return JSON.parse(dec.toString('utf8'));
}

// ─── ChatIndex class ────────────────────────────────────────────────────────

/**
 * @class ChatIndex
 * @constructor
 * @param {Object} options
 * @param {String}  options.path       Path to the encrypted index file
 * @param {Buffer}  options.masterKey  256-bit master encryption key
 * @param {Object}  [options.fs]       Filesystem module (default: require('fs'))
 */
function ChatIndex(options) {
    var o = options || {};
    this._path = o.path;
    this._key = o.masterKey;
    this._fs = o.fs || require('fs');
    this._dirty = false;
    this._flushTimer = null;

    // Cloud storage adapter (optional) — { get(key), put(key, buf) }
    this._cloud = o.cloud || null;

    // In-memory index: { word: [{ groupId, cid, timestamp }] }
    this._words = {};
    // Message store: { cid: { groupId, nickname, text, timestamp } }
    this._messages = {};
}

/**
 * Load the index from disk (decrypt).
 * Call after unlocking the client.
 * @return {Boolean} true if loaded, false if no index file exists
 */
ChatIndex.prototype.load = function () {
    if (!this._path || !this._key) return false;
    try {
        var buf = this._fs.readFileSync(this._path);
        var data = _decrypt(buf, this._key);
        this._words = data.words || {};
        this._messages = data.messages || {};
        return true;
    } catch (e) {
        // No file or corrupt — start fresh
        this._words = {};
        this._messages = {};
        return false;
    }
};

/**
 * Flush the index to disk (encrypt).
 * Call periodically and before locking the client.
 */
ChatIndex.prototype.flush = function () {
    if (!this._path || !this._key || !this._dirty) return;
    var data = { words: this._words, messages: this._messages };
    var enc = _encrypt(data, this._key);
    this._fs.writeFileSync(this._path, enc);
    this._dirty = false;
};

/**
 * Index a chat message.
 * @param {String} groupId
 * @param {Object} msg  { cid, nickname, text, timestamp }
 */
ChatIndex.prototype.add = function (groupId, msg) {
    if (!msg || !msg.cid || !msg.text) return;

    // Store the message
    this._messages[msg.cid] = {
        groupId: groupId,
        nickname: msg.nickname || '',
        text: msg.text,
        timestamp: msg.timestamp || Date.now()
    };

    // Tokenize and index
    var tokens = _tokenize(msg.text);
    // Also index the nickname
    if (msg.nickname) {
        tokens = tokens.concat(_tokenize(msg.nickname));
    }

    var seen = {};
    for (var i = 0; i < tokens.length; i++) {
        var word = tokens[i];
        if (seen[word]) continue;
        seen[word] = true;

        if (!this._words[word]) this._words[word] = [];
        this._words[word].push({
            groupId: groupId,
            cid: msg.cid,
            timestamp: msg.timestamp || Date.now()
        });
    }

    this._dirty = true;
    this._scheduleFlush();
};

/**
 * Remove messages older than a cutoff (for retention policy).
 * @param {String} groupId
 * @param {Number} cutoffMs  Unix ms — remove messages older than this
 * @return {Number} count removed
 */
ChatIndex.prototype.prune = function (groupId, cutoffMs) {
    var removed = 0;
    var self = this;

    // Remove from message store
    Object.keys(this._messages).forEach(function (cid) {
        var m = self._messages[cid];
        if (m.groupId === groupId && m.timestamp < cutoffMs) {
            delete self._messages[cid];
            removed++;
        }
    });

    // Remove from word index
    Object.keys(this._words).forEach(function (word) {
        self._words[word] = self._words[word].filter(function (entry) {
            return !(entry.groupId === groupId && entry.timestamp < cutoffMs);
        });
        if (!self._words[word].length) delete self._words[word];
    });

    if (removed) this._dirty = true;
    return removed;
};

/**
 * Search for messages matching a query.
 * Returns results with inline text previews — a few lines of context around
 * the matched terms, highlighted with <mark>. The caller shows these previews
 * in the UI; clicking one navigates to the message without loading full CIDs.
 *
 * @param {String} query       Search text
 * @param {String} [groupId]   Limit to a specific group (optional)
 * @param {Number} [limit]     Max results (default 50)
 * @return {Array} [{ cid, groupId, nickname, text, preview, timestamp, score }]
 */
ChatIndex.prototype.search = function (query, groupId, limit) {
    limit = limit || 50;
    var tokens = _tokenize(query);
    if (!tokens.length) return [];

    // Score each matching CID
    var scores = {};
    var self = this;

    tokens.forEach(function (word) {
        var entries = self._words[word] || [];
        entries.forEach(function (entry) {
            if (groupId && entry.groupId !== groupId) return;
            if (!scores[entry.cid]) scores[entry.cid] = 0;
            scores[entry.cid]++;
        });
    });

    // Build results sorted by score (desc), then recency (desc)
    var results = Object.keys(scores).map(function (cid) {
        var msg = self._messages[cid];
        return {
            cid: cid,
            groupId: msg ? msg.groupId : '',
            nickname: msg ? msg.nickname : '',
            text: msg ? msg.text : '',
            preview: msg ? _buildPreview(msg.text, tokens) : '',
            timestamp: msg ? msg.timestamp : 0,
            score: scores[cid]
        };
    });

    results.sort(function (a, b) {
        if (b.score !== a.score) return b.score - a.score;
        return b.timestamp - a.timestamp;
    });

    return results.slice(0, limit);
};

/**
 * Get stats about the index.
 * @return {Object} { wordCount, messageCount, sizeEstimate }
 */
ChatIndex.prototype.stats = function () {
    var wordCount = Object.keys(this._words).length;
    var messageCount = Object.keys(this._messages).length;
    return {
        wordCount: wordCount,
        messageCount: messageCount,
        sizeEstimate: JSON.stringify(this._words).length + JSON.stringify(this._messages).length
    };
};

/**
 * Wipe the in-memory index (call on lock).
 */
ChatIndex.prototype.destroy = function () {
    if (this._flushTimer) clearTimeout(this._flushTimer);
    this.flush();
    this._words = {};
    this._messages = {};
};

// ─── Cloud storage ─────────────────────────────────────────────────────────

/**
 * Store the encrypted index in Safecloud drops.
 * The index CID is stored in the group's control data so any participant
 * on any device can load it on unlock.
 *
 * Requires funds in the account to pay for drop storage.
 *
 * @return {Promise<String>} CID of the stored encrypted index
 */
ChatIndex.prototype.flushToCloud = function () {
    if (!this._cloud) return Promise.reject(new Error('No cloud adapter configured'));
    if (!this._key) return Promise.reject(new Error('No master key'));

    var data = { words: this._words, messages: this._messages };
    var enc = _encrypt(data, this._key);
    return this._cloud.put('chat-index', enc);
};

/**
 * Load the index from Safecloud drops (e.g. from a mobile device).
 * Decrypts with the master key — only usable when unlocked.
 *
 * @return {Promise<Boolean>} true if loaded, false if not found or corrupt
 */
ChatIndex.prototype.loadFromCloud = function () {
    if (!this._cloud) return Promise.reject(new Error('No cloud adapter configured'));
    if (!this._key) return Promise.reject(new Error('No master key'));

    var self = this;
    return this._cloud.get('chat-index').then(function (buf) {
        if (!buf) return false;
        try {
            var data = _decrypt(buf, self._key);
            self._words = data.words || {};
            self._messages = data.messages || {};
            return true;
        } catch (e) {
            self._words = {};
            self._messages = {};
            return false;
        }
    });
};

/** @private */
ChatIndex.prototype._scheduleFlush = function () {
    if (this._flushTimer) return;
    var self = this;
    this._flushTimer = setTimeout(function () {
        self._flushTimer = null;
        self.flush();
    }, 5000); // Flush every 5 seconds if dirty
};

module.exports = ChatIndex;
