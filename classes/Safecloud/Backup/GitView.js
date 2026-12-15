'use strict';
/**
 * Safecloud/Backup/GitView — Read-only git materialization from IPLD trees.
 *
 * Materializes git objects on demand from Safecloud's IPLD manifest:
 *   Streams message  → git commit
 *   IPLD directory   → git tree
 *   File leaf chunks → git blob
 *
 * Used by bin/git-remote-safecloud.js to serve backup history to any git client.
 *
 * @module Safecloud/Backup/GitView
 */

var crypto = require('crypto');
var zlib   = require('zlib');

var GitView = {

    // ── Object construction ──────────────────────────────────────────────────

    /**
     * Streams message → git commit object content (not wrapped with header yet).
     * @param {object} message  { ordinal, timestamp, deviceId, manifestCid, parentCommitSha }
     * @param {string} treeSha  hex SHA-1 of the materialized tree object
     * @returns {Buffer} raw commit object content
     */
    commitFromMessage: function (message, treeSha) {
        var ts = message.timestamp;
        if (typeof ts === 'string') {
            ts = Math.floor(new Date(ts).getTime() / 1000);
        } else if (typeof ts === 'number' && ts > 1e12) {
            ts = Math.floor(ts / 1000);
        }
        var author = (message.deviceId || 'safecloud') + ' <safecloud@local>';
        var lines = [];
        lines.push('tree ' + treeSha);
        if (message.parentCommitSha) {
            lines.push('parent ' + message.parentCommitSha);
        }
        lines.push('author ' + author + ' ' + ts + ' +0000');
        lines.push('committer ' + author + ' ' + ts + ' +0000');
        lines.push('');
        lines.push('Safecloud sync ordinal #' + message.ordinal);
        if (message.manifestCid) {
            lines.push('');
            lines.push('manifest: ' + message.manifestCid);
        }
        return Buffer.from(lines.join('\n') + '\n');
    },

    /**
     * IPLD directory node → git tree object content.
     * Git tree format: repeated entries of "<mode> <name>\0<20-byte sha>"
     * Entries MUST be sorted by name (byte order).
     * @param {object} manifestNode  { name, cid, children: [...] }
     * @param {object} shaMap        name → { sha: hex string, isDir: bool }
     * @returns {Buffer} raw tree object content (no header)
     */
    treeFromManifest: function (manifestNode, shaMap) {
        var children = manifestNode.children || [];
        // Sort entries by name (git requires byte-order sort)
        var sorted = children.slice().sort(function (a, b) {
            // Git compares UTF-8 bytes with a virtual trailing slash for
            // directories (so "a.txt" sorts before the tree "a").
            function bytes(entry) {
                var dir = entry.children || entry.name.endsWith('/');
                return Buffer.from(entry.name.replace(/\/$/, '') + (dir ? '/' : ''));
            }
            return Buffer.compare(bytes(a), bytes(b));
        });

        var buffers = [];
        for (var i = 0; i < sorted.length; i++) {
            var child = sorted[i];
            var isDir = !!(child.children || child.name.slice(-1) === '/');
            var cleanName = child.name.replace(/\/$/, '');
            var mode = isDir ? '40000' : '100644';
            var entry = shaMap[cleanName] || shaMap[child.name];
            if (!entry || !entry.sha) {
                continue; // skip entries without materialized sha
            }
            var shaBytes = Buffer.from(entry.sha, 'hex');
            var header = Buffer.from(mode + ' ' + cleanName + '\0');
            buffers.push(header);
            buffers.push(shaBytes);
        }
        return Buffer.concat(buffers);
    },

    /**
     * Fetch chunks for a file leaf, decrypt, concatenate → git blob content.
     * @param {object} fileNode      { name, chunks: [{ cid, offset, size }] }
     * @param {object} jets          { get: async function(cid) → Buffer }
     * @param {object} sharedFolder  { decrypt: function(buf, key, iv) → Buffer, deriveChunkKey: function(fileKey, index) → {key, iv} }
     * @param {Buffer} fileKey       HKDF-derived file encryption key
     * @returns {Promise<Buffer>} decrypted file content
     */
    blobFromFile: async function (fileNode, jets, sharedFolder, fileKey) {
        var chunks = fileNode.chunks || [];
        var parts = [];
        for (var i = 0; i < chunks.length; i++) {
            var chunkData = await jets.get(chunks[i].cid);
            if (!chunkData) {
                throw new Error('Chunk not found: ' + chunks[i].cid);
            }
            if (sharedFolder && fileKey) {
                var ck = sharedFolder.deriveChunkKey(fileKey, i);
                chunkData = sharedFolder.decrypt(chunkData, ck.key, ck.iv);
            }
            parts.push(chunkData);
        }
        return Buffer.concat(parts);
    },

    // ── Hashing and formatting ───────────────────────────────────────────────

    /**
     * Compute the SHA-1 hash of a git object.
     * Git hashes the header "<type> <size>\0" prepended to the content.
     * @param {string} type     'commit', 'tree', or 'blob'
     * @param {Buffer} content  raw object content
     * @returns {string} hex SHA-1
     */
    computeSha: function (type, content) {
        var header = Buffer.from(type + ' ' + content.length + '\0');
        var full = Buffer.concat([header, content]);
        return crypto.createHash('sha1').update(full).digest('hex');
    },

    /**
     * Format a git object as a loose object file (zlib compressed).
     * @param {string} type     'commit', 'tree', or 'blob'
     * @param {Buffer} content  raw object content
     * @returns {Buffer} zlib-compressed loose object
     */
    formatObject: function (type, content) {
        var header = Buffer.from(type + ' ' + content.length + '\0');
        var full = Buffer.concat([header, content]);
        return zlib.deflateSync(full);
    },

    // ── High-level operations ────────────────────────────────────────────────

    /**
     * List all Streams messages for a folder as commit metadata.
     * @param {object} streamsClient  { getMessages: async function(folderId) → [{ordinal, timestamp, deviceId, content (manifestCid), instructions}] }
     * @param {string} folderId
     * @returns {Promise<Array>} ordered array of { ordinal, timestamp, deviceId, manifestCid }
     */
    listCommits: async function (streamsClient, folderId) {
        var messages = await streamsClient.getMessages(folderId);
        // Filter to sync/update messages only
        var syncMessages = messages.filter(function (m) {
            return m.type === 'Safecloud/sync/update';
        });
        // Sort by ordinal ascending
        syncMessages.sort(function (a, b) {
            return a.ordinal - b.ordinal;
        });
        return syncMessages.map(function (m) {
            return {
                ordinal: m.ordinal,
                timestamp: m.timestamp || m.insertedTime,
                deviceId: m.byDeviceId || m.deviceId || 'unknown',
                manifestCid: m.content || m.manifestCid
            };
        });
    },

    /**
     * Compare two manifests and return changed paths.
     * @param {object} manifestA  { children: [...] } — IPLD tree
     * @param {object} manifestB  { children: [...] } — IPLD tree
     * @returns {{ added: string[], modified: string[], removed: string[] }}
     */
    diffCommits: function (manifestA, manifestB) {
        var mapA = GitView._flattenManifest(manifestA, '');
        var mapB = GitView._flattenManifest(manifestB, '');
        var added = [];
        var modified = [];
        var removed = [];

        var pathsA = Object.keys(mapA);
        var pathsB = Object.keys(mapB);

        for (var i = 0; i < pathsB.length; i++) {
            var p = pathsB[i];
            if (!mapA[p]) {
                added.push(p);
            } else if (mapA[p] !== mapB[p]) {
                modified.push(p);
            }
        }
        for (var j = 0; j < pathsA.length; j++) {
            var q = pathsA[j];
            if (!mapB[q]) {
                removed.push(q);
            }
        }
        return { added: added, modified: modified, removed: removed };
    },

    /**
     * Write a minimal git packfile containing the given objects.
     * Pack format: "PACK" + version(4 bytes) + count(4 bytes) + objects + SHA-1 checksum
     * Each object: type+size varint + zlib-compressed data
     * @param {Array} objects  [{ type: 'commit'|'tree'|'blob', content: Buffer }]
     * @returns {Buffer} packfile
     */
    writePackfile: function (objects) {
        var typeMap = { commit: 1, tree: 2, blob: 3, tag: 4 };
        var header = Buffer.alloc(12);
        header.write('PACK', 0);
        header.writeUInt32BE(2, 4);         // version 2
        header.writeUInt32BE(objects.length, 8);

        var parts = [header];

        for (var i = 0; i < objects.length; i++) {
            var obj = objects[i];
            var typeNum = typeMap[obj.type] || 3;
            var size = obj.content.length;

            // Encode type+size as variable-length integer
            // First byte: MSB=continuation, bits 6-4=type, bits 3-0=size[3:0]
            var sizeVarints = [];
            var firstByte = (typeNum << 4) | (size & 0x0F);
            size = size >> 4;
            if (size > 0) {
                firstByte |= 0x80;
            }
            sizeVarints.push(firstByte);
            while (size > 0) {
                var b = size & 0x7F;
                size = size >> 7;
                if (size > 0) {
                    b |= 0x80;
                }
                sizeVarints.push(b);
            }
            parts.push(Buffer.from(sizeVarints));

            // Zlib-compress the raw content
            var compressed = zlib.deflateSync(obj.content);
            parts.push(compressed);
        }

        var packData = Buffer.concat(parts);
        // Trailing SHA-1 checksum of everything before it
        var checksum = crypto.createHash('sha1').update(packData).digest();
        return Buffer.concat([packData, checksum]);
    },

    // ── Internal helpers ─────────────────────────────────────────────────────

    /**
     * Flatten an IPLD manifest tree into { path: cid } map.
     * @private
     */
    _flattenManifest: function (node, prefix) {
        var map = {};
        var children = node.children || [];
        for (var i = 0; i < children.length; i++) {
            var child = children[i];
            var cleanName = child.name.replace(/\/$/, '');
            var fullPath = prefix ? prefix + '/' + cleanName : cleanName;
            if (child.children) {
                // directory — recurse
                var sub = GitView._flattenManifest(child, fullPath);
                var subKeys = Object.keys(sub);
                for (var j = 0; j < subKeys.length; j++) {
                    map[subKeys[j]] = sub[subKeys[j]];
                }
            } else {
                // file leaf
                map[fullPath] = child.cid;
            }
        }
        return map;
    }
};

module.exports = GitView;
