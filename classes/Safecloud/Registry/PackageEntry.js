'use strict';
/**
 * PackageEntry — data model and validation for a package registry entry.
 *
 * A PackageEntry describes one version of one package, with provenance
 * (source repo, build method) and artifact hashes. It is the payload
 * of a `registry:publish` OCP claim.
 *
 * Entries are immutable after insertion into the TreeStore. Signatures
 * are stored separately in the signatures tree.
 *
 * @module Registry/PackageEntry
 */

var REGISTRY_VERSION = '1.0.0';

var REQUIRED_FIELDS  = ['name', 'version'];
var REQUIRED_ARTIFACT = ['target', 'sha256'];
var SOURCE_TYPES     = ['git', 'apt', 'docker', 'npm'];
var SHA256_RE        = /^[0-9a-f]{64}$/i;

/**
 * Validate a PackageEntry object.
 * @param {Object} obj  The entry to validate.
 * @returns {{ valid: boolean, errors?: string[] }}
 */
function validate(obj) {
    var errors = [];

    if (!obj || typeof obj !== 'object') {
        return { valid: false, errors: ['entry must be an object'] };
    }

    var pkg = obj.package || obj;
    var name    = pkg.name    || obj.name;
    var version = pkg.version || obj.version;

    if (!name || typeof name !== 'string') {
        errors.push('missing or invalid package name');
    }
    if (!version || typeof version !== 'string') {
        errors.push('missing or invalid package version');
    }

    // Artifacts
    var artifacts = obj.artifacts;
    if (!Array.isArray(artifacts) || artifacts.length === 0) {
        errors.push('artifacts must be a non-empty array');
    } else {
        artifacts.forEach(function (art, i) {
            if (!art.target) errors.push('artifacts[' + i + ']: missing target');
            if (!art.sha256 || !SHA256_RE.test(art.sha256)) {
                errors.push('artifacts[' + i + ']: missing or invalid sha256');
            }
        });
    }

    // Source (optional but validated if present)
    if (obj.package && obj.package.source) {
        var src = obj.package.source;
        if (src.type && SOURCE_TYPES.indexOf(src.type) < 0) {
            errors.push('source.type must be one of: ' + SOURCE_TYPES.join(', '));
        }
    }

    return errors.length
        ? { valid: false, errors: errors }
        : { valid: true };
}

/**
 * Compute the TreeStore key for an entry.
 * @param {Object} obj  PackageEntry or { name, version, target }
 * @returns {string}  e.g. "qbix-sni-proxy/0.2.0/linux-x86_64-static"
 */
function key(obj) {
    var pkg = obj.package || obj;
    var name    = pkg.name    || obj.name;
    var version = pkg.version || obj.version;
    var target  = (obj.artifacts && obj.artifacts[0] && obj.artifacts[0].target)
               || obj.target || 'default';
    return name + '/' + version + '/' + target;
}

/**
 * Compute hash index keys for all artifacts in an entry.
 * @param {Object} obj  PackageEntry
 * @returns {string[]}  e.g. ["hash/a1b2c3..."]
 */
function hashKeys(obj) {
    if (!obj.artifacts || !Array.isArray(obj.artifacts)) return [];
    return obj.artifacts
        .filter(function (a) { return a.sha256 && SHA256_RE.test(a.sha256); })
        .map(function (a) { return 'hash/' + a.sha256.toLowerCase(); });
}

/**
 * Normalize an entry: ensure consistent field order and registry_version.
 * @param {Object} obj
 * @returns {Object}
 */
function normalize(obj) {
    return {
        registry_version: obj.registry_version || REGISTRY_VERSION,
        package: obj.package || {
            name: obj.name,
            version: obj.version,
            source: obj.source || null,
            build: obj.build || null
        },
        artifacts: (obj.artifacts || []).map(function (a) {
            return {
                target:   a.target,
                filename: a.filename || null,
                sha256:   a.sha256.toLowerCase(),
                size:     a.size || null
            };
        }),
        principal_binaries: obj.principal_binaries || [],
        cve_exclusions:     obj.cve_exclusions || []
    };
}

module.exports = {
    validate:  validate,
    key:       key,
    hashKeys:  hashKeys,
    normalize: normalize,
    REGISTRY_VERSION: REGISTRY_VERSION
};
