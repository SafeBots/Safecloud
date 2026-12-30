"use strict";
/* jshint node:true */
/**
 * Q.Safecloud.DesktopBootstrap — DNS-independent Jet discovery for the desktop client.
 *
 * The desktop client is a Node process that can join the Hyperswarm DHT
 * directly, bypassing DNS entirely. This module provides three bootstrap
 * strategies, tried in order:
 *
 *   1. Local cache — previously seen Jets (local/jet-cache.json)
 *   2. On-chain directory — read the JetDirectory contract from any public RPC
 *   3. Hyperswarm DHT — join the "safecloud-jets" topic and discover peers
 *
 * If any strategy succeeds (returns at least one reachable Jet URL), the
 * client connects and the remaining strategies are skipped.
 *
 * The bootstrap Jets (jet1-jet4.safecloud.network) are always tried first
 * as a fast path. This module is the fallback when they are unreachable.
 *
 * @class Q.Safecloud.DesktopBootstrap
 * @static
 */

var Q      = require('Q');
var fs     = require('fs');
var path   = require('path');
var https  = require('https');
var crypto = require('crypto');

var CACHE_FILE     = 'local/jet-cache.json';
var MAX_CACHED     = 64;
var STALE_MS       = 7 * 24 * 60 * 60 * 1000;
var HEALTH_TIMEOUT = 5000;
var SWARM_TOPIC    = 'safecloud-jets';

module.exports = DesktopBootstrap;

function DesktopBootstrap() {}

// ─── Strategy 1: Local cache ────────────────────────────────────────────────

/**
 * Load cached Jets from disk.
 * @return {Array<{ url, lastSeen, latencyMs }>}
 */
DesktopBootstrap.loadCache = function () {
    try {
        var raw = fs.readFileSync(CACHE_FILE, 'utf8');
        var entries = JSON.parse(raw);
        if (!Array.isArray(entries)) { return []; }
        var now = Date.now();
        return entries.filter(function (e) {
            return e && typeof e.url === 'string'
                && (now - e.lastSeen) < STALE_MS;
        });
    } catch (e) {
        return [];
    }
};

/**
 * Save a Jet URL to the cache after a successful connection.
 * @param {String} url
 * @param {Number} [latencyMs]
 */
DesktopBootstrap.cacheJet = function (url, latencyMs) {
    var entries = DesktopBootstrap.loadCache();
    var existing = entries.filter(function (e) { return e.url === url; })[0];
    if (existing) {
        existing.lastSeen  = Date.now();
        existing.latencyMs = latencyMs || existing.latencyMs;
    } else {
        entries.push({ url: url, lastSeen: Date.now(), latencyMs: latencyMs || null });
    }
    // LRU eviction
    entries.sort(function (a, b) { return b.lastSeen - a.lastSeen; });
    if (entries.length > MAX_CACHED) { entries.length = MAX_CACHED; }
    try {
        fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
        fs.writeFileSync(CACHE_FILE, JSON.stringify(entries, null, 2));
    } catch (e) { /* best effort */ }
};

// ─── Strategy 2: On-chain directory ─────────────────────────────────────────

/**
 * Read the JetDirectory contract from a public RPC endpoint.
 * Returns an array of Jet URLs.
 *
 * @param {Object} options
 * @param {String} options.rpcUrl         Public JSON-RPC endpoint
 * @param {String} options.contractAddress JetDirectory contract address
 * @return {Promise<Array<String>>}  Jet URLs
 */
DesktopBootstrap.readOnChainDirectory = function (options) {
    var ethers;
    try { ethers = require('ethers'); } catch (e) {
        return Promise.resolve([]);
    }
    var provider = new ethers.JsonRpcProvider(options.rpcUrl);
    var abi = ['function allJets() view returns (tuple(string url, address evmAddress, string region, uint64 addedAt)[])'];
    var contract = new ethers.Contract(options.contractAddress, abi, provider);
    return contract.allJets().then(function (jets) {
        return jets.map(function (j) { return j.url; }).filter(Boolean);
    }).catch(function () { return []; });
};

// ─── Strategy 3: Hyperswarm DHT ─────────────────────────────────────────────

/**
 * Join the Hyperswarm DHT topic and discover Jet peers.
 * Returns the first Jet URL found via the hello handshake.
 *
 * @param {Object}  [options]
 * @param {Number}  [options.timeoutMs]  Max time to wait for a peer (default 15000)
 * @param {String}  [options.networkId]  Swarm network ID (default "safecloud:jet:v1")
 * @return {Promise<Array<String>>}  Discovered Jet URLs
 */
DesktopBootstrap.discoverViaSwarm = function (options) {
    options = options || {};
    var timeoutMs = options.timeoutMs || 15000;
    var networkId = options.networkId || 'safecloud:jet:v1';

    var Hyperswarm;
    try { Hyperswarm = require('hyperswarm'); } catch (e) {
        return Promise.resolve([]);
    }

    var topicStr = networkId === 'safecloud:jet:v1' ? SWARM_TOPIC : SWARM_TOPIC + ':' + networkId;
    var topic = crypto.createHash('sha256').update(topicStr).digest();

    return new Promise(function (resolve) {
        var swarm = new Hyperswarm();
        var found = [];
        var done  = false;

        function finish() {
            if (done) { return; }
            done = true;
            swarm.destroy().catch(function () {});
            resolve(found);
        }

        var timer = setTimeout(finish, timeoutMs);

        swarm.join(topic, { server: false, client: true });

        swarm.on('connection', function (conn, info) {
            // Read the hello message to extract the Jet's URL
            var chunks = [];
            conn.on('data', function (data) {
                chunks.push(data);
                try {
                    var msg = JSON.parse(Buffer.concat(chunks).toString());
                    if (msg.type === 'safecloud.jet.hello' && msg.url) {
                        found.push(msg.url);
                        DesktopBootstrap.cacheJet(msg.url);
                        if (found.length >= 4) {
                            clearTimeout(timer);
                            finish();
                        }
                    }
                } catch (e) { /* partial data, wait for more */ }
            });
            conn.on('error', function () {});
        });

        swarm.on('error', function () { finish(); });
    });
};

// ─── Health check ───────────────────────────────────────────────────────────

/**
 * Check if a Jet URL is reachable by hitting its health endpoint.
 * @param {String} url
 * @return {Promise<{ url, latencyMs }|null>}
 */
DesktopBootstrap.checkHealth = function (url) {
    var t0 = Date.now();
    return new Promise(function (resolve) {
        var healthUrl = url.replace(/\/$/, '') + '/Safecloud/health';
        var req = https.get(healthUrl, { timeout: HEALTH_TIMEOUT }, function (res) {
            var body = '';
            res.on('data', function (d) { body += d; });
            res.on('end', function () {
                if (res.statusCode === 200) {
                    resolve({ url: url, latencyMs: Date.now() - t0 });
                } else {
                    resolve(null);
                }
            });
        });
        req.on('error', function () { resolve(null); });
        req.on('timeout', function () { req.destroy(); resolve(null); });
    });
};

// ─── Main bootstrap flow ────────────────────────────────────────────────────

/**
 * Find reachable Jets using all available strategies.
 *
 * @param {Object} [options]
 * @param {Array<String>}  [options.bootstrapJets]     Hardcoded bootstrap URLs
 * @param {String}         [options.rpcUrl]            Public RPC for on-chain directory
 * @param {String}         [options.directoryContract] JetDirectory contract address
 * @param {String}         [options.networkId]         Swarm network ID
 * @return {Promise<Array<{ url, latencyMs }>>}  Reachable Jets, fastest first
 */
DesktopBootstrap.discover = function (options) {
    options = options || {};
    var bootstrapJets = options.bootstrapJets || [
        'https://jet1.safecloud.network',
        'https://jet2.safecloud.network',
        'https://jet3.safecloud.network',
        'https://jet4.safecloud.network'
    ];

    // Collect candidate URLs from all sources
    var candidates = bootstrapJets.slice();

    // Add cached jets
    var cached = DesktopBootstrap.loadCache();
    cached.forEach(function (e) {
        if (candidates.indexOf(e.url) < 0) { candidates.push(e.url); }
    });

    // Health-check all known candidates first (fast path)
    return Promise.all(candidates.map(DesktopBootstrap.checkHealth))
        .then(function (results) {
            var reachable = results.filter(Boolean);
            if (reachable.length > 0) {
                // Cache the successful ones
                reachable.forEach(function (r) {
                    DesktopBootstrap.cacheJet(r.url, r.latencyMs);
                });
                reachable.sort(function (a, b) { return a.latencyMs - b.latencyMs; });
                return reachable;
            }

            // No cached or bootstrap jets reachable — try on-chain directory
            Q.log('Q.Safecloud.DesktopBootstrap: bootstrap jets unreachable, trying on-chain directory', 'Safecloud');

            var chainPromise = (options.rpcUrl && options.directoryContract)
                ? DesktopBootstrap.readOnChainDirectory({
                    rpcUrl: options.rpcUrl,
                    contractAddress: options.directoryContract
                })
                : Promise.resolve([]);

            return chainPromise.then(function (chainUrls) {
                if (chainUrls.length > 0) {
                    return Promise.all(chainUrls.map(DesktopBootstrap.checkHealth))
                        .then(function (r2) { return r2.filter(Boolean); });
                }

                // Last resort: Hyperswarm DHT discovery
                Q.log('Q.Safecloud.DesktopBootstrap: on-chain directory empty, trying Hyperswarm DHT', 'Safecloud');
                return DesktopBootstrap.discoverViaSwarm({ networkId: options.networkId })
                    .then(function (swarmUrls) {
                        return Promise.all(swarmUrls.map(DesktopBootstrap.checkHealth))
                            .then(function (r3) { return r3.filter(Boolean); });
                    });
            });
        })
        .then(function (reachable) {
            reachable.forEach(function (r) {
                DesktopBootstrap.cacheJet(r.url, r.latencyMs);
            });
            reachable.sort(function (a, b) { return a.latencyMs - b.latencyMs; });
            return reachable;
        });
};
