'use strict';

/**
 * classes/Safecloud/DropRegistrar.js — Drop registration and authentication
 *
 * Manages how Drops register with Jets and how the registration is verified
 * by the rest of the network.
 *
 * Two Drop types:
 *   Browser Drop — a tab open on the Jet's domain. Origin-bound by the browser.
 *                  Registration is implicit (same-origin socket.io connection).
 *   Server Drop  — a process running on separate infrastructure (EC2, home server).
 *                  Registration requires a token issued by the Jet.
 *
 * Registration token lifecycle:
 *   1. Server Drop connects to Jet and requests registration
 *   2. Jet verifies Drop's identity (EVM address or Ed25519 key)
 *   3. Jet issues a registration token (signed, time-limited, Jet-scoped)
 *   4. Drop presents token on reconnect and to other Jets (for cross-Jet replication)
 *   5. Other licensed Jets verify the token's Jet signature against the swarm directory
 *
 * Capacity enforcement:
 *   The Jet's license sets maxDrops and maxStorageGB. The registrar enforces
 *   these limits, refusing new registrations when capacity is reached.
 */

var crypto = require('crypto');

// ─── Token schema ────────────────────────────────────────────────────────────

var TOKEN_VERSION = 1;

// ─── DropRegistrar module ────────────────────────────────────────────────────

var DropRegistrar = module.exports = {};

/**
 * Initialize the registrar.
 * @param {Object} options
 * @param {string} options.jetId — this Jet's public key (hex)
 * @param {string} options.jetPrivateKey — this Jet's private key (hex) for signing tokens
 * @param {number} [options.maxDrops] — max Drops from license (0 = unlimited)
 * @param {number} [options.maxStorageGB] — max total storage from license (0 = unlimited)
 * @param {number} [options.tokenDurationMs] — token validity (default: 86400000 = 24h)
 * @param {number} [options.renewWindowMs] — renew window before expiry (default: 3600000 = 1h)
 */
DropRegistrar.init = function (options) {
    if (!options || !options.jetId || !options.jetPrivateKey) {
        throw new Error('DropRegistrar.init: jetId and jetPrivateKey required');
    }
    DropRegistrar._jetId = options.jetId;
    DropRegistrar._jetPrivateKey = options.jetPrivateKey;
    DropRegistrar._maxDrops = options.maxDrops || 0;
    DropRegistrar._maxStorageGB = options.maxStorageGB || 0;
    DropRegistrar._tokenDurationMs = options.tokenDurationMs || 86400000;
    DropRegistrar._renewWindowMs = options.renewWindowMs || 3600000;
    DropRegistrar._drops = new Map();         // dropId → registration record
    DropRegistrar._browserDrops = new Map();  // socketId → { dropId, origin, registeredAt }
};

/**
 * Register a browser Drop (same-origin, implicit trust).
 * @param {Object} options
 * @param {string} options.socketId — socket.io connection id
 * @param {string} options.origin — request origin (verified against Jet's domain)
 * @param {string} [options.dropId] — Drop's self-identified key (optional for browser)
 * @param {number} [options.capacityMB] — storage capacity this Drop offers
 * @return {Object} { registered: boolean, reason: string|null, record: Object }
 */
DropRegistrar.registerBrowser = function (options) {
    if (!options || !options.socketId) {
        return { registered: false, reason: 'socketId required', record: null };
    }

    // Check capacity limits
    var capacityCheck = _checkCapacity(options.capacityMB || 0);
    if (!capacityCheck.ok) {
        return { registered: false, reason: capacityCheck.reason, record: null };
    }

    var dropId = options.dropId || 'browser-' + options.socketId;

    var record = {
        dropId:       dropId,
        type:         'browser',
        socketId:     options.socketId,
        origin:       options.origin || null,
        capacityMB:   options.capacityMB || 0,
        registeredAt: Date.now(),
        lastSeen:     Date.now(),
        jetId:        DropRegistrar._jetId,
        _priorityId:  null
    };

    // Check for priority proof
    if (options.priorityProof) {
        try {
            var PC = require('./PriorityContract');
            var contract = PC.verifyProof(options.priorityProof, dropId);
            if (contract) {
                record._priorityId = options.priorityProof.priorityId;
            }
        } catch (e) { /* PriorityContract not loaded */ }
    }

    DropRegistrar._browserDrops.set(options.socketId, record);
    DropRegistrar._drops.set(dropId, record);

    return { registered: true, reason: null, record: record };
};

/**
 * Register a server Drop (remote, requires token).
 * @param {Object} options
 * @param {string} options.dropId — Drop's public key (hex)
 * @param {string} options.signature — Drop's signature over a challenge
 * @param {string} options.challenge — the challenge that was signed
 * @param {number} [options.capacityMB] — storage capacity offered
 * @param {string} [options.evmAddress] — Drop operator's EVM address (for payments)
 * @param {Object} [options.metadata] — additional metadata (region, hardware, etc)
 * @return {Object} { registered: boolean, token: string|null, reason: string|null, record: Object }
 */
DropRegistrar.registerServer = function (options) {
    if (!options || !options.dropId || !options.signature || !options.challenge) {
        return { registered: false, token: null, reason: 'dropId, signature, and challenge required', record: null };
    }

    // Verify the Drop's signature over the challenge
    if (!_verifyDropSignature(options.challenge, options.signature, options.dropId)) {
        return { registered: false, token: null, reason: 'invalid signature', record: null };
    }

    // Check capacity limits
    var capacityCheck = _checkCapacity(options.capacityMB || 0);
    if (!capacityCheck.ok) {
        return { registered: false, token: null, reason: capacityCheck.reason, record: null };
    }

    var record = {
        dropId:       options.dropId,
        type:         'server',
        capacityMB:   options.capacityMB || 0,
        evmAddress:   options.evmAddress || null,
        metadata:     options.metadata || {},
        registeredAt: Date.now(),
        lastSeen:     Date.now(),
        jetId:        DropRegistrar._jetId,
        _priorityId:  null
    };

    // Check for priority proof
    if (options.priorityProof) {
        try {
            var PC = require('./PriorityContract');
            var contract = PC.verifyProof(options.priorityProof, options.dropId);
            if (contract) {
                record._priorityId = options.priorityProof.priorityId;
            }
        } catch (e) { /* PriorityContract not loaded */ }
    }

    // Issue a registration token
    var token = _issueToken(record);

    record.token = token;
    DropRegistrar._drops.set(options.dropId, record);

    return { registered: true, token: token, reason: null, record: record };
};

/**
 * Generate a challenge for a server Drop to sign during registration.
 * @return {Object} { challenge: string, expiresAt: number }
 */
DropRegistrar.generateChallenge = function () {
    var challenge = crypto.randomBytes(32).toString('hex');
    return {
        challenge: challenge,
        expiresAt: Date.now() + 300000 // 5 minutes
    };
};

/**
 * Verify a registration token (from a server Drop reconnecting or cross-Jet).
 * @param {string} token — the registration token (JSON string or object)
 * @param {Object} [options]
 * @param {string} [options.jetId] — expected Jet id (default: this Jet)
 * @param {string} [options.jetPublicKey] — public key for verification (for cross-Jet)
 * @param {number} [options.nowMs] — override current time (for testing)
 * @return {Object} { valid: boolean, reason: string|null, dropId: string|null }
 */
DropRegistrar.verifyToken = function (token, options) {
    options = options || {};

    var parsed;
    if (typeof token === 'string') {
        try { parsed = JSON.parse(token); }
        catch (e) { return { valid: false, reason: 'invalid token format', dropId: null }; }
    } else {
        parsed = token;
    }

    if (!parsed || parsed.version !== TOKEN_VERSION) {
        return { valid: false, reason: 'unsupported token version', dropId: null };
    }

    // Check expiry
    var nowMs = options.nowMs || Date.now();
    if (parsed.expiresAt < nowMs) {
        return { valid: false, reason: 'token expired', dropId: null };
    }

    // Check Jet id
    var expectedJet = options.jetId || DropRegistrar._jetId;
    if (parsed.jetId !== expectedJet) {
        // Cross-Jet token: verify with provided public key
        if (!options.jetPublicKey) {
            return { valid: false, reason: 'token from different Jet, no key to verify', dropId: null };
        }
        var sig = parsed.signature;
        var copy = _cloneWithout(parsed, 'signature');
        if (!_verifyHmac(_canonicalize(copy), sig, options.jetPublicKey)) {
            return { valid: false, reason: 'cross-Jet token signature invalid', dropId: null };
        }
        return { valid: true, reason: null, dropId: parsed.dropId };
    }

    // Same-Jet token: verify with our private key
    var sig2 = parsed.signature;
    var copy2 = _cloneWithout(parsed, 'signature');
    if (!_verifyHmac(_canonicalize(copy2), sig2, DropRegistrar._jetPrivateKey)) {
        return { valid: false, reason: 'token signature invalid', dropId: null };
    }

    return { valid: true, reason: null, dropId: parsed.dropId };
};

/**
 * Renew a server Drop's token before it expires.
 * @param {string} dropId
 * @return {Object} { renewed: boolean, token: string|null, reason: string|null }
 */
DropRegistrar.renewToken = function (dropId) {
    var record = DropRegistrar._drops.get(dropId);
    if (!record) {
        return { renewed: false, token: null, reason: 'Drop not registered' };
    }
    if (record.type !== 'server') {
        return { renewed: false, token: null, reason: 'browser Drops do not use tokens' };
    }

    var token = _issueToken(record);
    record.token = token;
    record.lastSeen = Date.now();
    DropRegistrar._drops.set(dropId, record);

    return { renewed: true, token: token, reason: null };
};

/**
 * Unregister a Drop.
 * @param {string} dropIdOrSocketId — Drop id or socket id
 * @return {boolean} true if found and removed
 */
DropRegistrar.unregister = function (dropIdOrSocketId) {
    // Check browser drops by socket id
    if (DropRegistrar._browserDrops.has(dropIdOrSocketId)) {
        var rec = DropRegistrar._browserDrops.get(dropIdOrSocketId);
        DropRegistrar._browserDrops.delete(dropIdOrSocketId);
        DropRegistrar._drops.delete(rec.dropId);
        return true;
    }

    // Check by drop id
    if (DropRegistrar._drops.has(dropIdOrSocketId)) {
        var record = DropRegistrar._drops.get(dropIdOrSocketId);
        if (record.socketId) {
            DropRegistrar._browserDrops.delete(record.socketId);
        }
        DropRegistrar._drops.delete(dropIdOrSocketId);
        return true;
    }

    return false;
};

/**
 * Update a Drop's last-seen timestamp (heartbeat).
 * @param {string} dropId
 */
DropRegistrar.heartbeat = function (dropId) {
    var record = DropRegistrar._drops.get(dropId);
    if (record) {
        record.lastSeen = Date.now();
    }
};

/**
 * List all registered Drops.
 * @param {Object} [options]
 * @param {string} [options.type] — filter by "browser" or "server"
 * @return {Array<Object>}
 */
DropRegistrar.list = function (options) {
    options = options || {};
    var result = [];
    DropRegistrar._drops.forEach(function (record) {
        if (!options.type || record.type === options.type) {
            result.push({
                dropId:       record.dropId,
                type:         record.type,
                capacityMB:   record.capacityMB,
                registeredAt: record.registeredAt,
                lastSeen:     record.lastSeen,
                evmAddress:   record.evmAddress || null
            });
        }
    });
    return result;
};

/**
 * Get the number of registered Drops.
 * @return {number}
 */
DropRegistrar.count = function () {
    return DropRegistrar._drops.size;
};

/**
 * Get total offered capacity across all Drops.
 * @return {number} total capacity in MB
 */
DropRegistrar.totalCapacityMB = function () {
    var total = 0;
    DropRegistrar._drops.forEach(function (record) {
        total += record.capacityMB || 0;
    });
    return total;
};

/**
 * Get registrar stats.
 * @return {Object}
 */
DropRegistrar.stats = function () {
    var browser = 0, server = 0;
    DropRegistrar._drops.forEach(function (record) {
        if (record.type === 'browser') { browser++; }
        else { server++; }
    });
    return {
        totalDrops:      DropRegistrar._drops.size,
        browserDrops:    browser,
        serverDrops:     server,
        totalCapacityMB: DropRegistrar.totalCapacityMB(),
        maxDrops:        DropRegistrar._maxDrops || 0,
        maxStorageGB:    DropRegistrar._maxStorageGB || 0,
        jetId:           DropRegistrar._jetId
    };
};

/**
 * Prune Drops that haven't sent a heartbeat within the given window.
 * @param {number} [staleMs] — milliseconds of silence before pruning (default: 300000 = 5 min)
 * @return {number} number of Drops pruned
 */
DropRegistrar.prune = function (staleMs) {
    staleMs = staleMs || 300000;
    var now = Date.now();
    var pruned = 0;
    var toRemove = [];

    DropRegistrar._drops.forEach(function (record, dropId) {
        if (now - record.lastSeen > staleMs) {
            toRemove.push(dropId);
        }
    });

    for (var i = 0; i < toRemove.length; i++) {
        DropRegistrar.unregister(toRemove[i]);
        pruned++;
    }

    return pruned;
};

// ─── Internal helpers ────────────────────────────────────────────────────────

function _checkCapacity(additionalMB) {
    var maxDrops = DropRegistrar._maxDrops || 0;
    if (maxDrops > 0 && DropRegistrar._drops.size >= maxDrops) {
        return { ok: false, reason: 'max Drops reached (' + maxDrops + ')' };
    }

    var maxGB = DropRegistrar._maxStorageGB || 0;
    if (maxGB > 0) {
        var currentMB = DropRegistrar.totalCapacityMB();
        if ((currentMB + additionalMB) > maxGB * 1024) {
            return { ok: false, reason: 'max storage capacity reached (' + maxGB + ' GB)' };
        }
    }

    return { ok: true };
}

function _issueToken(record) {
    var token = {
        version:   TOKEN_VERSION,
        dropId:    record.dropId,
        jetId:     DropRegistrar._jetId,
        issuedAt:  Date.now(),
        expiresAt: Date.now() + (DropRegistrar._tokenDurationMs || 86400000),
        capacityMB: record.capacityMB || 0
    };

    var canonical = _canonicalize(token);
    token.signature = _hmacSign(canonical, DropRegistrar._jetPrivateKey);

    return JSON.stringify(token);
}

function _canonicalize(obj) {
    var keys = Object.keys(obj).sort();
    var parts = [];
    for (var i = 0; i < keys.length; i++) {
        parts.push(keys[i] + '=' + String(obj[keys[i]]));
    }
    return parts.join('&');
}

function _hmacSign(message, keyHex) {
    return crypto.createHmac('sha256', Buffer.from(keyHex, 'hex')).update(message).digest('hex');
}

function _verifyHmac(message, signature, keyHex) {
    var expected = _hmacSign(message, keyHex);
    if (expected.length !== signature.length) { return false; }
    return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'));
}

function _verifyDropSignature(challenge, signature, dropPublicKeyHex) {
    // In production, Ed25519 verify. Stand-in: HMAC with public key.
    return _verifyHmac(challenge, signature, dropPublicKeyHex);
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
