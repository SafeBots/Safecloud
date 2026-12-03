'use strict';
/**
 * Safecloud Backup — Content-Defined Chunking (CDC)
 *
 * Splits a buffer into variable-size chunks using a Buzhash rolling hash.
 * Content-defined boundaries re-synchronize after insertions, so only the
 * first chunk shifts when bytes are prepended — every subsequent boundary
 * stays put within one average-chunk-length.
 *
 * Parameters (same family as Borg / Restic):
 *   Window size:    48 bytes
 *   Average chunk:  64 KB  (mask = 0xFFFF, 16 bits)
 *   Minimum chunk:  32 KB  (never split below this)
 *   Maximum chunk:  1 MB   (always split above this)
 *
 * Boundary condition:
 *   buzhash(window) & mask === 0
 *
 * Privacy: chunks are padded to fixed size classes (32K, 64K, 128K, 256K,
 * 512K, 1M) before encryption, preventing size-based inference by Drop
 * operators. The padding is stripped on decryption using the original size
 * stored in the manifest.
 *
 * @module Safecloud/Backup/CDC
 */

// ─── Buzhash table ───────────────────────────────────────────────────────────
// 256-entry random table for the rolling hash.  Generated once from a fixed
// seed so every runtime produces identical boundaries.

var _table = null;

function _initTable() {
    if (_table) { return; }
    _table = new Uint32Array(256);
    // Deterministic PRNG (xorshift32) seeded with a fixed value.
    var s = 0x5AFE_C10D; // "SAFECLOD"
    for (var i = 0; i < 256; i++) {
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        _table[i] = s >>> 0;
    }
}

// ─── Constants ───────────────────────────────────────────────────────────────

var WINDOW   = 48;
var MASK     = 0xFFFF;        // 16-bit → ~64 KB average
var MIN_SIZE = 32  * 1024;    // 32 KB
var MAX_SIZE = 1024 * 1024;   // 1 MB

var SIZE_CLASSES = [
    32  * 1024,
    64  * 1024,
    128 * 1024,
    256 * 1024,
    512 * 1024,
    1024 * 1024
];

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Rotate left for a 32-bit unsigned integer.
 */
function _rotl32(v, n) {
    return ((v << n) | (v >>> (32 - n))) >>> 0;
}

/**
 * Return the smallest size class >= size.
 * If size exceeds the largest class, return size unchanged (no padding
 * beyond 1 MB — the chunk was already forced by MAX_SIZE).
 */
function _padToClass(size) {
    for (var i = 0; i < SIZE_CLASSES.length; i++) {
        if (size <= SIZE_CLASSES[i]) {
            return SIZE_CLASSES[i];
        }
    }
    return size;
}

// ─── CDC class ───────────────────────────────────────────────────────────────

/**
 * @class CDC
 * @constructor
 * @param {Object} [options]
 *   @param {Number} [options.window=48]       Rolling-hash window in bytes
 *   @param {Number} [options.mask=0xFFFF]     Boundary mask (avg chunk ≈ mask+1)
 *   @param {Number} [options.minSize=32768]   Minimum chunk size
 *   @param {Number} [options.maxSize=1048576] Maximum chunk size
 */
function CDC(options) {
    _initTable();
    var o = options || {};
    this._window  = o.window  || WINDOW;
    this._mask    = o.mask    != null ? o.mask : MASK;
    this._min     = o.minSize || MIN_SIZE;
    this._max     = o.maxSize || MAX_SIZE;
}

/**
 * Split a buffer into content-defined chunks.
 *
 * @method split
 * @param  {Buffer} buf  The input data to chunk
 * @return {Array}  Array of { data: Buffer, offset: Number, size: Number, paddedSize: Number }
 */
CDC.prototype.split = function split(buf) {
    if (!Buffer.isBuffer(buf)) {
        buf = Buffer.from(buf);
    }

    var chunks = [];
    var len    = buf.length;
    if (len === 0) { return chunks; }

    var win    = this._window;
    var mask   = this._mask;
    var min    = this._min;
    var max    = this._max;

    var start = 0;

    while (start < len) {
        var remaining = len - start;

        // If what's left is at or below minimum, take it all as the final chunk.
        if (remaining <= min) {
            var last = buf.slice(start, len);
            chunks.push({
                data:       last,
                offset:     start,
                size:       last.length,
                paddedSize: _padToClass(last.length)
            });
            break;
        }

        // Start scanning for a boundary after minSize bytes.
        var hash    = 0;
        var scanEnd = Math.min(start + max, len);
        var cutAt   = scanEnd; // default: cut at max (or end of buffer)

        // Seed the rolling hash with the first `win` bytes at minSize offset.
        var scanStart = start + min;

        // Initialize window hash
        for (var w = 0; w < win && (scanStart - win + w) >= start; w++) {
            var idx = scanStart - win + w;
            hash ^= _rotl32(_table[buf[idx]], win - 1 - w);
        }

        // Scan from minSize to maxSize (or end)
        for (var pos = scanStart; pos < scanEnd; pos++) {
            // Roll in new byte, roll out old byte
            var byteIn  = buf[pos];
            var outPos  = pos - win;
            var byteOut = outPos >= start ? buf[outPos] : 0;

            hash = _rotl32(hash, 1);
            hash ^= _table[byteIn];
            hash ^= _rotl32(_table[byteOut], win);
            hash = hash >>> 0;

            if ((hash & mask) === 0) {
                cutAt = pos + 1;
                break;
            }
        }

        var chunk = buf.slice(start, cutAt);
        chunks.push({
            data:       chunk,
            offset:     start,
            size:       chunk.length,
            paddedSize: _padToClass(chunk.length)
        });
        start = cutAt;
    }

    return chunks;
};

/**
 * Pad raw chunk data to its size class with zero bytes.
 * The caller stores the original size in the manifest so
 * the padding can be stripped on restore.
 *
 * @method pad
 * @param  {Buffer} data  Raw chunk data
 * @return {Buffer}       Padded buffer
 */
CDC.prototype.pad = function pad(data) {
    var target = _padToClass(data.length);
    if (data.length === target) { return data; }
    var padded = Buffer.alloc(target);
    data.copy(padded);
    return padded;
};

// ─── Static helpers ──────────────────────────────────────────────────────────

/**
 * Return the smallest size class >= size.
 * @static
 * @method padToClass
 * @param  {Number} size
 * @return {Number}
 */
CDC.padToClass = _padToClass;

/**
 * The fixed size classes used for padding.
 * @static
 * @property SIZE_CLASSES
 * @type {Array<Number>}
 */
CDC.SIZE_CLASSES = SIZE_CLASSES;

module.exports = CDC;
