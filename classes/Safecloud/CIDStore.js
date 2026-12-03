'use strict';
/**
 * CIDStore — Content-addressed store with capability-gated access.
 *
 * Stores buffers keyed by their SHA-256 hash (CID). Three backends:
 *   memory     — in-process object (testing)
 *   filesystem — files in a directory, filename = CID hex
 *   drops      — delegates to jets.put() / jets.get()
 *
 * Capability tokens are lightweight OCP-style claims granting
 * read access to a specific CID with an optional expiry.
 *
 * @module Safecloud/CIDStore
 */

var crypto = require('crypto');
var fs     = require('fs');
var path   = require('path');

// ─── Helpers ────────────────────────────────────────────────────────────────

function _sha256hex(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function _hmac(key, data) {
    return crypto.createHmac('sha256', key).update(data).digest('hex');
}

// ─── Backends ───────────────────────────────────────────────────────────────

function MemoryBackend() {
    this._store = {};
    this._meta  = {};
}
MemoryBackend.prototype.put = function (cid, buf) {
    this._store[cid] = Buffer.from(buf);
    this._meta[cid]  = { size: buf.length, storedAt: Date.now() };
    return Promise.resolve();
};
MemoryBackend.prototype.get = function (cid) {
    var v = this._store[cid];
    return Promise.resolve(v ? Buffer.from(v) : null);
};
MemoryBackend.prototype.has = function (cid) {
    return Promise.resolve(!!this._store[cid]);
};
MemoryBackend.prototype.del = function (cid) {
    var existed = !!this._store[cid];
    delete this._store[cid];
    delete this._meta[cid];
    return Promise.resolve(existed);
};
MemoryBackend.prototype.list = function (prefix) {
    var keys = Object.keys(this._store);
    if (prefix) {
        keys = keys.filter(function (k) { return k.indexOf(prefix) === 0; });
    }
    return Promise.resolve(keys);
};
MemoryBackend.prototype.stat = function (cid) {
    return Promise.resolve(this._meta[cid] || null);
};
MemoryBackend.prototype.count = function () {
    return Promise.resolve(Object.keys(this._store).length);
};

// ─────────────────────────────────────────────────────────────────────────────

function FilesystemBackend(basePath) {
    this._basePath = basePath;
    if (!fs.existsSync(basePath)) {
        fs.mkdirSync(basePath, { recursive: true });
    }
}
FilesystemBackend.prototype._filePath = function (cid) {
    return path.join(this._basePath, cid);
};
FilesystemBackend.prototype.put = function (cid, buf) {
    var self = this;
    return new Promise(function (resolve, reject) {
        fs.writeFile(self._filePath(cid), buf, function (err) {
            if (err) return reject(err);
            resolve();
        });
    });
};
FilesystemBackend.prototype.get = function (cid) {
    var self = this;
    return new Promise(function (resolve) {
        fs.readFile(self._filePath(cid), function (err, data) {
            resolve(err ? null : data);
        });
    });
};
FilesystemBackend.prototype.has = function (cid) {
    var self = this;
    return new Promise(function (resolve) {
        fs.access(self._filePath(cid), function (err) {
            resolve(!err);
        });
    });
};
FilesystemBackend.prototype.del = function (cid) {
    var self = this;
    return new Promise(function (resolve) {
        fs.unlink(self._filePath(cid), function (err) {
            resolve(!err);
        });
    });
};
FilesystemBackend.prototype.list = function (prefix) {
    var self = this;
    return new Promise(function (resolve, reject) {
        fs.readdir(self._basePath, function (err, files) {
            if (err) return reject(err);
            if (prefix) {
                files = files.filter(function (f) { return f.indexOf(prefix) === 0; });
            }
            resolve(files);
        });
    });
};
FilesystemBackend.prototype.stat = function (cid) {
    var self = this;
    return new Promise(function (resolve) {
        fs.stat(self._filePath(cid), function (err, stats) {
            if (err) return resolve(null);
            resolve({ size: stats.size, storedAt: stats.mtimeMs });
        });
    });
};
FilesystemBackend.prototype.count = function () {
    var self = this;
    return new Promise(function (resolve, reject) {
        fs.readdir(self._basePath, function (err, files) {
            if (err) return reject(err);
            resolve(files.length);
        });
    });
};

// ─────────────────────────────────────────────────────────────────────────────

function DropsBackend(jets) {
    this._jets = jets;
}
DropsBackend.prototype.put = function (cid, buf) {
    return this._jets.put(buf);
};
DropsBackend.prototype.get = function (cid) {
    return this._jets.get(cid);
};
DropsBackend.prototype.has = function (cid) {
    var self = this;
    return this._jets.get(cid).then(function (r) { return !!r; });
};
DropsBackend.prototype.del = function () {
    return Promise.resolve(false); // Drops are append-only
};
DropsBackend.prototype.list = function () {
    return Promise.resolve([]); // Not supported on Drops
};
DropsBackend.prototype.stat = function (cid) {
    return this._jets.get(cid).then(function (buf) {
        if (!buf) return null;
        return { size: buf.length, storedAt: null };
    });
};
DropsBackend.prototype.count = function () {
    return Promise.resolve(-1); // Unknown
};

// ─── CIDStore class ─────────────────────────────────────────────────────────

/**
 * @class CIDStore
 * @constructor
 * @param {Object} options
 * @param {String}  [options.backend='memory']  'memory' | 'filesystem' | 'drops'
 * @param {String}  [options.path]              For filesystem backend
 * @param {Object}  [options.jets]              For drops backend { put, get }
 * @param {String}  [options.secret]            Secret for capability token signing
 */
function CIDStore(options) {
    var o = options || {};
    var backendType = o.backend || 'memory';

    if (backendType === 'filesystem') {
        if (!o.path) throw new Error('CIDStore: path required for filesystem backend');
        this._backend = new FilesystemBackend(o.path);
    } else if (backendType === 'drops') {
        if (!o.jets)  throw new Error('CIDStore: jets required for drops backend');
        this._backend = new DropsBackend(o.jets);
    } else {
        this._backend = new MemoryBackend();
    }

    this._secret = o.secret || crypto.randomBytes(32).toString('hex');
    this._backendType = backendType;
}

/**
 * Store a buffer. Returns the SHA-256 CID.
 * Deduplicates: same content → same CID, stored once.
 *
 * @param {Buffer} buf
 * @return {Promise<String>} CID (hex-encoded SHA-256)
 */
CIDStore.prototype.put = function (buf) {
    if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
    var cid = _sha256hex(buf);
    return this._backend.put(cid, buf).then(function () {
        return cid;
    });
};

/**
 * Retrieve a buffer by CID.
 * @param {String} cid
 * @return {Promise<Buffer|null>}
 */
CIDStore.prototype.get = function (cid) {
    return this._backend.get(cid);
};

/**
 * Check if a CID exists.
 * @param {String} cid
 * @return {Promise<Boolean>}
 */
CIDStore.prototype.has = function (cid) {
    return this._backend.has(cid);
};

/**
 * Delete a CID (local backends only).
 * @param {String} cid
 * @return {Promise<Boolean>} true if existed
 */
CIDStore.prototype.delete = function (cid) {
    return this._backend.del(cid);
};

/**
 * List CIDs, optionally filtered by prefix.
 * @param {String} [prefix]
 * @return {Promise<String[]>}
 */
CIDStore.prototype.list = function (prefix) {
    return this._backend.list(prefix);
};

/**
 * Get metadata for a CID.
 * @param {String} cid
 * @return {Promise<{size, storedAt}|null>}
 */
CIDStore.prototype.stat = function (cid) {
    return this._backend.stat(cid);
};

/**
 * Total number of stored items.
 * @return {Promise<Number>}
 */
CIDStore.prototype.size = function () {
    return this._backend.count();
};

/**
 * Grant read access to a CID.
 *
 * @param {String} cid
 * @param {Object} [options]
 * @param {Number}  [options.expiresIn=3600000]  Milliseconds until expiry (default 1 hour)
 * @param {String}  [options.issuer]             Issuer identifier
 * @return {Object} { token, cid, expires, issuer }
 */
CIDStore.prototype.grantRead = function (cid, options) {
    var o = options || {};
    var expiresIn = o.expiresIn || 3600000;
    var issuer    = o.issuer || 'cidstore';
    var expires   = Date.now() + expiresIn;

    var payload = cid + '|' + expires + '|' + issuer;
    var token   = _hmac(this._secret, payload);

    return {
        token:   token,
        cid:     cid,
        expires: expires,
        issuer:  issuer
    };
};

/**
 * Verify a capability token for a CID.
 *
 * @param {String} cid
 * @param {Object} cap  { token, cid, expires, issuer }
 * @return {Boolean}
 */
CIDStore.prototype.verifyCapability = function (cid, cap) {
    if (!cap || !cap.token || !cap.cid || !cap.expires) return false;
    if (cap.cid !== cid) return false;
    if (Date.now() > cap.expires) return false;

    var payload  = cap.cid + '|' + cap.expires + '|' + (cap.issuer || 'cidstore');
    var expected = _hmac(this._secret, payload);
    return cap.token === expected;
};

// Export backends for testing
CIDStore.MemoryBackend     = MemoryBackend;
CIDStore.FilesystemBackend = FilesystemBackend;
CIDStore.DropsBackend      = DropsBackend;

module.exports = CIDStore;
