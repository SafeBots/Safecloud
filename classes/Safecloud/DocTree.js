'use strict';
/**
 * DocTree — CID-addressed hierarchical document model.
 *
 * Each mutation returns a new root CID. The tree is content-addressed:
 * directory CIDs are SHA-256 of serialized sorted children, file CIDs
 * are SHA-256 of their content. Snapshots persist the full tree to a
 * CIDStore and can be loaded back.
 *
 * Works server-side (Node) and browser-side (pure JS, only needs
 * crypto for SHA-256).
 *
 * @module Safecloud/DocTree
 */

var crypto = require('crypto');

// ─── Helpers ────────────────────────────────────────────────────────────────

function _sha256(data) {
    if (typeof data === 'string') { data = Buffer.from(data, 'utf8'); }
    return crypto.createHash('sha256').update(data).digest('hex');
}

function _splitPath(p) {
    return p.replace(/^\/+/, '').replace(/\/+$/, '').split('/').filter(function (s) { return s.length > 0; });
}

function _sortChildren(children) {
    children.sort(function (a, b) {
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
}

function _computeDirCid(node) {
    var childData = node.children.map(function (c) {
        return { name: c.name, cid: c.cid, size: c.size, type: c.type };
    });
    _sortChildren(childData);
    return _sha256(JSON.stringify(childData));
}

function _recomputeCids(node) {
    if (node.type === 'file') {
        // file CID already set from content
        return;
    }
    for (var i = 0; i < node.children.length; i++) {
        _recomputeCids(node.children[i]);
    }
    _sortChildren(node.children);
    node.cid = _computeDirCid(node);
    node.size = 0;
    for (var j = 0; j < node.children.length; j++) {
        node.size += node.children[j].size;
    }
}

// ─── MemoryStore (default CIDStore fallback) ────────────────────────────────

function MemoryStore() {
    this._data = {};
}

MemoryStore.prototype.put = function (buf) {
    var cid = _sha256(buf);
    this._data[cid] = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    return Promise.resolve(cid);
};

MemoryStore.prototype.get = function (cid) {
    var d = this._data[cid] || null;
    return Promise.resolve(d);
};

MemoryStore.prototype.has = function (cid) {
    return Promise.resolve(!!this._data[cid]);
};

// ─── DocTree ────────────────────────────────────────────────────────────────

/**
 * @class DocTree
 * @param {Object} [options]
 * @param {Object} [options.cidStore]  CIDStore instance (defaults to in-memory)
 */
function DocTree(options) {
    options = options || {};
    this._store = options.cidStore || new MemoryStore();
    this._root = { name: 'root', cid: null, size: 0, type: 'dir', children: [] };
    this._contentMap = {}; // cid → Buffer (in-memory content cache)
    this.history = [];
    this._accessCount = 0; // for diff efficiency testing
    _recomputeCids(this._root);
}

/**
 * Get the current root CID.
 * @return {string}
 */
DocTree.prototype.rootCid = function () {
    return this._root.cid;
};

/**
 * Put a file at the given path. Creates intermediate directories.
 * @param {string}  filePath   e.g. "docs/readme.md"
 * @param {Buffer|string} content
 * @param {Object}  [metadata]
 * @return {string} new root CID
 */
DocTree.prototype.put = function (filePath, content, metadata) {
    var parts = _splitPath(filePath);
    if (!parts.length) { throw new Error('DocTree.put: empty path'); }

    var buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    var contentCid = _sha256(buf);

    // Store content
    this._contentMap[contentCid] = buf;

    // Navigate/create directories
    var node = this._root;
    for (var d = 0; d < parts.length - 1; d++) {
        var dirName = parts[d];
        var found = null;
        for (var c = 0; c < node.children.length; c++) {
            if (node.children[c].name === dirName && node.children[c].type === 'dir') {
                found = node.children[c];
                break;
            }
        }
        if (!found) {
            found = { name: dirName, cid: null, size: 0, type: 'dir', children: [] };
            node.children.push(found);
        }
        node = found;
    }

    // Create or update file
    var fileName = parts[parts.length - 1];
    var existingIdx = -1;
    for (var f = 0; f < node.children.length; f++) {
        if (node.children[f].name === fileName && node.children[f].type === 'file') {
            existingIdx = f;
            break;
        }
    }

    var fileNode = {
        name: fileName,
        cid: contentCid,
        size: buf.length,
        type: 'file',
        content: contentCid,
        metadata: metadata || null
    };

    if (existingIdx >= 0) {
        node.children[existingIdx] = fileNode;
    } else {
        node.children.push(fileNode);
    }

    _recomputeCids(this._root);
    return this._root.cid;
};

/**
 * Get a file at the given path.
 * @param {string} filePath
 * @return {Object|null} { content: Buffer, metadata, cid, size }
 */
DocTree.prototype.get = function (filePath) {
    var parts = _splitPath(filePath);
    if (!parts.length) { return null; }

    var node = this._root;
    for (var i = 0; i < parts.length; i++) {
        if (!node.children) { return null; }
        var target = parts[i];
        var found = null;
        for (var c = 0; c < node.children.length; c++) {
            if (node.children[c].name === target) {
                found = node.children[c];
                break;
            }
        }
        if (!found) { return null; }
        node = found;
    }

    if (node.type !== 'file') { return null; }

    return {
        content: this._contentMap[node.content] || null,
        metadata: node.metadata || null,
        cid: node.cid,
        size: node.size
    };
};

/**
 * Delete a file at the given path.
 * @param {string} filePath
 * @return {string} new root CID
 */
DocTree.prototype.delete = function (filePath) {
    var parts = _splitPath(filePath);
    if (!parts.length) { throw new Error('DocTree.delete: empty path'); }

    var node = this._root;
    var parentStack = [];

    for (var i = 0; i < parts.length - 1; i++) {
        if (!node.children) { return this._root.cid; } // path doesn't exist
        var found = null;
        for (var c = 0; c < node.children.length; c++) {
            if (node.children[c].name === parts[i]) {
                found = node.children[c];
                break;
            }
        }
        if (!found) { return this._root.cid; }
        parentStack.push(node);
        node = found;
    }

    if (!node.children) { return this._root.cid; }

    var target = parts[parts.length - 1];
    var idx = -1;
    for (var j = 0; j < node.children.length; j++) {
        if (node.children[j].name === target) {
            idx = j;
            break;
        }
    }

    if (idx < 0) { return this._root.cid; }

    node.children.splice(idx, 1);

    // Clean up empty directories
    for (var k = parentStack.length - 1; k >= 0; k--) {
        var parent = parentStack[k];
        var child = (k === parentStack.length - 1) ? node : parentStack[k + 1];
        if (child.type === 'dir' && child.children.length === 0) {
            var ci = -1;
            for (var m = 0; m < parent.children.length; m++) {
                if (parent.children[m] === child) { ci = m; break; }
            }
            if (ci >= 0) { parent.children.splice(ci, 1); }
        }
    }

    _recomputeCids(this._root);
    return this._root.cid;
};

/**
 * List children of a directory.
 * @param {string} [dirPath]  defaults to root
 * @return {Array} [{ name, cid, size, type }]
 */
DocTree.prototype.list = function (dirPath) {
    var node = this._root;

    if (dirPath) {
        var parts = _splitPath(dirPath);
        for (var i = 0; i < parts.length; i++) {
            if (!node.children) { return []; }
            var found = null;
            for (var c = 0; c < node.children.length; c++) {
                if (node.children[c].name === parts[i]) {
                    found = node.children[c];
                    break;
                }
            }
            if (!found) { return []; }
            node = found;
        }
    }

    if (node.type !== 'dir' || !node.children) { return []; }

    return node.children.map(function (child) {
        return { name: child.name, cid: child.cid, size: child.size, type: child.type };
    });
};

/**
 * Walk all leaf nodes, calling fn(path, node) for each.
 * @param {Function} fn
 */
DocTree.prototype.walk = function (fn) {
    _walkNode(this._root, '', fn);
};

function _walkNode(node, prefix, fn) {
    if (node.type === 'file') {
        fn(prefix + node.name, node);
        return;
    }
    var dir = node.name === 'root' ? prefix : prefix + node.name + '/';
    for (var i = 0; i < node.children.length; i++) {
        _walkNode(node.children[i], dir, fn);
    }
}

/**
 * Persist the current tree as a snapshot in the CIDStore.
 * @return {Promise<string>} root CID of the snapshot
 */
DocTree.prototype.snapshot = function () {
    var self = this;
    var serialized = JSON.stringify(this._root);
    var buf = Buffer.from(serialized, 'utf8');

    return this._store.put(buf).then(function (cid) {
        // Also store all file contents
        var contentCids = Object.keys(self._contentMap);
        var storePromises = contentCids.map(function (k) {
            return self._store.put(self._contentMap[k]);
        });
        return Promise.all(storePromises).then(function () {
            self.history.push({ cid: cid, timestamp: Date.now() });
            return cid;
        });
    });
};

/**
 * Load a DocTree from a snapshot CID.
 * @param {string} cid
 * @param {Object} cidStore
 * @return {Promise<DocTree>}
 */
DocTree.load = function (cid, cidStore) {
    return cidStore.get(cid).then(function (buf) {
        if (!buf) { throw new Error('DocTree.load: snapshot not found: ' + cid); }
        var tree = JSON.parse(buf.toString('utf8'));
        var dt = new DocTree({ cidStore: cidStore });
        dt._root = tree;

        // Load file contents from store
        var contentCids = [];
        dt.walk(function (path, node) {
            if (node.content) { contentCids.push(node.content); }
        });

        var loadPromises = contentCids.map(function (contentCid) {
            return cidStore.get(contentCid).then(function (data) {
                if (data) { dt._contentMap[contentCid] = data; }
            });
        });

        return Promise.all(loadPromises).then(function () {
            return dt;
        });
    });
};

/**
 * Diff this tree against another tree.
 * Only descends into subtrees where CIDs differ.
 * @param {DocTree} otherTree
 * @return {Object} { added: [path], modified: [path], removed: [path] }
 */
DocTree.prototype.diff = function (otherTree) {
    var result = { added: [], modified: [], removed: [] };
    this._accessCount = 0;
    otherTree._accessCount = 0;
    _diffNodes(this._root, otherTree._root, '', result, this, otherTree);
    return result;
};

function _diffNodes(oldNode, newNode, prefix, result, oldTree, newTree) {
    oldTree._accessCount++;
    newTree._accessCount++;

    // Both null — nothing
    if (!oldNode && !newNode) { return; }

    // Added
    if (!oldNode && newNode) {
        if (newNode.type === 'file') {
            result.added.push(prefix + newNode.name);
        } else {
            var dir = newNode.name === 'root' ? prefix : prefix + newNode.name + '/';
            for (var a = 0; a < newNode.children.length; a++) {
                _diffNodes(null, newNode.children[a], dir, result, oldTree, newTree);
            }
        }
        return;
    }

    // Removed
    if (oldNode && !newNode) {
        if (oldNode.type === 'file') {
            result.removed.push(prefix + oldNode.name);
        } else {
            var dir2 = oldNode.name === 'root' ? prefix : prefix + oldNode.name + '/';
            for (var r = 0; r < oldNode.children.length; r++) {
                _diffNodes(oldNode.children[r], null, dir2, result, oldTree, newTree);
            }
        }
        return;
    }

    // Same CID — skip entire subtree
    if (oldNode.cid === newNode.cid) {
        return;
    }

    // Both files, different CID — modified
    if (oldNode.type === 'file' && newNode.type === 'file') {
        result.modified.push(prefix + newNode.name);
        return;
    }

    // Type changed
    if (oldNode.type !== newNode.type) {
        if (oldNode.type === 'file') { result.removed.push(prefix + oldNode.name); }
        else {
            var dir3 = oldNode.name === 'root' ? prefix : prefix + oldNode.name + '/';
            for (var t1 = 0; t1 < oldNode.children.length; t1++) {
                _diffNodes(oldNode.children[t1], null, dir3, result, oldTree, newTree);
            }
        }
        if (newNode.type === 'file') { result.added.push(prefix + newNode.name); }
        else {
            var dir4 = newNode.name === 'root' ? prefix : prefix + newNode.name + '/';
            for (var t2 = 0; t2 < newNode.children.length; t2++) {
                _diffNodes(null, newNode.children[t2], dir4, result, oldTree, newTree);
            }
        }
        return;
    }

    // Both dirs, different CID — descend
    var dirPrefix = oldNode.name === 'root' ? prefix : prefix + oldNode.name + '/';

    // Build maps for quick lookup
    var oldMap = {};
    for (var oi = 0; oi < oldNode.children.length; oi++) {
        oldMap[oldNode.children[oi].name] = oldNode.children[oi];
    }
    var newMap = {};
    for (var ni = 0; ni < newNode.children.length; ni++) {
        newMap[newNode.children[ni].name] = newNode.children[ni];
    }

    // Check all in new
    var newNames = Object.keys(newMap);
    for (var n = 0; n < newNames.length; n++) {
        var name = newNames[n];
        _diffNodes(oldMap[name] || null, newMap[name], dirPrefix, result, oldTree, newTree);
    }

    // Check removed (in old but not in new)
    var oldNames = Object.keys(oldMap);
    for (var o = 0; o < oldNames.length; o++) {
        if (!newMap[oldNames[o]]) {
            _diffNodes(oldMap[oldNames[o]], null, dirPrefix, result, oldTree, newTree);
        }
    }
}

/**
 * Get the access count from the last diff (for efficiency testing).
 * @return {number}
 */
DocTree.prototype.getAccessCount = function () {
    return this._accessCount;
};

// Export MemoryStore for testing
DocTree.MemoryStore = MemoryStore;

module.exports = DocTree;
