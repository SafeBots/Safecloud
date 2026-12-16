'use strict';
/**
 * EpochWitness — manages per-epoch attestation trees for durability.
 *
 * Integrates with the Intercloud lifecycle: each epoch gets an EpochTree
 * that collects attestation hashes from witnesses. When the epoch closes,
 * the tree root is committed alongside the finality certificate/RANDAO seed.
 *
 * Witnesses accept attestation submissions during their epoch. Attesters
 * receive inclusion proofs at submission time (self-custody). The committed
 * root is durable; the full tree is retained for a configurable window
 * and then pruned to just the root.
 *
 * Usage:
 *   const witness = new EpochWitness({ retentionEpochs: 100 });
 *   witness.openEpoch(42);
 *   const receipt = witness.submit(attestationHash);
 *   const { root } = witness.closeEpoch(42);
 *   // root is committed to the finality store
 *   const proof = witness.proof(42, receipt.leafIndex);
 *   EpochTree.verify(root, attestationHash, proof);  // true
 */
const EpochTree = require('./EpochTree');
const PoCValidator = require('./PoCValidator');
const crypto = require('node:crypto');

class EpochWitness {
    /**
     * @param {Object}  [opts]
     * @param {number}  [opts.maxLeavesPerEpoch=65536]  Attestation capacity per epoch
     * @param {number}  [opts.retentionEpochs=100]      How many closed epochs to keep full trees for
     */
    constructor(opts) {
        opts = opts || {};
        this._maxLeaves = opts.maxLeavesPerEpoch || 65536;
        this._retention = opts.retentionEpochs || 100;

        // Current open epoch
        this._currentEpoch = null;
        this._currentTree = null;

        // Closed epochs: epochNumber → { root, tree (or null if pruned) }
        this._epochs = new Map();
    }

    /** The currently open epoch number, or null. */
    get currentEpoch() { return this._currentEpoch; }

    /**
     * Open a new epoch. Closes the current one first if still open.
     * @param {number} epochNumber
     */
    openEpoch(epochNumber) {
        if (this._currentTree && !this._currentTree.closed) {
            this.closeEpoch(this._currentEpoch);
        }
        this._currentEpoch = epochNumber;
        this._currentTree = new EpochTree({
            maxLeaves: this._maxLeaves,
            epochNumber: epochNumber
        });
    }

    /**
     * Submit an attestation hash to the current epoch.
     * Returns a receipt the attester should keep (contains the leaf index).
     *
     * @param {string} hash  64-char hex SHA-256 of the attestation
     * @returns {Object}  { leafIndex, epochNumber, timestamp }
     */
    submit(hash) {
        if (!this._currentTree || this._currentTree.closed) {
            throw new Error('EpochWitness: no epoch is open for submissions');
        }
        var leafIndex = this._currentTree.insert(hash);
        return {
            leafIndex: leafIndex,
            epochNumber: this._currentEpoch,
            timestamp: Date.now()
        };
    }

    /**
     * Close the current epoch and commit the attestation root.
     * @param {number} epochNumber  Must match the current epoch (safety check)
     * @returns {Object}  { root, epochNumber, size }
     */
    closeEpoch(epochNumber) {
        if (epochNumber !== this._currentEpoch) {
            throw new Error('EpochWitness: epoch ' + epochNumber
                + ' is not the current epoch (' + this._currentEpoch + ')');
        }
        if (!this._currentTree) {
            throw new Error('EpochWitness: no epoch open');
        }
        var root = this._currentTree.close();
        var size = this._currentTree.size;
        this._epochs.set(epochNumber, {
            root: root,
            tree: this._currentTree,
            closedAt: Date.now()
        });
        // Prune old epochs beyond the retention window
        this._prune(epochNumber);

        this._currentEpoch = null;
        this._currentTree = null;

        return { root: root, epochNumber: epochNumber, size: size };
    }

    /**
     * Get the committed root for a given epoch.
     * @param {number} epochNumber
     * @returns {string|null}  Root hash, or null if unknown
     */
    root(epochNumber) {
        var entry = this._epochs.get(epochNumber);
        return entry ? entry.root : null;
    }

    /**
     * Generate a Merkle inclusion proof for an attestation in a closed epoch.
     * @param {number} epochNumber
     * @param {number} leafIndex
     * @returns {Object|null}  Proof object, or null if the epoch tree was pruned
     */
    proof(epochNumber, leafIndex) {
        var entry = this._epochs.get(epochNumber);
        if (!entry) return null;
        if (!entry.tree) {
            // Tree was pruned — root exists but full tree is gone.
            // The attester should have kept their proof from submit time.
            return null;
        }
        return entry.tree.proof(leafIndex);
    }

    /**
     * Validate a Proof-of-Conflict against committed epoch roots.
     * @param {Object} poc  See PoCValidator.validate()
     * @returns {Object}  { valid, reason?, signerId?, epochNumber? }
     */
    validatePoC(poc) {
        return PoCValidator.validate(poc, (epochNumber) => this.root(epochNumber));
    }

    /**
     * List committed epoch numbers (for diagnostics / sync).
     * @returns {number[]}
     */
    committedEpochs() {
        return Array.from(this._epochs.keys()).sort(function (a, b) { return a - b; });
    }

    /**
     * Import a closed epoch from a peer (sync / reconstruction).
     * @param {Object} data  From EpochTree.toJSON()
     */
    importEpoch(data) {
        if (this._epochs.has(data.epochNumber)) return;
        var tree = EpochTree.fromJSON(data);
        this._epochs.set(data.epochNumber, {
            root: tree.root,
            tree: tree,
            closedAt: Date.now()
        });
    }

    /**
     * Export a closed epoch for peer sync.
     * @param {number} epochNumber
     * @returns {Object|null}  JSON-safe representation, or null if pruned
     */
    exportEpoch(epochNumber) {
        var entry = this._epochs.get(epochNumber);
        if (!entry || !entry.tree) return null;
        return entry.tree.toJSON();
    }

    /** @private Prune epochs beyond retention window. */
    _prune(currentEpoch) {
        var cutoff = currentEpoch - this._retention;
        for (var [epoch, entry] of this._epochs) {
            if (epoch < cutoff) {
                // Keep the root but drop the full tree
                entry.tree = null;
            }
        }
    }
}

module.exports = EpochWitness;
