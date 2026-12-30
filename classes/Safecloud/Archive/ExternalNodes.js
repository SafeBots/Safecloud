"use strict";
/* jshint node:true */
/**
 * Q.Safecloud.Archive.ExternalNodes — lazy CID references in tree descriptors.
 *
 * A node in the archive tree descriptor may carry `externalChildren: "cid"`
 * instead of an inline `children: [...]` array. When the runtime encounters
 * such a node, it fetches the external CID on demand, parses it as a JSON
 * tree descriptor fragment, and splices it into the tree.
 *
 * This enables large datasets (map tiles, model weights, media libraries)
 * to be stored as hierarchical trees without loading the entire descriptor
 * into memory at once.
 *
 * Example tree node:
 *   { name: "zoom-15", cid: "bafy...", size: 1048576,
 *     externalChildren: "bafyExternalTreeCid" }
 *
 * When resolved:
 *   { name: "zoom-15", cid: "bafy...", size: 1048576,
 *     children: [ ...fetched from externalChildren CID... ],
 *     _externalResolved: true }
 *
 * See docs/external-nodes.md for the full spec.
 *
 * @class Q.Safecloud.Archive.ExternalNodes
 * @static
 */

var Q = require('Q');

module.exports = ExternalNodes;

function ExternalNodes() {}

/** @private cid → Promise<Object>  in-flight deduplication */
var _inflightResolves = {};

/** @private cid → Object  resolved subtree cache (bounded) */
var _resolveCache = {};
var _cacheOrder = [];
var MAX_CACHE = 256;

/**
 * Check if a tree node has an external children reference.
 *
 * @param {Object} node  Tree descriptor node
 * @return {Boolean}
 */
ExternalNodes.isExternal = function (node) {
    return node && typeof node.externalChildren === 'string'
        && node.externalChildren.length > 0
        && !node._externalResolved;
};

/**
 * Resolve an external children reference by fetching the CID.
 *
 * @param {Object}   node       Tree node with externalChildren
 * @param {Function} fetchCid   fn(cid) → Promise<Buffer|String> — fetches the CID's data
 * @return {Promise<Object>}    The node with children spliced in
 */
ExternalNodes.resolve = function (node, fetchCid) {
    if (!ExternalNodes.isExternal(node)) {
        return Promise.resolve(node);
    }

    var cid = node.externalChildren;

    // Check cache
    if (_resolveCache[cid]) {
        node.children = _resolveCache[cid];
        node._externalResolved = true;
        return Promise.resolve(node);
    }

    // Deduplicate in-flight fetches
    if (_inflightResolves[cid]) {
        return _inflightResolves[cid].then(function (children) {
            node.children = children;
            node._externalResolved = true;
            return node;
        });
    }

    _inflightResolves[cid] = fetchCid(cid).then(function (data) {
        var str = (typeof data === 'string') ? data : data.toString('utf8');
        var fragment = JSON.parse(str);

        // The external CID may contain either:
        //   1. An array of child nodes directly: [ { name, cid, ... }, ... ]
        //   2. A wrapper object: { children: [...] }
        var children;
        if (Array.isArray(fragment)) {
            children = fragment;
        } else if (fragment && Array.isArray(fragment.children)) {
            children = fragment.children;
        } else {
            throw new Error('ExternalNodes: CID ' + cid + ' is not a valid tree fragment');
        }

        // Cache the result
        _resolveCache[cid] = children;
        _cacheOrder.push(cid);
        if (_cacheOrder.length > MAX_CACHE) {
            var evict = _cacheOrder.shift();
            delete _resolveCache[evict];
        }

        delete _inflightResolves[cid];
        return children;
    }).catch(function (err) {
        delete _inflightResolves[cid];
        throw err;
    });

    return _inflightResolves[cid].then(function (children) {
        node.children = children;
        node._externalResolved = true;
        return node;
    });
};

/**
 * Walk a tree descriptor, resolving external nodes on demand as they are
 * encountered along a path. Only the nodes on the path are resolved —
 * siblings remain lazy.
 *
 * @param {Object}   root       Tree descriptor root node
 * @param {Array}    path       Path segments to follow, e.g. ["zoom-15", "tile-3", "0"]
 * @param {Function} fetchCid   fn(cid) → Promise<Buffer|String>
 * @return {Promise<Object|null>}  The node at the end of the path, or null if not found
 */
ExternalNodes.walkPath = function (root, path, fetchCid) {
    if (!path || path.length === 0) {
        return Promise.resolve(root);
    }

    function step(node, segments) {
        if (segments.length === 0) {
            return Promise.resolve(node);
        }

        // Resolve external children if needed
        var resolvePromise = ExternalNodes.isExternal(node)
            ? ExternalNodes.resolve(node, fetchCid)
            : Promise.resolve(node);

        return resolvePromise.then(function (resolved) {
            if (!resolved.children || !Array.isArray(resolved.children)) {
                return null; // leaf node, path continues — not found
            }

            var segment = segments[0];
            var rest    = segments.slice(1);

            // Find child by name or by index
            var child = null;
            for (var i = 0; i < resolved.children.length; i++) {
                var c = resolved.children[i];
                if (c.name === segment || String(i) === segment) {
                    child = c;
                    break;
                }
            }

            if (!child) { return null; }
            return step(child, rest);
        });
    }

    return step(root, path);
};

/**
 * Collect all chunk CIDs reachable from a node, resolving external
 * references as needed. Use for pre-fetching or size estimation.
 *
 * @param {Object}   node       Starting node
 * @param {Function} fetchCid   fn(cid) → Promise<Buffer|String>
 * @param {Number}   [maxDepth] Maximum recursion depth (default 32)
 * @return {Promise<Array<{ cid, offset, length }>>}
 */
ExternalNodes.collectChunks = function (node, fetchCid, maxDepth) {
    maxDepth = (maxDepth != null) ? maxDepth : 32;
    var results = [];

    function walk(n, depth) {
        if (depth > maxDepth) { return Promise.resolve(); }

        // Collect this node's chunks
        if (n.chunks && Array.isArray(n.chunks)) {
            n.chunks.forEach(function (c) {
                results.push({ cid: c.cid || c, offset: c.offset, length: c.length });
            });
        }
        if (n.cid && !n.children && !n.externalChildren) {
            results.push({ cid: n.cid, offset: n.offset, length: n.length });
        }

        // Resolve and recurse into children
        var resolvePromise = ExternalNodes.isExternal(n)
            ? ExternalNodes.resolve(n, fetchCid)
            : Promise.resolve(n);

        return resolvePromise.then(function (resolved) {
            if (!resolved.children || !Array.isArray(resolved.children)) {
                return;
            }
            return resolved.children.reduce(function (chain, child) {
                return chain.then(function () {
                    return walk(child, depth + 1);
                });
            }, Promise.resolve());
        });
    }

    return walk(node, 0).then(function () { return results; });
};

/**
 * Clear the resolve cache.
 */
ExternalNodes.clearCache = function () {
    _resolveCache = {};
    _cacheOrder = [];
    _inflightResolves = {};
};
