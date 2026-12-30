/**
 * Q.Safecloud.Client.JetCache — persistent cache of known Jets.
 *
 * After connecting to any Jet, the client records it here. On next startup,
 * the client tries cached Jets before falling back to the hardcoded bootstrap
 * list. This means a client that has connected even once does not depend on
 * the bootstrap Jets being online.
 *
 * Storage: localStorage in browsers, local/jet-cache.json on desktop.
 * Each entry: { url, evmAddress, lastSeen, latencyMs, failures }
 *
 * The cache is bounded (default 64 entries). Eviction is LRU by lastSeen.
 *
 * @class Q.Safecloud.Client.JetCache
 */
Q.exports(function (Q) {

    var STORAGE_KEY   = 'safecloud:jet-cache:v1';
    var MAX_ENTRIES   = 64;
    var STALE_MS      = 7 * 24 * 60 * 60 * 1000; // 7 days
    var MAX_FAILURES  = 5;

    var _cache = null; // Array<Entry>

    function JetCache() {}

    /**
     * Load the cache from storage.
     * @return {Array<{ url, evmAddress, lastSeen, latencyMs, failures }>}
     */
    JetCache.load = function () {
        if (_cache) { return _cache; }
        _cache = [];
        try {
            var raw = localStorage.getItem(STORAGE_KEY);
            if (raw) {
                var parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    _cache = parsed.filter(function (e) {
                        return e && typeof e.url === 'string'
                            && typeof e.lastSeen === 'number'
                            && (Date.now() - e.lastSeen) < STALE_MS
                            && (e.failures || 0) < MAX_FAILURES;
                    });
                }
            }
        } catch (e) { /* localStorage unavailable or corrupt — start fresh */ }
        return _cache;
    };

    /**
     * Save the cache to storage.
     * @private
     */
    function _save() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(_cache));
        } catch (e) { /* quota exceeded or unavailable — best effort */ }
    }

    /**
     * Record a successful connection to a Jet.
     * @param {String} url         Jet's HTTPS URL
     * @param {String} evmAddress  Jet's EVM address (optional)
     * @param {Number} latencyMs   Connection latency (optional)
     */
    JetCache.record = function (url, evmAddress, latencyMs) {
        JetCache.load();
        var existing = _cache.filter(function (e) { return e.url === url; })[0];
        if (existing) {
            existing.lastSeen   = Date.now();
            existing.failures   = 0;
            if (evmAddress) { existing.evmAddress = evmAddress; }
            if (latencyMs)  { existing.latencyMs  = latencyMs; }
        } else {
            _cache.push({
                url:        url,
                evmAddress: evmAddress || null,
                lastSeen:   Date.now(),
                latencyMs:  latencyMs || null,
                failures:   0
            });
        }

        // Evict oldest if over limit
        if (_cache.length > MAX_ENTRIES) {
            _cache.sort(function (a, b) { return b.lastSeen - a.lastSeen; });
            _cache.length = MAX_ENTRIES;
        }

        _save();
    };

    /**
     * Record a failed connection attempt to a Jet.
     * @param {String} url
     */
    JetCache.recordFailure = function (url) {
        JetCache.load();
        var existing = _cache.filter(function (e) { return e.url === url; })[0];
        if (existing) {
            existing.failures = (existing.failures || 0) + 1;
            if (existing.failures >= MAX_FAILURES) {
                _cache = _cache.filter(function (e) { return e.url !== url; });
            }
            _save();
        }
    };

    /**
     * Return cached Jets sorted by most recently seen, fastest first among
     * entries with the same recency tier (last 24h, last 7d).
     * @return {Array<{ url, evmAddress, lastSeen, latencyMs }>}
     */
    JetCache.ranked = function () {
        JetCache.load();
        var now = Date.now();
        var DAY = 24 * 60 * 60 * 1000;
        return _cache.slice().sort(function (a, b) {
            var tierA = (now - a.lastSeen) < DAY ? 0 : 1;
            var tierB = (now - b.lastSeen) < DAY ? 0 : 1;
            if (tierA !== tierB) { return tierA - tierB; }
            // Within same tier, prefer lower latency
            var latA = a.latencyMs || 9999;
            var latB = b.latencyMs || 9999;
            return latA - latB;
        });
    };

    /**
     * Clear the cache entirely.
     */
    JetCache.clear = function () {
        _cache = [];
        try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
    };

    return JetCache;
});
