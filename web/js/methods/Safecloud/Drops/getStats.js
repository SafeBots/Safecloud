/**
 * Q.Safecloud.Drops.getStats — return live Drop performance statistics.
 *
 * servedBytes/servedChunks/safebuxEarned/challenges are pure in-memory
 * counters, reset each page load. storedBytes/storedChunks are rehydrated
 * from IndexedDB's 'lru' store during init() (see Drops/init.js), so they
 * reflect real current storage even right after a reconnect — not just
 * chunks stored during the current page session. Call periodically
 * (e.g. every second) from a dashboard.
 *
 * @method getStats
 * @return {Object} {
 *   servedBytes   {Number}  total bytes served via GET (ciphertext estimate)
 *   servedMB      {Number}  servedBytes / 1048576
 *   servedChunks  {Number}  total chunks served
 *   storedChunks  {Number}  total chunks written
 *   storedBytes   {Number}  usedBytes (current storage footprint)
 *   storedMB      {Number}  usedBytes / 1048576
 *   writtenBytes {Number}   session writes, including the initialization vector and tag
 *   safebuxEarned {Number}  legacy estimate at the Jet rate for every MiB served
 *   estimatedSafebux {Number} session estimate for matching token-bearing reads only
 * Both Safebux fields are estimates. Neither is evidence of payment.
 *   dropId        {String|null}
 *   evmAddress    {String|null}
 *   prollyRoot    {String|null}
 *   uptime        {Number}  ms since _initTime (if set)
 * }
 */
Q.exports(function (Q, _) {
    return function Q_Safecloud_Drops_getStats() {
        var s = _._state;
        var servedBytes = s.servedBytes  || 0;
        var storedBytes = s.usedBytes    || 0;
        return {
            servedBytes:   servedBytes,
            servedMB:      servedBytes / 1048576,
            servedChunks:  s.servedChunks  || 0,
            storedChunks:  s.storedChunks  || 0,
            storedBytes:   storedBytes,
            protectedBytes:s.protectedBytes || 0,
            evictedChunks: s.evictedChunks || 0,
            storedMB:      storedBytes / 1048576,
            writtenBytes:  s.writtenBytes || 0,
            safebuxEarned: s.safebuxEarned || 0,
            estimatedSafebux: s.estimatedSafebux || 0,
            dropId:        s.dropId        || null,
            evmAddress:    s.evmAddress    || null,
            prollyRoot:    s.prollyRoot    || null,
            challenges:    s.challenges    || 0,
            activity:      (s.activity || []).slice(-12),
            uptime:        s._initTime ? (Date.now() - s._initTime) : null
        };
    };
});
