/**
 * Q.Safecloud.Client — HLS Service Worker
 *
 * Intercepts fetch requests to https://safecloud-hls.local/{videoId}/...
 * and serves synthetic HLS playlists and decrypted segments.
 *
 * KEY RESOLUTION MODEL (link path):
 *   Grants carry a link path, e.g. ["track","data","0","1"].
 *   To resolve the subtreeKey for a segment at absIndex:
 *     1. Find the grant whose link path is an ancestor-or-equal of
 *        chunkLinkPath(absIndex, manifest)
 *     2. Use grant.secret as the subtreeKey at that node
 *     3. navigate from grant node down to leaf (deriveLeafKeyFromGrant equivalent)
 *   For owner path (rootKey present):
 *     Chain HKDF down the leaf path from encryptionRoot.
 *
 * Session cache populated by _prefetchLoop via postMessage:
 *   { type: 'Q.Safecloud.Client.register', videoId, manifest, capability, versions }
 *   { type: 'Q.Safecloud.Client.segment',  videoId, version, segIndex, ciphertext, tag, iv }
 *   { type: 'Q.Safecloud.Client.seek',     videoId, segIndex }
 *   { type: 'Q.Safecloud.Client.setVersion', videoId, version, manifest }
 *   { type: 'Q.Safecloud.Client.stop',     videoId }
 *
 * Must be served with header: Service-Worker-Allowed: /
 */

/* global self, crypto */
'use strict';

// Bump this literal on every change to this file. It has no runtime effect
// of its own -- it exists purely so a page can tell whether the service
// worker CONTROLLING it right now is the same code currently sitting on the
// server, as opposed to a version that got registered earlier in this
// browser profile and never updated (see _ensureServiceWorker.js's version
// check, which reports both numbers to the console on every page load).
var SW_VERSION = '2026-12-02.1';

var HLS_HOST = 'safecloud-hls.local';

// sessions[videoId] = { manifest, capability, versions, activeVersion }
var sessions = {};
// segments[videoId][version][segIndex] = { ciphertext, tag, iv }
var segments = {};

// ── Rolling-rewind key destruction ────────────────────────────────────────────
// highWaterMark[videoId][version] = highest segment index ever successfully served.
// Once a segment is decrypted and delivered to hls.js, it is gone from memory —
// rewind past it results in a 503, which is exactly what pay-per-minute requires.
// REWIND_WINDOW_SEGS lets hls.js's own buffer absorb normal scrubbing without
// re-requesting: segments within this many indices of the high-water mark are
// kept, everything older is evicted immediately after serving.
var highWaterMark = {};
var REWIND_WINDOW_SEGS = 10; // ~1 min at 6 s/segment; keep for intra-buffer seeks

// ── IndexedDB session persistence ─────────────────────────────────────────────
// Browsers kill idle service workers; without persistence a restart mid-
// playback would 404 every request. Sessions therefore also live in the
// page-shared 'Safecloud.Client' database (store 'swSessions') and are
// lazily restored on the first request after a restart. This is also what
// lets an iframe player in a pristine environment resume from IndexedDB
// alone: keys never re-enter the URL or postMessage after first register.

var IDB_NAME  = 'Safecloud.Client';
var IDB_STORE = 'swSessions';
// Must match player.js's DB_VERSION exactly — both open the SAME database
// name. IndexedDB requires every open() call to agree on (or not conflict
// with) the current version; this was hardcoded to 1 while player.js
// already opens it at 4, which errors/blocks depending on open order.
var IDB_VERSION = 4;
var _dbPromise = null;

function _db() {
    if (_dbPromise) { return _dbPromise; }
    _dbPromise = new Promise(function (resolve, reject) {
        var req = indexedDB.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = function () {
            var db = req.result;
            ['capabilities', 'session', 'swSessions', 'authorTokens']
            .forEach(function (name) {
                if (!db.objectStoreNames.contains(name)) {
                    db.createObjectStore(name);
                }
            });
        };
        req.onsuccess = function () {
            var db = req.result;
            // Defensive: a mismatched version number (like the one this
            // exact file used to have — see comment above) blocked a
            // higher-version open() forever with no onversionchange handler
            // to close this connection out of the way. Confirmed live: this
            // caused every SW request to hang indefinitely (not even a 503)
            // after the SW restarted following idle termination.
            db.onversionchange = function () { db.close(); };
            resolve(db);
        };
        req.onerror   = function () { _dbPromise = null; reject(req.error); };
    });
    return _dbPromise;
}

function _idbPutSession(videoId, session) {
    return _db().then(function (db) {
        return new Promise(function (resolve) {
            var tx = db.transaction(IDB_STORE, 'readwrite');
            tx.objectStore(IDB_STORE).put(session, videoId);
            tx.oncomplete = resolve;
            tx.onerror    = resolve;   // persistence is best-effort
        });
    }).catch(function () {});
}

function _idbGetSession(videoId) {
    return _db().then(function (db) {
        return new Promise(function (resolve) {
            var tx  = db.transaction(IDB_STORE, 'readonly');
            var req = tx.objectStore(IDB_STORE).get(videoId);
            req.onsuccess = function () { resolve(req.result || null); };
            req.onerror   = function () { resolve(null); };
        });
    }).catch(function () { return null; });
}

function _idbDeleteSession(videoId) {
    return _db().then(function (db) {
        var tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(videoId);
    }).catch(function () {});
}

// ── Message handler ───────────────────────────────────────────────────────────

self.addEventListener('message', function (event) {
    var msg = event.data;
    if (!msg || !msg.type) { return; }
    console.log('Q.Safecloud service worker message', msg);
    // Diagnostic-only: everything logged so far (Q.Safecloud.sw: fetch /
    // segmentNotAvailable) is on the FETCH side. Nothing has yet confirmed
    // whether postMessage() calls for segments are actually reaching this
    // handler at all — a real possibility given _prefetchLoop reported
    // delivering 3 segments while segments[videoId] came back completely
    // empty (haveVersions: [], not just the wrong version key). Logging
    // every message's type/videoId/segIndex here is what will show
    // definitively whether the 'segment' case below ever runs for this
    // videoId, before it does anything else with the message.
    // sessionId correlates this page's client-side console lines with the
    // server-side Q.log('Safecloud') lines for the SAME playback attempt
    // (generated once per Q.Safecloud.Client.stream() call in stream.js,
    // carried on every message this session sends and on the Safecloud/
    // subtree/get socket payload the Jet logs against). Prefer THIS
    // message's own sessionId when it carries one -- falling back to the
    // stored session first (as this used to) is wrong whenever this SW
    // process has been alive since an earlier visit to the same videoId:
    // sessions[msg.videoId] from that earlier visit is still sitting
    // there with its OLD id, so a brand new register message for a fresh
    // page load (reload, revisit) kept echoing the stale id in this
    // diagnostic even though the register itself was handled correctly
    // with the new id -- confirmed live via the register case's own
    // separate console.log(msg.sessionId) showing the right id while
    // this line showed the old one. Only Client.played is deliberately
    // sent without its own sessionId (see stream.js's _onTimeUpdate), so
    // it's the one case meant to fall back to the stored session's id.
    var _sessionId = msg.sessionId || (sessions[msg.videoId] && sessions[msg.videoId].sessionId) || null;
    _notifyClients({
        event: 'message', msgType: msg.type, videoId: msg.videoId,
        version: msg.version, segIndex: msg.segIndex, sessionId: _sessionId
    });

    switch (msg.type) {

        case 'Q.Safecloud.Client.register':
            console.log('Q.Safecloud.Client.register', msg.sessionId);

            // Proves -- directly, at the moment it happens, instead of
            // requiring someone to notice two mismatched id strings
            // scattered through a huge log -- that a SECOND pipeline is
            // about to start for this videoId while a DIFFERENT one is
            // still on file (never explicitly stopped/superseded via its
            // own register). A matching sessionId here is the NORMAL
            // case (e.g. the client's own startStream() legitimately
            // re-registering); only a DIFFERENT, still-on-file sessionId
            // means two independent pipelines actually overlapped.
            if (sessions[msg.videoId] && sessions[msg.videoId].sessionId
            && sessions[msg.videoId].sessionId !== msg.sessionId) {
                _notifyClients({
                    event: 'overlappingRegistration', videoId: msg.videoId,
                    previousSessionId: sessions[msg.videoId].sessionId,
                    previousGeneration: sessions[msg.videoId].generation || 1,
                    newSessionId: msg.sessionId,
                    newGeneration: (sessions[msg.videoId].generation || 1) + 1
                });
                // Actually stops the old pipeline, not just reports it.
                // The page-level lock in stream.js (Q.Safecloud.Client.
                // _activeStreams) only serializes calls within ONE page's
                // own JS -- it has no way to reach a DIFFERENT, still-
                // open tab (or a page kept alive in the back-forward
                // cache) whose own _prefetchLoop/hls.js is still running
                // and still pushing the shared highWaterMark forward,
                // evicting segments the NEW page's hls.js hasn't fetched
                // yet. This worker IS shared across every tab of this
                // origin, so it's the one place that can actually reach
                // whichever page owns the old session: broadcast to every
                // client, tagged with the OLD sessionId, and let that
                // specific page's own _ensureServiceWorker.js (which has
                // the real handle in ITS memory) stop it. Other tabs
                // just see no matching sessionId and ignore it.
                _notifyClients({
                    event: 'supersede', videoId: msg.videoId,
                    oldSessionId: sessions[msg.videoId].sessionId
                });
            }

            sessions[msg.videoId] = {
                manifest:      msg.manifest,
                capability:    msg.capability,
                versions:      msg.versions || null,
                activeVersion: msg.version  || '',
                sessionId:     msg.sessionId || null,
                // A plain incrementing count of how many times THIS
                // videoId has been registered, carried on the session
                // object itself (same by-reference mechanism sessionId
                // already uses) -- cheaper to eyeball than comparing long
                // id strings, and every later diagnostic below stamps
                // both the generation its OWN captured session reference
                // believes it is, and the CURRENT generation re-read
                // fresh from sessions[videoId] at that moment, so a stale
                // (superseded) generation still fetching/serving shows up
                // as an explicit number mismatch right on that one line.
                generation: ((sessions[msg.videoId] && sessions[msg.videoId].generation) || 0) + 1
            };
            if (!segments[msg.videoId]) { segments[msg.videoId] = {}; }

            // This is almost certainly the REAL, single-tab-reproducible
            // cause behind "stalls after ~5 seconds, stuck re-requesting
            // segment 1" chased across this whole investigation --
            // completely independent of the cross-tab/double-pipeline
            // races chased and fixed earlier. highWaterMark[videoId] is
            // NEVER reset anywhere except on an explicit
            // 'Q.Safecloud.Client.stop' message -- which, checked just
            // now, the client side NEVER actually sends (handle.stop()
            // in stream.js only tears down this PAGE's own listeners/
            // loop/hls.js; it posts nothing to the SW at all). That means
            // highWaterMark for a videoId survives forever in this
            // worker's memory, across every reload, for as long as the
            // worker process itself stays alive (which, for a normal
            // reload -- as opposed to a hard SW restart -- is
            // indefinite). So: watch a clip far enough to push hwm past
            // REWIND_WINDOW_SEGS (10), then reload (a completely normal,
            // single-tab thing to do) -- the FRESH session's hls.js
            // starts over at segIndex 0, those segments get fetched and
            // stored correctly, but _evictOldSegments immediately judges
            // them "old" against the STALE, inherited hwm from the
            // previous session and deletes them right back out, before
            // hls.js ever gets to actually use them. A fresh registration
            // is, by definition, a fresh playback attempt -- its own
            // progress should start from scratch, not inherit whatever
            // the PREVIOUS session (which this one is now replacing)
            // happened to reach.
            delete highWaterMark[msg.videoId];

            _idbPutSession(msg.videoId, sessions[msg.videoId]);
            break;

        case 'Q.Safecloud.Client.segment':
            if (!segments[msg.videoId]) { segments[msg.videoId] = {}; }
            if (!segments[msg.videoId][msg.version || '']) {
                segments[msg.videoId][msg.version || ''] = {};
            }
            segments[msg.videoId][msg.version || ''][msg.segIndex] = {
                ciphertext: msg.ciphertext,
                tag:        msg.tag,
                iv:         msg.iv
            };
            // Diagnostic-only, deliberately limited to the low indices that
            // keep going missing by fetch time -- confirms the key is
            // genuinely present and under which version/highWaterMark state
            // immediately after this exact store, so the next log can show
            // whether it EVER successfully lands at all (as opposed to,
            // say, msg.segIndex arriving as a non-integer type that silently
            // creates a different object key than parseInt(k,10) ever
            // matches in _evictOldSegments/serveSegment's own lookups).
            //if (msg.segIndex < 3) {
                _notifyClients({
                    event: 'segmentStored', videoId: msg.videoId,
                    version: msg.version || '', segIndex: msg.segIndex,
                    segIndexType: typeof msg.segIndex, sessionId: _sessionId,
                    hwmNow: (highWaterMark[msg.videoId] && highWaterMark[msg.videoId][msg.version || '']),
                    keysNow: Object.keys(segments[msg.videoId][msg.version || ''])
                });
            //}
            break;

        case 'Q.Safecloud.Client.seek':
            if (segments[msg.videoId]) {
                var sess = sessions[msg.videoId];
                var ver  = sess && (sess.activeVersion || '');
                var hwmV = (highWaterMark[msg.videoId] && highWaterMark[msg.videoId][ver]) || -1;

                // highWaterMark only ever moves FORWARD (serveSegment
                // only raises it, never lowers it) -- fine for a forward
                // seek, which naturally matches or exceeds it, but a
                // BACKWARD seek past REWIND_WINDOW_SEGS left it stuck at
                // wherever forward playback had previously reached.
                // Confirmed live: seeking back to segIndex 49 after
                // reaching ~60 re-delivered 49 correctly, but
                // _evictOldSegments (comparing against the still-60 hwm)
                // deleted it right back out every single time, before
                // hls.js's own request for it could ever be satisfied --
                // an infinite fetch/store/evict loop on exactly the
                // segment just seeked to. After a backward seek, the
                // seek target genuinely IS the current position now, not
                // wherever a previous forward run had gotten to, so the
                // high-water mark needs to follow it down.
                if (hwmV > msg.segIndex) {
                    if (!highWaterMark[msg.videoId]) { highWaterMark[msg.videoId] = {}; }
                    highWaterMark[msg.videoId][ver] = msg.segIndex;
                    hwmV = msg.segIndex;
                }

                if (segments[msg.videoId][ver]) {
                    var keep = {}, si = msg.segIndex;
                    for (var k in segments[msg.videoId][ver]) {
                        var ki = parseInt(k, 10);
                        // Keep segments near the seek target, but never
                        // restore segments the high-water mark has already
                        // evicted (they don't exist here anyway — just be
                        // explicit that the window applies in both directions).
                        if (Math.abs(ki - si) <= 2 && ki >= (hwmV - REWIND_WINDOW_SEGS)) {
                            keep[k] = segments[msg.videoId][ver][k];
                        }
                    }
                    segments[msg.videoId][ver] = keep;
                }
            }
            break;

        case 'Q.Safecloud.Client.setVersion':
            if (sessions[msg.videoId]) {
                sessions[msg.videoId].activeVersion = msg.version || '';
                if (msg.manifest) { sessions[msg.videoId].manifest = msg.manifest; }
                _idbPutSession(msg.videoId, sessions[msg.videoId]);
            }
            break;

        case 'Q.Safecloud.Client.played':
            // Page reports that the viewer has played past segIndex —
            // evict everything older than the rewind window right now,
            // even if that segment hasn't been fetched by hls.js yet
            // (it may have been prefetched but not yet requested).
            // This handles the case where _prefetchLoop fetched ahead
            // but the page needs to signal destruction proactively.
            if (segments[msg.videoId]) {
                var pVer = msg.version || (sessions[msg.videoId] && sessions[msg.videoId].activeVersion) || '';
                var pHwm = (highWaterMark[msg.videoId] && highWaterMark[msg.videoId][pVer]) || -1;
                if (msg.segIndex > pHwm) {
                    if (!highWaterMark[msg.videoId]) { highWaterMark[msg.videoId] = {}; }
                    highWaterMark[msg.videoId][pVer] = msg.segIndex;
                    pHwm = msg.segIndex;
                }
                _evictOldSegments(msg.videoId, pVer, pHwm);
            }
            break;

        case 'Q.Safecloud.Client.stop':
            delete sessions[msg.videoId];
            delete segments[msg.videoId];
            delete highWaterMark[msg.videoId];
            _idbDeleteSession(msg.videoId);
            break;

        case 'Q.Safecloud.Client.getVersion':
            // Targeted reply (not the broadcast _notifyClients above) --
            // this is a direct request/response, so only the asking client
            // needs the answer.
            if (event.source) {
                event.source.postMessage({ type: 'Q.Safecloud.sw.version', version: SW_VERSION });
            }
            break;
    }
});

// ── Fetch handler ─────────────────────────────────────────────────────────────

self.addEventListener('fetch', function (event) {
    var url = new URL(event.request.url);
    if (url.hostname !== HLS_HOST) { return; }
    console.log('Safecloud SW', event.request, url)
    event.respondWith(handleSafecloudRequest(event.request, url));
});

// Diagnostic-only: forwards to the page's own console (a service worker's
// console is a SEPARATE devtools context most people never open, so a
// silent failure in here previously left zero trace anywhere the page's
// own diagnostics — _prefetchLoop's stall warning, hls.js's event log —
// could see). Fire-and-forget; never blocks the actual response.
/**
 * Evict all segments for videoId/version whose index is strictly less than
 * (hwm - REWIND_WINDOW_SEGS).  Called after serving a segment and after a
 * 'played' message so old ciphertext does not linger in memory.
 */
function _evictOldSegments(videoId, version, hwm) {
    var store = segments[videoId] && segments[videoId][version];
    if (!store) { return; }
    var cutoff = hwm - REWIND_WINDOW_SEGS;
    if (cutoff <= 0) { return; }
    // Diagnostic-only, kept deliberately unconditional (not behind any
    // debug flag) -- this is the ONLY code in this file that deletes a key
    // out of `segments` outside of serveSegment's own just-served index
    // (which logs its own segmentServed event separately) and the 'seek'
    // handler's full-store replace (which has nothing to log here, it
    // doesn't go through this function at all). If segments ever go
    // missing without a matching entry here, this function isn't the
    // cause -- which, as of writing, static reading of the rest of the
    // file can't otherwise explain for a session that never sends a
    // 'seek' message and whose own hwm never advances past 0.
    var toDelete = Object.keys(store).filter(function (k) {
        return parseInt(k, 10) < cutoff;
    });
    if (toDelete.length) {
        _notifyClients({
            event: 'evictOldSegments', videoId: videoId, version: version,
            hwm: hwm, cutoff: cutoff, deleted: toDelete
        });
    }
    toDelete.forEach(function (k) { delete store[k]; });
}

function _notifyClients(message) {
    try {
        self.clients.matchAll({ includeUncontrolled: true }).then(function (clientList) {
            clientList.forEach(function (client) {
                client.postMessage(Object.assign({ type: 'Q.Safecloud.sw.diagnostic' }, message));
            });
        });
    } catch (e) { /* best-effort */ }
}

// hls.js issues its manifest fetch the instant the page assigns the fake
// HLS URL as the <video> src, over the same event-loop tick as (or even
// before) the page's own 'Q.Safecloud.Client.register' postMessage actually
// gets processed by this worker — the same class of race already found and
// fixed for segments (see SEGMENT_WAIT_MS above), just one level up. A
// brand-new browser profile hitting content for the first time (fresh SW
// instance, nothing in memory, nothing in IndexedDB yet either) is the
// worst case: confirmed live, master.m3u8 got sessionFrom:"none" and an
// immediate 404 — which hls.js treated as an unrecoverable manifestLoadError
// with no retry at all — moments before the register message actually
// arrived. Give a session that hasn't registered YET a brief window to show
// up before truly giving up, same as segments already do.
var SESSION_WAIT_MS = 5000;
var SESSION_POLL_MS = 100;

function _waitForSession(videoId, timeoutMs) {
    var start = Date.now();
    return new Promise(function (resolve) {
        (function check() {
            var session = sessions[videoId];
            if (session) { return resolve(session); }
            if (Date.now() - start >= timeoutMs) { return resolve(null); }
            setTimeout(check, SESSION_POLL_MS);
        })();
    });
}

function handleSafecloudRequest(request, url) {
    var parts   = url.pathname.replace(/^\//, '').split('/');
    var videoId = parts[0];
    var rest    = parts.slice(1).join('/');

    var session = sessions[videoId];
    if (session) {
        _notifyClients({ event: 'fetch', videoId: videoId, path: rest, sessionFrom: 'memory', sessionId: session.sessionId });
        return _routeSafecloud(request, videoId, rest, session);
    }

    // SW may have restarted since register — restore from IndexedDB
    return _idbGetSession(videoId).then(function (restored) {
        if (restored) {
            sessions[videoId] = restored;
            if (!segments[videoId]) { segments[videoId] = {}; }
            _notifyClients({ event: 'fetch', videoId: videoId, path: rest, sessionFrom: 'indexedDB', sessionId: restored.sessionId });
            return _routeSafecloud(request, videoId, rest, restored);
        }
        // Neither memory nor IndexedDB has it — could be a genuinely
        // missing session, or just the register race described above.
        // Poll briefly for it to land before giving up for real.
        return _waitForSession(videoId, SESSION_WAIT_MS).then(function (delayed) {
            if (!delayed) {
                _notifyClients({ event: 'fetch', videoId: videoId, path: rest, sessionFrom: 'none' });
                return new Response('Safecloud session not found', { status: 404 });
            }
            _notifyClients({ event: 'fetch', videoId: videoId, path: rest, sessionFrom: 'memory (delayed register)', sessionId: delayed.sessionId });
            return _routeSafecloud(request, videoId, rest, delayed);
        });
    });
}

function _routeSafecloud(request, videoId, rest, session) {

    if (rest === 'master.m3u8') { return serveMasterPlaylist(videoId, session); }

    // {version}/index.m3u8 or index.m3u8
    if (rest.match(/\/index\.m3u8$/) || rest === 'index.m3u8') {
        var version = rest.indexOf('/') >= 0 ? rest.split('/')[0] : (session.activeVersion || '');
        return serveSegmentPlaylist(videoId, version, session);
    }

    // {version}/init.mp4 or init.mp4 — fMP4 init segment from index track
    var initMatch = rest.match(/^(?:(.+)\/)?init\.mp4$/);
    if (initMatch) {
        var initVersion = initMatch[1] || session.activeVersion || '';
        return serveInitSegment(videoId, initVersion, session);
    }

    // {version}/seg{N}.m4s or seg{N}.m4s — media segment
    var segMatch = rest.match(/(?:(.+)\/)?seg(\d+)\.m4s$/);
    if (segMatch) {
        var segVersion = segMatch[1] || session.activeVersion || '';
        var segIndex   = parseInt(segMatch[2], 10);
        return serveSegment(request, videoId, segVersion, segIndex, session);
    }

    return new Response('Not found', { status: 404 });
}

// ── Playlists ─────────────────────────────────────────────────────────────────

function serveMasterPlaylist(videoId, session) {
    var lines = ['#EXTM3U', '#EXT-X-VERSION:7'];
    if (session.versions && session.versions.length) {
        session.versions.forEach(function (v) {
            var manifest = _getVersionManifest(session, v.label);
            var idx      = manifest && manifest._index;
            var codec    = (idx && idx.codec)      || (manifest && manifest.codec)      || 'avc1.42e01e';
            var audio    = (idx && idx.audioCodec) || (manifest && manifest.audioCodec) || null;
            var codecs   = audio ? codec + ',' + audio : codec;
            var bw       = v.bandwidth || (manifest && manifest.bandwidth) || 1000000;
            var res      = v.resolution || (manifest && manifest.resolution) || null;
            var inf = '#EXT-X-STREAM-INF:BANDWIDTH=' + bw + ',CODECS="' + codecs + '"';
            if (res) { inf += ',RESOLUTION=' + res; }
            lines.push(inf);
            lines.push(v.label + '/index.m3u8');
        });
    } else {
        var m   = session.manifest;
        var idx = m && m._index;
        var codec  = (idx && idx.codec)      || (m && m.codec)      || 'avc1.42e01e';
        var audio  = (idx && idx.audioCodec) || (m && m.audioCodec) || null;
        var codecs = audio ? codec + ',' + audio : codec;
        lines.push('#EXT-X-STREAM-INF:BANDWIDTH=1000000,CODECS="' + codecs + '"');
        lines.push('index.m3u8');
    }
    return new Response(lines.join('\n') + '\n', {
        headers: { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-cache' }
    });
}

function serveSegmentPlaylist(videoId, version, session) {
    var manifest = _getVersionManifest(session, version);
    if (!manifest) { return new Response('Manifest not found', { status: 404 }); }

    var idx        = manifest._index;
    // Per-chunk [{pts, dts, label}] from the index track (Protocol.md schema
    // — there is no `duration` field; each chapter's own segment duration is
    // derived from the gap to the next chapter's pts, or totalDuration for
    // the last one).
    var chapters   = idx && idx.chapters;
    var totalDur   = (idx && idx.totalDuration) || manifest.duration;
    var chunkCount = manifest.chunkCount || 0;
    var defDur     = manifest.chunkDuration || 6;
    var prefix     = version ? version + '/' : '';

    function chapterDuration(i) {
        if (!chapters || !chapters[i]) { return defDur; }
        var next = chapters[i + 1] ? chapters[i + 1].pts : totalDur;
        return (next != null) ? Math.max(0, next - chapters[i].pts) : defDur;
    }

    // Compute max segment duration for #EXT-X-TARGETDURATION (must be integer, >= all durations)
    var maxDur = defDur;
    if (chapters && chapters.length) {
        for (var j = 0; j < chapters.length; j++) {
            var d = chapterDuration(j) || defDur;
            if (d > maxDur) { maxDur = d; }
        }
    }

    var lines = [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        '#EXT-X-TARGETDURATION:' + Math.ceil(maxDur),
        '#EXT-X-MEDIA-SEQUENCE:0'
    ];

    // EXT-X-PLAYLIST-TYPE must appear before EXT-X-MAP (HLS spec §4.4.3.5)
    if (totalDur) {
        lines.push('#EXT-X-PLAYLIST-TYPE:VOD');
    }

    // init.mp4 is a separate request (no seg index), served from _index.initSegment
    lines.push('#EXT-X-MAP:URI="' + prefix + 'init.mp4"');

    for (var i = 0; i < chunkCount; i++) {
        var dur = chapterDuration(i);
        lines.push('#EXTINF:' + dur.toFixed(6) + ',');
        lines.push(prefix + 'seg' + i + '.m4s');
    }
    lines.push('#EXT-X-ENDLIST');

    return new Response(lines.join('\n') + '\n', {
        headers: { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-cache' }
    });
}

// ── Init segment server ───────────────────────────────────────────────────────

/**
 * Serve the fMP4 init segment (ftyp + moov boxes) from the decrypted index track.
 * This is the #EXT-X-MAP resource and must be served before any media segments.
 */
function serveInitSegment(videoId, version, session) {
    var manifest = _getVersionManifest(session, version);
    var idx = manifest && manifest._index;
    var initB64 = idx && idx.initSegment;

    if (!initB64) {
        return new Response('Init segment not available — index track not loaded', { status: 503 });
    }

    var initBytes = fromBase64(initB64);
    return new Response(initBytes, {
        status: 200,
        headers: {
            'Content-Type':   'video/mp4',
            'Content-Length': String(initBytes.byteLength),
            'Cache-Control':  'no-store'
        }
    });
}

// ── Segment server ─────────────────────────────────────────────────────────────

// hls.js autostarts loading segment 0 the instant it finishes parsing the
// (locally-served, near-instant) manifest — which is always faster than
// _prefetchLoop's first real round-trip to the Jet server (avgLatencyMs is
// in the hundreds of ms). That 503-during-autostart isn't rare, it's the
// normal first-load sequence, and hls.js's own retry was found (live, via
// stringified diagnostic logs) to throw a fatal 'internalException' on it
// rather than cleanly retrying, permanently stalling playback rather than
// bridging the gap. Instead of trying to make hls.js recover from that,
// hold the fetch open briefly and poll for the segment to actually arrive
// — since it typically does within ~1s, this avoids the 503 (and the
// exception it triggers) for the common case entirely, while still falling
// back to a 503 (letting hls.js's normal retry take over) if truly nothing
// arrives in time.
//
// 5000ms turned out to be tuned to the ~300-400ms round-trip seen testing
// with the uploader's own account. A different (paying, non-owner) viewer
// hitting the same content from a separate browser/account showed
// avgLatencyMs in the 3500-4600ms range instead — confirmed live: segments
// arrive out of order (concurrent per-segment Jet requests don't resolve
// FIFO), and hls.js requested seg1 while it was still in flight; the SW
// gave up and 503'd right as it was arriving, and hls.js's fatal-error path
// never recovered from there. 15000ms gives comfortable margin over that
// observed worst case while still being a bounded safety net, not an
// unbounded hang, for a genuinely missing segment.
var SEGMENT_WAIT_MS  = 15000;
var SEGMENT_POLL_MS  = 150;

function _waitForSegment(videoId, version, segIndex, timeoutMs) {
    var start = Date.now();
    return new Promise(function (resolve) {
        (function check() {
            var segData = segments[videoId] &&
                          segments[videoId][version] &&
                          segments[videoId][version][segIndex];
            if (segData) { return resolve(segData); }
            if (Date.now() - start >= timeoutMs) { return resolve(null); }
            setTimeout(check, SEGMENT_POLL_MS);
        })();
    });
}

function serveSegment(request, videoId, version, segIndex, session) {
    var sessionId = session && session.sessionId;
    // generation is the number this specific request's session believed
    // itself to be WHEN IT WAS CAPTURED (handleSafecloudRequest's `var
    // session = sessions[videoId]`, read once at fetch-intercept time --
    // register() replaces that object rather than mutating it, so this
    // reference can never pick up a later register's new generation).
    // currentGeneration is re-read fresh, right now, from whatever is
    // CURRENTLY on file for this videoId. Equal numbers is the normal
    // case. A request whose own generation is BEHIND the current one
    // belongs to a pipeline that something has already superseded --
    // direct, numeric proof of overlap, without needing to notice two
    // mismatched sessionId strings scattered through a long log.
    var generation = session && session.generation;
    var currentGeneration = sessions[videoId] && sessions[videoId].generation;
    var stale = (generation != null && currentGeneration != null && generation !== currentGeneration);
    var _t0 = Date.now();
    // Logged unconditionally (not just on failure) so the console shows a
    // timeline of every fragment request this session made, not just the
    // ones that eventually failed -- the question that kept coming up live
    // ("was the ciphertext already here when hls.js asked, or did the
    // request have to wait for it, and for how long?") needs the successful
    // requests' timings too, as a baseline to compare the slow ones against.
    _notifyClients({
        event: 'segmentRequested', videoId: videoId, version: version,
        segIndex: segIndex, sessionId: sessionId,
        generation: generation, currentGeneration: currentGeneration, stale: stale,
        alreadyHave: !!(segments[videoId] && segments[videoId][version]
            && segments[videoId][version][segIndex])
    });

    // A request for a segment whose index already sits below the
    // eviction cutoff (_evictOldSegments's own cutoff = hwm -
    // REWIND_WINDOW_SEGS) can PROVABLY never be satisfied -- nothing
    // ever re-delivers an index once playback/prefetch has moved past
    // it and the window has swept it away, so there's nothing to
    // actually wait for. _waitForSegment can't tell "hasn't arrived
    // yet" apart from "deleted on purpose and never coming back" --
    // both just look like "not currently in the store" -- so without
    // this check, a request like this (confirmed live: a leftover,
    // already-in-flight fetch from a tab that has since been told to
    // stop, which stopping can't actually cancel once the SW has
    // already accepted it) burns the full SEGMENT_WAIT_MS doing nothing
    // before giving up, same as a genuinely slow one.
    var hwmForEviction = highWaterMark[videoId] && highWaterMark[videoId][version];
    if (hwmForEviction != null && segIndex < hwmForEviction - REWIND_WINDOW_SEGS) {
        _notifyClients({
            event: 'segmentEvicted', videoId: videoId, version: version,
            segIndex: segIndex, sessionId: sessionId,
            generation: generation, currentGeneration: currentGeneration, stale: stale,
            hwm: hwmForEviction
        });
        return new Response('Segment evicted', {
            status: 503, headers: { 'Retry-After': '1' }
        });
    }

    return _waitForSegment(videoId, version, segIndex, SEGMENT_WAIT_MS)
        .then(function (segData) {
            var waitedMs = Date.now() - _t0;
            // Re-read NOW, not reused from the top of this function:
            // _waitForSegment above can have just spent up to 15s
            // (SEGMENT_WAIT_MS) waiting, during which a NEW registration
            // for this videoId could easily have landed and bumped
            // sessions[videoId].generation -- the stale-ness of a
            // response only actually exists at the moment it's about to
            // be served, not back when the request first came in (at
            // which point, by definition, it was always still current).
            var currentGenerationNow = sessions[videoId] && sessions[videoId].generation;
            var staleNow = (generation != null && currentGenerationNow != null
                && generation !== currentGenerationNow);
            if (!segData) {
                _notifyClients({
                    event: 'segmentNotAvailable', videoId: videoId, version: version, segIndex: segIndex,
                    sessionId: sessionId, waitedMs: waitedMs,
                    generation: generation, currentGeneration: currentGenerationNow, stale: staleNow,
                    haveVersions: segments[videoId] ? Object.keys(segments[videoId]) : [],
                    haveSegments: (segments[videoId] && segments[videoId][version])
                        ? Object.keys(segments[videoId][version]) : []
                });
                return new Response('Segment not yet available', {
                    status: 503, headers: { 'Retry-After': '1' }
                });
            }
            var _tDecryptStart = Date.now();
            return decryptSegment(segData, segIndex, session, version)
                .then(function (plaintext) {
                    _notifyClients({
                        event: 'segmentServed', videoId: videoId, version: version,
                        segIndex: segIndex, sessionId: sessionId,
                        generation: generation, currentGeneration: currentGenerationNow, stale: staleNow,
                        waitedMs: waitedMs, decryptMs: Date.now() - _tDecryptStart,
                        totalMs: Date.now() - _t0
                    });
                    // ── Rolling-rewind key destruction ────────────────────
                    // Advance the high-water mark and let the window-based
                    // eviction below (the one thing this file's own header
                    // comment documents as the eviction mechanism) decide
                    // what's old enough to destroy. Deliberately does NOT
                    // delete segIndex itself right here just because it was
                    // decrypted: a Service Worker's respondWith() promise
                    // keeps running to completion even after the client
                    // aborts the request, and hls.js's fragLoadingTimeOut
                    // aborts+retries slow frag loads routinely -- confirmed
                    // live, this is the normal case under real latency, not
                    // a rare edge case. Deleting unconditionally here meant
                    // a slow response could decrypt, get deleted, and then
                    // never reach hls.js at all (it had already given up and
                    // retried) -- the retry then found the segment genuinely
                    // gone instead of just slow, which is exactly what
                    // turned one slow segment into a permanent stall a few
                    // segments into playback.
                    if (!highWaterMark[videoId]) { highWaterMark[videoId] = {}; }
                    var hwm = highWaterMark[videoId][version] || -1;
                    if (segIndex > hwm) {
                        highWaterMark[videoId][version] = segIndex;
                        hwm = segIndex;
                    }
                    _evictOldSegments(videoId, version, hwm);
                    // ─────────────────────────────────────────────────────

                    var rangeHeader = request.headers.get('Range');
                    if (rangeHeader) { return serveRange(plaintext, rangeHeader); }
                    return new Response(plaintext, {
                        status: 200,
                        headers: {
                            'Content-Type':   'video/mp4',
                            'Content-Length': String(plaintext.byteLength),
                            'Cache-Control':  'no-store'
                        }
                    });
                })
                .catch(function (err) {
                    // Teaser playback (a grant-based capability covering only
                    // a time range, not the full rootKey — see
                    // Client/createShareLink.js's teaser mode) hits this the
                    // instant playback reaches an ungranted segment. Answer
                    // with 403 (not 500) specifically for that case so the
                    // page can tell "you've reached the end of what you're
                    // allowed to watch" apart from a real decryption failure
                    // — Client/stream.js's hls.js error handler checks for
                    // this exact status to stop retrying and fire
                    // onTeaserEnd instead of treating it as a transient error.
                    var noGrant = /^No grant covers segment/.test(err.message);
                    if (noGrant) {
                        _notifyClients({
                            event: 'noGrantForSegment', videoId: videoId,
                            version: version, segIndex: segIndex, sessionId: sessionId
                        });
                    } else {
                        _notifyClients({
                            event: 'decryptFailed', videoId: videoId, version: version,
                            segIndex: segIndex, sessionId: sessionId, error: String(err && err.message || err),
                            waitedMs: waitedMs, totalMs: Date.now() - _t0
                        });
                    }
                    return new Response('Decryption failed: ' + err.message, {
                        status: noGrant ? 403 : 500
                    });
                });
        });
}

function serveRange(buffer, rangeHeader) {
    var total = buffer.byteLength;
    var match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
    if (!match) { return new Response(buffer, { status: 200 }); }
    var start = match[1] !== '' ? parseInt(match[1], 10) : 0;
    var end   = match[2] !== '' ? parseInt(match[2], 10) : total - 1;
    end = Math.min(end, total - 1);
    return new Response(buffer.slice(start, end + 1), {
        status: 206,
        headers: {
            'Content-Type':   'video/mp4',
            'Content-Range':  'bytes ' + start + '-' + end + '/' + total,
            'Content-Length': String(end - start + 1),
            'Cache-Control':  'no-store'
        }
    });
}

// ── Decryption ────────────────────────────────────────────────────────────────

function decryptSegment(segData, absIndex, session, version) {
    var capability = session.capability;
    if (!capability) { return Promise.reject(new Error('No capability in session')); }

    var manifest = _getVersionManifest(session, version) || session.manifest;

    return resolveLeafKey(capability, absIndex, version, session, manifest)
        .then(function (keyInfo) {
            // keyInfo = { subtreeKey: Uint8Array, relIdx: Number }
            return deriveChunkKey(keyInfo.subtreeKey, keyInfo.relIdx)
                .then(function (chunkKeyBytes) {
                    return crypto.subtle.importKey(
                        'raw', chunkKeyBytes, { name: 'AES-GCM', length: 256 },
                        false, ['decrypt']
                    );
                })
                .then(function (cryptoKey) {
                    var iv         = fromBase64(segData.iv);
                    var ciphertext = fromBase64(segData.ciphertext);
                    var tag        = fromBase64(segData.tag);
                    var combined   = new Uint8Array(ciphertext.length + tag.length);
                    combined.set(ciphertext, 0);
                    combined.set(tag, ciphertext.length);
                    var aad = new TextEncoder().encode('safecloud.chunk:' + absIndex);
                    return crypto.subtle.decrypt(
                        { name: 'AES-GCM', iv: iv, additionalData: aad },
                        cryptoKey, combined
                    );
                });
        });
}

/**
 * Resolve the leaf subtreeKey and relIdx for a chunk at absIndex.
 *
 * Owner path: chain HKDF down from encryptionRoot through the chunk's link path.
 * Delegated path: find the grant whose link path covers absIndex, use its secret.
 */
function resolveLeafKey(capability, absIndex, version, session, manifest) {
    if (capability.rootKey) {
        var rootKey = fromBase64(capability.rootKey);
        return deriveEncryptionRoot(rootKey).then(function (encRoot) {
            // Navigate down the leaf path from encRoot
            var leafPath = chunkLinkPath(absIndex, manifest);
            // leafPath = ["track","data","0","1",...] — skip "track" prefix
            // Step 1: track label
            return hkdf(encRoot, 'q.crypto.delegate.safecloud.track.' + leafPath[1], 32)
                .then(function (trackKey) {
                    // Steps 2+: node labels for segments below track level
                    var nodeSegs = leafPath.slice(2);
                    return nodeSegs.reduce(function (prev, seg) {
                        return prev.then(function (currentKey) {
                            return hkdf(currentKey, 'q.crypto.delegate.safecloud.node.' + seg, 32);
                        });
                    }, Promise.resolve(trackKey));
                })
                .then(function (leafKey) {
                    // For leaf nodes, relIdx is always 0 (each leaf = one chunk)
                    return { subtreeKey: leafKey, relIdx: 0 };
                });
        });
    }

    // Delegated path
    var grants = [];
    if (capability.versions && version && capability.versions[version]) {
        grants = capability.versions[version].grants || [];
    } else {
        grants = capability.grants || [];
    }

    for (var i = 0; i < grants.length; i++) {
        var g = grants[i];
        if (!g || !g.secret || !g.link) { continue; }
        if (isAncestorOrEqual(g.link, chunkLinkPath(absIndex, manifest))) {
            // Navigate from grant node down to chunk leaf, then relIdx=0
            return navigateToLeaf(fromBase64(g.secret), g.link, absIndex, manifest)
                .then(function (leafKey) {
                    return { subtreeKey: leafKey, relIdx: 0 };
                });
        }
    }

    // Legacy fallback: old {start,end} grants (flat model, relIdx is absolute)
    for (var j = 0; j < grants.length; j++) {
        var lg = grants[j];
        if (!lg || !lg.secret) { continue; }
        try {
            var ctx = JSON.parse(lg.statement.context);
            if (typeof ctx.start === 'number' && absIndex >= ctx.start && absIndex < ctx.end) {
                // Legacy flat model: relIdx directly into subtreeKey
                return Promise.resolve({
                    subtreeKey: fromBase64(lg.secret),
                    relIdx:     absIndex - ctx.start
                });
            }
        } catch (e) {}
    }

    return Promise.reject(new Error('No grant covers segment ' + absIndex));
}

// ── Inline crypto helpers (SW has no access to Q.Data) ───────────────────────

/**
 * HKDF-SHA-256 matching Q.Data.derive exactly:
 *   salt = SHA-256("") (empty string context)
 *   info = UTF-8(label)
 *
 * Fixed promise chain — compute salt and import key in parallel,
 * then derive bits in a single chained step.
 */
function hkdf(ikm, label, length) {
    var saltPromise = crypto.subtle.digest('SHA-256', new Uint8Array(0));
    var keyPromise  = crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    var info        = new TextEncoder().encode(label);

    return Promise.all([saltPromise, keyPromise]).then(function (results) {
        var saltBuf = results[0];
        var baseKey = results[1];
        return crypto.subtle.deriveBits(
            { name: 'HKDF', hash: 'SHA-256', salt: saltBuf, info: info },
            baseKey,
            length * 8
        );
    }).then(function (bits) { return new Uint8Array(bits); });
}

function deriveEncryptionRoot(rootKeyBytes) {
    return hkdf(rootKeyBytes, 'q.crypto.delegate.safecloud.encryption.root', 32);
}

function deriveChunkKey(subtreeKey, relIndex) {
    return hkdf(subtreeKey, 'safecloud.chunk.key.' + relIndex, 32);
}

// ── Tree navigation helpers ───────────────────────────────────────────────────

/**
 * Navigate from a grant node key down to a chunk's leaf node key.
 * Chains HKDF once per path segment between grantLink and leafPath.
 *
 * @param {Uint8Array} grantKeyBytes  Key at grantLink node
 * @param {Array}      grantLink      e.g. ["track","data"]
 * @param {Number}     absIndex       Absolute chunk index
 * @param {Object}     manifest
 * @return {Promise<Uint8Array>}      Leaf node key
 */
function navigateToLeaf(grantKeyBytes, grantLink, absIndex, manifest) {
    var leafPath  = chunkLinkPath(absIndex, manifest);
    var segsBelow = leafPath.slice(grantLink ? grantLink.length : 2);

    if (!segsBelow.length) {
        return Promise.resolve(grantKeyBytes); // already at leaf
    }

    return segsBelow.reduce(function (prev, seg) {
        return prev.then(function (currentKey) {
            return hkdf(currentKey, 'q.crypto.delegate.safecloud.node.' + seg, 32);
        });
    }, Promise.resolve(grantKeyBytes));
}



/**
 * Compute the full link path for a leaf chunk at absIndex.
 * Returns e.g. ["track","data","0","1","0"] for a binary tree depth 3.
 */
function chunkLinkPath(absIndex, manifest) {
    var treeN     = (manifest && manifest.treeN)     || 2;
    var treeDepth = (manifest && manifest.treeDepth) ||
                    Math.max(1, Math.ceil(Math.log((manifest && manifest.chunkCount) || 1) / Math.log(treeN)));
    var path      = ['track', 'data'];
    var n         = Math.pow(treeN, treeDepth);
    var idx       = absIndex;
    for (var d = 0; d < treeDepth; d++) {
        n = n / treeN;
        path.push(String(Math.floor(idx / n)));
        idx = idx % n;
    }
    return path;
}

/**
 * Compute the start leaf index for a grant's link path.
 * e.g. ["track","data","0","1"] in a binary tree depth 3 → start = 16
 */
function leafRangeStart(linkPath, manifest) {
    var treeN     = (manifest && manifest.treeN)     || 2;
    var treeDepth = (manifest && manifest.treeDepth) || 1;
    var total     = Math.pow(treeN, treeDepth);
    var nodeSegs  = linkPath.slice(2);
    var start     = 0;
    var width     = total;
    for (var i = 0; i < nodeSegs.length; i++) {
        width = width / treeN;
        start = start + parseInt(nodeSegs[i], 10) * width;
    }
    return Math.floor(start);
}

/**
 * Returns true if pathA is a prefix of (or equal to) pathB.
 * Used to check whether a grant's link covers a chunk's path.
 */
function isAncestorOrEqual(pathA, pathB) {
    if (pathA.length > pathB.length) { return false; }
    for (var i = 0; i < pathA.length; i++) {
        if (String(pathA[i]) !== String(pathB[i])) { return false; }
    }
    return true;
}

function fromBase64(b64) {
    var binary = atob(b64);
    var bytes  = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) { bytes[i] = binary.charCodeAt(i); }
    return bytes;
}

function _getVersionManifest(session, version) {
    if (!version || version === 'default') { return session.manifest; }
    if (session.versions) {
        var v = session.versions.find(function (v) { return v.label === version; });
        return v ? v.manifest : session.manifest;
    }
    return session.manifest;
}

// ── Install / activate ────────────────────────────────────────────────────────

self.addEventListener('install',  function (e) { e.waitUntil(self.skipWaiting()); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
