'use strict';
/**
 * Editors × Safecloud — Version Bridge
 *
 * Links DocStore Yjs snapshots to Safecloud manifest versions.
 * When DocStore saves a snapshot, the bridge encrypts it, uploads to Jets,
 * and stores the CID as a `yjsSnapshot` attribute on the file's manifest node.
 *
 * When browsing versions, the bridge can reconstruct file content from either
 * the Yjs snapshot (if present) or from the raw CDC chunks.
 *
 * @module Safecloud/Editors/VersionBridge
 */

var crypto = require('crypto');

/**
 * @class VersionBridge
 * @constructor
 * @param {Object} options
 * @param {Object} options.manifest     Manifest instance (build/resolve/setFileAttribute)
 * @param {Object} options.jets         Jets transport (put/get)
 * @param {Object} options.sharedFolder SharedFolder instance (encrypt/decrypt/deriveKey)
 * @param {Object} options.sync         Sync instance (pushLocal)
 * @param {String} options.filePath     Relative path of the file being edited
 */
function VersionBridge(options) {
    if (!options) { throw new Error('VersionBridge: options required'); }
    if (!options.manifest) { throw new Error('VersionBridge: manifest required'); }
    if (!options.jets) { throw new Error('VersionBridge: jets required'); }
    if (!options.sharedFolder) { throw new Error('VersionBridge: sharedFolder required'); }
    if (!options.filePath) { throw new Error('VersionBridge: filePath required'); }

    this.manifest     = options.manifest;
    this.jets         = options.jets;
    this.sharedFolder = options.sharedFolder;
    this.sync         = options.sync || null;
    this.filePath     = options.filePath;

    // Derive a key specifically for Yjs snapshots of this file
    this._snapshotKeyPurpose = 'yjs-snapshot:' + this.filePath;
}

/**
 * Handle a new DocStore snapshot.  Encrypts the snapshot buffer, uploads
 * it to Jets, and stores the resulting CID as a `yjsSnapshot` attribute
 * on this file's manifest node.
 *
 * @method onSnapshot
 * @param  {Buffer} snapshotBuffer  The serialised Yjs snapshot
 * @return {Promise<String>}  The snapshot CID
 */
VersionBridge.prototype.onSnapshot = function onSnapshot(snapshotBuffer) {
    var self = this;

    if (!Buffer.isBuffer(snapshotBuffer)) {
        snapshotBuffer = Buffer.from(snapshotBuffer);
    }

    // Encrypt the snapshot with a key derived from the file path
    var snapshotKey = this.sharedFolder.deriveKey(this._snapshotKeyPurpose);
    var encrypted = this.sharedFolder.encrypt(snapshotBuffer, snapshotKey.key || snapshotKey, snapshotKey.iv);

    // Upload to Jets
    return this.jets.put(encrypted).then(function (cid) {
        // Store the CID as an attribute on the manifest node
        self.manifest.setFileAttribute(self.filePath, 'yjsSnapshot', cid);

        // Trigger a sync update if sync is available
        if (self.sync && self.sync.pushLocal) {
            return self.sync.pushLocal([{
                path: self.filePath,
                eventType: 'change',
                snapshotCid: cid
            }]).then(function () {
                return cid;
            });
        }

        return cid;
    });
};

/**
 * List all versions from the Streams message history.
 *
 * @method listVersions
 * @param  {Object} streams  Streams client with getMessages()
 * @param  {String} folderId Stream ID for this folder
 * @return {Promise<Array>}  [{ ordinal, timestamp, manifestCid, hasSnapshot }]
 */
VersionBridge.prototype.listVersions = function listVersions(streams, folderId) {
    var self = this;

    return streams.getMessages({
        streamName: folderId,
        type: 'Safecloud/sync/update'
    }).then(function (messages) {
        return messages
            .sort(function (a, b) { return (a.ordinal || 0) - (b.ordinal || 0); })
            .map(function (m) {
                var instr = m.instructions || {};
                var paths = (instr.added || []).concat(instr.removed || []);
                var touchesFile = paths.indexOf(self.filePath) !== -1;

                return {
                    ordinal:     m.ordinal,
                    timestamp:   instr.timestamp || m.timestamp || 0,
                    manifestCid: m.content,
                    touchesFile: touchesFile,
                    hasSnapshot: !!(instr.snapshotCid)
                };
            });
    });
};

/**
 * Open a specific version of the file.
 *
 * If the manifest node has a `yjsSnapshot` attribute, fetches and decrypts
 * that snapshot.  Otherwise, reconstructs the file from its CDC chunks.
 *
 * @method openVersion
 * @param  {String} manifestCid  The manifest CID for this version
 * @return {Promise<Object>}  { buffer: Buffer, fromSnapshot: Boolean }
 */
VersionBridge.prototype.openVersion = function openVersion(manifestCid) {
    var self = this;

    // Fetch and decrypt the manifest
    return this.jets.get(manifestCid).then(function (encManifest) {
        var mk = self.sharedFolder.deriveManifestKey();
        var manifestBuf = self.sharedFolder.decrypt(encManifest, mk.key || mk, mk.iv);

        // Deserialise — the Manifest module handles zlib decompression
        var Manifest = require('../Backup/Manifest');
        var manifest = Manifest.deserialize(manifestBuf);
        var node = manifest.findNode(self.filePath);

        if (!node) {
            throw new Error('File not found in manifest: ' + self.filePath);
        }

        // Try snapshot first
        var snapshotCid = self.getSnapshotCid(node);
        if (snapshotCid) {
            return self.jets.get(snapshotCid).then(function (encSnapshot) {
                var sk = self.sharedFolder.deriveKey(self._snapshotKeyPurpose);
                var decrypted = self.sharedFolder.decrypt(encSnapshot, sk.key || sk, sk.iv);
                return { buffer: decrypted, fromSnapshot: true };
            });
        }

        // Fall back to CDC chunks
        if (!node.chunks || !node.chunks.length) {
            return { buffer: Buffer.alloc(0), fromSnapshot: false };
        }

        var fileKey = self.sharedFolder.deriveKey(self.filePath);
        var chunkPromises = node.chunks.map(function (chunkCid, i) {
            var cidStr = (typeof chunkCid === 'object') ? chunkCid.cid : chunkCid;
            var ck = self.sharedFolder.deriveChunkKey(fileKey, i);
            return self.jets.get(cidStr).then(function (encChunk) {
                return self.sharedFolder.decrypt(encChunk, ck.key || ck, ck.iv);
            });
        });

        return Promise.all(chunkPromises).then(function (decrypted) {
            var total = decrypted.reduce(function (s, b) { return s + b.length; }, 0);
            return { buffer: Buffer.concat(decrypted, total), fromSnapshot: false };
        });
    });
};

/**
 * Extract the yjsSnapshot CID from a manifest node.
 *
 * @method getSnapshotCid
 * @param  {Object} node  Manifest tree node
 * @return {String|null}  The snapshot CID, or null
 */
VersionBridge.prototype.getSnapshotCid = function getSnapshotCid(node) {
    if (!node || !node.attributes) { return null; }
    return node.attributes.yjsSnapshot || null;
};

module.exports = VersionBridge;
