'use strict';
/**
 * EpochTree — incremental Merkle tree for attestation hashes per epoch.
 *
 * Each epoch collects attestation hashes from witnesses. When the epoch
 * closes, the tree produces a root that is committed alongside the
 * RANDAO seed. Any attester can then verify their inclusion with a
 * compact O(log n) proof.
 *
 * SHA-256 is used throughout (128-bit quantum security via Grover's).
 *
 * Usage:
 *   const tree = new EpochTree({ maxLeaves: 65536 });
 *   const idx  = tree.insert(attestationHash);  // hex string
 *   tree.close();
 *   const proof = tree.proof(idx);
 *   EpochTree.verify(tree.root, attestationHash, proof);  // true
 */
const crypto = require('node:crypto');

const EMPTY = '0'.repeat(64);

function sha256(a, b) {
    return crypto.createHash('sha256').update(a).update(b).digest('hex');
}

function parentHash(left, right) {
    // Domain-separate internal nodes from leaves by prefixing with 0x01.
    // Leaves are inserted as-is (the caller hashes the attestation).
    return sha256('\x01' + left, right);
}

class EpochTree {
    /**
     * @param {Object}  [opts]
     * @param {number}  [opts.maxLeaves=65536]  Capacity (must be a power of 2)
     * @param {number}  [opts.epochNumber]       For labelling / debugging
     */
    constructor(opts) {
        opts = opts || {};
        var max = opts.maxLeaves || 65536;
        if (max < 2 || (max & (max - 1)) !== 0) {
            throw new Error('EpochTree: maxLeaves must be a power of 2, got ' + max);
        }
        this._maxLeaves = max;
        this._depth = Math.log2(max);
        this._epochNumber = opts.epochNumber || 0;

        // Leaves stored flat; internal nodes computed on demand.
        this._leaves = [];
        this._closed = false;
        this._root = null;
    }

    /** Number of attestations inserted so far. */
    get size() { return this._leaves.length; }

    /** Whether the epoch has been closed. */
    get closed() { return this._closed; }

    /** Maximum number of leaves. */
    get capacity() { return this._maxLeaves; }

    /** Epoch number (informational). */
    get epochNumber() { return this._epochNumber; }

    /**
     * The Merkle root. Available only after close().
     * @returns {string|null}  64-char hex SHA-256 root, or null if not closed.
     */
    get root() { return this._root; }

    /**
     * Insert an attestation hash into the tree.
     * @param {string} hash  64-char hex SHA-256 of the attestation
     * @returns {number}     Leaf index (needed to request a proof later)
     */
    insert(hash) {
        if (this._closed) {
            throw new Error('EpochTree: epoch is closed, no more insertions');
        }
        if (this._leaves.length >= this._maxLeaves) {
            throw new Error('EpochTree: capacity exceeded (' + this._maxLeaves + ')');
        }
        if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/i.test(hash)) {
            throw new Error('EpochTree: hash must be a 64-char hex string');
        }
        var idx = this._leaves.length;
        this._leaves.push(hash.toLowerCase());
        return idx;
    }

    /**
     * Close the epoch — compute and freeze the Merkle root.
     * No more insertions are allowed after this.
     * @returns {string}  The 64-char hex root hash.
     */
    close() {
        if (this._closed) return this._root;
        this._closed = true;

        // Pad to full capacity with EMPTY leaves
        var padded = new Array(this._maxLeaves);
        for (var i = 0; i < this._maxLeaves; i++) {
            padded[i] = i < this._leaves.length ? this._leaves[i] : EMPTY;
        }

        // Build the tree bottom-up
        this._nodes = [padded];
        var level = padded;
        while (level.length > 1) {
            var next = [];
            for (var j = 0; j < level.length; j += 2) {
                next.push(parentHash(level[j], level[j + 1]));
            }
            this._nodes.push(next);
            level = next;
        }
        this._root = level[0];
        return this._root;
    }

    /**
     * Generate a Merkle inclusion proof for a leaf.
     * The tree must be closed first.
     *
     * @param {number} leafIndex  Index returned by insert()
     * @returns {Object}  { leaf, index, siblings: string[], root }
     *   - siblings[i] is the sibling hash at depth i (bottom to top)
     *   - Use EpochTree.verify(root, leaf, proof) to check
     */
    proof(leafIndex) {
        if (!this._closed) {
            throw new Error('EpochTree: tree must be closed before generating proofs');
        }
        if (leafIndex < 0 || leafIndex >= this._leaves.length) {
            throw new Error('EpochTree: leaf index out of range');
        }
        var siblings = [];
        var idx = leafIndex;
        for (var d = 0; d < this._depth; d++) {
            var siblingIdx = (idx % 2 === 0) ? idx + 1 : idx - 1;
            siblings.push({
                hash: this._nodes[d][siblingIdx],
                position: idx % 2 === 0 ? 'right' : 'left'
            });
            idx = Math.floor(idx / 2);
        }
        return {
            leaf: this._leaves[leafIndex],
            index: leafIndex,
            siblings: siblings,
            root: this._root,
            epochNumber: this._epochNumber
        };
    }

    /**
     * Verify an inclusion proof against a root.
     * Pure function — no tree instance needed.
     *
     * @param {string}   root       Expected Merkle root (64-char hex)
     * @param {string}   leaf       The attestation hash (64-char hex)
     * @param {Object}   proof      From EpochTree.proof()
     * @returns {boolean}
     */
    static verify(root, leaf, proof) {
        if (!proof || !Array.isArray(proof.siblings)) return false;
        var current = leaf.toLowerCase();
        for (var i = 0; i < proof.siblings.length; i++) {
            var sib = proof.siblings[i];
            if (sib.position === 'left') {
                current = parentHash(sib.hash, current);
            } else {
                current = parentHash(current, sib.hash);
            }
        }
        return current === root;
    }

    /**
     * Serialize the tree for persistence or transfer.
     * Only available after close().
     * @returns {Object}  JSON-safe representation
     */
    toJSON() {
        if (!this._closed) {
            throw new Error('EpochTree: tree must be closed before serialization');
        }
        return {
            epochNumber: this._epochNumber,
            maxLeaves: this._maxLeaves,
            root: this._root,
            leaves: this._leaves.slice()
        };
    }

    /**
     * Reconstruct a closed tree from serialized data.
     * @param {Object} data  From toJSON()
     * @returns {EpochTree}
     */
    static fromJSON(data) {
        var tree = new EpochTree({
            maxLeaves: data.maxLeaves,
            epochNumber: data.epochNumber
        });
        for (var i = 0; i < data.leaves.length; i++) {
            tree.insert(data.leaves[i]);
        }
        tree.close();
        if (tree.root !== data.root) {
            throw new Error('EpochTree: reconstructed root does not match');
        }
        return tree;
    }
}

module.exports = EpochTree;
