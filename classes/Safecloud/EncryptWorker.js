'use strict';
/**
 * EncryptWorker.js — worker_threads script for tree-parallel encryption.
 *
 * Receives { chunks: [{ index, key, iv, plaintext }] } messages.
 * Returns  { results: [{ index, frame, cid }] } messages.
 *
 * Each chunk arrives with its pre-derived leaf key and IV; this worker
 * only does AES-256-GCM encryption and CID computation — no key derivation,
 * no tree walking, no access to the root key.
 *
 * @module Safecloud_EncryptWorker
 */

var workerThreads = require('worker_threads');
var crypto        = require('crypto');
var digestToCid   = require('./RawCID');

var parentPort = workerThreads.parentPort;

parentPort.on('message', function (msg) {
    if (msg.type === 'exit') { process.exit(0); }
    if (msg.type !== 'encrypt') { return; }
    var results = [];
    for (var i = 0; i < msg.chunks.length; i++) {
        var c = msg.chunks[i];
        var key = Buffer.from(c.key, 'base64');
        var iv  = Buffer.from(c.iv, 'base64');
        var pt  = Buffer.from(c.plaintext, 'base64');

        var cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
        var ct     = Buffer.concat([cipher.update(pt), cipher.final()]);
        var tag    = cipher.getAuthTag();
        var cid    = digestToCid(crypto.createHash('sha256').update(ct).update(tag).digest());

        // Build frame: [u32be ctLen][iv 12][ct][tag 16]
        var head = Buffer.alloc(4);
        head.writeUInt32BE(ct.length);
        var frame = Buffer.concat([head, iv, ct, tag]);

        results.push({
            index: c.index,
            frame: frame.toString('base64'),
            cid:   cid
        });
    }
    parentPort.postMessage({ type: 'results', batchId: msg.batchId, results: results });
});
