'use strict';
/** CIDv1 from a 32-byte SHA-256 Buffer. */
function _digestToCid(digest) {
    var header = Buffer.from([0x01, 0x55, 0x12, 0x20]);
    var full   = Buffer.concat([header, digest]);
    return 'b' + _base32(full);
}

function _base32(buf) {
    var alpha = 'abcdefghijklmnopqrstuvwxyz234567';
    var out = '', bits = 0, val = 0;
    for (var i = 0; i < buf.length; i++) {
        val = (val << 8) | buf[i]; bits += 8;
        while (bits >= 5) { bits -= 5; out += alpha[(val >>> bits) & 0x1f]; }
    }
    if (bits > 0) { out += alpha[(val << (5 - bits)) & 0x1f]; }
    return out;
}

module.exports = _digestToCid;
