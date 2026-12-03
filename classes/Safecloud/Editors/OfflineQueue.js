'use strict';
/**
 * Safecloud Editors — Offline Operation Queue
 *
 * Buffers Yjs updates while the network is unavailable and flushes
 * them as a single merged update on reconnect.  The queue persists
 * to a pluggable storage backend (IndexedDB in the browser, SQLite
 * or a file on the binary side).
 *
 * Usage:
 *   var queue = new OfflineQueue({
 *     docId:         'stream-id/doc-path',
 *     storage:       new OfflineQueue.MemoryStorage(),
 *     encryptUpdate: hooks.encryptUpdate,
 *     streams:       streamsClient,
 *     mergeUpdates:  Y.mergeUpdates
 *   });
 *
 *   // When a Yjs update fires:
 *   queue.queueUpdate(update);
 *
 *   // Network state changes:
 *   queue.goOffline();
 *   queue.goOnline();   // triggers flush automatically
 *
 * @module Safecloud/Editors/OfflineQueue
 */

var EventEmitter = require('events');

// ─── OfflineQueue ───────────────────────────────────────────────────────────

/**
 * @class OfflineQueue
 * @extends EventEmitter
 *
 * @param {Object} options
 * @param {String} options.docId          Unique document identifier
 * @param {Object} options.storage        Storage backend (put/get/getAll/delete/deleteAll)
 * @param {Function} options.encryptUpdate  Encrypt a Uint8Array update → Promise<cid>
 * @param {Object} options.streams        Streams client with .post()
 * @param {Function} options.mergeUpdates   Yjs mergeUpdates(updates[]) → merged
 */
function OfflineQueue(options) {
    EventEmitter.call(this);

    if (!options || !options.docId) {
        throw new Error('OfflineQueue: docId is required');
    }
    if (!options.storage) {
        throw new Error('OfflineQueue: storage is required');
    }
    if (typeof options.encryptUpdate !== 'function') {
        throw new Error('OfflineQueue: encryptUpdate must be a function');
    }
    if (!options.streams || typeof options.streams.post !== 'function') {
        throw new Error('OfflineQueue: streams with .post() is required');
    }
    if (typeof options.mergeUpdates !== 'function') {
        throw new Error('OfflineQueue: mergeUpdates must be a function');
    }

    this.docId         = options.docId;
    this.storage       = options.storage;
    this.encryptUpdate = options.encryptUpdate;
    this.streams       = options.streams;
    this.mergeUpdates  = options.mergeUpdates;
    this.isOnline      = true;
    this._flushing     = false;
    this._seq          = 0; // monotonic sequence for ordering queued updates
}

OfflineQueue.prototype = Object.create(EventEmitter.prototype);
OfflineQueue.prototype.constructor = OfflineQueue;

/**
 * Storage key prefix for this document's pending updates.
 * @private
 */
OfflineQueue.prototype._prefix = function _prefix() {
    return 'oq/' + this.docId + '/';
};

/**
 * Queue or immediately post a Yjs update.
 *
 * When online, the update is encrypted and posted to Streams right away.
 * When offline, it is stored in the queue with a timestamp.
 *
 * @method queueUpdate
 * @param {Uint8Array|Buffer} update
 * @return {Promise}
 */
OfflineQueue.prototype.queueUpdate = function queueUpdate(update) {
    var self = this;

    if (!update || !update.length) {
        return Promise.resolve();
    }

    if (this.isOnline && !this._flushing) {
        // Online — encrypt and post immediately
        return this.encryptUpdate(update).then(function (cid) {
            return self.streams.post({
                type:    'Safecloud/editors/update',
                content: cid,
                instructions: { docId: self.docId, timestamp: Date.now() }
            });
        });
    }

    // Offline or currently flushing — store in the queue
    var key = this._prefix() + this._seq++;
    var entry = {
        update:    Buffer.from(update),
        timestamp: Date.now(),
        size:      update.length
    };

    this.storage.put(key, entry);
    this.emit('queued', { docId: this.docId, size: update.length, pending: this.getPendingCount() });
    return Promise.resolve();
};

/**
 * Go offline.  Subsequent queueUpdate calls will buffer locally.
 * @method goOffline
 */
OfflineQueue.prototype.goOffline = function goOffline() {
    this.isOnline = false;
};

/**
 * Go online.  Automatically flushes any pending updates.
 * @method goOnline
 * @return {Promise}
 */
OfflineQueue.prototype.goOnline = function goOnline() {
    this.isOnline = true;
    return this.flush();
};

/**
 * Flush all pending updates as a single merged Streams message.
 *
 * 1. Collect all queued updates from storage
 * 2. Merge them with mergeUpdates()
 * 3. Encrypt the merged result
 * 4. Post as a single Streams message
 * 5. Clear the queue
 *
 * @method flush
 * @return {Promise<Object>}  { merged: Boolean, updateCount: Number, cid: String|null }
 */
OfflineQueue.prototype.flush = function flush() {
    var self = this;
    var prefix = this._prefix();

    var entries = this.storage.getAll(prefix);
    var keys = Object.keys(entries);

    if (!keys.length) {
        return Promise.resolve({ merged: false, updateCount: 0, cid: null });
    }

    this._flushing = true;
    this.emit('flushing', { docId: this.docId, updateCount: keys.length });

    // Sort by key (which preserves insertion order due to monotonic _seq)
    keys.sort();

    // Extract the raw updates
    var updates = keys.map(function (k) {
        var entry = entries[k];
        // Ensure we have Uint8Array for mergeUpdates
        if (Buffer.isBuffer(entry.update)) {
            return new Uint8Array(entry.update);
        }
        return entry.update;
    });

    // Merge all updates into one
    var merged;
    if (updates.length === 1) {
        merged = updates[0];
    } else {
        merged = this.mergeUpdates(updates);
    }

    // Encrypt and post
    return this.encryptUpdate(merged).then(function (cid) {
        return self.streams.post({
            type:    'Safecloud/editors/update',
            content: cid,
            instructions: {
                docId:       self.docId,
                timestamp:   Date.now(),
                mergedCount: keys.length,
                offline:     true
            }
        }).then(function () {
            // Clear the queue
            self.storage.deleteAll(prefix);
            self._flushing = false;
            self.emit('flushed', { docId: self.docId, updateCount: keys.length, cid: cid });
            return { merged: true, updateCount: keys.length, cid: cid };
        });
    }).catch(function (err) {
        self._flushing = false;
        self.emit('error', err);
        throw err;
    });
};

/**
 * Get the number of pending (queued) updates.
 * @method getPendingCount
 * @return {Number}
 */
OfflineQueue.prototype.getPendingCount = function getPendingCount() {
    var entries = this.storage.getAll(this._prefix());
    return Object.keys(entries).length;
};

/**
 * Get the total size in bytes of all pending updates.
 * @method getPendingSize
 * @return {Number}
 */
OfflineQueue.prototype.getPendingSize = function getPendingSize() {
    var entries = this.storage.getAll(this._prefix());
    var keys = Object.keys(entries);
    var total = 0;
    for (var i = 0; i < keys.length; i++) {
        total += entries[keys[i]].size || 0;
    }
    return total;
};

/**
 * Discard all pending updates without flushing.
 * @method clear
 */
OfflineQueue.prototype.clear = function clear() {
    this.storage.deleteAll(this._prefix());
    this._seq = 0;
};

// ─── MemoryStorage ──────────────────────────────────────────────────────────

/**
 * Simple in-memory storage backend for testing and lightweight use.
 *
 * @class MemoryStorage
 * @constructor
 */
function MemoryStorage() {
    this._data = Object.create(null);
}

/**
 * Store a value at a key.
 * @method put
 * @param {String} key
 * @param {*} value
 */
MemoryStorage.prototype.put = function put(key, value) {
    this._data[key] = value;
};

/**
 * Retrieve a value by key.
 * @method get
 * @param {String} key
 * @return {*|undefined}
 */
MemoryStorage.prototype.get = function get(key) {
    return this._data[key];
};

/**
 * Get all entries whose key starts with the given prefix.
 * @method getAll
 * @param {String} prefix
 * @return {Object}  { key: value, ... }
 */
MemoryStorage.prototype.getAll = function getAll(prefix) {
    var result = Object.create(null);
    var keys = Object.keys(this._data);
    for (var i = 0; i < keys.length; i++) {
        if (keys[i].indexOf(prefix) === 0) {
            result[keys[i]] = this._data[keys[i]];
        }
    }
    return result;
};

/**
 * Delete a single key.
 * @method delete
 * @param {String} key
 */
MemoryStorage.prototype.delete = function del(key) {
    delete this._data[key];
};

/**
 * Delete all entries whose key starts with the given prefix.
 * @method deleteAll
 * @param {String} prefix
 */
MemoryStorage.prototype.deleteAll = function deleteAll(prefix) {
    var keys = Object.keys(this._data);
    for (var i = 0; i < keys.length; i++) {
        if (keys[i].indexOf(prefix) === 0) {
            delete this._data[keys[i]];
        }
    }
};

/**
 * Get total number of entries (for testing).
 * @method count
 * @return {Number}
 */
MemoryStorage.prototype.count = function count() {
    return Object.keys(this._data).length;
};

OfflineQueue.MemoryStorage = MemoryStorage;

module.exports = OfflineQueue;
