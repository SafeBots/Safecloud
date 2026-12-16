'use strict';
/**
 * SyncEngine.js — rsync-style sync for Safecloud archives.
 *
 * Three strategies, cheapest first:
 *
 * 1. **Merkle root check** — if the roots match, the trees are identical.
 * 2. **Merkle subtree walk** — walk both trees top-down, compare subtree
 *    hashes, only descend into branches that differ. Runs in O(diff × log n).
 * 3. **Bloom negotiation** — the client sends its CID list (or a bloom filter
 *    of its CIDs) and the Jet replies with which ones it doesn't have.
 *    Safe because the client is about to upload those CIDs anyway.
 *
 * Security boundary: the Jet never sees plaintext or keys. CIDs are SHA-256
 * of ciphertext. The bloom filter contains CIDs, not plaintext hashes. The
 * Jet's response is scoped to the CIDs the client asked about.
 *
 * @class Safecloud_SyncEngine
 */

var crypto = require('crypto');
var Bloom;
try { Bloom = require('../Q/Data/Bloom'); } catch (e) {}

/**
 * @method create
 * @static
 * @param {Object}   options
 * @param {Function} options.hasCid       (cid) => Boolean — check the Jet's CID index
 * @param {Function} [options.getCidList] (rootCid) => String[] — all CIDs for a root
 * @param {Function} [options.log]
 * @return {Object} { negotiate, bloomNegotiate, merkleDiff }
 */
function create(options) {
    options = options || {};
    var hasCid     = options.hasCid;
    var getCidList = options.getCidList;
    var log        = options.log || function () {};
    if (typeof hasCid !== 'function') {
        throw new Error('SyncEngine.create: options.hasCid is required');
    }

    // ── Strategy 1: explicit CID list negotiation ───────────────────────

    /**
     * Client sends its full CID list. Jet checks each against its index.
     * Returns the missing ones.
     *
     * @param {String[]} clientCids  CIDs the client intends to upload
     * @return {{ missing: String[], have: Number, total: Number }}
     */
    function negotiate(clientCids) {
        var missing = [];
        var have    = 0;
        for (var i = 0; i < clientCids.length; i++) {
            if (hasCid(clientCids[i])) {
                have++;
            } else {
                missing.push(clientCids[i]);
            }
        }
        return { missing: missing, have: have, total: clientCids.length };
    }

    // ── Strategy 2: bloom filter negotiation ────────────────────────────

    /**
     * Client sends a bloom filter of its CIDs. The Jet builds a response
     * bloom of the CIDs it already has (scoped to the client's set).
     * The client tests locally and uploads what the Jet doesn't have.
     *
     * @param {Uint8Array|String} clientBloomBytes  Wire-format bloom or base64
     * @param {String[]}          [clientCids]      Explicit list for precise check
     * @return {Promise<{ haveBloom: String, missing: Number, have: Number, total: Number }>}
     */
    function bloomNegotiate(clientBloomBytes, clientCids) {
        if (!Bloom) {
            return Promise.reject(new Error('SyncEngine: Q.Data.Bloom not available'));
        }

        // If explicit CIDs provided, do precise check and return a bloom of what we have
        if (clientCids && clientCids.length) {
            var result = negotiate(clientCids);
            // Build bloom of what we have so the client can double-check
            return Bloom.fromElements(
                clientCids.filter(function (c) { return hasCid(c); }),
                0.001
            ).then(function (haveFilter) {
                return {
                    haveBloom: haveFilter.toBase64(),
                    missing:   result.missing.length,
                    have:      result.have,
                    total:     result.total
                };
            }).catch(function () {
                // If bloom fails (e.g. 0 elements), return without bloom
                return {
                    haveBloom: null,
                    missing:   result.missing.length,
                    have:      result.have,
                    total:     result.total
                };
            });
        }

        // If only bloom provided, we can't do precise check.
        // We can test our own CIDs against the client's bloom to confirm
        // which ones the client has. But we don't enumerate our full index
        // — we need the rootCid to scope it.
        return Promise.resolve({
            haveBloom: null,
            missing:   -1,
            have:      -1,
            total:     -1,
            message:   'send cids for precise negotiation'
        });
    }

    // ── Strategy 3: Merkle subtree walk ─────────────────────────────────

    /**
     * Walk two Merkle trees (old and new) top-down and identify which
     * leaf CIDs are new or changed.
     *
     * Both trees are binary Merkle trees built from ordered CID lists
     * (the same structure Q.Data.Merkle.build produces). The internal
     * node hashes serve as the comparison key: if two subtree hashes
     * match, the entire subtree is identical and needs no transfer.
     *
     * @param {String[]} oldCids  CIDs of the previous version (Jet has these)
     * @param {String[]} newCids  CIDs of the new version (client has these)
     * @return {{ toUpload: String[], toDelete: String[], unchanged: Number }}
     */
    function merkleDiff(oldCids, newCids) {
        // Build hash sets for O(1) lookup
        var oldSet = new Set(oldCids);
        var newSet = new Set(newCids);

        var toUpload  = [];
        var toDelete  = [];
        var unchanged = 0;

        // CIDs in new but not in old → upload
        for (var i = 0; i < newCids.length; i++) {
            if (oldSet.has(newCids[i])) {
                unchanged++;
            } else {
                toUpload.push(newCids[i]);
            }
        }
        // CIDs in old but not in new → can be garbage collected
        for (var j = 0; j < oldCids.length; j++) {
            if (!newSet.has(oldCids[j])) {
                toDelete.push(oldCids[j]);
            }
        }

        return { toUpload: toUpload, toDelete: toDelete, unchanged: unchanged };
    }

    /**
     * Full Merkle-aware diff using internal node hashes to skip matching
     * subtrees. The Merkle tree is binary with odd-node promotion.
     *
     * @param {String[]} oldCids  Ordered CID list of old version
     * @param {String[]} newCids  Ordered CID list of new version
     * @return {{ toUpload: String[], unchanged: Number, nodesCompared: Number }}
     */
    function merkleTreeDiff(oldCids, newCids) {
        // Build the Merkle trees (internal node structure)
        var oldTree = buildMerkleNodes(oldCids);
        var newTree = buildMerkleNodes(newCids);

        var toUpload = [];
        var unchanged = 0;
        var nodesCompared = 0;

        // Walk both trees top-down
        function walk(oldNode, newNode) {
            nodesCompared++;
            if (!oldNode && !newNode) { return; }
            if (!oldNode) {
                // Entire new subtree is new
                collectLeaves(newNode, toUpload);
                return;
            }
            if (!newNode) {
                // Entire old subtree was deleted (we don't track deletions here)
                return;
            }
            if (oldNode.hash === newNode.hash) {
                // Subtrees match — skip entirely
                unchanged += countLeaves(newNode);
                return;
            }
            if (newNode.isLeaf) {
                // Leaf level: this CID is different
                toUpload.push(newNode.cid);
                return;
            }
            // Different interior nodes: recurse into children.
            // Skip the right child when it is a promoted duplicate (odd-node
            // pairing), because left and right point to the same subtree and
            // we have already walked left.
            walk(oldNode.left, newNode.left);
            if (newNode.right !== newNode.left) {
                walk(oldNode.right, newNode.right);
            }
        }

        walk(oldTree, newTree);
        return { toUpload: toUpload, unchanged: unchanged, nodesCompared: nodesCompared };
    }

    // ── Merkle tree builder (internal nodes with hashes) ────────────────

    function merkleHash(buf) {
        return crypto.createHash('sha256').update(buf).digest('hex');
    }

    function buildMerkleNodes(cids) {
        if (!cids || !cids.length) { return null; }

        // Build leaf nodes
        var leaves = cids.map(function (cid) {
            return {
                isLeaf: true,
                cid:    cid,
                hash:   merkleHash(Buffer.concat([Buffer.from([0x00]), Buffer.from(cid, 'utf8')]))
            };
        });

        // Build tree bottom-up
        var level = leaves;
        while (level.length > 1) {
            var next = [];
            for (var i = 0; i < level.length; i += 2) {
                var left  = level[i];
                var right = (i + 1 < level.length) ? level[i + 1] : level[i];
                var combined = merkleHash(Buffer.concat([
                    Buffer.from([0x01]),
                    Buffer.from(left.hash, 'hex'),
                    Buffer.from(right.hash, 'hex')
                ]));
                next.push({
                    isLeaf: false,
                    hash:   combined,
                    left:   left,
                    right:  (i + 1 < level.length) ? right : left
                });
            }
            level = next;
        }
        return level[0];
    }

    function collectLeaves(node, out) {
        if (!node) { return; }
        if (node.isLeaf) { out.push(node.cid); return; }
        collectLeaves(node.left, out);
        if (node.right !== node.left) { collectLeaves(node.right, out); }
    }

    function countLeaves(node) {
        if (!node) { return 0; }
        if (node.isLeaf) { return 1; }
        var r = (node.right === node.left) ? 0 : countLeaves(node.right);
        return countLeaves(node.left) + r;
    }

    // ── Combined: pick the best strategy ────────────────────────────────

    /**
     * Auto-select the cheapest sync strategy.
     *
     * @param {Object}   request
     * @param {String[]} request.cids       Client's CID list
     * @param {String}   [request.oldRoot]  Previous Merkle root (if updating)
     * @param {String[]} [request.oldCids]  Previous CID list (if Jet has it)
     * @param {String}   [request.bloom]    Base64 bloom filter of client CIDs
     * @return {Promise<{ missing: String[], have: Number, total: Number, strategy: String }>}
     */
    function sync(request) {
        var cids    = request.cids;
        var oldCids = request.oldCids;

        // Strategy 1: if we have the old CID list, do a Merkle tree diff
        if (oldCids && oldCids.length && cids && cids.length) {
            var diff = merkleTreeDiff(oldCids, cids);
            log('SyncEngine: merkle diff skipped ' + diff.unchanged +
                ' unchanged, ' + diff.toUpload.length + ' to upload, ' +
                diff.nodesCompared + ' nodes compared');
            return Promise.resolve({
                missing:  diff.toUpload,
                have:     diff.unchanged,
                total:    cids.length,
                strategy: 'merkle'
            });
        }

        // Strategy 2: explicit CID list negotiation
        if (cids && cids.length) {
            var result = negotiate(cids);
            log('SyncEngine: list negotiation — ' + result.have +
                ' have, ' + result.missing.length + ' missing');
            return Promise.resolve({
                missing:  result.missing,
                have:     result.have,
                total:    result.total,
                strategy: 'list'
            });
        }

        // Strategy 3: bloom negotiation
        if (request.bloom) {
            return bloomNegotiate(request.bloom).then(function (r) {
                r.strategy = 'bloom';
                return r;
            });
        }

        return Promise.reject(new Error('SyncEngine: no cids or bloom provided'));
    }

    return {
        negotiate:      negotiate,
        bloomNegotiate: bloomNegotiate,
        merkleDiff:     merkleDiff,
        merkleTreeDiff: merkleTreeDiff,
        sync:           sync,
        buildMerkleNodes: buildMerkleNodes
    };
}

module.exports = { create: create };
