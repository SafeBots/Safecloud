'use strict';

/**
 * classes/Safecloud/JetLicense.js — Licensed network membership
 *
 * Every Jet on the Safecloud network must hold a valid license: an OCP claim
 * signed by the network authority (Safebots for the public network, or a
 * self-hosted authority for private deployments). Clients and Drops verify
 * the license during the connection handshake before trusting the Jet.
 *
 * Claim structure follows the OCP envelope convention:
 *   ocp   — protocol version (1)
 *   iss   — issuer (authority public key, "data:key/ed25519;hex,...")
 *   sub   — subject (Jet public key, hex)
 *   nbf   — not-before (Unix timestamp, seconds)
 *   exp   — expiration (Unix timestamp, seconds)
 *   stm   — statement object with license-specific fields
 *   sig   — signature(s)
 *
 * stm fields:
 *   issuedTime   — Unix timestamp (seconds) when the license was created
 *   licenseType  — "attested" | "registered" | "enterprise"
 *   maxDrops     — max Drops this Jet may register (0 = unlimited)
 *   maxStorageGB — max total storage across Drops (0 = unlimited)
 *   networkId    — identifier for the network ("safecloud-public-v1")
 *   features     — comma-separated feature flags
 *
 * License types:
 *   "attested"  — Jet runs in a Safebox TEE; attestation receipt IS the license
 *   "registered"— self-hosted Jet registered with the authority (free tier)
 *   "enterprise"— contractual license with SLA (paid tier)
 *
 * License lifecycle:
 *   1. Jet requests license from authority (or passes attestation)
 *   2. Authority issues signed OCP claim with Jet's public key, type, expiry
 *   3. Jet presents license to clients/Drops during handshake
 *   4. Clients verify signature against pinned authority public key
 *   5. Authority can revoke by adding to revocation list (CRL-style, via swarm)
 *
 * The license does NOT encrypt or decrypt data. It gates network participation.
 */

var crypto = require('crypto');

// ─── Authority keys (pinned in official builds) ─────────────────────────────
// The pin-authority-keys.sh script replaces these with real Ed25519 public keys.
// Multiple keys support key rotation and threshold signing.
// Verification accepts a license signed by ANY of these keys.
var DEFAULT_AUTHORITY_KEYS = ['3ba983b35f55ea480cb14275131fb96b10e7aaac65c1d649fb3cd38dced17d77', 'da2d44479e1c8493217d158e9439f3508403ce4d48a0fa9291c565dcd398ee57', 'cc1f6a261d3761335c14149a27f317c263851d82186ac13fb56088974da90ec5'];
var DEFAULT_AUTHORITY_KEY = DEFAULT_AUTHORITY_KEYS[0] || null;

var LICENSE_TYPE = 'SafecloudJetLicense';
var REVOCATION_TYPE = 'SafecloudLicenseRevocation';
var OCP_VERSION = 1;

// ─── JetLicense module ───────────────────────────────────────────────────────

var JetLicense = module.exports = {};

/**
 * Initialize the license system.
 * @param {Object} options
 * @param {string|string[]} options.authorityKey — hex-encoded Ed25519 public key(s) of the license authority.
 *   Pass a single string or an array. The first key is the primary (used for issuance).
 *   All keys are accepted during verification (supports key rotation).
 * @param {string} [options.networkId] — network identifier (default: "safecloud-public-v1")
 * @param {number} [options.clockSkewSec] — allowed clock skew in seconds (default: 300 = 5 min)
 */
JetLicense.init = function (options) {
    if (!options || !options.authorityKey) {
        throw new Error('JetLicense.init: authorityKey is required');
    }
    if (Array.isArray(options.authorityKey)) {
        DEFAULT_AUTHORITY_KEYS = options.authorityKey;
        DEFAULT_AUTHORITY_KEY = options.authorityKey[0] || null;
    } else {
        DEFAULT_AUTHORITY_KEYS = [options.authorityKey];
        DEFAULT_AUTHORITY_KEY = options.authorityKey;
    }
    JetLicense._networkId = options.networkId || 'safecloud-public-v1';
    JetLicense._clockSkewSec = options.clockSkewSec || 300;
    JetLicense._revocations = new Map();
};

/**
 * Issue a license (authority-side).
 * @param {Object} options
 * @param {string} options.jetId — Jet's public key (hex)
 * @param {string} options.licenseType — "attested" | "registered" | "enterprise"
 * @param {string} options.authorityPrivateKey — authority's Ed25519 private key (hex)
 * @param {number} [options.durationDays] — license duration (default: 365)
 * @param {number} [options.nbf] — not-before Unix timestamp in seconds (default: now)
 * @param {number} [options.maxDrops] — max Drops (default: 0 = unlimited)
 * @param {number} [options.maxStorageGB] — max storage (default: 0 = unlimited)
 * @param {string} [options.features] — feature flags (default: "")
 * @param {string} [options.networkId] — network id (default: "safecloud-public-v1")
 * @return {Object} signed OCP license claim
 */
JetLicense.issue = function (options) {
    if (!options || !options.jetId || !options.licenseType || !options.authorityPrivateKey) {
        throw new Error('JetLicense.issue: jetId, licenseType, and authorityPrivateKey are required');
    }

    var validTypes = ['attested', 'registered', 'enterprise'];
    if (validTypes.indexOf(options.licenseType) === -1) {
        throw new Error('JetLicense.issue: licenseType must be one of: ' + validTypes.join(', '));
    }

    var nowSec = Math.floor(Date.now() / 1000);
    var durationDays = options.durationDays || 365;
    var exp = nowSec + (durationDays * 86400);
    var nbf = (typeof options.nbf === 'number') ? options.nbf : nowSec;
    var networkId = options.networkId || JetLicense._networkId || 'safecloud-public-v1';

    var authorityKey = _derivePublicKey(options.authorityPrivateKey);

    var claim = {
        ocp:  OCP_VERSION,
        type: LICENSE_TYPE,
        iss:  authorityKey,
        sub:  options.jetId,
        nbf:  nbf,
        exp:  exp,
        stm: {
            issuedTime:   nowSec,
            licenseType:  options.licenseType,
            maxDrops:     options.maxDrops || 0,
            maxStorageGB: options.maxStorageGB || 0,
            networkId:    networkId,
            features:     options.features || ''
        }
    };

    // Sign the canonical form
    var canonical = _canonicalize(claim);
    claim.sig = _sign(canonical, authorityKey);

    return claim;
};

/**
 * Verify a license claim.
 * @param {Object} license — the OCP license claim object
 * @param {Object} [options]
 * @param {string} [options.authorityKey] — override the pinned authority key
 * @param {string} [options.networkId] — required network id (default: use configured)
 * @param {number} [options.nowSec] — override current time in seconds (for testing)
 * @return {Object} { valid: boolean, reason: string|null, license: Object }
 */
JetLicense.verify = function (license, options) {
    options = options || {};

    // Build the set of accepted authority keys
    var acceptedKeys;
    if ('authorityKey' in options) {
        var optKey = options.authorityKey;
        acceptedKeys = Array.isArray(optKey) ? optKey : (optKey ? [optKey] : []);
    } else {
        acceptedKeys = DEFAULT_AUTHORITY_KEYS.length ? DEFAULT_AUTHORITY_KEYS : (DEFAULT_AUTHORITY_KEY ? [DEFAULT_AUTHORITY_KEY] : []);
    }

    // Filter out empty/short keys
    acceptedKeys = acceptedKeys.filter(function (k) { return k && k.length >= 32; });
    if (!acceptedKeys.length) {
        return { valid: false, reason: 'no authority key configured', license: license };
    }

    if (!license || !license.type || license.type !== LICENSE_TYPE) {
        return { valid: false, reason: 'not a JetLicense claim', license: license };
    }

    if (license.ocp !== OCP_VERSION) {
        return { valid: false, reason: 'unsupported OCP version: ' + license.ocp, license: license };
    }

    // Check issuer matches one of the accepted authority keys
    var matchedKey = null;
    for (var ki = 0; ki < acceptedKeys.length; ki++) {
        if (license.iss === acceptedKeys[ki]) { matchedKey = acceptedKeys[ki]; break; }
    }
    if (!matchedKey) {
        return { valid: false, reason: 'issuer does not match authority', license: license };
    }

    // Verify signature against the matched key
    if (!license.sig) {
        return { valid: false, reason: 'missing signature', license: license };
    }

    var claimCopy = _cloneWithout(license, 'sig');
    var canonical = _canonicalize(claimCopy);
    if (!_verifySignature(canonical, license.sig, matchedKey)) {
        return { valid: false, reason: 'invalid signature', license: license };
    }

    // Time checks (all in seconds)
    var nowSec = options.nowSec || Math.floor(Date.now() / 1000);
    var clockSkew = JetLicense._clockSkewSec || 300;

    // Check expiry
    if (license.exp + clockSkew < nowSec) {
        return { valid: false, reason: 'license expired', license: license };
    }

    // Check not-before
    if (license.nbf - clockSkew > nowSec) {
        return { valid: false, reason: 'license not yet valid (nbf)', license: license };
    }

    // Check issuedTime not in the future
    if (license.stm && license.stm.issuedTime - clockSkew > nowSec) {
        return { valid: false, reason: 'license issued in the future', license: license };
    }

    // Check network id
    var expectedNetwork = options.networkId || JetLicense._networkId || 'safecloud-public-v1';
    if (license.stm && license.stm.networkId !== expectedNetwork) {
        return { valid: false, reason: 'wrong network: ' + license.stm.networkId, license: license };
    }

    // Check revocation
    if (JetLicense._revocations && JetLicense._revocations.has(license.sub)) {
        var rev = JetLicense._revocations.get(license.sub);
        return { valid: false, reason: 'license revoked: ' + (rev.reason || 'no reason given'), license: license };
    }

    return { valid: true, reason: null, license: license };
};

/**
 * Revoke a license (authority-side).
 * @param {Object} options
 * @param {string} options.jetId — Jet to revoke (sub)
 * @param {string} options.reason — human-readable reason
 * @param {string} options.authorityPrivateKey — authority's private key
 * @param {number} [options.nbf] — revocation takes effect at this Unix timestamp (default: now)
 * @return {Object} signed revocation claim
 */
JetLicense.revoke = function (options) {
    if (!options || !options.jetId || !options.authorityPrivateKey) {
        throw new Error('JetLicense.revoke: jetId and authorityPrivateKey required');
    }

    var nowSec = Math.floor(Date.now() / 1000);
    var authorityKey = _derivePublicKey(options.authorityPrivateKey);

    var revocation = {
        ocp:    OCP_VERSION,
        type:   REVOCATION_TYPE,
        iss:    authorityKey,
        sub:    options.jetId,
        nbf:    (typeof options.nbf === 'number') ? options.nbf : nowSec,
        stm: {
            issuedTime: nowSec,
            reason:     options.reason || ''
        }
    };

    var canonical = _canonicalize(revocation);
    revocation.sig = _sign(canonical, authorityKey);

    return revocation;
};

/**
 * Apply a revocation to the local revocation list.
 * @param {Object} revocation — signed revocation claim
 * @param {Object} [options]
 * @param {string} [options.authorityKey] — override pinned authority key
 * @return {boolean} true if accepted
 */
JetLicense.applyRevocation = function (revocation, options) {
    options = options || {};

    var acceptedKeys;
    if (options.authorityKey) {
        acceptedKeys = Array.isArray(options.authorityKey) ? options.authorityKey : [options.authorityKey];
    } else {
        acceptedKeys = DEFAULT_AUTHORITY_KEYS.length ? DEFAULT_AUTHORITY_KEYS : (DEFAULT_AUTHORITY_KEY ? [DEFAULT_AUTHORITY_KEY] : []);
    }

    if (!revocation || revocation.type !== REVOCATION_TYPE) {
        return false;
    }

    // Check issuer matches one of the accepted keys
    var matchedKey = null;
    for (var ki = 0; ki < acceptedKeys.length; ki++) {
        if (revocation.iss === acceptedKeys[ki]) { matchedKey = acceptedKeys[ki]; break; }
    }
    if (!matchedKey) {
        return false;
    }

    var sig = revocation.sig;
    var copy = _cloneWithout(revocation, 'sig');
    if (!_verifySignature(_canonicalize(copy), sig, matchedKey)) {
        return false;
    }

    if (!JetLicense._revocations) {
        JetLicense._revocations = new Map();
    }
    JetLicense._revocations.set(revocation.sub, {
        reason:    revocation.stm ? revocation.stm.reason : '',
        nbf:       revocation.nbf,
        issuedTime: revocation.stm ? revocation.stm.issuedTime : 0
    });
    return true;
};

/**
 * Check if a jetId is revoked.
 * @param {string} jetId
 * @return {boolean}
 */
JetLicense.isRevoked = function (jetId) {
    return !!(JetLicense._revocations && JetLicense._revocations.has(jetId));
};

/**
 * Get the license schema (for OCP integration).
 * @return {Object}
 */
JetLicense.schema = function () {
    return {
        type: LICENSE_TYPE,
        ocp:  OCP_VERSION,
        envelope: ['ocp', 'type', 'iss', 'sub', 'nbf', 'exp', 'sig'],
        stm:      ['issuedTime', 'licenseType', 'maxDrops', 'maxStorageGB', 'networkId', 'features']
    };
};

/**
 * Extract features from a license as an array.
 * @param {Object} license
 * @return {string[]}
 */
JetLicense.features = function (license) {
    if (!license || !license.stm || !license.stm.features) { return []; }
    return license.stm.features.split(',').map(function (f) { return f.trim(); }).filter(Boolean);
};

/**
 * Check if a license has a specific feature.
 * @param {Object} license
 * @param {string} feature
 * @return {boolean}
 */
JetLicense.hasFeature = function (license, feature) {
    return JetLicense.features(license).indexOf(feature) !== -1;
};

/**
 * Create a handshake payload for a Jet to present to clients/Drops.
 * @param {Object} license — the Jet's license
 * @param {Object} [status] — optional status info (dropCount, storageUsedGB, uptime)
 * @return {Object}
 */
JetLicense.handshake = function (license, status) {
    return {
        license:   license,
        status:    status || {},
        timestamp: Math.floor(Date.now() / 1000)
    };
};

/**
 * Verify a handshake received from a Jet.
 * @param {Object} handshake — the handshake payload
 * @param {Object} [options] — passed to JetLicense.verify
 * @return {Object} { valid, reason, license }
 */
JetLicense.verifyHandshake = function (handshake, options) {
    if (!handshake || !handshake.license) {
        return { valid: false, reason: 'missing license in handshake', license: null };
    }
    return JetLicense.verify(handshake.license, options);
};

/**
 * Extract the subject (Jet public key) from a license.
 * @param {Object} license
 * @return {string|null}
 */
JetLicense.jetId = function (license) {
    return license ? license.sub || null : null;
};

/**
 * Extract the license type from a license.
 * @param {Object} license
 * @return {string|null}
 */
JetLicense.licenseType = function (license) {
    return (license && license.stm) ? license.stm.licenseType || null : null;
};

/**
 * Check if a child claim's time bounds nest within a parent's.
 * OCP rule: child.nbf >= parent.nbf AND child.exp <= parent.exp.
 * @param {Object} parent — parent claim (must have nbf, exp)
 * @param {Object} child — child claim (must have nbf, exp)
 * @return {Object} { valid: boolean, reason: string|null }
 */
JetLicense.checkTimeBounds = function (parent, child) {
    if (!parent || !child) {
        return { valid: false, reason: 'parent and child required' };
    }
    if (typeof parent.nbf !== 'number' || typeof parent.exp !== 'number') {
        return { valid: false, reason: 'parent missing nbf/exp' };
    }
    if (typeof child.nbf !== 'number' || typeof child.exp !== 'number') {
        return { valid: false, reason: 'child missing nbf/exp' };
    }
    if (child.nbf < parent.nbf) {
        return { valid: false, reason: 'child nbf before parent nbf' };
    }
    if (child.exp > parent.exp) {
        return { valid: false, reason: 'child exp after parent exp' };
    }
    return { valid: true, reason: null };
};

// ─── Crypto helpers ──────────────────────────────────────────────────────────

function _canonicalize(obj) {
    // Deterministic JSON: recursively sort keys at every level
    return JSON.stringify(_sortKeys(obj));
}

function _sortKeys(val) {
    if (val === null || typeof val !== 'object') { return val; }
    if (Array.isArray(val)) { return val.map(_sortKeys); }
    var sorted = {};
    var keys = Object.keys(val).sort();
    for (var i = 0; i < keys.length; i++) {
        sorted[keys[i]] = _sortKeys(val[keys[i]]);
    }
    return sorted;
}

function _sign(message, keyHex) {
    var key = Buffer.from(keyHex, 'hex');
    return crypto.createHmac('sha256', key).update(message).digest('hex');
}

function _verifySignature(message, signature, keyHex) {
    // In production: Ed25519 verify via Q.Crypto.verify().
    // Stand-in: HMAC with the authority's public key.
    var key = Buffer.from(keyHex, 'hex');
    var expected = crypto.createHmac('sha256', key).update(message).digest('hex');
    if (expected.length !== signature.length) { return false; }
    return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'));
}

function _derivePublicKey(privateKeyHex) {
    // Placeholder: in production, derive Ed25519 public key from private.
    return crypto.createHash('sha256').update(Buffer.from(privateKeyHex, 'hex')).digest('hex');
}

function _cloneWithout(obj, key) {
    var out = {};
    for (var k in obj) {
        if (obj.hasOwnProperty(k) && k !== key) {
            out[k] = obj[k];
        }
    }
    return out;
}
