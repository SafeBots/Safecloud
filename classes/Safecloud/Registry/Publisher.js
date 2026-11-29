'use strict';
/**
 * Publisher — OCP claim processing for registry publish and sign operations.
 *
 * Verifies Ed25519 signatures on OCP claims, checks issuer authorization
 * against configured key lists, and delegates to RegistryStore.
 *
 * Uses the same OCP canonical-JSON + Ed25519 pattern as Delegation.js:
 *   1. Strip `sig` field from claim
 *   2. Sort remaining keys
 *   3. JSON.stringify → canonical bytes
 *   4. Verify Ed25519 signature against `iss` pubkey
 *
 * @module Registry/Publisher
 */

var crypto = require('crypto');

// Ed25519 SPKI DER prefix (12 bytes) — the fixed ASN.1 header for an Ed25519 public key.
// Concatenate with the 32-byte raw key to get a valid SPKI DER encoding.
var ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

// Ed25519 verification — reconstruct a KeyObject from raw hex pubkey
function _verifyEd25519(canonical, sigHex, pubHex) {
    try {
        var rawPub = Buffer.from(pubHex, 'hex');
        var spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, rawPub]);
        var pubKey = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
        var sig  = Buffer.from(sigHex, 'hex');
        var data = Buffer.from(canonical, 'utf8');
        return crypto.verify(null, data, pubKey, sig);
    } catch (e) {
        return false;
    }
}

// Extract hex pubkey from OCP iss field
// Format: "data:key/ed25519;hex,<64hexchars>"
var ISS_RE = /^data:key\/ed25519;hex,([0-9a-f]{64})$/i;

function _parseIss(iss) {
    if (typeof iss !== 'string') return null;
    var m = iss.match(ISS_RE);
    return m ? m[1].toLowerCase() : null;
}

// Canonical JSON for signature verification
function _canonical(claim) {
    var unsigned = {};
    var keys = Object.keys(claim).filter(function (k) { return k !== 'sig'; }).sort();
    keys.forEach(function (k) { unsigned[k] = claim[k]; });
    return JSON.stringify(unsigned);
}

/**
 * @constructor
 * @param {RegistryStore} store
 * @param {Object} config
 * @param {string[]} config.publisherKeys  Authorized publisher pubkeys (hex).
 * @param {string[]} config.auditorKeys    Authorized auditor pubkeys (hex).
 * @param {number}   [config.signatureThreshold=3]
 */
function Publisher(store, config) {
    this._store     = store;
    this._pubKeys   = (config.publisherKeys || []).map(function (k) { return k.toLowerCase(); });
    this._audKeys   = (config.auditorKeys || []).map(function (k) { return k.toLowerCase(); });
    this._threshold = config.signatureThreshold || 3;
}

/**
 * Process a `registry:publish` OCP claim.
 * @param {Object} claim  The full OCP claim with sig.
 * @returns {{ key: string, rootCid: string }}
 */
Publisher.prototype.processPublish = function (claim) {
    // Validate claim structure
    if (!claim || claim.ocp !== 1) {
        _throw(400, 'Invalid OCP claim: missing ocp:1');
    }
    if (claim.act !== 'registry:publish') {
        _throw(400, 'Expected act:"registry:publish", got ' + JSON.stringify(claim.act));
    }
    if (!claim.sig) {
        _throw(400, 'Missing signature');
    }

    // Parse and verify issuer
    var pubHex = _parseIss(claim.iss);
    if (!pubHex) {
        _throw(400, 'iss must be data:key/ed25519;hex,<64hexchars>');
    }

    // Check authorization
    if (this._pubKeys.length && this._pubKeys.indexOf(pubHex) < 0) {
        _throw(403, 'Issuer not in publisherKeys');
    }

    // Verify signature
    var canon = _canonical(claim);
    if (!_verifyEd25519(canon, claim.sig, pubHex)) {
        _throw(403, 'Signature verification failed');
    }

    // Extract entry from stm
    var stm = claim.stm;
    if (!stm || !stm.name || !stm.version || !stm.artifacts) {
        _throw(400, 'stm must contain name, version, and artifacts');
    }

    // Build the PackageEntry from the claim's statement
    var entry = {
        registry_version: '1.0.0',
        package: {
            name:    stm.name,
            version: stm.version,
            source:  stm.source || null,
            build:   stm.build || null
        },
        artifacts:          stm.artifacts,
        principal_binaries: stm.principal_binaries || [],
        cve_exclusions:     stm.cve_exclusions || [],
        published_by:       pubHex,
        published_at:       new Date().toISOString(),
        claim_hash:         crypto.createHash('sha256').update(canon).digest('hex')
    };

    return this._store.publish(entry);
};

/**
 * Process a `registry:sign` OCP claim.
 * @param {Object} claim  The full OCP claim with sig.
 * @returns {{ rootCid: string }}
 */
Publisher.prototype.processSign = function (claim) {
    if (!claim || claim.ocp !== 1) {
        _throw(400, 'Invalid OCP claim: missing ocp:1');
    }
    if (claim.act !== 'registry:sign') {
        _throw(400, 'Expected act:"registry:sign", got ' + JSON.stringify(claim.act));
    }
    if (!claim.sig) {
        _throw(400, 'Missing signature');
    }

    var pubHex = _parseIss(claim.iss);
    if (!pubHex) {
        _throw(400, 'iss must be data:key/ed25519;hex,<64hexchars>');
    }

    // Check authorization
    if (this._audKeys.length && this._audKeys.indexOf(pubHex) < 0) {
        _throw(403, 'Issuer not in auditorKeys');
    }

    // Verify signature
    var canon = _canonical(claim);
    if (!_verifyEd25519(canon, claim.sig, pubHex)) {
        _throw(403, 'Signature verification failed');
    }

    var stm = claim.stm;
    if (!stm || !stm.name || !stm.version || !stm.sha256) {
        _throw(400, 'stm must contain name, version, and sha256');
    }

    // Verify the sha256 matches the stored entry's artifact
    var target = stm.target || 'default';
    var entry = this._store.get(stm.name, stm.version, target);
    if (!entry) {
        _throw(404, 'Entry not found: ' + stm.name + '/' + stm.version + '/' + target);
    }

    var hashMatch = false;
    (entry.artifacts || []).forEach(function (a) {
        if (a.sha256.toLowerCase() === stm.sha256.toLowerCase()) hashMatch = true;
    });
    if (!hashMatch) {
        _throw(400, 'sha256 in claim does not match any artifact in the entry');
    }

    return this._store.addSignature(stm.name, stm.version, target, pubHex, claim);
};

/**
 * Get the signature threshold.
 * @returns {number}
 */
Publisher.prototype.getThreshold = function () {
    return this._threshold;
};

function _throw(code, msg) {
    var e = new Error(msg);
    e.statusCode = code;
    throw e;
}

module.exports = Publisher;
