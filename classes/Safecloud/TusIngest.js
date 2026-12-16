'use strict';
/**
 * TusIngest.js — the Safecloud side of the tus endpoint.
 *
 * A client that encrypts in the browser sends the finished ciphertext of one
 * track as a single tus upload. The bytes are a sequence of frames:
 *
 *     [ u32be ctLen ][ iv: 12 bytes ][ ciphertext: ctLen bytes ][ tag: 16 bytes ]
 *
 * one frame per chunk, in chunk order. The Jet never holds a key. When the last
 * byte has been staged, this module reads the frames back in batches, computes
 * each chunk's CID (SHA-256 over ciphertext followed by tag, the same rule the
 * Drops enforce), and hands every batch to the Jet's ordinary subtree put with
 * the chunkOffset / totalChunks bookkeeping that the socket path already uses.
 * That put is idempotent per (rootCid, link, offset), so a failed ingest can be
 * re-run safely.
 *
 * Upload-Metadata keys (values are UTF-8 strings):
 *   rootCid      required  Merkle root of the whole object
 *   chunkCount   required  number of frames in this upload
 *   treeN        optional  tree arity
 *   treeDepth    optional  tree depth
 *   link         optional  only "track/data" is accepted over tus (the default)
 *   cidsDigest   optional  hex SHA-256 over the chunk CIDs joined with "\n";
 *                          checked before anything is stored, which catches a
 *                          resumed upload whose bytes differ from the first try
 *   tags         optional  JSON array of strings attached to each chunk
 *   grants       optional  JSON array of OCP grants, passed through to the put
 *   payments     optional  JSON array of payment tokens, passed through
 *   publisherId, streamName   optional  enable the Streams write check
 *
 * @class Safecloud_TusIngest
 */

const fs     = require('fs');
const crypto = require('crypto');
const digestToCid = require('./RawCID');

const IV_BYTES  = 12;
const TAG_BYTES = 16;
const HEAD_BYTES = 4;
const MIN_FRAME = HEAD_BYTES + IV_BYTES + TAG_BYTES;
const MAX_CT    = 64 * 1024 * 1024;

function intField(meta, name, required) {
    var s = meta[name];
    if (s == null || s === '') { return required ? NaN : null; }
    if (!/^\d{1,9}$/.test(s)) { return NaN; }
    return Number(s);
}

function jsonArray(meta, name) {
    if (!meta[name]) { return []; }
    var v = JSON.parse(meta[name]);
    if (!Array.isArray(v)) { throw new Error(name + ' must be an array'); }
    return v;
}

function readExact(fd, pos, n) {
    var buf = Buffer.allocUnsafe(n);
    var done = 0;
    while (done < n) {
        var got = fs.readSync(fd, buf, done, n - done, pos + done);
        if (got <= 0) { throw new Error('staged file ended early'); }
        done += got;
    }
    return buf;
}

/**
 * Iterate the frames of a staged file. Each frame is
 * { index, start, ctLen, iv, ct, tag }; the buffers are slices of one read.
 * Throws if the framing is inconsistent with `length`.
 */
function* iterFrames(fd, length) {
    var pos = 0, index = 0;
    while (pos < length) {
        if (length - pos < MIN_FRAME) { throw new Error('truncated frame at ' + pos); }
        var ctLen = readExact(fd, pos, HEAD_BYTES).readUInt32BE(0);
        if (ctLen > MAX_CT) { throw new Error('frame ' + index + ' is too large'); }
        var total = HEAD_BYTES + IV_BYTES + ctLen + TAG_BYTES;
        if (pos + total > length) { throw new Error('frame ' + index + ' runs past the end'); }
        var body = readExact(fd, pos + HEAD_BYTES, total - HEAD_BYTES);
        yield {
            index: index,
            start: pos,
            ctLen: ctLen,
            iv:  body.subarray(0, IV_BYTES),
            ct:  body.subarray(IV_BYTES, IV_BYTES + ctLen),
            tag: body.subarray(IV_BYTES + ctLen)
        };
        pos += total;
        index++;
    }
}

/** Visit every frame; returns the frame count. */
function walkFrames(fd, length, visit) {
    var n = 0;
    for (var f of iterFrames(fd, length)) { visit(f); n++; }
    return n;
}

function cidOf(ct, tag) {
    return digestToCid(crypto.createHash('sha256').update(ct).update(tag).digest());
}

/**
 * @method create
 * @static
 * @param {Object}   o
 * @param {Function} o.putBatch   (payload) => Promise<{results:[{cid,stored}]}>; rejects on error
 * @param {Function} [o.log]
 * @param {Number}   [o.batchBytes=6291456]
 * @param {Number}   [o.batchChunks=128]
 * @return {Object} { validate, run }
 */
function create(o) {
    var log         = o.log || function () {};
    var batchBytes  = o.batchBytes  || 6 * 1024 * 1024;
    var batchChunks = o.batchChunks || 128;
    var requireGrants = o.requireGrants || function () { return false; };

    /** Creation-time check: reject an upload that cannot possibly be ingested. */
    function validate(info) {
        var m = info.metadata || {};
        if (!m.rootCid || m.rootCid.length > 200) { return { status: 400, message: 'rootCid metadata is required' }; }
        var count = intField(m, 'chunkCount', true);
        if (!(count >= 1)) { return { status: 400, message: 'chunkCount metadata is required' }; }
        if (isNaN(intField(m, 'treeN', false)) || isNaN(intField(m, 'treeDepth', false))) {
            return { status: 400, message: 'treeN and treeDepth must be integers' };
        }
        if (m.link && m.link !== 'track/data') { return { status: 400, message: 'only link track/data is accepted over tus' }; }
        if (m.cidsDigest && !/^[0-9a-f]{64}$/.test(m.cidsDigest)) { return { status: 400, message: 'cidsDigest must be hex sha256' }; }
        if (m.syncMode && m.syncMode !== 'partial' && m.syncMode !== 'full') {
            return { status: 400, message: 'syncMode must be "partial" or "full"' };
        }
        if (info.length < count * MIN_FRAME) { return { status: 400, message: 'Upload-Length is too small for chunkCount' }; }
        try {
            jsonArray(m, 'tags'); jsonArray(m, 'payments');
            var grants = jsonArray(m, 'grants');
            if (requireGrants() && !grants.length) { return { status: 403, message: 'grants are required' }; }
        } catch (e) { return { status: 400, message: 'bad JSON metadata: ' + e.message }; }
        return null;
    }

    /** Run once the last byte is staged. Resolves when every chunk is stored. */
    function run(info, tus) {
        var m       = info.metadata;
        var count   = intField(m, 'chunkCount', true);
        var treeN   = intField(m, 'treeN', false);
        var treeDepth = intField(m, 'treeDepth', false);
        var tags    = jsonArray(m, 'tags');
        var grants  = jsonArray(m, 'grants');
        var payments = jsonArray(m, 'payments');
        var fd      = fs.openSync(tus.binPath(info.id), 'r');

        function fail(message) {
            try { fs.closeSync(fd); } catch (e) {}
            tus.setState(info, { status: 'failed', error: message });
            log('Safecloud_TusIngest: ' + info.id + ' failed: ' + message);
        }

        tus.setState(info, { status: 'storing', stored: 0, total: count, error: null });

        // Pass 1 stores nothing. It checks the framing and the CID digest.
        var seen;
        try {
            var cids = [];
            seen = walkFrames(fd, info.length, function (f) { cids.push(cidOf(f.ct, f.tag)); });
            if (seen !== count) { return fail('expected ' + count + ' frames, found ' + seen); }
            if (m.cidsDigest) {
                var d = crypto.createHash('sha256').update(cids.join('\n')).digest('hex');
                if (d !== m.cidsDigest) { return fail('chunk digest does not match cidsDigest'); }
            }
        } catch (e) { return fail(String(e.message || e)); }

        // Pass 2 hands batches to the Jet's subtree put, one at a time, so the
        // staged file is never read faster than the Drops accept it.
        async function ingest() {
            var batch = [], batchSize = 0, offset = 0;
            async function flush() {
                if (!batch.length) { return; }
                var chunks = batch, at = offset;
                batch = []; batchSize = 0; offset += chunks.length;
                var payload = {
                    chunks: chunks, link: ['track', 'data'], grants: grants, payments: payments,
                    chunkOffset: at, totalChunks: count, rootCid: m.rootCid
                };
                if (treeN)     { payload.treeN = treeN; }
                if (treeDepth) { payload.treeDepth = treeDepth; }
                if (m.publisherId) { payload.publisherId = m.publisherId; }
                if (m.streamName)  { payload.streamName  = m.streamName; }
                var res = await o.putBatch(payload);
                var results = (res && res.results) || [];
                var stored = results.filter(function (r) { return r && r.stored; }).length;
                if (stored !== chunks.length) {
                    throw new Error('only ' + stored + ' of ' + chunks.length + ' chunks were stored at offset ' + at);
                }
                tus.setState(info, { stored: at + chunks.length });
            }
            for (var f of iterFrames(fd, info.length)) {
                batch.push({
                    cid:        cidOf(f.ct, f.tag),
                    iv:         f.iv.toString('base64'),
                    ciphertext: f.ct.toString('base64'),
                    tag:        f.tag.toString('base64'),
                    size:       f.ctLen,
                    tags:       tags
                });
                batchSize += f.ctLen;
                if (batchSize >= batchBytes || batch.length >= batchChunks) { await flush(); }
            }
            await flush();
        }

        return ingest().then(function () {
            try { fs.closeSync(fd); } catch (e) {}
            tus.setState(info, { status: 'stored', stored: count, total: count, error: null });
            tus.release(info);
        }).catch(function (e) { fail(String(e && e.message || e)); });
    }

    return { validate: validate, run: run, walkFrames: walkFrames, cidOf: cidOf };
}

module.exports = { create: create, walkFrames: walkFrames, iterFrames: iterFrames, cidOf: cidOf, FRAME_OVERHEAD: MIN_FRAME };
