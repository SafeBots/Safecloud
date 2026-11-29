'use strict';
/**
 * Safecloud Backup — Archive Manifest Builder
 *
 * Builds, serializes, deserializes, and diffs the tree descriptor that
 * maps a folder hierarchy to its content-addressed chunks.  The format
 * mirrors Archive.js v2 tree descriptors — a JSON tree compressed with
 * zlib — but is kept as a standalone module so the sync engine can work
 * with manifests without touching archive files on disk.
 *
 * Tree structure:
 *   {
 *     name: "root",
 *     cid:  "<sha256 of serialized children>",
 *     size: <total bytes>,
 *     children: [
 *       { name: "docs/", cid, size, children: [...] },   // directory
 *       { name: "file.txt", cid, size, chunks: [...] }   // leaf
 *     ]
 *   }
 *
 * Leaf (file) chunks: [ { cid: "hex", size: Number, originalSize: Number } ]
 *
 * @module Safecloud/Backup/Manifest
 */

var zlib   = require('zlib');
var crypto = require('crypto');

// ─── Manifest class ──────────────────────────────────────────────────────────

/**
 * @class Manifest
 * @constructor
 */
function Manifest() {
    this._tree = null;
}

/**
 * Build a tree descriptor from a flat list of file entries.
 *
 * @method build
 * @param  {Array} entries  Array of { path: String, cid: String, size: Number, chunks: Array }
 *   Each chunk: { cid: String, size: Number, originalSize: Number }
 * @return {Object}  The root tree node
 */
Manifest.prototype.build = function build(entries) {
    var root = { name: 'root', cid: null, size: 0, children: [] };

    for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        var parts = entry.path.replace(/^\/+/, '').split('/');
        var node  = root;

        // Walk/create intermediate directories
        for (var d = 0; d < parts.length - 1; d++) {
            var dirName = parts[d] + '/';
            var found   = null;
            for (var c = 0; c < node.children.length; c++) {
                if (node.children[c].name === dirName) {
                    found = node.children[c];
                    break;
                }
            }
            if (!found) {
                found = { name: dirName, cid: null, size: 0, children: [] };
                node.children.push(found);
            }
            node = found;
        }

        // Add the leaf (file)
        var leaf = {
            name:   parts[parts.length - 1],
            cid:    entry.cid,
            size:   entry.size,
            chunks: entry.chunks || []
        };
        if (entry.attributes) {
            leaf.attributes = entry.attributes;
        }
        node.children.push(leaf);
    }

    // Compute sizes and CIDs bottom-up
    _computeNode(root);
    this._tree = root;
    return root;
};

/**
 * Recursively compute size and CID for a node.
 * @private
 */
function _computeNode(node) {
    if (!node.children) {
        // Leaf — cid already set from entry
        return;
    }

    var totalSize = 0;
    // Sort children for deterministic CID
    node.children.sort(function (a, b) {
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });

    for (var i = 0; i < node.children.length; i++) {
        _computeNode(node.children[i]);
        totalSize += node.children[i].size;
    }

    node.size = totalSize;
    // CID of a directory is SHA-256 of its serialized children
    var childJson = JSON.stringify(node.children);
    node.cid = crypto.createHash('sha256').update(childJson).digest('hex');
}

/**
 * Serialize the tree to a zlib-compressed buffer.
 *
 * @method serialize
 * @return {Buffer}
 */
Manifest.prototype.serialize = function serialize() {
    if (!this._tree) {
        throw new Error('Manifest: no tree built yet — call build() first');
    }
    var json = JSON.stringify(this._tree);
    return zlib.deflateSync(Buffer.from(json));
};

/**
 * Deserialize a zlib-compressed buffer back into a tree.
 *
 * @method deserialize
 * @static
 * @param  {Buffer} buf  Compressed manifest
 * @return {Object}      Root tree node
 */
Manifest.deserialize = function deserialize(buf) {
    var json = zlib.inflateSync(buf).toString('utf8');
    var tree = JSON.parse(json);
    var m = new Manifest();
    m._tree = tree;
    return m;
};

/**
 * Get the current tree.
 * @method tree
 * @return {Object|null}
 */
Manifest.prototype.tree = function tree() {
    return this._tree;
};

/**
 * Diff two manifests to find added, modified, and removed files.
 *
 * @method diff
 * @static
 * @param  {Manifest|Object} oldManifest  Previous tree (or its root node)
 * @param  {Manifest|Object} newManifest  Current tree (or its root node)
 * @return {Object}  { added: String[], modified: String[], removed: String[] }
 */
Manifest.diff = function diff(oldManifest, newManifest) {
    var oldRoot = oldManifest._tree || oldManifest;
    var newRoot = newManifest._tree || newManifest;

    var oldFiles = Object.create(null);
    var newFiles = Object.create(null);

    _flattenTree(oldRoot, '', oldFiles);
    _flattenTree(newRoot, '', newFiles);

    var added    = [];
    var modified = [];
    var removed  = [];

    var newPaths = Object.keys(newFiles);
    for (var i = 0; i < newPaths.length; i++) {
        var p = newPaths[i];
        if (!oldFiles[p]) {
            added.push(p);
        } else if (oldFiles[p] !== newFiles[p]) {
            modified.push(p);
        }
    }

    var oldPaths = Object.keys(oldFiles);
    for (var j = 0; j < oldPaths.length; j++) {
        if (!newFiles[oldPaths[j]]) {
            removed.push(oldPaths[j]);
        }
    }

    return { added: added, modified: modified, removed: removed };
};

/**
 * Flatten a tree into a map of path → cid (leaf nodes only).
 * @private
 */
function _flattenTree(node, prefix, out) {
    if (!node.children) {
        // Leaf
        out[prefix + node.name] = node.cid;
        return;
    }
    var dir = node.name === 'root' ? prefix : prefix + node.name;
    for (var i = 0; i < node.children.length; i++) {
        _flattenTree(node.children[i], dir, out);
    }
}

/**
 * Walk the tree and call fn(path, node) for every leaf.
 *
 * @method walk
 * @param  {Function} fn  Called with (path, leafNode)
 */
Manifest.prototype.walk = function walk(fn) {
    if (!this._tree) { return; }
    _walkNode(this._tree, '', fn);
};

/**
 * @private
 */
function _walkNode(node, prefix, fn) {
    if (!node.children) {
        fn(prefix + node.name, node);
        return;
    }
    var dir = node.name === 'root' ? prefix : prefix + node.name;
    for (var i = 0; i < node.children.length; i++) {
        _walkNode(node.children[i], dir, fn);
    }
}

/**
 * Resolve a path in the tree, returning the node at that path.
 *
 * @method resolve
 * @param  {String} filePath  Relative path (e.g. "docs/readme.md")
 * @return {Object|null}  The node, or null if not found
 */
Manifest.prototype.resolve = function resolve(filePath) {
    if (!this._tree) { return null; }
    var parts = filePath.replace(/^\/+/, '').split('/');
    var node  = this._tree;

    for (var i = 0; i < parts.length; i++) {
        if (!node.children) { return null; }
        var target = (i < parts.length - 1) ? parts[i] + '/' : parts[i];
        var found  = null;
        for (var c = 0; c < node.children.length; c++) {
            if (node.children[c].name === target) {
                found = node.children[c];
                break;
            }
        }
        if (!found) { return null; }
        node = found;
    }

    return node;
};

/**
 * Set an arbitrary attribute on a file node in the tree.
 *
 * @method setFileAttribute
 * @param  {String} filePath  Relative path (e.g. "docs/readme.md")
 * @param  {String} key       Attribute name
 * @param  {*}      value     Attribute value (should be JSON-serialisable)
 * @return {Boolean}  true if the node was found and updated
 */
Manifest.prototype.setFileAttribute = function setFileAttribute(filePath, key, value) {
    var node = this.resolve(filePath);
    if (!node) { return false; }
    if (!node.attributes) { node.attributes = {}; }
    node.attributes[key] = value;
    return true;
};

/**
 * Get an attribute from a file node in the tree.
 *
 * @method getFileAttribute
 * @param  {String} filePath  Relative path
 * @param  {String} key       Attribute name
 * @return {*}  The attribute value, or undefined if not found
 */
Manifest.prototype.getFileAttribute = function getFileAttribute(filePath, key) {
    var node = this.resolve(filePath);
    if (!node || !node.attributes) { return undefined; }
    return node.attributes[key];
};

/**
 * Find the node at a given path.  Alias for resolve() used by VersionBridge.
 *
 * @method findNode
 * @param  {Object} tree      Root tree node (or pass null to use this._tree)
 * @param  {String} filePath  Relative path
 * @return {Object|null}
 */
Manifest.prototype.findNode = function findNode(tree, filePath) {
    if (arguments.length === 1) {
        // Called as findNode(filePath) — use internal tree
        filePath = tree;
        tree = this._tree;
    }
    if (!tree) { return null; }
    var parts = filePath.replace(/^\/+/, '').split('/');
    var node  = tree;

    for (var i = 0; i < parts.length; i++) {
        if (!node.children) { return null; }
        var target = (i < parts.length - 1) ? parts[i] + '/' : parts[i];
        var found  = null;
        for (var c = 0; c < node.children.length; c++) {
            if (node.children[c].name === target) {
                found = node.children[c];
                break;
            }
        }
        if (!found) { return null; }
        node = found;
    }

    return node;
};

module.exports = Manifest;
