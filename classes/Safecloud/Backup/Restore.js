'use strict';
/**
 * Safecloud Backup — Restore
 *
 * Fetches archived manifests from Streams, decrypts them via the
 * SharedFolder HKDF keys, and restores individual files or entire
 * directory trees from the Drop mesh.
 *
 * Usage:
 *
 *   var restore = new Restore({ jets, sharedFolder, streams, folderId });
 *
 *   // List all backup snapshots
 *   restore.listVersions().then(function (versions) { … });
 *
 *   // Browse the folder state at a specific snapshot
 *   restore.browseVersion(ordinal).then(function (tree) { … });
 *
 *   // Restore a single file
 *   restore.restoreFile(tree, 'docs/report.pdf', '/tmp/report.pdf');
 *
 *   // Restore an entire directory
 *   restore.restoreFolder(tree, 'docs/', '/tmp/restored-docs/');
 *
 * @module Safecloud/Backup/Restore
 */

var EventEmitter = require('events');
var fs           = require('fs');
var pathLib      = require('path');

/**
 * @class Restore
 * @extends EventEmitter
 *
 * @param {Object} options
 * @param {Object} options.jets          Jets transport (get)
 * @param {Object} options.sharedFolder  Backup/SharedFolder instance
 * @param {Object} options.streams       Streams client (query messages)
 * @param {String} options.folderId      Streams stream name for this folder
 */
function Restore(options) {
    EventEmitter.call(this);

    this.jets         = options.jets;
    this.sharedFolder = options.sharedFolder;
    this.streams      = options.streams;
    this.folderId     = options.folderId;
}

Restore.prototype = Object.create(EventEmitter.prototype);
Restore.prototype.constructor = Restore;

/**
 * List all backup versions (Streams messages of type Safecloud/sync/update).
 *
 * @method listVersions
 * @return {Promise<Array>}  [{ordinal, timestamp, manifestCid}]  newest first
 */
Restore.prototype.listVersions = function () {
    return this.streams.getMessages({
        streamName: this.folderId,
        type: 'Safecloud/sync/update',
        ascending: false
    }).then(function (messages) {
        return messages.map(function (m) {
            return {
                ordinal:     m.ordinal,
                timestamp:   m.sentTime || m.insertedTime || 0,
                manifestCid: m.content
            };
        });
    });
};

/**
 * Browse the folder tree at a specific version.
 *
 * Fetches the encrypted manifest from Drops, decrypts it with the
 * manifest key, and deserialises the tree descriptor.
 *
 * @method browseVersion
 * @param  {Number} ordinal  Streams message ordinal
 * @return {Promise<Object>}  Deserialised tree descriptor
 */
Restore.prototype.browseVersion = function (ordinal) {
    var self = this;

    return this.streams.getMessage({
        streamName: this.folderId,
        ordinal: ordinal
    }).then(function (message) {
        if (!message || !message.content) {
            throw new Error('No manifest found at ordinal ' + ordinal);
        }
        return self.jets.get(message.content);
    }).then(function (encManifest) {
        var mk = self.sharedFolder.deriveManifestKey();
        var manifestBuf = self.sharedFolder.decrypt(encManifest, mk.key, mk.iv);

        // Deserialise (zlib-compressed JSON tree)
        var zlib = require('zlib');
        var json = zlib.inflateSync(manifestBuf);
        return JSON.parse(json.toString('utf8'));
    });
};

/**
 * Find a node in the manifest tree by relative path.
 *
 * @method _findNode
 * @private
 * @param  {Object} tree          Root tree node
 * @param  {String} relativePath  e.g. "docs/report.pdf"
 * @return {Object|null}
 */
Restore.prototype._findNode = function (tree, relativePath) {
    var parts = relativePath.replace(/^\/+|\/+$/g, '').split('/');
    var node  = tree;

    for (var i = 0; i < parts.length; i++) {
        if (!node.children) { return null; }
        var found = null;
        for (var j = 0; j < node.children.length; j++) {
            var childName = node.children[j].name.replace(/\/+$/, '');
            if (childName === parts[i]) {
                found = node.children[j];
                break;
            }
        }
        if (!found) { return null; }
        node = found;
    }
    return node;
};

/**
 * Restore a single file from the manifest tree.
 *
 * @method restoreFile
 * @param  {Object} manifestTree  From browseVersion()
 * @param  {String} relativePath  File path within the folder
 * @param  {String} destPath      Absolute path to write the restored file
 * @return {Promise}
 */
Restore.prototype.restoreFile = function (manifestTree, relativePath, destPath) {
    var self = this;
    var node = this._findNode(manifestTree, relativePath);

    if (!node) {
        return Promise.reject(new Error('File not found in manifest: ' + relativePath));
    }
    if (!node.chunks || !node.chunks.length) {
        return Promise.reject(new Error('No chunks for file: ' + relativePath));
    }

    var fileKey    = this.sharedFolder.deriveKey(relativePath);
    var totalBytes = node.size || 0;
    var restored   = 0;

    // Ensure the destination directory exists
    var destDir = pathLib.dirname(destPath);
    fs.mkdirSync(destDir, { recursive: true });

    // Fetch and decrypt each chunk sequentially to control memory
    var buffers = [];
    return node.chunks.reduce(function (chain, chunkCid, i) {
        return chain.then(function () {
            var ck = self.sharedFolder.deriveChunkKey(fileKey, i);
            return self.jets.get(chunkCid).then(function (encChunk) {
                var plainChunk = self.sharedFolder.decrypt(encChunk, ck.key, ck.iv);
                buffers.push(plainChunk);
                restored += plainChunk.length;
                self.emit('progress', {
                    file:          relativePath,
                    bytesRestored: restored,
                    totalBytes:    totalBytes
                });
            });
        });
    }, Promise.resolve()).then(function () {
        var fullBuf = Buffer.concat(buffers);
        fs.writeFileSync(destPath, fullBuf);
        return { path: destPath, size: fullBuf.length };
    });
};

/**
 * Restore all files under a directory path.
 *
 * @method restoreFolder
 * @param  {Object} manifestTree  From browseVersion()
 * @param  {String} relativePath  Directory path within the folder (e.g. "docs/")
 * @param  {String} destDir       Absolute path to write restored files into
 * @return {Promise<Array>}  [{path, size}] of restored files
 */
Restore.prototype.restoreFolder = function (manifestTree, relativePath, destDir) {
    var self  = this;
    var node  = relativePath
        ? this._findNode(manifestTree, relativePath)
        : manifestTree;

    if (!node) {
        return Promise.reject(new Error('Directory not found in manifest: ' + relativePath));
    }

    // Collect all leaf files under this node
    var files = [];
    _collectLeaves(node, '', files);

    var results = [];
    return files.reduce(function (chain, entry) {
        return chain.then(function () {
            var fullRelPath = relativePath
                ? relativePath.replace(/\/+$/, '') + '/' + entry.path
                : entry.path;
            var destPath = pathLib.join(destDir, entry.path);
            return self.restoreFile(manifestTree, fullRelPath, destPath)
                .then(function (result) { results.push(result); });
        });
    }, Promise.resolve()).then(function () {
        self.emit('complete', { files: results });
        return results;
    }).catch(function (err) {
        self.emit('error', err);
        throw err;
    });
};

/**
 * Preview a file without writing to disk.
 *
 * @method previewFile
 * @param  {Object} manifestTree  From browseVersion()
 * @param  {String} relativePath  File path within the folder
 * @return {Promise<Buffer>}  Decrypted file content
 */
Restore.prototype.previewFile = function (manifestTree, relativePath) {
    var self = this;
    var node = this._findNode(manifestTree, relativePath);

    if (!node) {
        return Promise.reject(new Error('File not found in manifest: ' + relativePath));
    }
    if (!node.chunks || !node.chunks.length) {
        return Promise.resolve(Buffer.alloc(0));
    }

    var fileKey = this.sharedFolder.deriveKey(relativePath);
    var buffers = [];

    return node.chunks.reduce(function (chain, chunkCid, i) {
        return chain.then(function () {
            var ck = self.sharedFolder.deriveChunkKey(fileKey, i);
            return self.jets.get(chunkCid).then(function (encChunk) {
                buffers.push(self.sharedFolder.decrypt(encChunk, ck.key, ck.iv));
            });
        });
    }, Promise.resolve()).then(function () {
        return Buffer.concat(buffers);
    });
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

function _collectLeaves(node, prefix, out) {
    if (!node.children || !node.children.length) {
        // Leaf — this is a file
        if (node.chunks) {
            out.push({ path: prefix + node.name, size: node.size || 0 });
        }
        return;
    }
    var dir = prefix + node.name;
    if (dir && !dir.endsWith('/')) { dir += '/'; }
    // Skip root-level empty name
    if (node.name === '' || node.name === '/') { dir = prefix; }

    for (var i = 0; i < node.children.length; i++) {
        _collectLeaves(node.children[i], dir, out);
    }
}

module.exports = Restore;
