'use strict';
/**
 * PeerTransport — Safecloud integration layer for Q.PeerMesh.
 *
 * Takes a mesh-like interface (broadcast, fetch, onMessage, peerCount)
 * and adds Safecloud-specific behaviour: CID verification, stats
 * tracking, awareness relay, and server fallback.
 *
 * Usage:
 *   var transport = new PeerTransport({
 *     mesh: Q.PeerMesh.forNodeUrl(jetUrl),
 *     fallbackFetch: function (cid) { return jets.get(cid); }
 *   });
 *
 *   transport.fetchChunk(cid).then(function (buf) { … });
 *   transport.broadcastUpdate('Safecloud/yjs/update', encryptedDelta);
 *
 * @module Safecloud/PeerTransport
 */

var crypto = require('crypto');

// ─── Helpers ────────────────────────────────────────────────────────────────

function _sha256hex(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

// ─── PeerTransport ──────────────────────────────────────────────────────────

/**
 * @class PeerTransport
 * @param {Object} options
 * @param {Object} options.mesh           PeerMesh-like: { fetch, broadcast, onMessage, peerCount }
 * @param {Function} options.fallbackFetch  function(cid) → Promise<Buffer> (Jet/Drop)
 */
function PeerTransport(options) {
    if (!options) { throw new Error('PeerTransport: options required'); }
    if (!options.mesh) { throw new Error('PeerTransport: mesh required'); }
    if (!options.fallbackFetch) { throw new Error('PeerTransport: fallbackFetch required'); }

    this._mesh = options.mesh;
    this._fallback = options.fallbackFetch;

    // Stats
    this._stats = {
        chunksFetchedFromPeers: 0,
        chunksFetchedFromServer: 0,
        bytesSavedByP2P: 0,
        peerLatencies: [],
        badPeers: {}
    };

    // Listeners
    this._updateListeners = [];
    this._awarenessListeners = [];

    // Wire up mesh message listener
    var self = this;
    if (this._mesh.onMessage && this._mesh.onMessage.add) {
        this._mesh.onMessage.add(function (event, data, fromPeer) {
            self._handleMessage(event, data, fromPeer);
        });
    }
}

/**
 * Fetch an encrypted chunk by CID. Tries peers first, falls back to server.
 * Verifies CID (SHA-256 of result) on peer responses.
 *
 * @param {string} cid
 * @param {number} [timeoutMs=500]  peer timeout before fallback
 * @return {Promise<Buffer>}
 */
PeerTransport.prototype.fetchChunk = function (cid, timeoutMs) {
    var self = this;
    timeoutMs = (timeoutMs != null) ? timeoutMs : 500;

    // Skip peers if timeout is 0 or no peers
    if (timeoutMs <= 0 || this._mesh.peerCount() === 0) {
        return this._fetchFromServer(cid);
    }

    var startTime = Date.now();

    return this._mesh.fetch(cid, timeoutMs).then(function (buf) {
        if (!buf) {
            return self._fetchFromServer(cid);
        }

        // Verify CID
        var actual = _sha256hex(buf);
        if (actual !== cid) {
            // Tampered — log bad peer, fall back
            self._stats.badPeers[cid] = (self._stats.badPeers[cid] || 0) + 1;
            return self._fetchFromServer(cid);
        }

        // Success from peer
        var elapsed = Date.now() - startTime;
        self._stats.chunksFetchedFromPeers++;
        self._stats.bytesSavedByP2P += buf.length;
        self._stats.peerLatencies.push(elapsed);

        return buf;
    }).catch(function () {
        // Peer fetch failed (timeout, error) — fall back
        return self._fetchFromServer(cid);
    });
};

/**
 * @private
 */
PeerTransport.prototype._fetchFromServer = function (cid) {
    var self = this;
    return this._fallback(cid).then(function (buf) {
        self._stats.chunksFetchedFromServer++;
        return buf;
    });
};

/**
 * Broadcast a Yjs update to peers (optimistic relay).
 * @param {string} event  e.g. 'Safecloud/yjs/update'
 * @param {*} data
 */
PeerTransport.prototype.broadcastUpdate = function (event, data) {
    this._mesh.broadcast(event, data);
};

/**
 * Register a listener for incoming Yjs updates from peers.
 * @param {Function} fn  called with (data, fromPeer)
 */
PeerTransport.prototype.onUpdate = function (fn) {
    this._updateListeners.push(fn);
};

/**
 * Remove an update listener.
 * @param {Function} fn
 */
PeerTransport.prototype.offUpdate = function (fn) {
    this._updateListeners = this._updateListeners.filter(function (f) { return f !== fn; });
};

/**
 * Broadcast awareness (cursor/presence) to peers.
 * @param {*} state
 */
PeerTransport.prototype.broadcastAwareness = function (state) {
    this._mesh.broadcast('Safecloud/awareness', state);
};

/**
 * Register a listener for incoming awareness from peers.
 * @param {Function} fn  called with (state, fromPeer)
 */
PeerTransport.prototype.onAwareness = function (fn) {
    this._awarenessListeners.push(fn);
};

/**
 * Remove an awareness listener.
 * @param {Function} fn
 */
PeerTransport.prototype.offAwareness = function (fn) {
    this._awarenessListeners = this._awarenessListeners.filter(function (f) { return f !== fn; });
};

/**
 * @return {number} connected peer count
 */
PeerTransport.prototype.peerCount = function () {
    return this._mesh.peerCount();
};

/**
 * Get transport statistics.
 * @return {Object}
 */
PeerTransport.prototype.getStats = function () {
    var latencies = this._stats.peerLatencies;
    var avgLatency = 0;
    if (latencies.length > 0) {
        var sum = 0;
        for (var i = 0; i < latencies.length; i++) { sum += latencies[i]; }
        avgLatency = Math.round(sum / latencies.length);
    }

    return {
        chunksFetchedFromPeers: this._stats.chunksFetchedFromPeers,
        chunksFetchedFromServer: this._stats.chunksFetchedFromServer,
        bytesSavedByP2P: this._stats.bytesSavedByP2P,
        avgPeerLatencyMs: avgLatency,
        badPeerIncidents: Object.keys(this._stats.badPeers).length
    };
};

/**
 * Reset statistics.
 */
PeerTransport.prototype.resetStats = function () {
    this._stats = {
        chunksFetchedFromPeers: 0,
        chunksFetchedFromServer: 0,
        bytesSavedByP2P: 0,
        peerLatencies: [],
        badPeers: {}
    };
};

/**
 * Handle incoming mesh messages — dispatch to update or awareness listeners.
 * @private
 */
PeerTransport.prototype._handleMessage = function (event, data, fromPeer) {
    var listeners;
    if (event === 'Safecloud/awareness') {
        listeners = this._awarenessListeners;
    } else if (event && event.indexOf('Safecloud/') === 0) {
        listeners = this._updateListeners;
    } else {
        return; // ignore non-Safecloud events
    }

    for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](data, fromPeer); } catch (e) { /* listener error */ }
    }
};

module.exports = PeerTransport;
