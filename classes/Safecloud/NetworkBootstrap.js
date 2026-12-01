'use strict';

/**
 * classes/Safecloud/NetworkBootstrap.js — Network discovery and bootstrap
 *
 * Manages how clients, Drops, and Jets discover the Safecloud network.
 *
 * Bootstrap flow:
 *   1. Client starts with a hardcoded list of well-known Jet addresses
 *   2. Connects to first reachable bootstrap Jet
 *   3. Bootstrap Jet returns the current Jet directory (licensed Jets)
 *   4. Client caches the directory for subsequent connections
 *   5. On reconnect, client tries cached Jets first, falls back to bootstrap
 *
 * Network modes:
 *   "public"     — connect to the official Safecloud network via bootstrap list
 *   "private"    — connect only to a specified Jet (self-hosted mode)
 *   "hybrid"     — self-hosted Jet joined to the public swarm (licensed)
 *
 * Embed player bootstrap:
 *   The <iframe> embed player loads from a Safebots-hosted URL. The player's
 *   bootstrap is a URL, not embedded code — the host controls what the player
 *   connects to. Every embed on every website routes through the official network.
 */

var crypto = require('crypto');

// ─── Official bootstrap list ─────────────────────────────────────────────────
// These are Safebots-operated Jets. Hardcoded in official builds.
// Self-hosted deployments override via config.
var DEFAULT_BOOTSTRAP = [
    // Placeholder addresses — replaced with real Safebots Jet URLs at launch
    { url: 'https://jet1.safecloud.network', region: 'us-east' },
    { url: 'https://jet2.safecloud.network', region: 'eu-west' },
    { url: 'https://jet3.safecloud.network', region: 'ap-southeast' }
];

var DEFAULT_EMBED_BASE = 'https://embed.safecloud.network';
var DEFAULT_NETWORK_ID = 'safecloud-public-v1';

// ─── NetworkBootstrap module ─────────────────────────────────────────────────

var NetworkBootstrap = module.exports = {};

/**
 * Initialize bootstrap configuration.
 * @param {Object} options
 * @param {string} [options.mode] — "public" | "private" | "hybrid" (default: "public")
 * @param {Array}  [options.bootstrapList] — override default bootstrap Jet list
 * @param {string} [options.privateJetUrl] — Jet URL for private mode
 * @param {string} [options.networkId] — network identifier
 * @param {string} [options.embedBase] — base URL for embed player
 * @param {number} [options.directoryTtlMs] — how long to cache the Jet directory (default: 600000 = 10 min)
 * @param {number} [options.connectTimeoutMs] — per-Jet connection timeout (default: 5000)
 * @param {number} [options.maxRetries] — bootstrap retries before failing (default: 3)
 */
NetworkBootstrap.init = function (options) {
    options = options || {};
    NetworkBootstrap._mode = options.mode || 'public';
    NetworkBootstrap._bootstrapList = options.bootstrapList || DEFAULT_BOOTSTRAP.slice();
    NetworkBootstrap._privateJetUrl = options.privateJetUrl || null;
    NetworkBootstrap._networkId = options.networkId || DEFAULT_NETWORK_ID;
    NetworkBootstrap._embedBase = options.embedBase || DEFAULT_EMBED_BASE;
    NetworkBootstrap._directoryTtlMs = options.directoryTtlMs || 600000;
    NetworkBootstrap._connectTimeoutMs = options.connectTimeoutMs || 5000;
    NetworkBootstrap._maxRetries = options.maxRetries || 3;
    NetworkBootstrap._directory = null;
    NetworkBootstrap._directoryFetchedAt = 0;
    NetworkBootstrap._cachedJets = [];
};

/**
 * Get the list of Jet addresses to try connecting to, in priority order.
 *
 * Order: cached directory Jets (shuffled) → bootstrap list → private Jet.
 * In private mode, returns only the private Jet.
 *
 * @param {Object} [options]
 * @param {string} [options.preferRegion] — prefer Jets in this region
 * @return {Array<{url: string, region: string}>}
 */
NetworkBootstrap.getJetList = function (options) {
    options = options || {};

    if (NetworkBootstrap._mode === 'private') {
        if (!NetworkBootstrap._privateJetUrl) {
            throw new Error('NetworkBootstrap: private mode requires privateJetUrl');
        }
        return [{ url: NetworkBootstrap._privateJetUrl, region: 'local' }];
    }

    var jets = [];

    // Cached directory first (if still fresh)
    if (NetworkBootstrap._directory && NetworkBootstrap._directoryFetchedAt > 0) {
        var age = Date.now() - NetworkBootstrap._directoryFetchedAt;
        if (age < (NetworkBootstrap._directoryTtlMs || 600000)) {
            jets = jets.concat(NetworkBootstrap._directory);
        }
    }

    // Then cached Jets from previous sessions
    if (NetworkBootstrap._cachedJets && NetworkBootstrap._cachedJets.length) {
        for (var i = 0; i < NetworkBootstrap._cachedJets.length; i++) {
            if (!_containsUrl(jets, NetworkBootstrap._cachedJets[i].url)) {
                jets.push(NetworkBootstrap._cachedJets[i]);
            }
        }
    }

    // Then bootstrap list as fallback
    var bootstrap = NetworkBootstrap._bootstrapList || DEFAULT_BOOTSTRAP;
    for (var j = 0; j < bootstrap.length; j++) {
        if (!_containsUrl(jets, bootstrap[j].url)) {
            jets.push(bootstrap[j]);
        }
    }

    // Shuffle within tiers, but prefer requested region
    if (options.preferRegion) {
        jets = _regionSort(jets, options.preferRegion);
    } else {
        jets = _shuffle(jets);
    }

    return jets;
};

/**
 * Update the Jet directory from a bootstrap Jet's response.
 * @param {Array<{url: string, region: string, jetId: string}>} directory
 */
NetworkBootstrap.updateDirectory = function (directory) {
    if (!Array.isArray(directory)) { return; }
    NetworkBootstrap._directory = directory.slice();
    NetworkBootstrap._directoryFetchedAt = Date.now();
    // Also update cached Jets
    NetworkBootstrap._cachedJets = directory.slice();
};

/**
 * Add a Jet to the cache (learned from swarm peering).
 * @param {Object} jet — {url, region, jetId}
 */
NetworkBootstrap.cacheJet = function (jet) {
    if (!jet || !jet.url) { return; }
    if (!NetworkBootstrap._cachedJets) { NetworkBootstrap._cachedJets = []; }
    if (!_containsUrl(NetworkBootstrap._cachedJets, jet.url)) {
        NetworkBootstrap._cachedJets.push(jet);
    }
};

/**
 * Remove a Jet from the cache (went offline, revoked, etc).
 * @param {string} url
 */
NetworkBootstrap.uncacheJet = function (url) {
    if (!NetworkBootstrap._cachedJets) { return; }
    NetworkBootstrap._cachedJets = NetworkBootstrap._cachedJets.filter(function (j) {
        return j.url !== url;
    });
};

/**
 * Get the embed player URL for a given content CID.
 * @param {string} cid — content identifier
 * @param {Object} [options]
 * @param {string} [options.embedBase] — override embed base URL
 * @return {string} full embed URL
 */
NetworkBootstrap.embedUrl = function (cid, options) {
    options = options || {};
    var base = options.embedBase || NetworkBootstrap._embedBase || DEFAULT_EMBED_BASE;
    return base + '/player/' + encodeURIComponent(cid);
};

/**
 * Generate an <iframe> embed snippet for content.
 * @param {string} cid — content identifier
 * @param {Object} [options]
 * @param {number} [options.width] — iframe width (default: 640)
 * @param {number} [options.height] — iframe height (default: 360)
 * @param {string} [options.embedBase] — override embed base URL
 * @return {string} HTML iframe snippet
 */
NetworkBootstrap.embedSnippet = function (cid, options) {
    options = options || {};
    var url = NetworkBootstrap.embedUrl(cid, options);
    var w = options.width || 640;
    var h = options.height || 360;
    return '<iframe src="' + _escHtml(url) + '" width="' + w + '" height="' + h +
           '" frameborder="0" allow="encrypted-media" allowfullscreen></iframe>';
};

/**
 * Get the current network mode.
 * @return {string} "public" | "private" | "hybrid"
 */
NetworkBootstrap.mode = function () {
    return NetworkBootstrap._mode || 'public';
};

/**
 * Get the network identifier.
 * @return {string}
 */
NetworkBootstrap.networkId = function () {
    return NetworkBootstrap._networkId || DEFAULT_NETWORK_ID;
};

/**
 * Get the bootstrap list (for diagnostics / admin panel).
 * @return {Array}
 */
NetworkBootstrap.bootstrapList = function () {
    return (NetworkBootstrap._bootstrapList || DEFAULT_BOOTSTRAP).slice();
};

/**
 * Check if the directory cache is fresh.
 * @return {boolean}
 */
NetworkBootstrap.isDirectoryFresh = function () {
    if (!NetworkBootstrap._directory || !NetworkBootstrap._directoryFetchedAt) {
        return false;
    }
    var ttl = NetworkBootstrap._directoryTtlMs || 600000;
    return (Date.now() - NetworkBootstrap._directoryFetchedAt) < ttl;
};

/**
 * Get directory stats.
 * @return {Object}
 */
NetworkBootstrap.stats = function () {
    return {
        mode:              NetworkBootstrap._mode || 'public',
        networkId:         NetworkBootstrap._networkId || DEFAULT_NETWORK_ID,
        bootstrapCount:    (NetworkBootstrap._bootstrapList || DEFAULT_BOOTSTRAP).length,
        directoryCount:    NetworkBootstrap._directory ? NetworkBootstrap._directory.length : 0,
        cachedJetCount:    NetworkBootstrap._cachedJets ? NetworkBootstrap._cachedJets.length : 0,
        directoryFresh:    NetworkBootstrap.isDirectoryFresh(),
        embedBase:         NetworkBootstrap._embedBase || DEFAULT_EMBED_BASE
    };
};

/**
 * Serialize bootstrap state for persistence (e.g. localStorage on client).
 * @return {Object}
 */
NetworkBootstrap.serialize = function () {
    return {
        cachedJets:        NetworkBootstrap._cachedJets || [],
        directory:         NetworkBootstrap._directory || [],
        directoryFetchedAt: NetworkBootstrap._directoryFetchedAt || 0,
        networkId:         NetworkBootstrap._networkId || DEFAULT_NETWORK_ID
    };
};

/**
 * Restore bootstrap state from a serialized snapshot.
 * @param {Object} snapshot
 */
NetworkBootstrap.restore = function (snapshot) {
    if (!snapshot) { return; }
    if (snapshot.cachedJets) { NetworkBootstrap._cachedJets = snapshot.cachedJets; }
    if (snapshot.directory)  { NetworkBootstrap._directory = snapshot.directory; }
    if (snapshot.directoryFetchedAt) { NetworkBootstrap._directoryFetchedAt = snapshot.directoryFetchedAt; }
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

function _containsUrl(list, url) {
    for (var i = 0; i < list.length; i++) {
        if (list[i].url === url) { return true; }
    }
    return false;
}

function _shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var tmp = a[i]; a[i] = a[j]; a[j] = tmp;
    }
    return a;
}

function _regionSort(jets, preferRegion) {
    var preferred = [];
    var rest = [];
    for (var i = 0; i < jets.length; i++) {
        if (jets[i].region === preferRegion) {
            preferred.push(jets[i]);
        } else {
            rest.push(jets[i]);
        }
    }
    return _shuffle(preferred).concat(_shuffle(rest));
}

function _escHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
            .replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
