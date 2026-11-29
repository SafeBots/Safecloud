'use strict';
/**
 * Safecloud/Keys/Recovery — Shamir K-of-N secret sharing.
 *
 * Splits a 32-byte identity root key into N shares, any K of which
 * can reconstruct the original. Uses Shamir's Secret Sharing over
 * GF(256) — each byte of the secret is shared independently with
 * a random polynomial of degree K-1.
 *
 * QR encode/decode methods package shares into compact strings
 * suitable for QR code generation via Platform's qrcode.js.
 *
 * @module Safecloud/Keys/Recovery
 */

var crypto = require('crypto');

// ── GF(256) arithmetic ───────────────────────────────────────────────────────
// Using the AES irreducible polynomial x^8 + x^4 + x^3 + x + 1 (0x11B).

var EXP = new Uint8Array(512);
var LOG = new Uint8Array(256);

(function initTables() {
    var x = 1;
    for (var i = 0; i < 255; i++) {
        EXP[i] = x;
        EXP[i + 255] = x;
        LOG[x] = i;
        x = x ^ (x << 1);
        if (x & 0x100) {
            x ^= 0x11B;
        }
    }
    LOG[0] = 0; // by convention, never used in multiply
})();

function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
}

function gfDiv(a, b) {
    if (b === 0) throw new Error('Division by zero in GF(256)');
    if (a === 0) return 0;
    return EXP[(LOG[a] + 255 - LOG[b]) % 255];
}

/**
 * Evaluate a polynomial (array of coefficients, constant first) at x in GF(256).
 */
function polyEval(coeffs, x) {
    var result = 0;
    for (var i = coeffs.length - 1; i >= 0; i--) {
        result = gfMul(result, x) ^ coeffs[i];
    }
    return result;
}

/**
 * Lagrange interpolation at x=0 to recover the secret (constant term).
 * points: [{x, y}] where x and y are GF(256) elements.
 */
function lagrangeInterpolate(points) {
    var result = 0;
    for (var i = 0; i < points.length; i++) {
        var xi = points[i].x;
        var yi = points[i].y;
        var basis = yi;
        for (var j = 0; j < points.length; j++) {
            if (i === j) continue;
            var xj = points[j].x;
            // basis *= xj / (xi ^ xj)
            basis = gfMul(basis, gfDiv(xj, xi ^ xj));
        }
        result ^= basis;
    }
    return result;
}

var Recovery = {

    /**
     * Split a secret into N shares, any K of which reconstruct it.
     * @param {Buffer} secret 32-byte secret
     * @param {number} n Total number of shares (2 ≤ n ≤ 255)
     * @param {number} k Threshold (2 ≤ k ≤ n)
     * @returns {Array<{index: number, data: Buffer, threshold: number, total: number}>}
     */
    split: function split(secret, n, k) {
        if (!Buffer.isBuffer(secret) || secret.length !== 32) {
            throw new Error('Secret must be a 32-byte Buffer');
        }
        if (k < 2 || k > n || n > 255) {
            throw new Error('Invalid parameters: need 2 <= k <= n <= 255');
        }

        var shares = [];
        for (var s = 0; s < n; s++) {
            shares.push({
                index: s + 1, // x-values are 1..n (never 0)
                data: Buffer.alloc(32),
                threshold: k,
                total: n
            });
        }

        // For each byte of the secret, generate a random polynomial
        // of degree k-1 with the secret byte as the constant term,
        // then evaluate at x = 1..n.
        for (var byteIdx = 0; byteIdx < 32; byteIdx++) {
            var coeffs = new Uint8Array(k);
            coeffs[0] = secret[byteIdx]; // constant term = secret byte
            // random coefficients for degree 1..k-1
            var randomBytes = crypto.randomBytes(k - 1);
            for (var c = 1; c < k; c++) {
                coeffs[c] = randomBytes[c - 1];
            }

            for (var s = 0; s < n; s++) {
                shares[s].data[byteIdx] = polyEval(coeffs, s + 1);
            }
        }

        return shares;
    },

    /**
     * Reconstruct a secret from K or more shares.
     * @param {Array<{index: number, data: Buffer}>} shares
     * @param {number} k Threshold
     * @returns {Buffer} 32-byte secret
     */
    combine: function combine(shares, k) {
        if (!shares || shares.length < k) {
            throw new Error('Need at least ' + k + ' shares');
        }

        // Use only the first k shares
        var subset = shares.slice(0, k);
        var result = Buffer.alloc(32);

        for (var byteIdx = 0; byteIdx < 32; byteIdx++) {
            var points = [];
            for (var s = 0; s < k; s++) {
                points.push({ x: subset[s].index, y: subset[s].data[byteIdx] });
            }
            result[byteIdx] = lagrangeInterpolate(points);
        }

        return result;
    },

    /**
     * Encode a share as a compact string for QR code display.
     * Format: "SFCL-R:<version>:<index>:<threshold>:<total>:<data_base64>"
     * @param {{index: number, data: Buffer}} share
     * @param {number} index Share index (1-based)
     * @param {number} total Total shares
     * @param {number} threshold Threshold K
     * @returns {string}
     */
    shareToQRData: function shareToQRData(share, index, total, threshold) {
        var dataB64 = share.data.toString('base64');
        return 'SFCL-R:1:' + index + ':' + threshold + ':' + total + ':' + dataB64;
    },

    /**
     * Decode a QR data string back to a share object.
     * @param {string} qrData
     * @returns {{index: number, data: Buffer, threshold: number, total: number}}
     */
    qrDataToShare: function qrDataToShare(qrData) {
        var parts = qrData.split(':');
        if (parts[0] !== 'SFCL-R' || parts[1] !== '1') {
            throw new Error('Invalid QR data format');
        }
        return {
            index: parseInt(parts[2], 10),
            data: Buffer.from(parts[5], 'base64'),
            threshold: parseInt(parts[3], 10),
            total: parseInt(parts[4], 10)
        };
    },

    /**
     * Validate that K shares reconstruct a valid key
     * (32 bytes, not all zeros).
     * @param {Array<{index: number, data: Buffer}>} shares
     * @param {number} k Threshold
     * @returns {boolean}
     */
    validateShares: function validateShares(shares, k) {
        try {
            var secret = Recovery.combine(shares, k);
            if (secret.length !== 32) return false;
            var allZero = true;
            for (var i = 0; i < 32; i++) {
                if (secret[i] !== 0) { allZero = false; break; }
            }
            return !allZero;
        } catch (err) {
            return false;
        }
    }
};

module.exports = Recovery;
