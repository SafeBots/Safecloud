'use strict';
/**
 * Safecloud LocalArchiveResolver
 *
 * Resolves `safecloud:` URIs against locally-attached archives before
 * falling back to network fetch. Wraps the Archive storage backend.
 *
 * At boot, the Infrastructure script `safebox-discover-volumes` scans
 * attached block devices and well-known mount paths, then writes a
 * discovery manifest to /run/safebox/safecloud-volumes.json. This class
 * reads that manifest and uses Archive.js to serve chunks from local disk.
 *
 * Usage:
 *   var resolver = require('./LocalArchiveResolver');
 *   await resolver.init();
 *   if (await resolver.has(rootCid)) {
 *       var stream = await resolver.readFile(rootCid, 'model-00001.safetensors');
 *   }
 *
 * @module Safecloud/LocalArchiveResolver
 */

var fs   = require('fs');
var path = require('path');
var ArchiveStorage = require('./Storage/Archive');

// ── Constants ───────────────────────────────────────────────────────────────

var DISCOVERY_PATH = '/run/safebox/safecloud-volumes.json';

var WELL_KNOWN_PATHS = [
    '/mnt/safecloud',
    '/mnt/safecloud-models',
    '/mnt/safecloud-code',
    '/srv/safebox/volumes/safecloud',
    '/srv/safebox/volumes/models',
    '/srv/safebox/volumes/code'
];

var MARKER_FILE = '.safecloud-volume';

// ── URI parser ──────────────────────────────────────────────────────────────

/**
 * Parse a safecloud: URI into rootCid and relativePath.
 *
 * Format: safecloud:<rootCID>[/<relativePath>]
 *
 * @param {string} uri
 * @returns {{ rootCid: string, relativePath: string|null }}
 */
function parseUri(uri) {
    if (!uri || typeof uri !== 'string') {
        throw new Error('Invalid safecloud URI: ' + uri);
    }
    var body = uri;
    if (body.indexOf('safecloud:') === 0) {
        body = body.slice('safecloud:'.length);
    } else {
        throw new Error('Not a safecloud: URI: ' + uri);
    }

    var slashIdx = body.indexOf('/');
    if (slashIdx === -1) {
        return { rootCid: body, relativePath: null };
    }
    return {
        rootCid: body.slice(0, slashIdx),
        relativePath: body.slice(slashIdx + 1)
    };
}

// ── LocalArchiveResolver ────────────────────────────────────────────────────

var LocalArchiveResolver = {

    _archives: {},      // rootCid → ArchiveStorage instance
    _cidToRoot: {},     // any chunk CID → rootCid (for has() on individual chunks)
    _discovery: null,   // parsed discovery manifest
    _ready: false,

    /**
     * Initialize the resolver. Reads the discovery manifest and opens
     * all local archives.
     *
     * @param {Object} [opts]
     * @param {string} [opts.discoveryPath]  Override discovery manifest path
     * @param {string[]} [opts.archivePaths] Explicit archive paths (skips discovery)
     * @returns {Promise<void>}
     */
    init: function (opts) {
        var self = this;
        opts = opts || {};

        return new Promise(function (resolve, reject) {
            var paths = [];

            if (opts.archivePaths) {
                // Explicit paths — skip discovery
                paths = opts.archivePaths;
            } else {
                // Read discovery manifest
                var discoveryPath = opts.discoveryPath || DISCOVERY_PATH;
                try {
                    var raw = fs.readFileSync(discoveryPath, 'utf8');
                    self._discovery = JSON.parse(raw);
                    var vols = Array.isArray(self._discovery)
                        ? self._discovery
                        : (self._discovery && Array.isArray(self._discovery.volumes) ? self._discovery.volumes : []);
                    vols.forEach(function (v) {
                        if (v && v.archivePath) paths.push(v.archivePath);
                    });
                } catch (e) {
                    // No discovery manifest — scan well-known paths
                    WELL_KNOWN_PATHS.forEach(function (p) {
                        if (_isArchive(p)) paths.push(p);
                    });
                }
            }

            if (paths.length === 0) {
                self._ready = true;
                return resolve();
            }

            // Open each archive
            var pending = paths.length;
            var errors = [];

            paths.forEach(function (archivePath) {
                var archive = Object.create(ArchiveStorage);
                archive.init({ archivePath: archivePath }).then(function () {
                    // Get the tree to find the root CID
                    return archive.tree().then(function (tree) {
                        if (tree && tree.cid) {
                            self._archives[tree.cid] = archive;
                        }
                        // Index all chunk CIDs to this root
                        return archive.list().then(function (cids) {
                            cids.forEach(function (cid) {
                                self._cidToRoot[cid] = tree ? tree.cid : archivePath;
                            });
                        });
                    }).catch(function () {
                        // Flat v1 archive — no tree, index by path
                        return archive.list().then(function (cids) {
                            self._archives[archivePath] = archive;
                            cids.forEach(function (cid) {
                                self._cidToRoot[cid] = archivePath;
                            });
                        });
                    });
                }).then(function () {
                    if (--pending === 0) {
                        self._ready = true;
                        resolve();
                    }
                }).catch(function (err) {
                    errors.push(archivePath + ': ' + err.message);
                    if (--pending === 0) {
                        self._ready = true;
                        resolve(); // Partial init is OK — some archives may fail
                    }
                });
            });
        });
    },

    /**
     * Check if a root CID is available locally.
     * @param {string} rootCid
     * @returns {boolean}
     */
    has: function (rootCid) {
        return !!this._archives[rootCid];
    },

    /**
     * Check if a root CID is fully available (all chunks local).
     * Used by the volume loader to decide whether to ZFS-clone.
     * @param {string} rootCid
     * @returns {Promise<boolean>}
     */
    isComplete: function (rootCid) {
        var archive = this._archives[rootCid];
        if (!archive) return Promise.resolve(false);
        // If we have a tree, the archive is complete
        return archive.tree().then(function () {
            return true;
        }).catch(function () {
            return false;
        });
    },

    /**
     * Read a single chunk by CID from local archives.
     * @param {string} cid
     * @returns {Promise<Buffer|null>}
     */
    readChunk: function (cid) {
        var rootKey = this._cidToRoot[cid];
        if (!rootKey) return Promise.resolve(null);
        var archive = this._archives[rootKey];
        if (!archive) return Promise.resolve(null);
        return archive.get(cid);
    },

    /**
     * Read a file from a Merkle tree by root CID and relative path.
     * Returns the concatenated bytes of all leaf chunks under that path.
     *
     * @param {string} rootCid
     * @param {string} relativePath
     * @returns {Promise<Buffer|null>}
     */
    readFile: function (rootCid, relativePath) {
        var archive = this._archives[rootCid];
        if (!archive) return Promise.resolve(null);

        if (!relativePath) {
            // No path — return all chunks concatenated
            return archive.list().then(function (cids) {
                var bufs = [];
                var chain = Promise.resolve();
                cids.forEach(function (cid) {
                    chain = chain.then(function () {
                        return archive.get(cid).then(function (buf) {
                            if (buf) bufs.push(buf);
                        });
                    });
                });
                return chain.then(function () {
                    return bufs.length ? Buffer.concat(bufs) : null;
                });
            });
        }

        // Resolve path in the tree and read the subtree's chunks
        return archive.resolve(relativePath).then(function (node) {
            if (!node) return null;
            return archive.subtreeCids(relativePath).then(function (cids) {
                var bufs = [];
                var chain = Promise.resolve();
                cids.forEach(function (cid) {
                    chain = chain.then(function () {
                        return archive.get(cid).then(function (buf) {
                            if (buf) bufs.push(buf);
                        });
                    });
                });
                return chain.then(function () {
                    return bufs.length ? Buffer.concat(bufs) : null;
                });
            });
        });
    },

    /**
     * Get the byte range for a subtree within an archive file.
     * Used for HTTP Range requests and ZFS optimizations.
     *
     * @param {string} rootCid
     * @param {string} relativePath
     * @returns {Promise<{offset:number, length:number}|null>}
     */
    subtreeRange: function (rootCid, relativePath) {
        var archive = this._archives[rootCid];
        if (!archive) return Promise.resolve(null);
        return archive.subtreeRange(relativePath);
    },

    /**
     * Resolve a safecloud: URI to a readable buffer.
     * Tries local archives first, then network via jet.
     *
     * @param {string} uri            safecloud:<rootCID>[/<path>]
     * @param {Object} [opts]
     * @param {string} [opts.jetUrl]  Jet URL for network fallback
     * @returns {Promise<Buffer|null>}
     */
    resolve: function (uri, opts) {
        var parsed = parseUri(uri);
        var self = this;
        opts = opts || {};

        // Try local first
        if (self.has(parsed.rootCid)) {
            return self.readFile(parsed.rootCid, parsed.relativePath);
        }

        // Network fallback via jet
        if (opts.jetUrl) {
            return _networkFetch(opts.jetUrl, parsed.rootCid, parsed.relativePath);
        }

        return Promise.resolve(null);
    },

    /**
     * Get summary info for all loaded archives.
     * @returns {Object[]}
     */
    listArchives: function () {
        var self = this;
        return Object.keys(self._archives).map(function (key) {
            var a = self._archives[key];
            return {
                rootCid: key,
                path: a._path,
                ready: a._ready
            };
        });
    }
};

// ── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Check if a path is a Safecloud archive (v1 directory or v2 file).
 */
function _isArchive(p) {
    try {
        var stat = fs.statSync(p);
        if (stat.isDirectory()) {
            // v1: check for marker file
            return fs.existsSync(path.join(p, MARKER_FILE));
        }
        if (stat.isFile() && p.endsWith('.safecloud')) {
            // v2: check for SFCL magic in footer
            var fd = fs.openSync(p, 'r');
            var buf = Buffer.alloc(4);
            fs.readSync(fd, buf, 0, 4, stat.size - 4);
            fs.closeSync(fd);
            return buf.toString() === 'SFCL';
        }
    } catch (e) {}
    return false;
}

/**
 * Fetch content from the Safecloud network via a jet.
 * @param {string} jetUrl
 * @param {string} rootCid
 * @param {string|null} relativePath
 * @returns {Promise<Buffer|null>}
 */
function _networkFetch(jetUrl, rootCid, relativePath) {
    return new Promise(function (resolve, reject) {
        var url = jetUrl + '/Safecloud/content/' + rootCid;
        if (relativePath) url += '/' + relativePath;

        var mod = url.startsWith('https') ? require('https') : require('http');
        mod.get(url, function (res) {
            if (res.statusCode !== 200) {
                res.resume();
                return resolve(null);
            }
            var chunks = [];
            res.on('data', function (chunk) { chunks.push(chunk); });
            res.on('end', function () {
                resolve(Buffer.concat(chunks));
            });
        }).on('error', function () {
            resolve(null);
        });
    });
}

// ── Exports ─────────────────────────────────────────────────────────────────

module.exports = LocalArchiveResolver;
module.exports.parseUri = parseUri;
