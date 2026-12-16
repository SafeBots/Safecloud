'use strict';
/**
 * Tus.js — a dependency-free server for the tus resumable upload protocol 1.0.0.
 *
 * Implemented: core protocol (OPTIONS, HEAD, PATCH), the creation, expiration,
 * termination and checksum (sha256) extensions, and X-HTTP-Method-Override.
 * Not implemented: creation-defer-length, concatenation.
 *
 * This file knows nothing about Safecloud. It stages the bytes of each upload
 * in a file on disk and calls `options.onComplete(info)` once, when the last
 * byte has arrived. TusIngest.js is the Safecloud side of that hook.
 *
 * Every upload has a state record kept in memory and mirrored to `<id>.json`
 * next to the staged bytes `<id>.bin`, so uploads survive a restart. The staged
 * file's size is the source of truth for the offset.
 *
 * Extra response headers on HEAD (and on the PATCH that completes an upload),
 * set from fields that onComplete writes with `setState`:
 *   Safecloud-Status   receiving | staged | storing | stored | failed
 *   Safecloud-Stored   number of chunks handed to Drops so far
 *   Safecloud-Total    number of chunks in the upload
 *   Safecloud-Error    message when the status is failed
 *
 * @class Safecloud_Tus
 */

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');

const TUS_VERSION    = '1.0.0';
const OFFSET_TYPE    = 'application/offset+octet-stream';
const ID_RE          = /^[0-9a-f]{32}$/;
const MAX_META_BYTES = 16 * 1024;

const EXPOSE = [
    'Location', 'Upload-Offset', 'Upload-Length', 'Upload-Expires', 'Upload-Metadata',
    'Tus-Version', 'Tus-Resumable', 'Tus-Extension', 'Tus-Max-Size', 'Tus-Checksum-Algorithm',
    'Safecloud-Status', 'Safecloud-Stored', 'Safecloud-Total', 'Safecloud-Error'
].join(', ');

const ALLOW_HEADERS = [
    'Content-Type', 'Content-Length', 'Tus-Resumable', 'Upload-Length', 'Upload-Offset',
    'Upload-Metadata', 'Upload-Checksum', 'X-HTTP-Method-Override'
].join(', ');

function parseMetadata(header) {
    var out = {};
    if (!header) { return out; }
    String(header).split(',').forEach(function (pair) {
        pair = pair.trim();
        if (!pair) { return; }
        var sp  = pair.indexOf(' ');
        var key = sp < 0 ? pair : pair.slice(0, sp);
        var val = sp < 0 ? '' : pair.slice(sp + 1).trim();
        if (!/^[A-Za-z0-9_.\-]+$/.test(key)) { throw new Error('bad metadata key'); }
        if (val && !/^[A-Za-z0-9+/]*={0,2}$/.test(val)) { throw new Error('bad metadata value'); }
        out[key] = Buffer.from(val, 'base64').toString('utf8');
    });
    return out;
}

function nonNegInt(s) {
    if (typeof s !== 'string' || !/^\d{1,15}$/.test(s)) { return null; }
    return Number(s);
}

/**
 * @method create
 * @static
 * @param {Object}   options
 * @param {String}   options.dir               Directory for staged uploads (created if missing)
 * @param {String}   [options.basePath='/Safecloud/tus']  Where the handler is mounted
 * @param {Number}   [options.maxSize]         Largest single upload in bytes
 * @param {Number}   [options.expireMs]        An upload with no activity this long is deleted
 * @param {Number}   [options.maxActive]       Most unfinished uploads at once
 * @param {Number}   [options.maxStagedBytes]  Most declared bytes across unfinished uploads
 * @param {String}   [options.corsOrigin='*']  Access-Control-Allow-Origin
 * @param {Function} [options.validate]        (info, req) => null | {status, message}; called at creation
 * @param {Function} options.onComplete        (info, tus) => Promise; called once per completed upload
 * @param {Function} [options.now]             Clock, for tests
 * @param {Function} [options.log]
 * @return {Object} { handler, recover, get, setState, sweep, close }
 */
function create(options) {
    options = options || {};
    var dir            = options.dir;
    var basePath       = options.basePath       || '/Safecloud/tus';
    var maxSize        = options.maxSize        || 4 * 1024 * 1024 * 1024;
    var expireMs       = options.expireMs       || 24 * 3600 * 1000;
    var maxActive      = options.maxActive      || 64;
    var maxStagedBytes = options.maxStagedBytes || 32 * 1024 * 1024 * 1024;
    var corsOrigin     = options.corsOrigin     || '*';
    var now            = options.now            || Date.now;
    var log            = options.log            || function () {};
    if (!dir) { throw new Error('Tus.create: options.dir is required'); }
    if (typeof options.onComplete !== 'function') { throw new Error('Tus.create: options.onComplete is required'); }
    fs.mkdirSync(dir, { recursive: true });

    var uploads = new Map();

    function binPath(id)  { return path.join(dir, id + '.bin'); }
    function jsonPath(id) { return path.join(dir, id + '.json'); }

    function persist(info) {
        var copy = Object.assign({}, info);
        delete copy.locked;
        var tmp = jsonPath(info.id) + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(copy));
        fs.renameSync(tmp, jsonPath(info.id));
    }

    function remove(info, keepRecord) {
        uploads.delete(info.id);
        try { fs.unlinkSync(binPath(info.id)); } catch (e) {}
        if (!keepRecord) { try { fs.unlinkSync(jsonPath(info.id)); } catch (e) {} }
    }

    function isOpen(info) {
        return info.status === 'receiving' || info.status === 'staged' || info.status === 'storing';
    }

    function headers(res, extra) {
        res.setHeader('Access-Control-Allow-Origin', corsOrigin);
        res.setHeader('Access-Control-Allow-Methods', 'POST, HEAD, PATCH, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', ALLOW_HEADERS);
        res.setHeader('Access-Control-Expose-Headers', EXPOSE);
        res.setHeader('Access-Control-Max-Age', '86400');
        res.setHeader('Tus-Resumable', TUS_VERSION);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        if (extra) { Object.keys(extra).forEach(function (k) { res.setHeader(k, extra[k]); }); }
    }

    function reply(res, status, extra, text) {
        headers(res, extra);
        res.statusCode = status;
        if (text) {
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.end(text);
        } else {
            res.end();
        }
    }

    function stateHeaders(info) {
        var h = {
            'Upload-Offset':    String(info.offset),
            'Upload-Length':    String(info.length),
            'Upload-Expires':   new Date(info.expires).toUTCString(),
            'Safecloud-Status': info.status
        };
        if (info.stored != null) { h['Safecloud-Stored'] = String(info.stored); }
        if (info.total  != null) { h['Safecloud-Total']  = String(info.total); }
        if (info.error) { h['Safecloud-Error'] = String(info.error).replace(/[^\x20-\x7e]/g, ' ').slice(0, 200); }
        if (info.rawMetadata) { h['Upload-Metadata'] = info.rawMetadata; }
        return h;
    }

    function complete(info) {
        if (info.status !== 'receiving' && info.status !== 'staged') { return; }
        info.status = 'staged';
        info.error  = null;
        persist(info);
        setImmediate(function () {
            if (info.status !== 'staged') { return; }
            Promise.resolve()
                .then(function () { return options.onComplete(info, api); })
                .catch(function (err) {
                    info.status = 'failed';
                    info.error  = String(err && err.message || err);
                    persist(info);
                    log('Safecloud_Tus: onComplete failed for ' + info.id + ': ' + info.error);
                });
        });
    }

    function sweep() {
        var t = now();
        uploads.forEach(function (info) {
            if (info.expires > t) { return; }
            if (info.status === 'storing') { return; }
            remove(info);
        });
    }

    // ── creation ──────────────────────────────────────────────────────────
    function handleCreate(req, res) {
        var length = nonNegInt(req.headers['upload-length']);
        if (length == null) { return reply(res, 400, null, 'Upload-Length is required'); }
        if (length > maxSize) { return reply(res, 413, { 'Tus-Max-Size': String(maxSize) }, 'Upload too large'); }
        var raw = req.headers['upload-metadata'] || '';
        if (Buffer.byteLength(raw) > MAX_META_BYTES) { return reply(res, 400, null, 'Upload-Metadata too large'); }
        var metadata;
        try { metadata = parseMetadata(raw); } catch (e) { return reply(res, 400, null, 'Bad Upload-Metadata'); }

        sweep();
        var open = 0, staged = 0;
        uploads.forEach(function (u) { if (isOpen(u)) { open++; staged += u.length; } });
        if (open >= maxActive) { return reply(res, 429, { 'Retry-After': '60' }, 'Too many uploads in progress'); }
        if (staged + length > maxStagedBytes) { return reply(res, 507, null, 'Staging area is full'); }

        var info = {
            id: crypto.randomBytes(16).toString('hex'),
            length: length, offset: 0, metadata: metadata, rawMetadata: raw,
            created: now(), expires: now() + expireMs,
            status: 'receiving', stored: null, total: null, error: null
        };
        if (typeof options.validate === 'function') {
            var bad = options.validate(info, req);
            if (bad) { return reply(res, bad.status || 400, null, bad.message || 'Rejected'); }
        }
        fs.writeFileSync(binPath(info.id), '');
        uploads.set(info.id, info);
        persist(info);
        var location = basePath + '/' + info.id;
        reply(res, 201, { 'Location': location, 'Upload-Offset': '0', 'Upload-Expires': new Date(info.expires).toUTCString() });
        if (length === 0) { complete(info); }
    }

    // ── HEAD ──────────────────────────────────────────────────────────────
    function handleHead(info, req, res) {
        reply(res, 200, stateHeaders(info));
    }

    // ── PATCH ─────────────────────────────────────────────────────────────
    async function handlePatch(info, req, res) {
        if (String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== OFFSET_TYPE) {
            return reply(res, 415, null, 'Content-Type must be ' + OFFSET_TYPE);
        }
        var clientOffset = nonNegInt(req.headers['upload-offset']);
        if (clientOffset == null) { return reply(res, 400, null, 'Upload-Offset is required'); }
        if (info.locked) { return reply(res, 409, stateHeaders(info), 'Another request is writing this upload'); }
        if (clientOffset !== info.offset) { return reply(res, 409, stateHeaders(info), 'Offset mismatch'); }

        var declared = req.headers['content-length'] != null ? nonNegInt(String(req.headers['content-length'])) : null;
        if (declared != null && info.offset + declared > info.length) {
            return reply(res, 413, stateHeaders(info), 'Body exceeds Upload-Length');
        }

        var hash = null, expectDigest = null;
        if (req.headers['upload-checksum']) {
            var m = String(req.headers['upload-checksum']).trim().split(/\s+/);
            if (m.length !== 2 || m[0] !== 'sha256') { return reply(res, 400, null, 'Unsupported checksum algorithm'); }
            hash = crypto.createHash('sha256');
            expectDigest = m[1];
        }

        // An empty PATCH at the end of a finished upload re-runs a failed ingest.
        if (info.offset === info.length) {
            if (info.status === 'failed') { info.status = 'staged'; complete(info); }
            return reply(res, 204, stateHeaders(info));
        }

        info.locked = true;
        var startOffset = info.offset;
        var pos = startOffset;
        var fd  = fs.openSync(binPath(info.id), 'r+');
        var tooBig = false, aborted = false;
        try {
            for await (var chunk of req) {
                if (pos + chunk.length > info.length) { tooBig = true; break; }
                if (hash) { hash.update(chunk); }
                var done = 0;
                while (done < chunk.length) {
                    done += fs.writeSync(fd, chunk, done, chunk.length - done, pos + done);
                }
                pos += chunk.length;
            }
        } catch (e) {
            aborted = true;   // the client went away mid-body; keep what arrived
        }

        try {
            if (tooBig || (!aborted && hash && hash.digest('base64') !== expectDigest)) {
                fs.ftruncateSync(fd, startOffset);
                fs.closeSync(fd);
                info.locked = false;
                return reply(res, tooBig ? 413 : 460, stateHeaders(info), tooBig ? 'Body exceeds Upload-Length' : 'Checksum mismatch');
            }
            if (aborted && hash) {
                // A partial body cannot be checked against the checksum of the whole body.
                fs.ftruncateSync(fd, startOffset);
                pos = startOffset;
            }
            fs.closeSync(fd);
        } catch (e) {
            try { fs.closeSync(fd); } catch (e2) {}
        }

        info.offset  = pos;
        info.expires = now() + expireMs;
        info.locked  = false;
        persist(info);
        if (aborted) { return; }
        if (info.offset === info.length) { complete(info); }
        reply(res, 204, stateHeaders(info));
    }

    // ── DELETE ────────────────────────────────────────────────────────────
    function handleDelete(info, req, res) {
        if (info.locked || info.status === 'storing') { return reply(res, 409, stateHeaders(info), 'Upload is busy'); }
        remove(info);
        reply(res, 204);
    }

    // ── routing ───────────────────────────────────────────────────────────
    function handler(req, res, next) {
        var method = req.method;
        if (method === 'POST' && req.headers['x-http-method-override']) {
            method = String(req.headers['x-http-method-override']).toUpperCase();
        }
        var rel = (req.url || '/').split('?')[0];
        var id  = rel.replace(/^\/+|\/+$/g, '');

        if (method === 'OPTIONS') {
            return reply(res, 204, {
                'Tus-Version': TUS_VERSION,
                'Tus-Extension': 'creation,expiration,termination,checksum',
                'Tus-Max-Size': String(maxSize),
                'Tus-Checksum-Algorithm': 'sha256'
            });
        }
        if (req.headers['tus-resumable'] !== TUS_VERSION) {
            return reply(res, 412, { 'Tus-Version': TUS_VERSION }, 'Unsupported Tus-Resumable version');
        }
        if (!id) {
            if (req.method === 'POST' && method === 'POST') { return handleCreate(req, res); }
            return reply(res, 405, null, 'Method not allowed');
        }
        if (!ID_RE.test(id)) { return reply(res, 404, null, 'Not found'); }
        var info = uploads.get(id);
        if (info && isOpen(info) && info.expires <= now() && info.status !== 'storing') { remove(info); info = null; }
        if (!info) { return reply(res, 404, null, 'Not found'); }

        if (method === 'HEAD')   { return handleHead(info, req, res); }
        if (method === 'PATCH')  { return handlePatch(info, req, res).catch(function (e) {
            log('Safecloud_Tus: PATCH failed: ' + (e && e.message));
            if (!res.headersSent) { reply(res, 500, null, 'Internal error'); }
        }); }
        if (method === 'DELETE') { return handleDelete(info, req, res); }
        return reply(res, 405, null, 'Method not allowed');
    }

    /** Reload staged uploads after a restart and resume any ingest that was cut short. */
    function recover() {
        var resumed = 0;
        fs.readdirSync(dir).forEach(function (name) {
            var m = /^([0-9a-f]{32})\.json$/.exec(name);
            if (!m) { return; }
            var info;
            try { info = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch (e) { return; }
            if (!info || info.id !== m[1]) { return; }
            var size = 0;
            try { size = fs.statSync(binPath(info.id)).size; } catch (e) {}
            if (info.status === 'stored') {
                if (info.expires <= now()) { remove(info); return; }
                uploads.set(info.id, info);
                return;
            }
            if (info.expires <= now()) { remove(info); return; }
            info.offset = Math.min(size, info.length);
            if (info.status === 'storing') { info.status = 'staged'; }
            uploads.set(info.id, info);
            if (info.offset === info.length && info.status !== 'failed') { complete(info); resumed++; }
        });
        return resumed;
    }

    var timer = setInterval(sweep, 60 * 1000);
    if (timer.unref) { timer.unref(); }

    var api = {
        handler: handler,
        recover: recover,
        sweep:   sweep,
        get:     function (id) { return uploads.get(id) || null; },
        /** Update fields that HEAD reports; used by onComplete. */
        setState: function (info, fields) { Object.assign(info, fields); persist(info); },
        /** Delete the staged bytes of a stored upload; the record stays until it expires. */
        release: function (info) { try { fs.unlinkSync(binPath(info.id)); } catch (e) {} },
        binPath: binPath,
        close:   function () { clearInterval(timer); }
    };
    return api;
}

module.exports = { create: create, parseMetadata: parseMetadata, TUS_VERSION: TUS_VERSION };
