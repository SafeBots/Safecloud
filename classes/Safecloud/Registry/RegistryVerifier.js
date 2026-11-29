'use strict';
/**
 * RegistryVerifier — verification logic for image manifests and binary hashes.
 *
 * Independent of HTTP. Takes a RegistryStore and a signature threshold,
 * performs lookups, returns structured reports.
 *
 * @module Registry/RegistryVerifier
 */

/**
 * @constructor
 * @param {RegistryStore} store
 * @param {number} [threshold=3]  Signature threshold for "verified" status.
 */
function RegistryVerifier(store, threshold) {
    this._store     = store;
    this._threshold = threshold || 3;
}

/**
 * Verify a single binary hash.
 * @param {string} sha256
 * @returns {{ found: boolean, entry: Object|null, verified: boolean, signatureCount: number, signers: string[] }}
 */
RegistryVerifier.prototype.verifyHash = function (sha256) {
    var entry = this._store.getByHash(sha256);
    if (!entry) {
        return { found: false, entry: null, verified: false, signatureCount: 0, signers: [] };
    }

    var pkg = entry.package || entry;
    var target = (entry.artifacts && entry.artifacts[0] && entry.artifacts[0].target) || 'default';
    var sigStatus = this._store.isVerified(pkg.name, pkg.version, target, this._threshold);

    return {
        found:          true,
        entry:          entry,
        verified:       sigStatus.verified,
        signatureCount: sigStatus.signatureCount,
        signers:        sigStatus.signers
    };
};

/**
 * Verify an entire image manifest.
 *
 * @param {Array<{ path: string, sha256: string }>} manifest
 *   Array of binaries with their on-disk paths and SHA-256 hashes.
 * @returns {{
 *   verified: number,
 *   signed: number,
 *   unknown: number,
 *   mismatched: number,
 *   total: number,
 *   entries: Array<{ path: string, sha256: string, status: string, entry?: Object, signatureCount?: number }>
 * }}
 */
RegistryVerifier.prototype.verifyManifest = function (manifest) {
    if (!Array.isArray(manifest)) {
        throw new Error('manifest must be an array of { path, sha256 }');
    }

    var verified   = 0;
    var signed     = 0;
    var unknown    = 0;
    var mismatched = 0;
    var entries    = [];
    var self       = this;

    manifest.forEach(function (item) {
        if (!item.sha256) {
            entries.push({ path: item.path, sha256: '', status: 'invalid' });
            unknown++;
            return;
        }

        var result = self.verifyHash(item.sha256);

        if (!result.found) {
            entries.push({
                path:   item.path,
                sha256: item.sha256,
                status: 'unknown'
            });
            unknown++;
            return;
        }

        // Check if the path matches a principal_binary in the entry
        var pathMatch = true;
        if (result.entry.principal_binaries && result.entry.principal_binaries.length) {
            pathMatch = result.entry.principal_binaries.some(function (pb) {
                return pb.path === item.path || pb.sha256.toLowerCase() === item.sha256.toLowerCase();
            });
        }

        if (!pathMatch) {
            // Hash exists in registry but under a different path — suspicious
            entries.push({
                path:           item.path,
                sha256:         item.sha256,
                status:         'mismatched',
                entry:          result.entry,
                signatureCount: result.signatureCount
            });
            mismatched++;
            return;
        }

        if (result.verified) {
            entries.push({
                path:           item.path,
                sha256:         item.sha256,
                status:         'verified',
                entry:          result.entry,
                signatureCount: result.signatureCount
            });
            verified++;
        } else {
            entries.push({
                path:           item.path,
                sha256:         item.sha256,
                status:         'signed',
                entry:          result.entry,
                signatureCount: result.signatureCount
            });
            signed++;
        }
    });

    return {
        verified:   verified,
        signed:     signed,
        unknown:    unknown,
        mismatched: mismatched,
        total:      manifest.length,
        entries:    entries,
        rootCid:    this._store.rootCid()
    };
};

module.exports = RegistryVerifier;
