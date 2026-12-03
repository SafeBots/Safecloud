'use strict';
/**
 * SafecloudCrypto — encrypt/decrypt hooks for the Yjs provider.
 *
 * The existing SafecloudYjsProvider takes two callbacks:
 *   encryptUpdate(update: Uint8Array) → Promise<string cid>
 *   decryptUpdate(cid: string, instructions?: Object) → Promise<Uint8Array>
 *
 * This module creates those callbacks from a SharedFolder instance
 * and a Jets client. Each Yjs update is encrypted with a unique key
 * derived via HKDF from the file key and a monotonic counter. The
 * counter travels in the Streams message instructions field
 * ({yjsCounter: N}) so other participants can derive the same key.
 *
 * Usage:
 *   var hooks = SafecloudCrypto.createHooks(sharedFolder, jets, filePath);
 *   var provider = new SafecloudYjsProvider(ydoc, {
 *     encryptUpdate: hooks.encryptUpdate,
 *     decryptUpdate: hooks.decryptUpdate,
 *     ...
 *   });
 *   // After encrypting, include hooks.lastCounter in the Streams message:
 *   // instructions: { yjsCounter: hooks.lastCounter }
 *
 * @module Safecloud/Editors/SafecloudCrypto
 */

var crypto = require('crypto');

var SafecloudCrypto = {

    /**
     * Create encryptUpdate/decryptUpdate hooks for Yjs provider.
     *
     * @method createHooks
     * @param  {Object} sharedFolder  SharedFolder instance with deriveKey,
     *                                deriveChunkKey, encrypt, decrypt methods
     * @param  {Object} jets          Jets client with put(data)→Promise<cid>
     *                                and get(cid)→Promise<Buffer>
     * @param  {String} filePath      Relative path of the file being edited
     * @return {Object}  { encryptUpdate, decryptUpdate, lastCounter,
     *                     resetCounter, getCounter }
     */
    createHooks: function createHooks(sharedFolder, jets, filePath) {
        var fileKey = sharedFolder.deriveKey(filePath);
        var counter = 0;

        var hooks = {
            /**
             * The counter used for the most recent encryptUpdate call.
             * Include this in the Streams message instructions as yjsCounter
             * so other participants can derive the decryption key.
             * @property lastCounter
             * @type {Number}
             */
            lastCounter: 0,

            /**
             * Encrypt a Yjs update and store it on a Drop.
             * @method encryptUpdate
             * @param  {Uint8Array|Buffer} update  Binary Yjs update
             * @return {Promise<String>}  CID of the encrypted chunk
             */
            encryptUpdate: function encryptUpdate(update) {
                var idx = counter++;
                hooks.lastCounter = idx;
                var ck = sharedFolder.deriveChunkKey(fileKey, 'yjs-' + idx);
                var buf = Buffer.isBuffer(update) ? update : Buffer.from(update);
                var encrypted = sharedFolder.encrypt(buf, ck.key, ck.iv);
                return jets.put(encrypted);
            },

            /**
             * Fetch and decrypt a Yjs update from a Drop.
             * @method decryptUpdate
             * @param  {String} cid           CID of the encrypted chunk
             * @param  {Object} [instructions]  Streams message instructions
             *         containing { yjsCounter: N }
             * @return {Promise<Uint8Array>}  Decrypted Yjs update
             */
            decryptUpdate: function decryptUpdate(cid, instructions) {
                return jets.get(cid).then(function (encrypted) {
                    if (!encrypted) {
                        throw new Error('SafecloudCrypto: chunk not found: ' + cid);
                    }
                    var idx;
                    if (instructions && typeof instructions.yjsCounter === 'number') {
                        idx = instructions.yjsCounter;
                    } else {
                        throw new Error(
                            'SafecloudCrypto: no yjsCounter in instructions for cid ' + cid +
                            '. Remote Yjs updates must include yjsCounter in the Streams message.'
                        );
                    }
                    var ck = sharedFolder.deriveChunkKey(fileKey, 'yjs-' + idx);
                    var decrypted = sharedFolder.decrypt(encrypted, ck.key, ck.iv);
                    return new Uint8Array(decrypted);
                });
            },

            /**
             * Reset the counter. Called on reconnect after loading a snapshot
             * to avoid counter collisions with pre-snapshot updates.
             * @method resetCounter
             * @param  {Number} [startFrom=0]
             */
            resetCounter: function resetCounter(startFrom) {
                counter = startFrom || 0;
            },

            /**
             * Get the current counter value (for saving with snapshots).
             * @method getCounter
             * @return {Number}
             */
            getCounter: function getCounter() {
                return counter;
            }
        };

        return hooks;
    },

    /**
     * Create encrypt/decrypt hooks for Yjs awareness (presence, cursors).
     *
     * Awareness messages are ephemeral (not stored on Drops), so they
     * use a fixed session key derived from the folder key. No counter
     * needed — each message is independent.
     *
     * @method createAwarenessHooks
     * @param  {Object} sharedFolder  SharedFolder instance
     * @return {Object}  { encrypt, decrypt }
     */
    createAwarenessHooks: function createAwarenessHooks(sharedFolder) {
        var awarenessKey = sharedFolder.deriveKey('awareness-session');

        return {
            /**
             * Encrypt an awareness state object for transmission.
             * @method encrypt
             * @param  {Object|String} data  Awareness state to encrypt
             * @return {Buffer}  Encrypted buffer
             */
            encrypt: function encrypt(data) {
                // Each message gets a fresh IV for semantic security
                var iv = crypto.randomBytes(12);
                var buf = Buffer.from(
                    typeof data === 'string' ? data : JSON.stringify(data)
                );
                var encrypted = sharedFolder.encrypt(buf, awarenessKey, iv);
                // Prepend IV so recipient can decrypt
                return Buffer.concat([iv, encrypted]);
            },

            /**
             * Decrypt an awareness message.
             * @method decrypt
             * @param  {Buffer} encrypted  Buffer with prepended IV
             * @return {Object}  Parsed awareness state
             */
            decrypt: function decrypt(encrypted) {
                var buf = Buffer.isBuffer(encrypted)
                    ? encrypted
                    : Buffer.from(encrypted);
                var iv = buf.slice(0, 12);
                var ciphertext = buf.slice(12);
                var decrypted = sharedFolder.decrypt(ciphertext, awarenessKey, iv);
                return JSON.parse(decrypted.toString('utf8'));
            }
        };
    }
};

module.exports = SafecloudCrypto;
