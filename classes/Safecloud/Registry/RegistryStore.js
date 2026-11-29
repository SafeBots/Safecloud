'use strict';
/**
 * RegistryStore — TreeStore-backed persistence for the package hash registry.
 *
 * Uses three KV trees in a single TreeStore:
 *   - packages:    {name}/{version}/{target} → PackageEntry JSON
 *   - signatures:  {name}/{version}/{target}/{auditorPubHex} → OCP sign claim
 *   - hashIndex:   hash/{sha256} → {name}/{version}/{target} (reverse lookup)
 *
 * All trees are append-only in practice (entries are never modified or deleted).
 * The TreeStore root CID changes on every write, providing a full audit trail.
 *
 * @module Registry/RegistryStore
 */

var path         = require('path');
var PackageEntry = require('./PackageEntry');

/**
 * @constructor
 * @param {TreeStore} treeStore  An initialized TreeStore instance.
 */
function RegistryStore(treeStore) {
    this._ts = treeStore;

    // Create the three trees
    var pkgTree  = this._ts.createTree('packages',   { mode: 'kv' });
    var sigTree  = this._ts.createTree('signatures', { mode: 'kv' });
    var hashTree = this._ts.createTree('hashIndex',  { mode: 'kv' });

    this._pkgId  = pkgTree.treeId;
    this._sigId  = sigTree.treeId;
    this._hashId = hashTree.treeId;
}

/**
 * Publish a new package entry. Rejects duplicates.
 * @param {Object} entry  A PackageEntry object.
 * @returns {{ key: string, rootCid: string }}
 */
RegistryStore.prototype.publish = function (entry) {
    var validation = PackageEntry.validate(entry);
    if (!validation.valid) {
        var err = new Error('Invalid entry: ' + validation.errors.join('; '));
        err.statusCode = 400;
        throw err;
    }

    var normalized = PackageEntry.normalize(entry);
    var k = PackageEntry.key(normalized);

    // Reject duplicate
    var existing = this._ts.get(this._pkgId, k);
    if (existing) {
        var e2 = new Error('Entry already exists: ' + k);
        e2.statusCode = 409;
        throw e2;
    }

    // Insert entry
    this._ts.put(this._pkgId, k, normalized);

    // Insert hash index entries
    var hashes = PackageEntry.hashKeys(normalized);
    var self = this;
    hashes.forEach(function (hk) {
        self._ts.put(self._hashId, hk, k);
    });

    return { key: k, rootCid: this.rootCid() };
};

/**
 * Get a package entry by name/version/target.
 * @param {string} name
 * @param {string} version
 * @param {string} [target='default']
 * @returns {Object|null}  PackageEntry or null.
 */
RegistryStore.prototype.get = function (name, version, target) {
    var k = name + '/' + version + '/' + (target || 'default');
    var result = this._ts.get(this._pkgId, k);
    return result ? result.value : null;
};

/**
 * Reverse lookup by SHA-256 hash.
 * @param {string} sha256
 * @returns {Object|null}  PackageEntry or null.
 */
RegistryStore.prototype.getByHash = function (sha256) {
    var hk = 'hash/' + sha256.toLowerCase();
    var ref = this._ts.get(this._hashId, hk);
    if (!ref) return null;
    var entryKey = ref.value;
    var result = this._ts.get(this._pkgId, entryKey);
    return result ? result.value : null;
};

/**
 * Store an auditor's co-sign OCP claim.
 * @param {string} name
 * @param {string} version
 * @param {string} target
 * @param {string} auditorPubHex  The signer's Ed25519 public key (hex).
 * @param {Object} signClaim      The full OCP sign claim.
 * @returns {{ rootCid: string }}
 */
RegistryStore.prototype.addSignature = function (name, version, target, auditorPubHex, signClaim) {
    var entryKey = name + '/' + version + '/' + (target || 'default');

    // Entry must exist
    var existing = this._ts.get(this._pkgId, entryKey);
    if (!existing) {
        var e = new Error('Entry not found: ' + entryKey);
        e.statusCode = 404;
        throw e;
    }

    var sigKey = entryKey + '/' + auditorPubHex;

    // Reject duplicate signature from same auditor
    var existingSig = this._ts.get(this._sigId, sigKey);
    if (existingSig) {
        var e2 = new Error('Already signed by ' + auditorPubHex.slice(0, 16) + '...');
        e2.statusCode = 409;
        throw e2;
    }

    this._ts.put(this._sigId, sigKey, signClaim);
    return { rootCid: this.rootCid() };
};

/**
 * Get all signatures for an entry.
 * @param {string} name
 * @param {string} version
 * @param {string} [target='default']
 * @returns {Array<{ auditor: string, claim: Object }>}
 */
RegistryStore.prototype.getSignatures = function (name, version, target) {
    var prefix = name + '/' + version + '/' + (target || 'default') + '/';
    var results = this._ts.range(this._sigId, {
        gte: prefix,
        lt:  prefix + '\xff',
        limit: 1000
    });
    return results.map(function (r) {
        // Key is name/version/target/auditorPubHex — extract the last segment
        var parts = r.key.split('/');
        return {
            auditor: parts[parts.length - 1],
            claim:   r.value
        };
    });
};

/**
 * Check if an entry meets the signature threshold.
 * @param {string} name
 * @param {string} version
 * @param {string} [target='default']
 * @param {number} threshold  Minimum number of distinct signatures.
 * @returns {{ verified: boolean, signatureCount: number, signers: string[] }}
 */
RegistryStore.prototype.isVerified = function (name, version, target, threshold) {
    var sigs = this.getSignatures(name, version, target);
    var signers = sigs.map(function (s) { return s.auditor; });
    return {
        verified:       signers.length >= threshold,
        signatureCount: signers.length,
        signers:        signers
    };
};

/**
 * List all entries (optionally filtered by name prefix).
 * @param {string} [prefix]
 * @param {number} [limit=100]
 * @returns {Array<{ key: string, entry: Object }>}
 */
RegistryStore.prototype.list = function (prefix, limit) {
    var opts = { limit: limit || 100 };
    if (prefix) {
        opts.gte = prefix;
        opts.lt  = prefix + '\xff';
    }
    return this._ts.range(this._pkgId, opts).map(function (r) {
        return { key: r.key, entry: r.value };
    });
};

/**
 * Current Merkle root CID of the packages tree.
 * @returns {string}
 */
RegistryStore.prototype.rootCid = function () {
    return this._ts.root(this._pkgId);
};

module.exports = RegistryStore;
