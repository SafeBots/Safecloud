'use strict';
/**
 * Safecloud Storage — Archive backend
 *
 * Reads and writes `.safecloud` archive files: a single packed file
 * containing a Merkle tree of encrypted chunks with a cleartext tree
 * descriptor. Implements the standard storage backend interface (init,
 * get, has, put, list) plus three tree-navigation methods (tree,
 * resolve, subtreeCids) for Infrastructure integration.
 *
 * Archive format (v2):
 *
 *   ┌─────────────────────────────────┐
 *   │  Chunks (depth-first order)     │  contiguous per subtree
 *   │  ┌───────────┬───────────┐      │
 *   │  │ chunk 0   │ chunk 1   │ ...  │
 *   │  └───────────┴───────────┘      │
 *   ├─────────────────────────────────┤
 *   │  Tree descriptor (JSON, zlib)   │  cleartext structure
 *   ├─────────────────────────────────┤
 *   │  Footer (32 bytes)              │
 *   │  ┌────────────┬─────────────┐   │
 *   │  │ treeOffset │ treeSize    │   │
 *   │  │ (uint48)   │ (uint48)    │   │
 *   │  ├────────────┼─────────────┤   │
 *   │  │ chunkCount │ version     │   │
 *   │  │ (uint32)   │ (uint16)    │   │
 *   │  ├────────────┴─────────────┤   │
 *   │  │ magic: "SFCL" (4 bytes)  │   │
 *   │  └──────────────────────────┘   │
 *   └─────────────────────────────────┘
 *
 * Tree descriptor node:
 *   {
 *     name: "models/",
 *     cid:  "sha256hex",        // Merkle hash of this node
 *     size: 12345678,           // total bytes under this subtree
 *     chunkCount: 42,           // total chunks under this subtree
 *     offset: 0,                // byte offset in archive of first chunk
 *     length: 12345678,         // byte length of all chunks in this subtree
 *     children: [ ... ]         // subdirectories and files
 *   }
 *
 * Leaf (file) nodes have no children but include:
 *   chunks: [ { cid, offset, size } ]
 *
 * Chunks are contiguous per depth-first walk, so extracting a subtree
 * reads one byte range: [node.offset, node.offset + node.length).
 *
 * Config keys (under Safecloud.storage.archive):
 *   archivePath  string  Path to the .safecloud file.
 *   writable     bool    Default false. When true, put() appends.
 *
 * @module Safecloud/Storage/Archive
 */

var fs   = require('fs');
var path = require('path');
var zlib = require('zlib');
var crypto = require('crypto');

var MAGIC   = Buffer.from('SFCL');
var VERSION = 2;
var FOOTER_SIZE = 32;

// ─── Archive Storage ─────────────────────────────────────────────────────────

var ArchiveStorage = {

    _path:     null,
    _fd:       null,
    _ready:    false,
    _writable: false,
    _tree:     null,       // parsed tree descriptor
    _cidIndex: null,       // cid → { offset, size }
    _cidList:  null,       // sorted CID list for list()

    // ── Standard interface ────────────────────────────────────────────────────

    /**
     * init(config)
     * Opens the archive file and reads the footer + tree descriptor.
     * @param {Object} config
     * @returns {Promise<void>}
     */
    init: function (config) {
        var self = this;
        return new Promise(function (resolve, reject) {
            if (!config || !config.archivePath) {
                return reject(new Error('Archive: archivePath required'));
            }

            self._path     = config.archivePath;
            self._writable = !!config.writable;

            // If the file doesn't exist yet and we're writable, start empty
            if (!fs.existsSync(self._path)) {
                if (self._writable) {
                    self._tree     = { name: '/', cid: null, size: 0, chunkCount: 0,
                                       offset: 0, length: 0, children: [] };
                    self._cidIndex = {};
                    self._cidList  = [];
                    self._ready    = true;
                    return resolve();
                }
                return reject(new Error('Archive: file not found: ' + self._path));
            }

            // Read footer
            var fd = fs.openSync(self._path, 'r');
            var stat = fs.fstatSync(fd);
            if (stat.size < FOOTER_SIZE) {
                fs.closeSync(fd);
                return reject(new Error('Archive: file too small'));
            }

            var footer = Buffer.alloc(FOOTER_SIZE);
            fs.readSync(fd, footer, 0, FOOTER_SIZE, stat.size - FOOTER_SIZE);

            // Verify magic
            if (footer.compare(MAGIC, 0, 4, FOOTER_SIZE - 4, FOOTER_SIZE) !== 0) {
                // Try reading as flat v1 (no magic — just a directory of chunks)
                fs.closeSync(fd);
                return self._initFlatV1(config).then(resolve, reject);
            }

            var version    = footer.readUInt16BE(FOOTER_SIZE - 6);
            var chunkCount = footer.readUInt32BE(FOOTER_SIZE - 10);
            var treeSize   = _readUint48(footer, FOOTER_SIZE - 16);
            var treeOffset = _readUint48(footer, FOOTER_SIZE - 22);

            if (version !== VERSION) {
                fs.closeSync(fd);
                return reject(new Error('Archive: unsupported version ' + version));
            }

            // Read tree descriptor
            var treeBuf = Buffer.alloc(treeSize);
            fs.readSync(fd, treeBuf, 0, treeSize, treeOffset);
            fs.closeSync(fd);

            // Decompress
            zlib.inflate(treeBuf, function (err, jsonBuf) {
                if (err) return reject(new Error('Archive: tree decompression failed: ' + err.message));

                try {
                    self._tree = JSON.parse(jsonBuf.toString('utf8'));
                } catch (e) {
                    return reject(new Error('Archive: tree JSON parse failed'));
                }

                // Build CID index from the tree
                self._cidIndex = {};
                self._cidList  = [];
                _walkTree(self._tree, self._cidIndex, self._cidList);
                self._cidList.sort();

                self._ready = true;
                resolve();
            });
        });
    },

    /**
     * Fallback: read a flat v1 archive (directory of shard/cid.bin files).
     * @private
     */
    _initFlatV1: function (config) {
        var self = this;
        return new Promise(function (resolve, reject) {
            // Check if it's a directory (flat v1)
            var stat;
            try { stat = fs.statSync(self._path); } catch (e) {
                return reject(new Error('Archive: cannot stat ' + self._path));
            }

            if (stat.isDirectory()) {
                // Flat v1: directory of shard/cid.bin
                self._tree     = null;
                self._cidIndex = null;
                self._cidList  = null;
                self._flatDir  = self._path;
                self._ready    = true;
                return resolve();
            }
            reject(new Error('Archive: unrecognized format'));
        });
    },

    /**
     * get(cid) → Buffer|null
     * Verifies SHA-256(bytes) === cid (fail-closed on disk corruption or tamper).
     */
    get: function (cid) {
        var self = this;
        return new Promise(function (resolve, reject) {
            if (!self._ready) return reject(new Error('Archive: not initialised'));

            function _verifyAndResolve(data) {
                if (!data) return resolve(null);
                var actual = crypto.createHash('sha256').update(data).digest('hex');
                if (actual !== cid) {
                    return reject(new Error('Archive: CID integrity mismatch for ' + cid + ' (got ' + actual + ')'));
                }
                resolve(data);
            }

            // Flat v1 fallback
            if (self._flatDir) {
                var flatPath = path.join(self._flatDir, cid.slice(0, 2), cid + '.bin');
                fs.readFile(flatPath, function (err, data) {
                    if (err) return resolve(null);
                    _verifyAndResolve(data);
                });
                return;
            }

            var entry = self._cidIndex[cid];
            if (!entry) return resolve(null);

            var buf = Buffer.alloc(entry.size);
            var fd  = fs.openSync(self._path, 'r');
            fs.readSync(fd, buf, 0, entry.size, entry.offset);
            fs.closeSync(fd);
            _verifyAndResolve(buf);
        });
    },

    /**
     * has(cid) → boolean
     */
    has: function (cid) {
        var self = this;
        return new Promise(function (resolve, reject) {
            if (!self._ready) return reject(new Error('Archive: not initialised'));
            if (self._flatDir) {
                fs.access(path.join(self._flatDir, cid.slice(0, 2), cid + '.bin'),
                    fs.constants.F_OK, function (err) { resolve(!err); });
                return;
            }
            resolve(!!self._cidIndex[cid]);
        });
    },

    /**
     * put(cid, buf) — only works when writable. Appends to an in-memory
     * buffer; call finalize() to write the archive to disk.
     */
    put: function (cid, buf) {
        var self = this;
        return new Promise(function (resolve, reject) {
            if (!self._ready) return reject(new Error('Archive: not initialised'));
            if (!self._writable) return reject(new Error('Archive: read-only'));
            // Store in pending writes — finalize() packs them
            if (!self._pending) self._pending = [];
            self._pending.push({ cid: cid, data: buf });
            resolve();
        });
    },

    /**
     * list(prefix) → string[]
     */
    list: function (prefix) {
        var self = this;
        prefix = prefix || '';
        return new Promise(function (resolve, reject) {
            if (!self._ready) return reject(new Error('Archive: not initialised'));

            if (self._flatDir) {
                // Scan shard dirs
                var results = [];
                try {
                    var shards = fs.readdirSync(self._flatDir);
                    shards.forEach(function (shard) {
                        if (shard.length !== 2) return;
                        if (prefix.length >= 2 && shard !== prefix.slice(0, 2)) return;
                        var files = fs.readdirSync(path.join(self._flatDir, shard));
                        files.forEach(function (f) {
                            var cid = f.replace('.bin', '');
                            if (!prefix || cid.startsWith(prefix)) results.push(cid);
                        });
                    });
                } catch (e) {}
                return resolve(results);
            }

            if (!prefix) return resolve(self._cidList.slice());
            resolve(self._cidList.filter(function (c) { return c.startsWith(prefix); }));
        });
    },

    // ── Tree navigation (new for Infrastructure) ─────────────────────────────

    /**
     * tree() → the full tree descriptor (cleartext). Shows what's in the
     * archive without decrypting: filenames, sizes, chunk counts, subtree CIDs.
     * @returns {Promise<Object>}
     */
    tree: function () {
        var self = this;
        return new Promise(function (resolve, reject) {
            if (!self._ready) return reject(new Error('Archive: not initialised'));
            if (!self._tree) return reject(new Error('Archive: flat v1 has no tree'));
            resolve(self._tree);
        });
    },

    /**
     * resolve(path) → look up a node by path.
     * Returns { cid, size, chunkCount, offset, length, children? }
     * @param {string} nodePath  e.g. "models/llama-3-70b/"
     * @returns {Promise<Object|null>}
     */
    resolve: function (nodePath) {
        var self = this;
        return new Promise(function (resolve, reject) {
            if (!self._ready) return reject(new Error('Archive: not initialised'));
            if (!self._tree) return reject(new Error('Archive: flat v1 has no tree'));
            var node = _findNode(self._tree, nodePath);
            if (!node) return resolve(null);
            resolve({
                cid:        node.cid,
                size:       node.size,
                chunkCount: node.chunkCount,
                offset:     node.offset,
                length:     node.length,
                children:   node.children
                    ? node.children.map(function (c) { return c.name; })
                    : undefined
            });
        });
    },

    /**
     * subtreeCids(path) → all CIDs under a subtree (depth-first).
     * @param {string} nodePath
     * @returns {Promise<string[]>}
     */
    subtreeCids: function (nodePath) {
        var self = this;
        return new Promise(function (resolve, reject) {
            if (!self._ready) return reject(new Error('Archive: not initialised'));
            if (!self._tree) return reject(new Error('Archive: flat v1 has no tree'));
            var node = _findNode(self._tree, nodePath);
            if (!node) return resolve([]);
            var cids = [];
            _collectCids(node, cids);
            resolve(cids);
        });
    },

    /**
     * subtreeRange(path) → byte range [offset, offset+length) for HTTP
     * range requests on a CDN-hosted archive.
     * @param {string} nodePath
     * @returns {Promise<{offset:number, length:number}|null>}
     */
    subtreeRange: function (nodePath) {
        var self = this;
        return new Promise(function (resolve, reject) {
            if (!self._ready) return reject(new Error('Archive: not initialised'));
            if (!self._tree) return reject(new Error('Archive: flat v1 has no tree'));
            var node = _findNode(self._tree, nodePath);
            if (!node) return resolve(null);
            resolve({ offset: node.offset, length: node.length });
        });
    }
};

// ─── Tree helpers ────────────────────────────────────────────────────────────

/**
 * Walk the tree and build a CID → {offset, size} index.
 */
function _walkTree(node, index, cidList) {
    if (node.chunks) {
        // Leaf node (file)
        node.chunks.forEach(function (c) {
            index[c.cid] = { offset: c.offset, size: c.size };
            cidList.push(c.cid);
        });
    }
    if (node.children) {
        node.children.forEach(function (child) {
            _walkTree(child, index, cidList);
        });
    }
}

/**
 * Find a node by path (e.g. "models/llama-3-70b/").
 */
function _findNode(root, nodePath) {
    if (!nodePath || nodePath === '/' || nodePath === '') return root;

    var segments = nodePath.replace(/^\/+|\/+$/g, '').split('/');
    var current  = root;

    for (var i = 0; i < segments.length; i++) {
        if (!current.children) return null;
        var seg   = segments[i];
        var found = null;
        for (var j = 0; j < current.children.length; j++) {
            var childName = current.children[j].name.replace(/\/+$/, '');
            if (childName === seg) {
                found = current.children[j];
                break;
            }
        }
        if (!found) return null;
        current = found;
    }
    return current;
}

/**
 * Collect all CIDs under a node (depth-first).
 */
function _collectCids(node, cids) {
    if (node.chunks) {
        node.chunks.forEach(function (c) { cids.push(c.cid); });
    }
    if (node.children) {
        node.children.forEach(function (child) { _collectCids(child, cids); });
    }
}

/**
 * Read a 48-bit unsigned integer (big-endian) from a buffer.
 */
function _readUint48(buf, offset) {
    return buf.readUIntBE(offset, 6);
}

/**
 * Write a 48-bit unsigned integer (big-endian) to a buffer.
 */
function _writeUint48(buf, value, offset) {
    buf.writeUIntBE(value, offset, 6);
}

// ─── Exports ─────────────────────────────────────────────────────────────────

module.exports = ArchiveStorage;
