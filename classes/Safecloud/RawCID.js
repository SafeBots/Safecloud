'use strict';
/**
 * RawCID.js — convert a SHA-256 digest (Buffer, 32 bytes) to a CIDv1 raw base32lower string.
 *
 * CID header: 0x01 (CIDv1) 0x55 (raw multicodec) 0x12 (sha2-256) 0x20 (32 bytes)
 *
 * @module Safecloud_RawCID
 */

var HEADER = Buffer.from([0x01, 0x55, 0x12, 0x20]);

function base32lower(buf) {
    var alpha = 'abcdefghijklmnopqrstuvwxyz234567';
    var out = '', bits = 0, val = 0;
    for (var i = 0; i < buf.length; i++) {
        val = (val << 8) | buf[i]; bits += 8;
        while (bits >= 5) { bits -= 5; out += alpha[(val >>> bits) & 0x1f]; }
    }
    if (bits > 0) { out += alpha[(val << (5 - bits)) & 0x1f]; }
    return out;
}

/**
 * @param {Buffer} digest  32-byte SHA-256 hash
 * @return {String}        CIDv1 "b..." base32lower
 */
module.exports = function digestToCid(digest) {
    return 'b' + base32lower(Buffer.concat([HEADER, digest]));
};
