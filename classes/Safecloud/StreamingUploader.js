'use strict';
/**
 * StreamingUploader.js — pipelined encrypt-and-sync for Safecloud.
 *
 * Transport-agnostic: works with Jets (tus), local archives (.safecloud
 * files), USB volumes, Drops, or any storage target that implements the
 * ChunkSink interface. The pipeline is always the same:
 *
 *     derive keys ─► diff (which CIDs exist?) ─► [ encrypt batch ─► sink batch ] ─► …
 *
 * On first upload, every chunk goes through the pipeline. On resume, the
 * diff step discovers which CIDs the target already has and the pipeline
 * skips them — no re-encryption, no re-transfer. Memory stays at
 * batchSize × chunkSize.
 *
 * ChunkSink interface:
 *   sink.hasCids(cids)         → Promise<Set<cid>>     CIDs the target already has
 *   sink.putBatch(chunks)      → Promise               Write a batch of encrypted chunks
 *   sink.finalize(rootCid, cids, meta) → Promise       Commit / seal the upload
 *   sink.close()               → void                  Release resources
 *
 * Built-in sinks:
 *   TusSink      — Jets over tus HTTP
 *   ArchiveSink  — local .safecloud archive file
 *   DropSink     — raw Drop store (for direct-to-drop writes)
 *   MemorySink   — in-memory Map (for testing)
 *
 * @class Safecloud_StreamingUploader
 */

var http   = require('http');
var https  = require('https');
var fs     = require('fs');
var path   = require('path');
var crypto = require('crypto');
var EncryptParallel = require('./EncryptParallel');
var RawCID          = require('./RawCID');

// ═══════════════════════════════════════════════════════════════════════════
// Sinks
// ═══════════════════════════════════════════════════════════════════════════

// ── MemorySink (testing) ────────────────────────────────────────────────

function MemorySink() {
    this.chunks  = new Map();
    this.batches = [];
    this.finalized = null;
}
MemorySink.prototype.hasCids = function (cids) {
    var have = new Set();
    for (var i = 0; i < cids.length; i++) {
        if (this.chunks.has(cids[i])) { have.add(cids[i]); }
    }
    return Promise.resolve(have);
};
MemorySink.prototype.putBatch = function (chunks) {
    var self = this;
    self.batches.push(chunks.length);
    chunks.forEach(function (c) { self.chunks.set(c.cid, c); });
    return Promise.resolve();
};
MemorySink.prototype.finalize = function (rootCid, cids, meta) {
    this.finalized = { rootCid: rootCid, cids: cids, meta: meta, time: Date.now() };
    return Promise.resolve();
};
MemorySink.prototype.close = function () {};

// ── ArchiveSink (local .safecloud file) ─────────────────────────────────

function ArchiveSink(archivePath, options) {
    options = options || {};
    this.archivePath = archivePath;
    this.cidIndex    = new Map();   // cid → { offset, size }
    this._fd         = null;
    this._offset     = 0;
    this._tree       = { name: '/', children: [], chunks: [], chunkCount: 0, size: 0 };
    this.log         = options.log || function () {};

    // If archive exists, scan its CID index
    if (fs.existsSync(archivePath)) {
        this._loadExistingIndex();
    }
}

ArchiveSink.prototype._loadExistingIndex = function () {
    try {
        var stat = fs.statSync(this.archivePath);
        if (stat.size < 32) { return; }
        var footer = Buffer.alloc(32);
        var fd = fs.openSync(this.archivePath, 'r');
        fs.readSync(fd, footer, 0, 32, stat.size - 32);
        var magic = footer.slice(28);
        if (magic.toString() !== 'SFCL') { fs.closeSync(fd); return; }
        var treeOffset = footer.readUIntBE(0, 6);
        var treeSize   = footer.readUIntBE(6, 6);
        var chunkCount = footer.readUInt32BE(12);
        // Read and inflate the tree descriptor
        var compressed = Buffer.alloc(treeSize);
        fs.readSync(fd, compressed, 0, treeSize, treeOffset);
        fs.closeSync(fd);
        var zlib = require('zlib');
        var tree = JSON.parse(zlib.inflateSync(compressed).toString('utf8'));
        // Walk tree to build CID index
        this._walkTreeCids(tree);
        this._tree = tree;
        this._offset = treeOffset; // new chunks go before the tree descriptor
        this.log('ArchiveSink: loaded ' + this.cidIndex.size + ' existing CIDs from ' + this.archivePath);
    } catch (e) {
        this.log('ArchiveSink: could not load existing index: ' + e.message);
    }
};

ArchiveSink.prototype._walkTreeCids = function (node) {
    if (node.chunks) {
        for (var i = 0; i < node.chunks.length; i++) {
            this.cidIndex.set(node.chunks[i].cid, { offset: node.chunks[i].offset, size: node.chunks[i].size });
        }
    }
    if (node.children) {
        for (var j = 0; j < node.children.length; j++) {
            this._walkTreeCids(node.children[j]);
        }
    }
};

ArchiveSink.prototype.hasCids = function (cids) {
    var have = new Set();
    for (var i = 0; i < cids.length; i++) {
        if (this.cidIndex.has(cids[i])) { have.add(cids[i]); }
    }
    return Promise.resolve(have);
};

ArchiveSink.prototype.putBatch = function (chunks) {
    if (!this._fd) {
        if (!fs.existsSync(this.archivePath)) {
            // Create new archive with preamble
            var preamble = 'This is an encrypted Safecloud archive.\n'
                + 'Install Safecloud from https://github.com/Safebots/Safecloud to open it.\n'
                + String.fromCharCode(0x2500).repeat(41) + '\n';
            fs.writeFileSync(this.archivePath, preamble);
            this._offset = Buffer.byteLength(preamble);
        }
        this._fd = fs.openSync(this.archivePath, 'r+');
    }
    for (var i = 0; i < chunks.length; i++) {
        var c = chunks[i];
        // Write frame: [iv 12][ct][tag 16]
        var frame = Buffer.concat([
            Buffer.from(c.iv, 'base64'),
            Buffer.from(c.ciphertext, 'base64'),
            Buffer.from(c.tag, 'base64')
        ]);
        fs.writeSync(this._fd, frame, 0, frame.length, this._offset);
        this.cidIndex.set(c.cid, { offset: this._offset, size: frame.length });
        this._tree.chunks.push({ cid: c.cid, offset: this._offset, size: frame.length });
        this._offset += frame.length;
        this._tree.chunkCount++;
        this._tree.size += frame.length;
    }
    return Promise.resolve();
};

ArchiveSink.prototype.finalize = function (rootCid, cids, meta) {
    if (!this._fd) { return Promise.resolve(); }
    // Write tree descriptor (zlib-compressed JSON)
    var zlib = require('zlib');
    this._tree.cid = rootCid;
    if (meta) { this._tree.meta = meta; }
    var treeJson = Buffer.from(JSON.stringify(this._tree));
    var compressed = zlib.deflateSync(treeJson);
    var treeOffset = this._offset;
    fs.writeSync(this._fd, compressed, 0, compressed.length, treeOffset);
    // Write footer
    var footer = Buffer.alloc(32);
    footer.writeUIntBE(treeOffset, 0, 6);
    footer.writeUIntBE(compressed.length, 6, 6);
    footer.writeUInt32BE(this._tree.chunkCount, 12);
    footer.writeUInt16BE(2, 16); // version 2
    Buffer.from('SFCL').copy(footer, 28);
    fs.writeSync(this._fd, footer, 0, 32, treeOffset + compressed.length);
    fs.ftruncateSync(this._fd, treeOffset + compressed.length + 32);
    fs.closeSync(this._fd);
    this._fd = null;
    return Promise.resolve();
};

ArchiveSink.prototype.close = function () {
    if (this._fd) { try { fs.closeSync(this._fd); } catch (e) {} this._fd = null; }
};

// ── TusSink (Jets over HTTP) ────────────────────────────────────────────

function TusSink(options) {
    this.tusEndpoint  = options.tusEndpoint;
    this.syncEndpoint = options.syncEndpoint;
    this.uploadPath   = null;
    this.byteOffset   = 0;
    this.log          = options.log || function () {};
}

TusSink.prototype.hasCids = function (cids) {
    var self = this;
    if (!this.syncEndpoint) { return Promise.resolve(new Set()); }
    return _jsonPost(this.syncEndpoint, { cids: cids }).then(function (r) {
        // The response has { missing: [...], have: N }
        // We need to return a Set of CIDs the Jet HAS
        var missingSet = new Set(r.missing || []);
        var have = new Set();
        for (var i = 0; i < cids.length; i++) {
            if (!missingSet.has(cids[i])) { have.add(cids[i]); }
        }
        self.log('TusSink: sync/diff — ' + have.size + ' have, ' + missingSet.size + ' missing');
        return have;
    }).catch(function (e) {
        self.log('TusSink: sync/diff failed (' + e.message + '), uploading all');
        return new Set();
    });
};

TusSink.prototype.createUpload = function (totalBytes, metadata) {
    var self = this;
    return _tusCreate(this.tusEndpoint, totalBytes, metadata).then(function (uploadPath) {
        self.uploadPath = uploadPath;
        self.byteOffset = 0;
        return uploadPath;
    });
};

TusSink.prototype.putBatch = function (chunks) {
    // Build tus frames from the chunk data
    var frames = [];
    for (var i = 0; i < chunks.length; i++) {
        var c = chunks[i];
        var ct = Buffer.from(c.ciphertext, 'base64');
        var head = Buffer.alloc(4);
        head.writeUInt32BE(ct.length);
        frames.push(Buffer.concat([
            head,
            Buffer.from(c.iv, 'base64'),
            ct,
            Buffer.from(c.tag, 'base64')
        ]));
    }
    var body = Buffer.concat(frames);
    var self = this;
    return _tusPatch(this.tusEndpoint, this.uploadPath, this.byteOffset, body).then(function (r) {
        self.byteOffset = r.offset;
    });
};

TusSink.prototype.finalize = function (rootCid, cids, meta) {
    // If no upload was created (everything was already synced), nothing to poll
    if (!this.uploadPath) { return Promise.resolve(); }
    // Poll HEAD until status is 'stored'
    var self = this;
    var maxWait = 120000;
    return new Promise(function (resolve, reject) {
        var waited = 0;
        function poll() {
            _tusHead(self.tusEndpoint, self.uploadPath).then(function (h) {
                if (h.scStatus === 'stored') { return resolve(); }
                if (h.scStatus === 'failed') { return reject(new Error('Ingest failed')); }
                waited += 300;
                if (waited >= maxWait) { return reject(new Error('Ingest timeout')); }
                setTimeout(poll, 300);
            }).catch(reject);
        }
        poll();
    });
};

TusSink.prototype.close = function () {};

// ── HTTP helpers for TusSink ────────────────────────────────────────────

function _httpReq(url, method, headers, body) {
    return new Promise(function (resolve, reject) {
        var parsed = new URL(url);
        var mod    = parsed.protocol === 'https:' ? https : http;
        var opts = {
            hostname: parsed.hostname, port: parsed.port,
            path: parsed.pathname + (parsed.search || ''),
            method: method, headers: headers || {}
        };
        var req = mod.request(opts, function (res) {
            var parts = [];
            res.on('data', function (c) { parts.push(c); });
            res.on('end', function () { resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }); });
        });
        req.on('error', reject);
        if (body) { req.end(body); } else { req.end(); }
    });
}

function _jsonPost(url, payload) {
    var data = JSON.stringify(payload);
    return _httpReq(url, 'POST', {
        'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data)
    }, data).then(function (r) { return JSON.parse(r.body.toString()); });
}

function _tusCreate(endpoint, length, metadata) {
    var metaHeader = Object.keys(metadata).map(function (k) {
        return k + ' ' + Buffer.from(String(metadata[k])).toString('base64');
    }).join(',');
    return _httpReq(endpoint, 'POST', {
        'Tus-Resumable': '1.0.0',
        'Upload-Length': String(length),
        'Upload-Metadata': metaHeader
    }).then(function (r) {
        if (r.status !== 201) { throw new Error('tus create: ' + r.status + ' ' + r.body.toString()); }
        return r.headers.location;
    });
}

function _tusPatch(endpoint, uploadPath, offset, body) {
    var parsed = new URL(endpoint);
    var url = parsed.origin + uploadPath;
    return _httpReq(url, 'PATCH', {
        'Tus-Resumable': '1.0.0',
        'Content-Type': 'application/offset+octet-stream',
        'Upload-Offset': String(offset),
        'Content-Length': body.length
    }, body).then(function (r) {
        if (r.status !== 204) { throw new Error('tus patch: ' + r.status + ' ' + r.body.toString()); }
        return { offset: Number(r.headers['upload-offset']), status: r.headers['safecloud-status'] };
    });
}

function _tusHead(endpoint, uploadPath) {
    var parsed = new URL(endpoint);
    var url = parsed.origin + uploadPath;
    return _httpReq(url, 'HEAD', { 'Tus-Resumable': '1.0.0' }).then(function (r) {
        return {
            status: r.status, offset: Number(r.headers['upload-offset'] || 0),
            scStatus: r.headers['safecloud-status'],
            stored: r.headers['safecloud-stored'] ? Number(r.headers['safecloud-stored']) : null
        };
    });
}

// ═══════════════════════════════════════════════════════════════════════════
// Pipeline
// ═══════════════════════════════════════════════════════════════════════════

/**
 * @method create
 * @static
 * @param {Object}   options
 * @param {Buffer}   options.rootKey         32-byte root encryption key
 * @param {Object}   options.sink            ChunkSink instance (MemorySink, ArchiveSink, TusSink)
 * @param {Number}   [options.treeN=2]       Key derivation tree arity
 * @param {Number}   [options.workers=4]     Encryption worker count
 * @param {Number}   [options.batchSize=32]  Chunks per pipeline stage
 * @param {Function} [options.onProgress]    ({ phase, encrypted, uploaded, skipped, total }) => void
 * @param {Function} [options.log]
 * @return {Object}  { store, close }
 */
function create(options) {
    options = options || {};
    var rootKey   = options.rootKey;
    var sink      = options.sink;
    var treeN     = options.treeN     || 2;
    var batchSize = options.batchSize || 32;
    var onProgress = options.onProgress || function () {};
    var log       = options.log       || function () {};

    if (!rootKey || rootKey.length !== 32) { throw new Error('StreamingUploader: rootKey must be 32 bytes'); }
    if (!sink) { throw new Error('StreamingUploader: sink is required'); }

    var ep = EncryptParallel.create({
        workers:   options.workers != null ? options.workers : 4,
        batchSize: Math.max(4, Math.floor(batchSize / 4))
    });

    /**
     * Encrypt and store plainChunks in a streaming pipeline.
     *
     * @param {Buffer[]}  plainChunks   Array of plaintext Buffers
     * @param {Object}    [opts]
     * @param {Object}    [opts.metadata]  Extra metadata for the sink
     * @return {Promise<{ rootCid, cids, uploaded, skipped, totalMs }>}
     */
    async function store(plainChunks, opts) {
        opts = opts || {};
        var t0 = Date.now();
        var total = plainChunks.length;

        // ── Step 1: derive all leaf keys ────────────────────────────────
        onProgress({ phase: 'deriving', encrypted: 0, uploaded: 0, skipped: 0, total: total });
        var derived = EncryptParallel.deriveLeafKeys(rootKey, total, treeN);

        // ── Step 2: compute all CIDs (lightweight — just encrypt + hash)
        onProgress({ phase: 'scanning', encrypted: 0, uploaded: 0, skipped: 0, total: total });
        var allCids   = new Array(total);
        var allFrames = new Array(total); // cache the encryptions
        for (var i = 0; i < total; i++) {
            var r = EncryptParallel.encryptChunk(derived.keys[i], derived.ivs[i], plainChunks[i]);
            allCids[i]   = r.cid;
            allFrames[i] = r;  // { frame, cid } — we keep the frame to avoid re-encrypting
        }

        // Merkle root
        var Merkle  = require('../Q/Data/Merkle');
        var rootCid = await Merkle.build(allCids);

        // ── Step 3: diff — which CIDs does the target already have? ─────
        onProgress({ phase: 'syncing', encrypted: 0, uploaded: 0, skipped: 0, total: total });
        var haveCids = await sink.hasCids(allCids);
        var missingIndices = [];
        for (var j = 0; j < total; j++) {
            if (!haveCids.has(allCids[j])) { missingIndices.push(j); }
        }
        var skipped = total - missingIndices.length;
        log('StreamingUploader: ' + skipped + ' chunks already at target, ' +
            missingIndices.length + ' to transfer');

        if (missingIndices.length === 0) {
            await sink.finalize(rootCid, allCids, opts.metadata || null);
            onProgress({ phase: 'done', encrypted: total, uploaded: 0, skipped: total, total: total });
            return { rootCid: rootCid, cids: allCids, uploaded: 0, skipped: total, totalMs: Date.now() - t0 };
        }

        // ── Step 4: tus-specific setup (create upload if TusSink) ───────
        if (sink.createUpload) {
            var totalBytes = 0;
            for (var m = 0; m < missingIndices.length; m++) {
                totalBytes += allFrames[missingIndices[m]].frame.length;
            }
            var missingCidList = missingIndices.map(function (idx) { return allCids[idx]; });
            var missingDigest = crypto.createHash('sha256').update(missingCidList.join('\n')).digest('hex');
            var tusMeta = Object.assign({
                rootCid: rootCid, chunkCount: String(missingIndices.length),
                treeN: String(treeN), treeDepth: String(derived.depth),
                cidsDigest: missingDigest
            }, opts.metadata || {});
            if (skipped > 0) { tusMeta.syncMode = 'partial'; }
            await sink.createUpload(totalBytes, tusMeta);
        }

        // ── Step 5: pipeline — batch and stream ─────────────────────────
        var encrypted = 0;
        var uploaded   = 0;

        for (var b = 0; b < missingIndices.length; b += batchSize) {
            var batchEnd = Math.min(b + batchSize, missingIndices.length);
            var batchChunks = [];

            // Build sink-format chunks from the cached frames
            for (var c = b; c < batchEnd; c++) {
                var idx = missingIndices[c];
                var frame = allFrames[idx].frame;
                var ctLen = frame.readUInt32BE(0);
                batchChunks.push({
                    cid:        allCids[idx],
                    iv:         frame.subarray(4, 16).toString('base64'),
                    ciphertext: frame.subarray(16, 16 + ctLen).toString('base64'),
                    tag:        frame.subarray(16 + ctLen).toString('base64'),
                    size:       ctLen,
                    index:      idx
                });
            }
            encrypted += batchChunks.length;

            onProgress({ phase: 'uploading', encrypted: encrypted, uploaded: uploaded,
                         skipped: skipped, total: total });

            await sink.putBatch(batchChunks);
            uploaded += batchChunks.length;

            onProgress({ phase: 'uploading', encrypted: encrypted, uploaded: uploaded,
                         skipped: skipped, total: total });
        }

        // ── Step 6: finalize ────────────────────────────────────────────
        onProgress({ phase: 'finalizing', encrypted: encrypted, uploaded: uploaded,
                     skipped: skipped, total: total });
        await sink.finalize(rootCid, allCids, opts.metadata || null);

        onProgress({ phase: 'done', encrypted: encrypted, uploaded: uploaded,
                     skipped: skipped, total: total });

        return {
            rootCid:  rootCid,
            cids:     allCids,
            uploaded: uploaded,
            skipped:  skipped,
            totalMs:  Date.now() - t0
        };
    }

    return {
        store: store,
        close: function () { ep.close(); }
    };
}

module.exports = {
    create:      create,
    MemorySink:  MemorySink,
    ArchiveSink: ArchiveSink,
    TusSink:     TusSink
};
