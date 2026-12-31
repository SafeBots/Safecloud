'use strict';
/**
 * Safecloud.GroupChat — Pluggable protocol class for encrypted group chat + folder collaboration.
 *
 * Any client (console UI, CLI, IRC bridge, bot) calls these methods.
 * The protocol handles: HashChain key derivation, ephemeral session signing,
 * epoch rotation, DAG-threaded messages, Owner/Admin/Member roles (Telegram model),
 * nickname management, and folder sync.
 *
 * Message format is defined in ChatPrimitives.js. Encryption uses HashChain.js.
 * Transport is socket.io streams (Safecloud/docs/yjs or Safecloud/chat).
 *
 * @module Safecloud/GroupChat
 */

var crypto = require('crypto');
var HashChain = require('./HashChain');
var ChatPrimitives = require('./ChatPrimitives');

// ─── Roles ──────────────────────────────────────────────────────────────────

var ROLE = { OWNER: 'owner', ADMIN: 'admin', MEMBER: 'member' };

// Curated emoji set — visually distinct at small sizes, no faces/people
var AVATAR_EMOJIS = [
    '🦊','🐙','🦉','🐋','🦋','🐢','🦎','🐬','🦩','🐝',
    '🌵','🌻','🍄','🌴','🎋','🌸','🍀','🌺','🎄','🌿',
    '🔮','💎','🪐','⚡','🌊','❄️','🔥','🌙','☄️','🫧',
    '🎸','🎯','🎲','🧩','🪁','🎪','🎭','🏺','🧿','🪬',
    '🗿','⛵','🚀','🏔️','🌋','🗻','🏝️','🎠','⛩️','🕹️'
];

/**
 * Pick an emoji that hasn't been used yet in this group.
 * Falls back to hash-based selection if all 50 are taken.
 * @param {String}   nickname
 * @param {Object}   usedEmojis  Set of emojis already assigned in this group
 * @param {String}   [suggestion]  Most recent emoji for this contact in other groups (auto-suggested)
 * @return {String}  emoji
 */
function _pickUniqueEmoji(nickname, usedEmojis, suggestion) {
    // If a suggestion from another group is available and not taken here, use it
    if (suggestion && !usedEmojis[suggestion]) return suggestion;

    // Hash-based starting point, then walk forward until we find one not used
    var hash = 0;
    var s = (nickname || 'anon').toLowerCase();
    for (var i = 0; i < s.length; i++) {
        hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
    }
    var start = Math.abs(hash) % AVATAR_EMOJIS.length;
    for (var j = 0; j < AVATAR_EMOJIS.length; j++) {
        var candidate = AVATAR_EMOJIS[(start + j) % AVATAR_EMOJIS.length];
        if (!usedEmojis[candidate]) return candidate;
    }
    // All taken (50+ participants) — fall back to hash
    return AVATAR_EMOJIS[start];
}

// Legacy compat
function _autoEmoji(nickname) {
    return _pickUniqueEmoji(nickname, {}, null);
}

function _canInvite(role) { return role === ROLE.OWNER || role === ROLE.ADMIN; }
function _canRemove(role, targetRole) {
    if (role === ROLE.OWNER) return true;
    if (role === ROLE.ADMIN && targetRole === ROLE.MEMBER) return true;
    return false;
}
function _canPromote(role) { return role === ROLE.OWNER; }
function _canRename(role) { return role === ROLE.OWNER || role === ROLE.ADMIN; }

// ─── Ephemeral session key pair ─────────────────────────────────────────────

function _generateSessionKey() {
    var keypair = crypto.generateKeyPairSync('ed25519');
    return {
        publicKey: keypair.publicKey.export({ type: 'spki', format: 'der' }),
        privateKey: keypair.privateKey,
        publicKeyHex: keypair.publicKey.export({ type: 'spki', format: 'der' }).toString('hex')
    };
}

function _signMessage(privateKey, data) {
    return crypto.sign(null, Buffer.from(JSON.stringify(data)), privateKey);
}

function _verifySignature(publicKeyDer, data, signature) {
    var pubKey = crypto.createPublicKey({ key: publicKeyDer, format: 'der', type: 'spki' });
    return crypto.verify(null, Buffer.from(JSON.stringify(data)), pubKey, signature);
}

// ─── GroupChat class ────────────────────────────────────────────────────────

/**
 * @class GroupChat
 * @constructor
 * @param {Object} options
 * @param {String}  options.groupId        Unique group identifier (UUID)
 * @param {String}  options.title          Human-readable group name
 * @param {String}  options.folderPath     Local folder path for this group
 * @param {Object}  options.transport      Transport adapter { send(msg), onMessage(cb), close() }
 * @param {String}  [options.role='member'] This participant's role
 */
function GroupChat(options) {
    var o = options || {};
    this.groupId    = o.groupId || crypto.randomUUID();
    this.title      = o.title || 'Untitled';
    this.folderPath = o.folderPath || null;
    this.role       = o.role || ROLE.MEMBER;
    this.transport  = o.transport || null;
    this.createdAt  = o.createdAt || Date.now();

    // Epoch / key state
    this._epochIndex = o.epochIndex || 0;
    this._chain      = o.chain || null;

    // Session identity (ephemeral)
    this._sessionKey = _generateSessionKey();

    // Participant registry: { publicKeyHex: { nickname, role, online, sessionKey, emoji } }
    this._participants = {};

    // Message DAG
    this._messages = [];
    this._dagTips  = [];

    // Attachment / retention settings
    this._retentionDays  = o.retentionDays || 0;   // 0 = keep forever; owner sets this
    this._attachSizeLimit = o.attachSizeLimit || 0; // 0 = no limit (bytes); per-participant global setting

    // ── Control data (static track, doesn't scroll with chat) ──
    // Mentions: { cid: [{ nickname, publicKeyHex, timestamp }] }
    this._mentions = {};
    // My unread mention CIDs (ordered, for "@" badge + navigation)
    this._myMentionCids = [];
    // Pinned messages: [{ cid, pinnedBy, timestamp }]  (ordered, most recent first)
    this._pinnedMessages = [];

    // ── Pagination state ──
    this._pageSize = o.pageSize || 50;
    this._oldestLoaded = null;  // timestamp of oldest loaded message
    this._newestLoaded = null;  // timestamp of newest loaded message
    this._hasOlder = true;       // whether there are older messages to load
    this._hasNewer = false;      // whether there are newer messages to load

    // Event listeners
    this._listeners = { message: [], participant: [], rename: [], role: [], error: [], system: [], mention: [], pin: [] };

    // Message handler
    this._boundReceive = this._onTransportMessage.bind(this);
}

// ─── Public API ─────────────────────────────────────────────────────────────

/**
 * Join the group: announce session key, request participant list.
 * @param {Object} [bootstrapPackage]  HashChain bootstrap from invite (for new members)
 * @return {GroupChat} this
 */
GroupChat.prototype.join = function (bootstrapPackage) {
    // Reconstruct chain from bootstrap if provided
    if (bootstrapPackage && bootstrapPackage.encryptedKey) {
        this._chain = HashChain.unbundle(bootstrapPackage.privateKey, bootstrapPackage);
    } else if (!this._chain) {
        this._chain = new HashChain({ length: 10000 });
    }

    // Listen for messages
    if (this.transport) {
        this.transport.onMessage(this._boundReceive);
    }

    // Auto-assign an emoji for ourselves
    var myEmoji = _pickUniqueEmoji(null, this._getUsedEmojis(), null);

    // Announce our session key + nickname + emoji
    this._sendControl('session-announce', {
        publicKey: this._sessionKey.publicKeyHex,
        nickname:  null, // Set later via setNickname
        role:      this.role,
        emoji:     myEmoji
    });

    return this;
};

/**
 * Send a text message to the group.
 * @param {String} text        Message text (markdown supported)
 * @param {Array}  [parentIds] CIDs of parent messages (for threading). Defaults to DAG tips.
 * @return {String} messageId (CID)
 */
GroupChat.prototype.send = function (text, parentIds) {
    var parents = parentIds || this._dagTips.slice();
    var envelope = ChatPrimitives.messageEnvelope(
        text, this.groupId, this._epochIndex, parents, null
    );

    // Sign with ephemeral session key
    var signature = _signMessage(this._sessionKey.privateKey, envelope);

    var msg = {
        type: 'chat-message',
        envelope: envelope,
        signature: signature.toString('base64'),
        sessionPublicKey: this._sessionKey.publicKeyHex
    };

    // Encrypt and send
    var msgKey = this._chain.messageKey(
        this._messages.length,
        this.groupId,
        this._sessionKey.publicKeyHex
    );

    if (this.transport) {
        this.transport.send(this._encrypt(msg, msgKey));
    }

    // Local state
    var cid = this._cidOf(envelope);
    envelope.cid = cid;
    this._messages.push(envelope);
    this._dagTips = ChatPrimitives.dagTips(this._messages);

    return cid;
};

/**
 * Register a listener for incoming messages.
 * @param {Function} callback  fn({ nickname, text, cid, parentIds, timestamp, role })
 * @return {Function} unsubscribe
 */
GroupChat.prototype.onMessage = function (callback) {
    this._listeners.message.push(callback);
    var self = this;
    return function () {
        self._listeners.message = self._listeners.message.filter(function (fn) { return fn !== callback; });
    };
};

/**
 * Register a listener for participant changes.
 * @param {Function} callback  fn({ type, nickname, role, publicKeyHex })
 * @return {Function} unsubscribe
 */
GroupChat.prototype.onParticipant = function (callback) {
    this._listeners.participant.push(callback);
    var self = this;
    return function () {
        self._listeners.participant = self._listeners.participant.filter(function (fn) { return fn !== callback; });
    };
};

/**
 * Invite a contact to the group.
 * @param {Object} contact   { address, nickname, publicKey }
 * @param {String} [role]    'member' (default) or 'admin'
 * @return {Object} { link, bootstrapPackage }
 */
GroupChat.prototype.invite = function (contact, role) {
    if (!_canInvite(this.role)) {
        throw new Error('GroupChat: insufficient permissions to invite');
    }
    role = role || ROLE.MEMBER;
    if (role === ROLE.OWNER) {
        throw new Error('GroupChat: cannot invite as owner');
    }

    // Auto-assign a unique emoji for this group
    var usedEmojis = this._getUsedEmojis();
    var suggestion = contact.lastEmoji || null; // Most recent emoji for this contact in other groups
    var emoji = _pickUniqueEmoji(contact.nickname, usedEmojis, suggestion);

    // Create bootstrap package for the new participant
    var bootstrap = null;
    if (contact.publicKey && this._chain) {
        bootstrap = HashChain.bootstrap(contact.publicKey, this._chain, this._messages.length);
    }

    // Announce the invite to the group
    this._sendControl('invite', {
        nickname: contact.nickname,
        role: role,
        address: contact.address,
        emoji: emoji
    });

    // Generate invite link
    var token = crypto.randomBytes(16).toString('hex');
    var link = 'https://safecloud.network/join/' + this.groupId + '/' + token;

    return { link: link, bootstrapPackage: bootstrap, token: token };
};

/**
 * Remove a participant from the group.
 * @param {String} publicKeyHex  Session public key of participant to remove
 */
GroupChat.prototype.remove = function (publicKeyHex) {
    var target = this._participants[publicKeyHex];
    if (!target) {
        throw new Error('GroupChat: participant not found');
    }
    if (!_canRemove(this.role, target.role)) {
        throw new Error('GroupChat: insufficient permissions to remove');
    }

    this._sendControl('remove', { publicKey: publicKeyHex });
    delete this._participants[publicKeyHex];
    this._emit('participant', { type: 'removed', publicKeyHex: publicKeyHex, nickname: target.nickname });

    // Rotate epoch — removed participant should not see future messages
    this.rotateEpoch();
};

/**
 * Set or change your own nickname in this group.
 * @param {String} nickname
 */
GroupChat.prototype.setNickname = function (nickname) {
    this._sendControl('nickname', {
        publicKey: this._sessionKey.publicKeyHex,
        nickname: nickname
    });
};

/**
 * Set or change your emoji avatar for this group.
 * If not set, one is auto-assigned from a hash of your nickname.
 * @param {String} emoji  Single emoji character
 */
GroupChat.prototype.setEmoji = function (emoji) {
    this._sendControl('emoji', {
        publicKey: this._sessionKey.publicKeyHex,
        emoji: emoji
    });
};

/**
 * Get a participant's emoji (chosen or auto-assigned).
 * @param {String} publicKeyHex
 * @return {String} emoji
 */
GroupChat.prototype.getEmoji = function (publicKeyHex) {
    var p = this._participants[publicKeyHex];
    if (p && p.emoji) return p.emoji;
    return _autoEmoji(p ? p.nickname : publicKeyHex);
};

/**
 * Rename the group (owner/admin only). Renames the local folder too.
 * @param {String} newTitle
 */
GroupChat.prototype.rename = function (newTitle) {
    if (!_canRename(this.role)) {
        throw new Error('GroupChat: insufficient permissions to rename');
    }
    var oldTitle = this.title;
    this.title = newTitle;
    this._sendControl('rename', { title: newTitle });
    this._emit('rename', { oldTitle: oldTitle, newTitle: newTitle });
};

/**
 * Promote a member to admin (owner only).
 * @param {String} publicKeyHex
 */
GroupChat.prototype.promote = function (publicKeyHex) {
    if (!_canPromote(this.role)) {
        throw new Error('GroupChat: only owner can promote');
    }
    var target = this._participants[publicKeyHex];
    if (!target) throw new Error('GroupChat: participant not found');

    target.role = ROLE.ADMIN;
    this._sendControl('role-change', { publicKey: publicKeyHex, role: ROLE.ADMIN });
    this._emit('role', { publicKeyHex: publicKeyHex, nickname: target.nickname, role: ROLE.ADMIN });
};

/**
 * Demote an admin to member (owner only).
 * @param {String} publicKeyHex
 */
GroupChat.prototype.demote = function (publicKeyHex) {
    if (!_canPromote(this.role)) {
        throw new Error('GroupChat: only owner can demote');
    }
    var target = this._participants[publicKeyHex];
    if (!target) throw new Error('GroupChat: participant not found');

    target.role = ROLE.MEMBER;
    this._sendControl('role-change', { publicKey: publicKeyHex, role: ROLE.MEMBER });
    this._emit('role', { publicKeyHex: publicKeyHex, nickname: target.nickname, role: ROLE.MEMBER });
};

/**
 * Rotate the epoch key. Used after removing a participant.
 * Publishes the old epoch key for deniability (OTR-style key reveal).
 * @return {Number} newEpochIndex
 */
GroupChat.prototype.rotateEpoch = function () {
    var oldChain = this._chain;
    var oldEpochIndex = this._epochIndex;

    // Reveal the old epoch's forward seed for deniability
    var revealedKey = oldChain.getForwardSeed().toString('hex');

    // Create new chain
    this._epochIndex++;
    this._chain = new HashChain({ length: 10000 });

    // Forward-chain message (tells participants where new epoch key is)
    var fcMsg = ChatPrimitives.forwardChainMessage(
        oldEpochIndex,
        null, // CID of new key — filled by transport layer
        this.groupId
    );

    this._sendControl('epoch-rotate', {
        newEpochIndex: this._epochIndex,
        revealedOldKey: revealedKey,
        forwardChain: fcMsg
    });

    // Destroy old chain
    oldChain.destroy();

    return this._epochIndex;
};

/**
 * Get the group's shared folder tree.
 * @param {String} [path]  Sub-path within the group folder. Default: root.
 * @return {Promise<Array>}  Array of { name, type, size, modified }
 */
GroupChat.prototype.getTree = function (path) {
    var base = this.folderPath || '';
    var full = path ? base + '/' + path : base;
    // Delegate to transport or local filesystem
    if (this.transport && this.transport.getTree) {
        return this.transport.getTree(full);
    }
    return Promise.resolve([]);
};

/**
 * Upload a file to the group's shared folder.
 * @param {String} path     Relative path within the group folder
 * @param {Buffer} data     File contents
 * @return {Promise<String>} CID of the stored file
 */
GroupChat.prototype.putFile = function (path, data) {
    if (this.transport && this.transport.putFile) {
        return this.transport.putFile(this.folderPath + '/' + path, data);
    }
    return Promise.resolve(null);
};

// ─── Attachments ────────────────────────────────────────────────────────────

/**
 * File type classification for rendering hints.
 * @param {String} filename
 * @return {String} 'image' | 'audio' | 'video' | 'document' | 'archive' | 'code' | 'other'
 */
GroupChat.fileType = function (filename) {
    var ext = (filename || '').split('.').pop().toLowerCase();
    if (/^(jpg|jpeg|png|gif|webp|svg|bmp|ico|tiff|avif|heic)$/.test(ext)) return 'image';
    if (/^(mp3|wav|ogg|flac|aac|m4a|opus|wma)$/.test(ext)) return 'audio';
    if (/^(mp4|webm|mkv|avi|mov|wmv|m4v|3gp)$/.test(ext)) return 'video';
    if (/^(pdf|doc|docx|xls|xlsx|ppt|pptx|odt|ods|odp|txt|rtf|csv)$/.test(ext)) return 'document';
    if (/^(zip|tar|gz|bz2|7z|rar|xz)$/.test(ext)) return 'archive';
    if (/^(js|ts|py|rb|go|rs|c|cpp|h|java|php|sh|css|html|json|xml|yaml|yml|md|sql)$/.test(ext)) return 'code';
    return 'other';
};

/**
 * Send a message with file attachments. Files are stored in the group's
 * files/attachments/ folder. Each attachment entry has:
 *   { name, size, cid, type }
 *
 * If a recipient's attachSizeLimit is exceeded, their client shows a placeholder
 * and offers to pull the file on demand.
 *
 * @param {String} text          Message text (can be empty for file-only messages)
 * @param {Array}  attachments   [{ name, size, data }] — data is Buffer
 * @param {Array}  [parentIds]
 * @return {Promise<String>} messageId (CID)
 */
GroupChat.prototype.sendWithAttachments = function (text, attachments, parentIds) {
    var self = this;
    var stored = [];
    var chain = Promise.resolve();

    (attachments || []).forEach(function (att) {
        chain = chain.then(function () {
            var path = 'files/attachments/' + Date.now() + '-' + att.name;
            return self.putFile(path, att.data).then(function (cid) {
                stored.push({
                    name: att.name,
                    size: att.size || (att.data ? att.data.length : 0),
                    cid: cid,
                    path: path,
                    type: GroupChat.fileType(att.name)
                });
            });
        });
    });

    return chain.then(function () {
        var parents = parentIds || self._dagTips.slice();
        var envelope = ChatPrimitives.messageEnvelope(
            text || '', self.groupId, self._epochIndex, parents, null
        );
        envelope.attachments = stored;

        var signature = _signMessage(self._sessionKey.privateKey, envelope);
        var msg = {
            type: 'chat-message',
            envelope: envelope,
            signature: signature.toString('base64'),
            sessionPublicKey: self._sessionKey.publicKeyHex
        };

        var msgKey = self._chain.messageKey(
            self._messages.length, self.groupId, self._sessionKey.publicKeyHex
        );
        if (self.transport) {
            self.transport.send(self._encrypt(msg, msgKey));
        }

        var cid = self._cidOf(envelope);
        envelope.cid = cid;
        self._messages.push(envelope);
        self._dagTips = ChatPrimitives.dagTips(self._messages);
        return cid;
    });
};

/**
 * Check if an attachment exceeds this participant's size limit.
 * @param {Number} sizeBytes
 * @return {Boolean} true if the attachment should show a placeholder
 */
GroupChat.prototype.exceedsLimit = function (sizeBytes) {
    return this._attachSizeLimit > 0 && sizeBytes > this._attachSizeLimit;
};

/**
 * Pull an attachment that was deferred because it exceeded the size limit.
 * Fetches from the nearest neighbor that has it.
 * @param {String} cid       CID of the attachment
 * @param {String} path      Path in the group folder
 * @return {Promise<Buffer>}
 */
GroupChat.prototype.pullDeferred = function (cid, path) {
    if (this.transport && this.transport.fetchCid) {
        return this.transport.fetchCid(cid);
    }
    if (this.transport && this.transport.getFile) {
        return this.transport.getFile(this.folderPath + '/' + path);
    }
    return Promise.reject(new Error('No transport method to pull deferred attachment'));
};

// ─── Retention policy ───────────────────────────────────────────────────────

var MIN_RETENTION_HOURS = 24;

/**
 * Set the retention policy (owner/admin only).
 * Messages and attachments older than N days are deleted.
 * 0 = keep forever. Minimum is 24 hours (1 day).
 *
 * Sends a system notification to all participants.
 *
 * @param {Number} days  Retention period in days. 0 to disable.
 */
GroupChat.prototype.setRetention = function (days) {
    if (!_canRename(this.role)) {
        throw new Error('GroupChat: insufficient permissions to set retention');
    }
    if (days > 0 && days < (MIN_RETENTION_HOURS / 24)) {
        throw new Error('GroupChat: minimum retention is ' + MIN_RETENTION_HOURS + ' hours');
    }
    this._retentionDays = days;

    this._sendSystem('retention-changed', {
        retentionDays: days,
        message: days > 0
            ? 'Messages and attachments will be deleted after ' + days + ' day' + (days === 1 ? '' : 's')
            : 'Message retention set to forever'
    });
};

/**
 * Run retention cleanup. Called periodically by the client.
 * Deletes messages and attachments older than the retention period.
 * @return {Number} count of messages removed
 */
GroupChat.prototype.applyRetention = function () {
    if (!this._retentionDays || this._retentionDays <= 0) return 0;

    var cutoff = Date.now() - (this._retentionDays * 86400000);
    var before = this._messages.length;

    // Remove expired messages
    this._messages = this._messages.filter(function (m) {
        return m.timestamp >= cutoff;
    });

    // Clean up expired attachments from the folder
    var self = this;
    if (this.transport && this.transport.deleteOlderThan) {
        this.transport.deleteOlderThan(
            this.folderPath + '/files/attachments',
            cutoff
        );
    }

    this._dagTips = ChatPrimitives.dagTips(this._messages);
    return before - this._messages.length;
};

// ─── System messages ────────────────────────────────────────────────────────

/**
 * Send a system notification to all participants.
 * System messages are JSON control messages that clients render as banners/toasts.
 *
 * Types: retention-changed, settings-changed, participant-joined, participant-left,
 *        epoch-rotated, group-renamed, custom
 *
 * @param {String} type     System message type
 * @param {Object} payload  { message, ...extra fields }
 */
GroupChat.prototype._sendSystem = function (type, payload) {
    var msg = {
        type: 'system',
        systemType: type,
        payload: payload,
        timestamp: Date.now()
    };
    var signature = _signMessage(this._sessionKey.privateKey, msg);
    msg.signature = signature.toString('base64');
    msg.sessionPublicKey = this._sessionKey.publicKeyHex;

    if (this.transport) {
        var key = this._chain
            ? this._chain.messageKey(this._messages.length, this.groupId, 'system')
            : null;
        this.transport.send(key ? this._encrypt(msg, key) : msg);
    }

    // Also store locally as a message for rendering
    this._messages.push({
        cid: this._cidOf(msg),
        type: 'system',
        systemType: type,
        text: payload.message || type,
        timestamp: msg.timestamp,
        parentIds: []
    });

    this._emit('system', { type: type, payload: payload });
};

/**
 * Register a listener for system notifications.
 * Clients use this to show banners, toasts, or push notifications.
 * @param {Function} callback  fn({ type, payload })
 * @return {Function} unsubscribe
 */
GroupChat.prototype.onSystem = function (callback) {
    this._listeners.system.push(callback);
    var self = this;
    return function () {
        self._listeners.system = self._listeners.system.filter(function (fn) { return fn !== callback; });
    };
};

/**
 * Leave the group.
 */
GroupChat.prototype.leave = function () {
    this._sendControl('leave', { publicKey: this._sessionKey.publicKeyHex });
    if (this.transport) {
        this.transport.onMessage(null);
        this.transport.close();
    }
    if (this._chain) this._chain.destroy();
};

/**
 * Get the participant list.
 * @return {Array} [{ publicKeyHex, nickname, role, online }]
 */
GroupChat.prototype.getParticipants = function () {
    var self = this;
    return Object.keys(this._participants).map(function (k) {
        var p = self._participants[k];
        return {
            publicKeyHex: k,
            nickname: p.nickname,
            role: p.role,
            online: !!p.online,
            emoji: p.emoji || _autoEmoji(p.nickname),
            isYou: k === self._sessionKey.publicKeyHex
        };
    });
};

/**
 * Get message history (topologically sorted).
 * @return {Array} sorted messages
 */
GroupChat.prototype.getMessages = function () {
    return ChatPrimitives.dagTopoSort(this._messages);
};

// ─── Mentions ──────────────────────────────────────────────────────────────

/**
 * Parse @mentions from message text. Matches @nickname patterns.
 * Returns array of mentioned nicknames.
 * @param {String} text
 * @return {Array<String>} mentioned nicknames
 */
GroupChat.prototype.parseMentions = function (text) {
    if (!text) return [];
    var matches = text.match(/@(\w+)/g);
    if (!matches) return [];
    return matches.map(function (m) { return m.substring(1); });
};

/**
 * Check if a message mentions the current user.
 * Matches @nickname or @all/@everyone.
 * @param {String} text
 * @param {String} myNickname
 * @return {Boolean}
 */
GroupChat.prototype.mentionsMe = function (text, myNickname) {
    if (!text || !myNickname) return false;
    var lower = text.toLowerCase();
    return lower.indexOf('@' + myNickname.toLowerCase()) >= 0
        || lower.indexOf('@all') >= 0
        || lower.indexOf('@everyone') >= 0;
};

/**
 * Get unread mention count and CIDs for the "@" badge.
 * @return {Object} { count, cids }
 */
GroupChat.prototype.getMentions = function () {
    return {
        count: this._myMentionCids.length,
        cids: this._myMentionCids.slice()
    };
};

/**
 * Navigate to the next unread mention. Returns the CID and removes
 * it from the unread list (marks it as "seen").
 * @return {String|null} CID of the next mention, or null if none
 */
GroupChat.prototype.nextMention = function () {
    if (!this._myMentionCids.length) return null;
    return this._myMentionCids.shift();
};

/**
 * Clear all unread mentions (e.g. when user scrolls through all of them).
 */
GroupChat.prototype.clearMentions = function () {
    this._myMentionCids = [];
};

/**
 * Register a listener for @mentions.
 * @param {Function} callback fn({ cid, nickname, text, timestamp })
 * @return {Function} unsubscribe
 */
GroupChat.prototype.onMention = function (callback) {
    this._listeners.mention.push(callback);
    var self = this;
    return function () {
        self._listeners.mention = self._listeners.mention.filter(function (fn) { return fn !== callback; });
    };
};

// ─── Pinned messages ───────────────────────────────────────────────────────

/**
 * Pin a message. Stored in control data, broadcast to all participants.
 * Any member can pin; owner/admin can unpin.
 * @param {String} cid  Message CID to pin
 */
GroupChat.prototype.pinMessage = function (cid) {
    // Check if already pinned
    for (var i = 0; i < this._pinnedMessages.length; i++) {
        if (this._pinnedMessages[i].cid === cid) return;
    }
    var pin = {
        cid: cid,
        pinnedBy: this._sessionKey.publicKeyHex,
        timestamp: Date.now()
    };
    this._pinnedMessages.unshift(pin);

    this._sendControl('pin', { cid: cid });
    this._sendSystem('message-pinned', {
        cid: cid,
        message: 'A message was pinned'
    });
    this._emit('pin', { type: 'pinned', cid: cid });
};

/**
 * Unpin a message.
 * @param {String} cid  Message CID to unpin
 */
GroupChat.prototype.unpinMessage = function (cid) {
    this._pinnedMessages = this._pinnedMessages.filter(function (p) { return p.cid !== cid; });
    this._sendControl('unpin', { cid: cid });
    this._emit('pin', { type: 'unpinned', cid: cid });
};

/**
 * Get the list of pinned messages.
 * @return {Array} [{ cid, pinnedBy, timestamp, message }]
 */
GroupChat.prototype.getPinnedMessages = function () {
    var self = this;
    return this._pinnedMessages.map(function (pin) {
        var msg = self._messages.find(function (m) { return m.cid === pin.cid; });
        return {
            cid: pin.cid,
            pinnedBy: pin.pinnedBy,
            timestamp: pin.timestamp,
            text: msg ? msg.text : '',
            nickname: msg ? msg.nickname : ''
        };
    });
};

/**
 * Register a listener for pin/unpin events.
 * @param {Function} callback fn({ type, cid })
 * @return {Function} unsubscribe
 */
GroupChat.prototype.onPin = function (callback) {
    this._listeners.pin.push(callback);
    var self = this;
    return function () {
        self._listeners.pin = self._listeners.pin.filter(function (fn) { return fn !== callback; });
    };
};

// ─── Pagination / lazy loading ─────────────────────────────────────────────

/**
 * Load a page of messages around a point in time (for infinite scroll).
 * Uses the DAG's interval structure to fetch subsets efficiently.
 *
 * @param {Object}  options
 * @param {Number}  [options.before]  Load messages before this timestamp
 * @param {Number}  [options.after]   Load messages after this timestamp
 * @param {Number}  [options.around]  Load messages around this timestamp (centered)
 * @param {Number}  [options.limit]   Max messages to return (default: pageSize)
 * @return {Object} { messages, hasOlder, hasNewer }
 */
GroupChat.prototype.loadMessages = function (options) {
    var o = options || {};
    var limit = o.limit || this._pageSize;
    var all = ChatPrimitives.dagTopoSort(this._messages);

    var slice;
    if (o.around) {
        // Find the index closest to the target timestamp
        var center = 0;
        var minDiff = Infinity;
        for (var i = 0; i < all.length; i++) {
            var diff = Math.abs((all[i].timestamp || 0) - o.around);
            if (diff < minDiff) { minDiff = diff; center = i; }
        }
        var half = Math.floor(limit / 2);
        var start = Math.max(0, center - half);
        var end = Math.min(all.length, start + limit);
        slice = all.slice(start, end);
        this._hasOlder = start > 0;
        this._hasNewer = end < all.length;
    } else if (o.before) {
        var beforeIdx = all.length;
        for (var j = all.length - 1; j >= 0; j--) {
            if ((all[j].timestamp || 0) < o.before) { beforeIdx = j + 1; break; }
        }
        var s = Math.max(0, beforeIdx - limit);
        slice = all.slice(s, beforeIdx);
        this._hasOlder = s > 0;
        this._hasNewer = beforeIdx < all.length;
    } else if (o.after) {
        var afterIdx = 0;
        for (var k = 0; k < all.length; k++) {
            if ((all[k].timestamp || 0) > o.after) { afterIdx = k; break; }
        }
        slice = all.slice(afterIdx, afterIdx + limit);
        this._hasOlder = afterIdx > 0;
        this._hasNewer = afterIdx + limit < all.length;
    } else {
        // Default: latest messages
        var from = Math.max(0, all.length - limit);
        slice = all.slice(from);
        this._hasOlder = from > 0;
        this._hasNewer = false;
    }

    if (slice.length) {
        this._oldestLoaded = slice[0].timestamp;
        this._newestLoaded = slice[slice.length - 1].timestamp;
    }

    return { messages: slice, hasOlder: this._hasOlder, hasNewer: this._hasNewer };
};

/**
 * Find a message by CID and return it with its position.
 * Used by search "navigate to message" and "@" mention navigation.
 * @param {String} cid
 * @return {Object|null} { message, index, total }
 */
GroupChat.prototype.findMessage = function (cid) {
    var all = ChatPrimitives.dagTopoSort(this._messages);
    for (var i = 0; i < all.length; i++) {
        if (all[i].cid === cid) {
            return { message: all[i], index: i, total: all.length };
        }
    }
    return null;
};

/**
 * Get control data summary for the chat header bar (static, non-scrolling).
 * @param {String} myNickname  Current user's nickname
 * @return {Object} { mentionCount, pinnedCount, pinnedMessages }
 */
GroupChat.prototype.getControlData = function (myNickname) {
    return {
        mentionCount: this._myMentionCids.length,
        pinnedCount: this._pinnedMessages.length,
        pinnedMessages: this.getPinnedMessages(),
        participantCount: Object.keys(this._participants).length,
        onlineCount: Object.keys(this._participants).filter(function (k) {
            return this._participants[k].online;
        }.bind(this)).length
    };
};

// ─── Internal ───────────────────────────────────────────────────────────────

GroupChat.prototype._sendControl = function (type, payload) {
    var msg = { type: 'control', control: type, payload: payload, timestamp: Date.now() };
    var signature = _signMessage(this._sessionKey.privateKey, msg);
    msg.signature = signature.toString('base64');
    msg.sessionPublicKey = this._sessionKey.publicKeyHex;

    if (this.transport) {
        // Control messages are encrypted with the current epoch key
        var key = this._chain
            ? this._chain.messageKey(this._messages.length, this.groupId, 'control')
            : null;
        this.transport.send(key ? this._encrypt(msg, key) : msg);
    }
};

GroupChat.prototype._onTransportMessage = function (raw) {
    // Decrypt
    var msg;
    try {
        msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (msg.encrypted && this._chain) {
            msg = this._decrypt(msg);
        }
    } catch (e) {
        this._emit('error', { error: 'decrypt-failed', raw: raw });
        return;
    }

    // Verify session signature
    if (msg.signature && msg.sessionPublicKey) {
        var data = Object.assign({}, msg);
        var sig = Buffer.from(data.signature, 'base64');
        delete data.signature;
        try {
            var pubDer = Buffer.from(msg.sessionPublicKey, 'hex');
            if (!_verifySignature(pubDer, data, sig)) {
                this._emit('error', { error: 'bad-signature', from: msg.sessionPublicKey });
                return; // Drop message with bad signature
            }
        } catch (e) {
            this._emit('error', { error: 'verify-failed', from: msg.sessionPublicKey });
            return;
        }
    }

    // Dispatch
    if (msg.type === 'chat-message') {
        this._handleChatMessage(msg);
    } else if (msg.type === 'control') {
        this._handleControl(msg);
    } else if (msg.type === 'system') {
        this._handleSystem(msg);
    }
};

GroupChat.prototype._handleChatMessage = function (msg) {
    var envelope = msg.envelope;
    envelope.cid = this._cidOf(envelope);

    // Look up nickname from session key
    var participant = this._participants[msg.sessionPublicKey];
    var nickname = participant ? participant.nickname : 'Unknown';
    var role = participant ? participant.role : ROLE.MEMBER;
    envelope.nickname = nickname;

    this._messages.push(envelope);
    this._dagTips = ChatPrimitives.dagTips(this._messages);

    // Check attachment size limits — mark oversized ones as deferred
    var attachments = (envelope.attachments || []).map(function (att) {
        var copy = Object.assign({}, att);
        copy.deferred = this.exceedsLimit(att.size);
        return copy;
    }.bind(this));

    // ── Detect @mentions ──
    var mentionedNicks = this.parseMentions(envelope.text);
    if (mentionedNicks.length) {
        this._mentions[envelope.cid] = mentionedNicks.map(function (n) {
            return { nickname: n, publicKeyHex: msg.sessionPublicKey, timestamp: envelope.timestamp };
        });
    }

    // Check if the current user's nickname was mentioned
    var myNick = this._getMyNickname();
    if (myNick && this.mentionsMe(envelope.text, myNick)) {
        this._myMentionCids.push(envelope.cid);
        this._emit('mention', {
            cid: envelope.cid,
            nickname: nickname,
            text: envelope.text,
            timestamp: envelope.timestamp
        });
    }

    this._emit('message', {
        cid: envelope.cid,
        text: envelope.text,
        nickname: nickname,
        role: role,
        parentIds: envelope.parentIds,
        timestamp: envelope.timestamp,
        attachments: attachments,
        sessionPublicKey: msg.sessionPublicKey,
        mentions: mentionedNicks
    });
};

GroupChat.prototype._handleControl = function (msg) {
    var c = msg.control;
    var p = msg.payload;

    if (c === 'session-announce') {
        var assignedEmoji = p.emoji || _pickUniqueEmoji(p.nickname, this._getUsedEmojis(), null);
        this._participants[p.publicKey] = {
            nickname: p.nickname,
            role: p.role || ROLE.MEMBER,
            online: true,
            emoji: assignedEmoji
        };
        this._emit('participant', { type: 'joined', publicKeyHex: p.publicKey, nickname: p.nickname, role: p.role, emoji: assignedEmoji });

    } else if (c === 'nickname') {
        if (this._participants[p.publicKey]) {
            this._participants[p.publicKey].nickname = p.nickname;
            // Auto-assign emoji if none set
            if (!this._participants[p.publicKey].emoji) {
                this._participants[p.publicKey].emoji = _autoEmoji(p.nickname);
            }
        }
        this._emit('participant', { type: 'nickname', publicKeyHex: p.publicKey, nickname: p.nickname });

    } else if (c === 'emoji') {
        if (this._participants[p.publicKey]) {
            this._participants[p.publicKey].emoji = p.emoji;
        }
        this._emit('participant', { type: 'emoji', publicKeyHex: p.publicKey, emoji: p.emoji });

    } else if (c === 'invite') {
        this._emit('participant', { type: 'invited', nickname: p.nickname, role: p.role });

    } else if (c === 'remove') {
        var removed = this._participants[p.publicKey];
        delete this._participants[p.publicKey];
        this._emit('participant', { type: 'removed', publicKeyHex: p.publicKey, nickname: removed ? removed.nickname : null });

    } else if (c === 'leave') {
        var left = this._participants[p.publicKey];
        delete this._participants[p.publicKey];
        this._emit('participant', { type: 'left', publicKeyHex: p.publicKey, nickname: left ? left.nickname : null });

    } else if (c === 'role-change') {
        if (this._participants[p.publicKey]) {
            this._participants[p.publicKey].role = p.role;
        }
        this._emit('role', { publicKeyHex: p.publicKey, role: p.role });

    } else if (c === 'rename') {
        var old = this.title;
        this.title = p.title;
        this._emit('rename', { oldTitle: old, newTitle: p.title });

    } else if (c === 'epoch-rotate') {
        // Revealed old key — store for deniability audit
        this._epochIndex = p.newEpochIndex;
        // New chain will be bootstrapped by the sender

    } else if (c === 'pin') {
        // Another participant pinned a message
        var alreadyPinned = this._pinnedMessages.some(function (pin) { return pin.cid === p.cid; });
        if (!alreadyPinned) {
            this._pinnedMessages.unshift({
                cid: p.cid,
                pinnedBy: msg.sessionPublicKey,
                timestamp: Date.now()
            });
        }
        this._emit('pin', { type: 'pinned', cid: p.cid });

    } else if (c === 'unpin') {
        this._pinnedMessages = this._pinnedMessages.filter(function (pin) { return pin.cid !== p.cid; });
        this._emit('pin', { type: 'unpinned', cid: p.cid });
    }
};

GroupChat.prototype._handleSystem = function (msg) {
    var payload = msg.payload || {};

    // Apply retention policy if changed
    if (msg.systemType === 'retention-changed' && payload.retentionDays !== undefined) {
        this._retentionDays = payload.retentionDays;
    }

    // Store as a system message in the DAG for rendering
    this._messages.push({
        cid: this._cidOf(msg),
        type: 'system',
        systemType: msg.systemType,
        text: payload.message || msg.systemType,
        timestamp: msg.timestamp,
        parentIds: []
    });

    this._emit('system', { type: msg.systemType, payload: payload, timestamp: msg.timestamp });
};

GroupChat.prototype._encrypt = function (msg, key) {
    var iv = crypto.randomBytes(12);
    var cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    var plaintext = Buffer.from(JSON.stringify(msg), 'utf8');
    var enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    var tag = cipher.getAuthTag();
    return {
        encrypted: true,
        data: enc.toString('base64'),
        iv: iv.toString('hex'),
        tag: tag.toString('hex')
    };
};

GroupChat.prototype._decrypt = function (msg) {
    var key = this._chain.messageKey(this._messages.length, this.groupId, 'decrypt');
    var decipher = crypto.createDecipheriv(
        'aes-256-gcm', key,
        Buffer.from(msg.iv, 'hex')
    );
    decipher.setAuthTag(Buffer.from(msg.tag, 'hex'));
    var dec = Buffer.concat([
        decipher.update(Buffer.from(msg.data, 'base64')),
        decipher.final()
    ]);
    return JSON.parse(dec.toString('utf8'));
};

GroupChat.prototype._cidOf = function (envelope) {
    var hash = crypto.createHash('sha256')
        .update(JSON.stringify(envelope))
        .digest('hex');
    return hash.substring(0, 16);
};

GroupChat.prototype._emit = function (event, data) {
    (this._listeners[event] || []).forEach(function (fn) {
        try { fn(data); } catch (e) { /* listener error */ }
    });
};

GroupChat.prototype._getMyNickname = function () {
    var me = this._participants[this._sessionKey.publicKeyHex];
    return me ? me.nickname : null;
};

/**
 * Get the set of emojis already in use in this group.
 * @return {Object} { emoji: true, ... }
 */
GroupChat.prototype._getUsedEmojis = function () {
    var used = {};
    var self = this;
    Object.keys(this._participants).forEach(function (k) {
        var p = self._participants[k];
        if (p.emoji) used[p.emoji] = true;
    });
    return used;
};

// ─── Statics ────────────────────────────────────────────────────────────────

GroupChat.ROLE = ROLE;
GroupChat.AVATAR_EMOJIS = AVATAR_EMOJIS;
GroupChat.autoEmoji = _autoEmoji;
GroupChat.pickUniqueEmoji = _pickUniqueEmoji;

/**
 * Create a new group.
 * @param {Object} options  { title, folderPath, transport }
 * @return {GroupChat}
 */
GroupChat.create = function (options) {
    var o = options || {};
    var ts = Math.floor(Date.now() / 1000);
    var folderName = (o.title || 'Untitled') + '-' + ts;
    return new GroupChat({
        groupId: crypto.randomUUID(),
        title: o.title || 'Untitled',
        folderPath: o.folderPath || ('groups/' + folderName),
        role: ROLE.OWNER,
        transport: o.transport,
        chain: new HashChain({ length: 10000 }),
        createdAt: Date.now()
    });
};

module.exports = GroupChat;
