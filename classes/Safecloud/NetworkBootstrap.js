'use strict';

/**
 * classes/Safecloud/NetworkBootstrap.js — Network discovery and bootstrap
 *
 * Manages how clients, Drops, and Jets discover the Safecloud network.
 *
 * Public and hybrid callers use an optional directory and configured
 * bootstrap list. Private clients use only explicit origins in the given
 * order. Cached public announcements never become private destinations.
 * Signing and validating directory snapshots belongs to the caller.
 */

var crypto = require('crypto');

// ─── Official bootstrap list ─────────────────────────────────────────────────
// Planned HTTPS entry points. Reachability must be checked at runtime.
// Self-hosted deployments override via config.
var DEFAULT_BOOTSTRAP = [
    // Planned HTTPS bootstrap endpoints; deployment and DNS are operator-managed.
    { url: 'https://jet1.safecloud.network', region: 'us-east' },
    { url: 'https://jet2.safecloud.network', region: 'eu-west' },
    { url: 'https://jet3.safecloud.network', region: 'ap-southeast' },
    { url: 'https://jet4.safecloud.network', region: 'unspecified' }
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
 * @param {string} [options.privateJetUrl] — single private Jet URL
 * @param {Array<string>} [options.privateJetUrls] — ordered private origins
 * @param {string} [options.networkId] — network identifier
 * @param {string} [options.embedBase] — base URL for embed player
 * @param {number} [options.directoryTtlMs] — how long to cache the Jet directory (default: 600000 = 10 min)
 * @param {number} [options.connectTimeoutMs] — per-Jet connection timeout (default: 5000)
 * @param {number} [options.maxRetries] — bootstrap retries before failing (default: 3)
 */
NetworkBootstrap.init = function (options) {
    options = options || {};
    const mode=options.mode||'public';
    if(!['public','hybrid','private'].includes(mode))throw Error('Unknown Jet network mode');
    const restricted=mode==='private';
    const list=options.privateJetUrls??(options.privateJetUrl?[options.privateJetUrl]:[]);
    if(restricted&&(!Array.isArray(list)||list.length>32||!list.every(validPrivateOrigin)||
        new Set(list).size!==list.length))throw Error('Use distinct HTTPS private Jet origins or loopback URLs');
    NetworkBootstrap._mode = mode;
    NetworkBootstrap._bootstrapList = restricted ? list.map(url=>({url,region:'local'})) : options.bootstrapList || DEFAULT_BOOTSTRAP.slice();
    NetworkBootstrap._networkId = options.networkId || (restricted?'private:local':DEFAULT_NETWORK_ID);
    NetworkBootstrap._embedBase = options.embedBase || (restricted?list[0]:DEFAULT_EMBED_BASE);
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
 * Public entries are shuffled with an optional region preference.
 * Private profiles return only their explicitly configured origins.
 *
 * @param {Object} [options]
 * @param {string} [options.preferRegion] — prefer Jets in this region
 * @return {Array<{url: string, region: string}>}
 */
NetworkBootstrap.getJetList = function (options) {
    options = options || {};

    if (NetworkBootstrap._mode === 'private') {
        if (!NetworkBootstrap._bootstrapList?.length) {
            throw new Error('NetworkBootstrap: private mode requires privateJetUrl');
        }
        return NetworkBootstrap._bootstrapList.map(j=>({...j}));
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
    if (NetworkBootstrap._mode==='private'||!Array.isArray(directory)) { return; }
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
    if (NetworkBootstrap._mode==='private'||!jet || !jet.url) { return; }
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
    var base = options.embedBase || NetworkBootstrap._embedBase;
    if (!base && NetworkBootstrap._mode==='private')throw Error('Set a private player base.');
    base ||= DEFAULT_EMBED_BASE;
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
    return (NetworkBootstrap._bootstrapList || DEFAULT_BOOTSTRAP).map(j=>({...j}));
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
        embedBase:         NetworkBootstrap._embedBase || (NetworkBootstrap._mode==='private'?null:DEFAULT_EMBED_BASE)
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
    if (!snapshot||NetworkBootstrap._mode==='private'||snapshot.networkId!==NetworkBootstrap.networkId()) { return; }
    if (snapshot.cachedJets) { NetworkBootstrap._cachedJets = snapshot.cachedJets; }
    if (snapshot.directory)  { NetworkBootstrap._directory = snapshot.directory; }
    if (snapshot.directoryFetchedAt) { NetworkBootstrap._directoryFetchedAt = snapshot.directoryFetchedAt; }
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

function validPrivateOrigin(value) {
    try{
        const u=new URL(value);
        return typeof value==='string'&&value===u.origin&&(u.protocol==='https:'||
            u.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(u.hostname)&&!!u.port);
    }catch(_){return false;}
}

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
