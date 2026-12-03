'use strict';
/**
 * Editors × Safecloud — Save-through-CDC Pipeline
 *
 * When Editors saves a document (auto-save or manual), the content goes
 * through CDC → encrypt → upload → manifest update → Streams message.
 *
 * Supports:
 *   - Manual save (call save() with a Buffer)
 *   - Auto-save on interval (startAutoSave with a content getter)
 *   - Batched flushing (queueUpdate + flush, for Yjs deltas)
 *
 * @module Safecloud/Editors/SafecloudSave
 */

var crypto = require('crypto');

/**
 * @class SafecloudSave
 * @constructor
 * @param {Object} options
 * @param {Object} options.cdc          CDC instance (split method)
 * @param {Object} options.sharedFolder SharedFolder instance
 * @param {Object} options.jets         Jets transport (put/get)
 * @param {Object} options.sync         Sync instance (pushLocal)
 * @param {Object} options.manifest     Manifest instance
 * @param {Object} options.index        Index instance
 * @param {String} options.filePath     Relative path of the file
 * @param {Number} [options.autoSaveMs] Auto-save interval (default 30000)
 */
function SafecloudSave(options) {
    if (!options) { throw new Error('SafecloudSave: options required'); }
    if (!options.cdc) { throw new Error('SafecloudSave: cdc required'); }
    if (!options.sharedFolder) { throw new Error('SafecloudSave: sharedFolder required'); }
    if (!options.jets) { throw new Error('SafecloudSave: jets required'); }
    if (!options.filePath) { throw new Error('SafecloudSave: filePath required'); }

    this.cdc          = options.cdc;
    this.sharedFolder = options.sharedFolder;
    this.jets         = options.jets;
    this.sync         = options.sync || null;
    this.manifest     = options.manifest || null;
    this.index        = options.index || null;
    this.filePath     = options.filePath;
    this.autoSaveMs   = options.autoSaveMs || 30000;

    this._autoSaveTimer   = null;
    this._lastContentHash = null;
    this._pendingQueue    = [];
    this._flushTimer      = null;
    this._batchIntervalMs = 500;
    this._saving          = false;
}

/**
 * Save content through the CDC pipeline.
 *
 * 1. Split content with CDC
 * 2. Encrypt each chunk with HKDF-derived keys
 * 3. Upload encrypted chunks to Jets
 * 4. Update the manifest and index
 * 5. Post a sync message
 *
 * @method save
 * @param  {Buffer} content  The file content to save
 * @return {Promise<Object>}  { manifestCid: String, chunkCount: Number }
 */
SafecloudSave.prototype.save = function save(content) {
    var self = this;

    if (!Buffer.isBuffer(content)) {
        content = Buffer.from(content);
    }

    self._saving = true;
    self._lastContentHash = self._contentHash(content);

    // 1. Split with CDC
    var chunks = this.cdc.split(content);
    var fileKey = this.sharedFolder.deriveKey(this.filePath);
    var chunkCids = [];
    var uploadCount = 0;

    // 2 & 3. Encrypt and upload each chunk
    var uploadPromises = chunks.map(function (chunk, i) {
        var ck = self.sharedFolder.deriveChunkKey(fileKey, i);
        var encrypted = self.sharedFolder.encrypt(chunk.data, ck.key || ck, ck.iv);
        return self.jets.put(encrypted).then(function (cid) {
            chunkCids[i] = cid;
            uploadCount++;
        });
    });

    return Promise.all(uploadPromises).then(function () {
        // 4. Update index
        if (self.index) {
            self.index.put(self.filePath, {
                cid:    chunkCids.join(':'),
                mtime:  Date.now(),
                size:   content.length,
                chunks: JSON.stringify(chunkCids)
            });
        }

        // Update manifest if available
        var manifestCid = null;
        if (self.manifest && self.index) {
            var allEntries = self.index.list('');
            self.manifest.build(allEntries);
            var manifestBuf = self.manifest.serialize();
            var mk = self.sharedFolder.deriveManifestKey();
            var encManifest = self.sharedFolder.encrypt(manifestBuf, mk.key || mk, mk.iv);

            return self.jets.put(encManifest).then(function (mCid) {
                manifestCid = mCid;

                // 5. Post sync message
                if (self.sync && self.sync.pushLocal) {
                    return self.sync.pushLocal([{
                        path: self.filePath,
                        eventType: 'change',
                        cid: chunkCids.join(':'),
                        size: content.length,
                        chunks: chunks
                    }]).then(function () {
                        self._saving = false;
                        return { manifestCid: manifestCid, chunkCount: uploadCount };
                    });
                }

                self._saving = false;
                return { manifestCid: manifestCid, chunkCount: uploadCount };
            });
        }

        self._saving = false;
        return { manifestCid: manifestCid, chunkCount: uploadCount };
    });
};

/**
 * Start auto-saving on an interval.  Calls getContentFn() each tick;
 * saves only when the content hash has changed.
 *
 * @method startAutoSave
 * @param  {Function} getContentFn  Returns Buffer (or falsy to skip)
 * @return {Function}  A stop function
 */
SafecloudSave.prototype.startAutoSave = function startAutoSave(getContentFn) {
    var self = this;

    this.stopAutoSave();

    this._autoSaveTimer = setInterval(function () {
        if (self._saving) { return; } // skip if a save is in progress

        var content = getContentFn();
        if (!content) { return; }

        if (!Buffer.isBuffer(content)) {
            content = Buffer.from(content);
        }

        var hash = self._contentHash(content);
        if (hash === self._lastContentHash) { return; } // no change

        self.save(content).catch(function (err) {
            // Swallow — caller should listen to sync 'error' events
        });
    }, this.autoSaveMs);

    return function stop() { self.stopAutoSave(); };
};

/**
 * Stop the auto-save timer.
 *
 * @method stopAutoSave
 */
SafecloudSave.prototype.stopAutoSave = function stopAutoSave() {
    if (this._autoSaveTimer) {
        clearInterval(this._autoSaveTimer);
        this._autoSaveTimer = null;
    }
};

/**
 * Queue a pending update for batched flushing.
 * Updates are collected and merged on the next flush.
 *
 * @method queueUpdate
 * @param  {Buffer} update  A Yjs update or content delta
 */
SafecloudSave.prototype.queueUpdate = function queueUpdate(update) {
    var self = this;

    if (!Buffer.isBuffer(update)) {
        update = Buffer.from(update);
    }

    this._pendingQueue.push(update);

    // Schedule a flush if one isn't already pending
    if (!this._flushTimer) {
        this._flushTimer = setTimeout(function () {
            self._flushTimer = null;
            self.flush();
        }, this._batchIntervalMs);
    }
};

/**
 * Force an immediate flush of all pending updates.
 * Merges all queued buffers into one and saves.
 *
 * @method flush
 * @return {Promise<Object|null>}  Save result, or null if nothing queued
 */
SafecloudSave.prototype.flush = function flush() {
    if (this._flushTimer) {
        clearTimeout(this._flushTimer);
        this._flushTimer = null;
    }

    if (!this._pendingQueue.length) {
        return Promise.resolve(null);
    }

    // Merge all pending updates into one buffer
    var totalSize = 0;
    for (var i = 0; i < this._pendingQueue.length; i++) {
        totalSize += this._pendingQueue[i].length;
    }
    var merged = Buffer.concat(this._pendingQueue, totalSize);
    this._pendingQueue = [];

    return this.save(merged);
};

/**
 * Set the batch interval for queued updates.
 *
 * @method setBatchInterval
 * @param  {Number} ms  Interval in milliseconds
 */
SafecloudSave.prototype.setBatchInterval = function setBatchInterval(ms) {
    this._batchIntervalMs = ms;
};

/**
 * Check whether a save is currently in progress.
 *
 * @method isSaving
 * @return {Boolean}
 */
SafecloudSave.prototype.isSaving = function isSaving() {
    return this._saving;
};

/**
 * Check whether there are pending queued updates.
 *
 * @method hasPending
 * @return {Boolean}
 */
SafecloudSave.prototype.hasPending = function hasPending() {
    return this._pendingQueue.length > 0;
};

/**
 * Compute SHA-256 hash of a buffer for change detection.
 *
 * @method _contentHash
 * @param  {Buffer} buf
 * @return {String}  Hex hash
 * @private
 */
SafecloudSave.prototype._contentHash = function _contentHash(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
};

/**
 * Clean up timers on shutdown.
 *
 * @method destroy
 */
SafecloudSave.prototype.destroy = function destroy() {
    this.stopAutoSave();
    if (this._flushTimer) {
        clearTimeout(this._flushTimer);
        this._flushTimer = null;
    }
    this._pendingQueue = [];
};

module.exports = SafecloudSave;
