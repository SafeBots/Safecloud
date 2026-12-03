'use strict';
/**
 * Safecloud Backup — Bidirectional sync engine
 *
 * Synchronises a local folder with a Streams-backed remote via the
 * Drop mesh.  Supports four folder types:
 *
 *   sync    — bidirectional (Send & Receive)
 *   publish — local is authoritative (Send Only)
 *   mirror  — remote is authoritative (Receive Only)
 *   backup  — mirror + every version kept as a Streams message
 *
 * Local changes are chunked, encrypted with HKDF-derived keys, and
 * uploaded to Jets/Drops.  Remote changes arrive as Streams messages
 * of type `Safecloud/sync/update` carrying a manifest CID.
 *
 * Conflicts are resolved by ordinal: lower ordinal wins, the loser
 * is saved as `name.sync-conflict-<timestamp>-<deviceId>.ext`.
 *
 * @module Safecloud/Backup/Sync
 */

var EventEmitter = require('events');
var path         = require('path');

// ─── Helpers ─────────────────────────────────────────────────────────────────

function _conflictName(filePath, deviceId) {
    var ts  = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14);
    var ext = path.extname(filePath);
    var base = filePath.slice(0, filePath.length - ext.length);
    return base + '.sync-conflict-' + ts + '-' + deviceId + ext;
}

// ─── Sync ────────────────────────────────────────────────────────────────────

/**
 * @class Sync
 * @extends EventEmitter
 *
 * @param {Object} options
 * @param {Object} options.index        Backup/Index instance
 * @param {Object} options.manifest     Backup/Manifest instance
 * @param {Object} options.jets         Jets transport (put/get)
 * @param {Object} options.streams      Streams client (post/subscribe)
 * @param {Object} options.sharedFolder Backup/SharedFolder instance
 * @param {String} options.folderId     Streams stream name
 * @param {String} options.folderType   sync | publish | mirror | backup
 * @param {String} options.deviceId     Unique ID for this device
 */
function Sync(options) {
    EventEmitter.call(this);

    this.index        = options.index;
    this.manifest     = options.manifest;
    this.jets         = options.jets;
    this.streams      = options.streams;
    this.sharedFolder = options.sharedFolder;
    this.folderId     = options.folderId;
    this.folderType   = options.folderType || 'sync';
    this.deviceId     = options.deviceId   || 'device-' + Date.now();

    this._pendingLocal = null; // last local manifest CID we posted
}

Sync.prototype = Object.create(EventEmitter.prototype);
Sync.prototype.constructor = Sync;

/**
 * Filter changes based on folder type.
 * publish  → allow all local changes (they are authoritative)
 * mirror   → suppress local changes (remote is authoritative)
 * backup   → suppress local changes (remote is authoritative)
 * sync     → allow all
 *
 * @method applyFolderType
 * @param  {Array} changes  [{path, eventType}]
 * @param  {String} direction  'local' | 'remote'
 * @return {Array}  filtered changes
 */
Sync.prototype.applyFolderType = function (changes, direction) {
    if (!changes || !changes.length) { return []; }

    switch (this.folderType) {
        case 'publish':
            // Send only — ignore remote changes
            return direction === 'local' ? changes : [];

        case 'mirror':
        case 'backup':
            // Receive only — ignore local changes
            return direction === 'remote' ? changes : [];

        case 'sync':
        default:
            return changes;
    }
};

/**
 * Push local file changes to the remote.
 *
 * 1. Read each changed file from the index
 * 2. Chunk with CDC, encrypt with HKDF-derived keys
 * 3. Upload chunks via Jets
 * 4. Build a manifest delta
 * 5. Post a Safecloud/sync/update Streams message
 *
 * @method pushLocal
 * @param  {Array} changes  [{path, eventType, chunks, cid, size}]
 *   chunks is optional — if provided, skip re-chunking.
 * @return {Promise<Object>}  { manifestCid, uploadedChunks }
 */
Sync.prototype.pushLocal = function (changes) {
    var self = this;

    changes = this.applyFolderType(changes, 'local');
    if (!changes.length) {
        return Promise.resolve({ manifestCid: null, uploadedChunks: 0 });
    }

    var entries = [];
    var uploadCount = 0;

    return changes.reduce(function (chain, change) {
        return chain.then(function () {
            if (change.eventType === 'unlink') {
                // File was deleted — record removal
                self.index.remove(change.path);
                return;
            }

            var fileKey = self.sharedFolder.deriveKey(change.path);

            // Encrypt and upload each chunk
            var chunkCids = [];
            var chunkPromises = (change.chunks || []).map(function (chunk, i) {
                var ck = self.sharedFolder.deriveChunkKey(fileKey, i);
                var encrypted = self.sharedFolder.encrypt(chunk.data, ck.key, ck.iv);
                return self.jets.put(encrypted).then(function (cid) {
                    chunkCids[i] = cid;
                    uploadCount++;
                });
            });

            return Promise.all(chunkPromises).then(function () {
                var entry = {
                    path: change.path,
                    cid:  change.cid || chunkCids.join(':'),
                    size: change.size || 0,
                    chunks: chunkCids
                };
                entries.push(entry);

                // Update local index
                self.index.put(change.path, {
                    cid:    entry.cid,
                    mtime:  Date.now(),
                    size:   entry.size,
                    chunks: JSON.stringify(chunkCids)
                });
            });
        });
    }, Promise.resolve()).then(function () {
        // Build manifest from full index state
        var allEntries = self.index.list('');
        var tree = self.manifest.build(allEntries);
        var manifestBuf = self.manifest.serialize(tree);

        // Encrypt manifest
        var mk = self.sharedFolder.deriveManifestKey();
        var encManifest = self.sharedFolder.encrypt(manifestBuf, mk.key, mk.iv);

        return self.jets.put(encManifest);
    }).then(function (manifestCid) {
        self._pendingLocal = manifestCid;

        // Post Streams message
        var deletedPaths = changes
            .filter(function (c) { return c.eventType === 'unlink'; })
            .map(function (c) { return c.path; });

        var addedPaths = changes
            .filter(function (c) { return c.eventType !== 'unlink'; })
            .map(function (c) { return c.path; });

        return self.streams.post({
            type: 'Safecloud/sync/update',
            content: manifestCid,
            instructions: {
                op: deletedPaths.length ? 'mixed' : 'add',
                added:   addedPaths,
                removed: deletedPaths,
                deviceId: self.deviceId,
                timestamp: Date.now()
            }
        }).then(function () {
            self.emit('synced', {
                direction: 'push',
                manifestCid: manifestCid,
                changedPaths: changes.map(function (c) { return c.path; })
            });
            return { manifestCid: manifestCid, uploadedChunks: uploadCount };
        });
    }).catch(function (err) {
        self.emit('error', err);
        throw err;
    });
};

/**
 * Pull remote changes from a Streams message.
 *
 * 1. Fetch the manifest CID from the message
 * 2. Decrypt and deserialise the manifest
 * 3. Diff against the local index
 * 4. Fetch and decrypt changed chunks
 * 5. Return the files to write/delete locally
 *
 * @method pullRemote
 * @param  {Object} message  Streams message with .content = manifestCid
 * @return {Promise<Object>}  { toWrite: [{path, buffer}], toDelete: [path] }
 */
Sync.prototype.pullRemote = function (message) {
    var self = this;
    var manifestCid = message.content;

    // Skip our own messages
    if (manifestCid === this._pendingLocal) {
        this._pendingLocal = null;
        return Promise.resolve({ toWrite: [], toDelete: [] });
    }

    var remoteChanges = message.instructions || {};
    var filtered = this.applyFolderType(
        (remoteChanges.added || []).concat(remoteChanges.removed || [])
            .map(function (p) { return { path: p, eventType: 'change' }; }),
        'remote'
    );
    if (!filtered.length && !remoteChanges.removed) {
        return Promise.resolve({ toWrite: [], toDelete: [] });
    }

    // Fetch and decrypt the remote manifest
    return this.jets.get(manifestCid).then(function (encManifest) {
        var mk = self.sharedFolder.deriveManifestKey();
        var manifestBuf = self.sharedFolder.decrypt(encManifest, mk.key, mk.iv);
        var remoteTree = self.manifest.deserialize(manifestBuf);

        // Build local manifest from index
        var localEntries = self.index.list('');
        var localTree = self.manifest.build(localEntries);

        // Diff
        var diff = self.manifest.diff(localTree, remoteTree);

        var toWrite  = [];
        var toDelete = diff.removed.slice();

        // Fetch added/modified files
        var fetchPromises = diff.added.concat(diff.modified).map(function (filePath) {
            var node = self.manifest.findNode(remoteTree, filePath);
            if (!node || !node.chunks) { return Promise.resolve(); }

            var fileKey = self.sharedFolder.deriveKey(filePath);
            var chunkPromises = node.chunks.map(function (chunkCid, i) {
                var ck = self.sharedFolder.deriveChunkKey(fileKey, i);
                return self.jets.get(chunkCid).then(function (encChunk) {
                    return self.sharedFolder.decrypt(encChunk, ck.key, ck.iv);
                });
            });

            return Promise.all(chunkPromises).then(function (decryptedChunks) {
                var totalSize = decryptedChunks.reduce(function (s, c) {
                    return s + c.length;
                }, 0);
                var buf = Buffer.concat(decryptedChunks, totalSize);
                toWrite.push({ path: filePath, buffer: buf });

                // Update local index
                self.index.put(filePath, {
                    cid:    node.cid,
                    mtime:  Date.now(),
                    size:   totalSize,
                    chunks: JSON.stringify(node.chunks)
                });
            });
        });

        return Promise.all(fetchPromises).then(function () {
            // Remove deleted entries from index
            toDelete.forEach(function (p) { self.index.remove(p); });

            self.emit('synced', {
                direction: 'pull',
                manifestCid: manifestCid,
                written: toWrite.map(function (w) { return w.path; }),
                deleted: toDelete
            });
            return { toWrite: toWrite, toDelete: toDelete };
        });
    }).catch(function (err) {
        self.emit('error', err);
        throw err;
    });
};

/**
 * Detect whether two messages constitute a conflict for the same path.
 *
 * Lower ordinal wins.  The loser's version is renamed to a
 * `.sync-conflict-<timestamp>-<deviceId>` file.
 *
 * @method detectConflict
 * @param  {Object} localMessage   Streams message from this device
 * @param  {Object} remoteMessage  Streams message from another device
 * @return {Object|null}  null if no conflict, or {winner, loser, conflictPath}
 */
Sync.prototype.detectConflict = function (localMessage, remoteMessage) {
    var localInstr  = localMessage.instructions  || {};
    var remoteInstr = remoteMessage.instructions || {};

    // Find overlapping paths
    var localPaths  = (localInstr.added || []).concat(localInstr.removed || []);
    var remotePaths = (remoteInstr.added || []).concat(remoteInstr.removed || []);

    var overlap = localPaths.filter(function (p) {
        return remotePaths.indexOf(p) !== -1;
    });

    if (!overlap.length) { return null; }

    // Skip conflict detection for editor-managed files (Yjs CRDT merges automatically)
    var editorPaths = (localInstr.editorManaged || []).concat(remoteInstr.editorManaged || []);
    if (editorPaths.length) {
        overlap = overlap.filter(function (p) { return editorPaths.indexOf(p) < 0; });
        if (!overlap.length) { return null; }
    }

    var localOrd  = localMessage.ordinal  || 0;
    var remoteOrd = remoteMessage.ordinal || 0;

    var winner, loser, loserDeviceId;
    if (localOrd <= remoteOrd) {
        winner = localMessage;
        loser  = remoteMessage;
        loserDeviceId = remoteInstr.deviceId || 'unknown';
    } else {
        winner = remoteMessage;
        loser  = localMessage;
        loserDeviceId = localInstr.deviceId || this.deviceId;
    }

    var conflictPaths = overlap.map(function (p) {
        return { original: p, conflictName: _conflictName(p, loserDeviceId) };
    });

    var info = {
        winner:        winner,
        loser:         loser,
        conflictPaths: conflictPaths
    };

    this.emit('conflict', info);
    return info;
};

module.exports = Sync;
