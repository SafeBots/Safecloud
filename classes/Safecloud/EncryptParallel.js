'use strict';
/**
 * EncryptParallel.js — tree-parallel AES-256-GCM encryption for Safecloud chunks.
 *
 * Key derivation tree (arity N):
 *
 *                      rootKey
 *                     /       \
 *                left           right
 *               / \              / \
 *           LL    LR          RL    RR
 *          / \   / \         / \   / \
 *         c0 c1 c2 c3      c4 c5 c6 c7     ← leaf keys
 *
 * Each subtree is independent once its parent key is derived. All leaf keys
 * come from HKDF (Q.Data.derive convention: salt = SHA-256(context), info = label).
 * Once the leaf keys are in hand, every chunk can be encrypted on a separate
 * thread.
 *
 * Usage:
 *   var ep = EncryptParallel.create({ workers: 4 });
 *   var r  = await ep.encrypt(plainChunks, rootKey, { treeN: 2 });
 *   // r = { frames: [Buffer], cids: [String], rootCid: String }
 *   ep.close();
 *
 * Falls back to sequential encryption when worker_threads is not available
 * or when options.sequential is set.
 *
 * @class Safecloud_EncryptParallel
 */

var crypto = require('crypto');
var path   = require('path');
var digestToCid = require('./RawCID');

var Worker;
try { Worker = require('worker_threads').Worker; } catch (e) { Worker = null; }

// ─── HKDF (matches Q.Data.derive) ───────────────────────────────────────────

function hkdfDerive(seed, label, context, size) {
    var salt = crypto.createHash('sha256').update(Buffer.from(context || '', 'utf8')).digest();
    return Buffer.from(crypto.hkdfSync('sha256', seed, salt, Buffer.from(label, 'utf8'), size));
}

// ─── Tree key derivation ────────────────────────────────────────────────────

/**
 * Convert a chunk index to its tree path (array of digits in base treeN).
 * Path[0] is the top level, path[depth-1] is the leaf level.
 */
function indexToPath(index, treeN, depth) {
    var digits = [];
    var n = index;
    for (var i = 0; i < depth; i++) {
        digits.push(n % treeN);
        n = Math.floor(n / treeN);
    }
    digits.reverse();
    return digits;
}

/**
 * Derive all leaf keys from the root key using the tree structure.
 * Uses memoisation to avoid re-deriving shared ancestors.
 *
 * @param {Buffer}  rootKey     32-byte root key
 * @param {Number}  chunkCount  Number of chunks
 * @param {Number}  treeN       Tree arity (default 2)
 * @return {{ keys: Buffer[], ivs: Buffer[], depth: Number }}
 */
function deriveLeafKeys(rootKey, chunkCount, treeN) {
    treeN = treeN || 2;
    if (chunkCount === 0) { return { keys: [], ivs: [], depth: 0 }; }

    // Compute tree depth: smallest d such that treeN^d >= chunkCount
    var depth = 1;
    var capacity = treeN;
    while (capacity < chunkCount) { depth++; capacity *= treeN; }

    // Derive all leaf keys with ancestor memoisation
    var cache = new Map();
    cache.set('', rootKey);
    var keys = new Array(chunkCount);
    var ivs  = new Array(chunkCount);

    for (var i = 0; i < chunkCount; i++) {
        var p = indexToPath(i, treeN, depth);
        var key = rootKey;
        var pathStr = '';
        for (var level = 0; level < p.length; level++) {
            var label = String(p[level]);
            var parentPath = pathStr;
            pathStr = pathStr ? (pathStr + '/' + label) : label;
            if (cache.has(pathStr)) {
                key = cache.get(pathStr);
            } else {
                var parent = cache.get(parentPath);
                key = hkdfDerive(parent, 'q.crypto.delegate.' + label, '', 32);
                cache.set(pathStr, key);
            }
        }
        keys[i] = key;
        // Deterministic IV derived from the leaf key and the chunk index
        ivs[i] = hkdfDerive(key, 'aes-gcm-iv.' + i, '', 12);
    }

    return { keys: keys, ivs: ivs, depth: depth };
}

// ─── Sequential encryption (fallback) ───────────────────────────────────────

function encryptChunk(key, iv, plaintext) {
    var cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    var ct     = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    var tag    = cipher.getAuthTag();
    var cid    = digestToCid(crypto.createHash('sha256').update(ct).update(tag).digest());

    // Frame: [u32be ctLen][iv 12][ct][tag 16]
    var head = Buffer.alloc(4);
    head.writeUInt32BE(ct.length);
    var frame = Buffer.concat([head, iv, ct, tag]);
    return { frame: frame, cid: cid };
}

function encryptSequential(plainChunks, rootKey, options) {
    var treeN = (options && options.treeN) || 2;
    var derived = deriveLeafKeys(rootKey, plainChunks.length, treeN);
    var frames = new Array(plainChunks.length);
    var cids   = new Array(plainChunks.length);

    for (var i = 0; i < plainChunks.length; i++) {
        var r = encryptChunk(derived.keys[i], derived.ivs[i], plainChunks[i]);
        frames[i] = r.frame;
        cids[i]   = r.cid;
    }

    // Merkle root from CIDs
    var Merkle  = require('../Q/Data/Merkle');
    return Merkle.build(cids).then(function (rootCid) {
        return { frames: frames, cids: cids, rootCid: rootCid, treeDepth: derived.depth };
    });
}

// ─── Parallel encryption with worker_threads ────────────────────────────────

function WorkerPool(size) {
    this.size    = size;
    this.workers = [];
    this.pending = new Map();
    this.nextId  = 0;
    this.robin   = 0;
    this._closed = false;

    var workerPath = path.join(__dirname, 'EncryptWorker.js');
    for (var i = 0; i < size; i++) {
        var w = new Worker(workerPath);
        var self = this;
        (function (worker) {
            worker.on('message', function (msg) {
                if (msg.type === 'results' && self.pending.has(msg.batchId)) {
                    self.pending.get(msg.batchId)(msg.results);
                    self.pending.delete(msg.batchId);
                }
            });
            worker.on('error', function () {});
        })(w);
        this.workers.push(w);
    }
}

WorkerPool.prototype.encrypt = function (chunks) {
    var self = this;
    var id = this.nextId++;
    var worker = this.workers[this.robin % this.size];
    this.robin++;
    return new Promise(function (resolve) {
        self.pending.set(id, resolve);
        // Serialise buffers to base64 for transfer
        var serialised = chunks.map(function (c) {
            return {
                index:     c.index,
                key:       c.key.toString('base64'),
                iv:        c.iv.toString('base64'),
                plaintext: c.plaintext.toString('base64')
            };
        });
        worker.postMessage({ type: 'encrypt', batchId: id, chunks: serialised });
    });
};

WorkerPool.prototype.close = function () {
    if (this._closed) { return; }
    this._closed = true;
    this.workers.forEach(function (w) {
        try { w.postMessage({ type: 'exit' }); } catch (e) {}
        try { w.terminate(); } catch (e) {}
    });
};

function encryptParallel(plainChunks, rootKey, options, pool) {
    var treeN = (options && options.treeN) || 2;
    var batchSize = (options && options.batchSize) || 16;
    var derived = deriveLeafKeys(rootKey, plainChunks.length, treeN);

    // Split chunks into batches and distribute across workers
    var batches = [];
    for (var i = 0; i < plainChunks.length; i += batchSize) {
        var batch = [];
        for (var j = i; j < Math.min(i + batchSize, plainChunks.length); j++) {
            batch.push({
                index:     j,
                key:       derived.keys[j],
                iv:        derived.ivs[j],
                plaintext: plainChunks[j]
            });
        }
        batches.push(batch);
    }

    // Send all batches to the pool
    var promises = batches.map(function (batch) {
        return pool.encrypt(batch);
    });

    return Promise.all(promises).then(function (resultBatches) {
        // Flatten and sort by index
        var all = [];
        resultBatches.forEach(function (batch) {
            batch.forEach(function (r) { all.push(r); });
        });
        all.sort(function (a, b) { return a.index - b.index; });

        var frames = all.map(function (r) { return Buffer.from(r.frame, 'base64'); });
        var cids   = all.map(function (r) { return r.cid; });

        var Merkle = require('../Q/Data/Merkle');
        return Merkle.build(cids).then(function (rootCid) {
            return { frames: frames, cids: cids, rootCid: rootCid, treeDepth: derived.depth };
        });
    });
}

// ─── Public API ─────────────────────────────────────────────────────────────

/**
 * @method create
 * @static
 * @param {Object} [options]
 * @param {Number} [options.workers=4]    Worker thread count (0 or no worker_threads → sequential)
 * @param {Number} [options.batchSize=16] Chunks per worker message
 * @return {Object} { encrypt, close, deriveLeafKeys }
 */
function create(options) {
    options = options || {};
    var workerCount = (options.workers != null) ? options.workers : 4;
    var batchSize   = options.batchSize || 16;
    var pool        = null;

    if (Worker && workerCount > 0) {
        try { pool = new WorkerPool(workerCount); } catch (e) { pool = null; }
    }

    var api = {
        /**
         * Encrypt chunks in parallel (or sequentially if no workers).
         * @param {Buffer[]}  plainChunks   Array of plaintext Buffers
         * @param {Buffer}    rootKey       32-byte root encryption key
         * @param {Object}    [opts]
         * @param {Number}    [opts.treeN=2]  Key derivation tree arity
         * @return {Promise<{ frames: Buffer[], cids: String[], rootCid: String, treeDepth: Number }>}
         */
        encrypt: function (plainChunks, rootKey, opts) {
            opts = opts || {};
            if (!pool || opts.sequential) {
                return encryptSequential(plainChunks, rootKey, opts);
            }
            return encryptParallel(plainChunks, rootKey, Object.assign({ batchSize: batchSize }, opts), pool);
        },

        /** Expose for testing: derive leaf keys without encrypting. */
        deriveLeafKeys: deriveLeafKeys,

        /** Shut down worker threads. */
        close: function () {
            if (pool) { pool.close(); pool = null; }
        }
    };
    return api;
}

module.exports = {
    create:         create,
    deriveLeafKeys: deriveLeafKeys,
    encryptChunk:   encryptChunk,
    indexToPath:    indexToPath
};
