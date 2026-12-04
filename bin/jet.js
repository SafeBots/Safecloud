#!/usr/bin/env node
'use strict';

/**
 * bin/jet.js — Standalone Safecloud Jet entry point
 *
 * Boots the Jet server without the Qbix Q.inc platform dependency.
 * Provides a real (not stub) Q shim that:
 *   - reads local/app.json for config
 *   - creates a real Express + socket.io server for Q.listen()
 *   - provides Q.require('Users') → Users.Socket.listen() backed by socket.io
 *   - intercepts require('Q') and require('Q/*') via Module._load
 *
 * Usage:
 *   node bin/jet.js [--config path/to/app.json] [--port 8080]
 *
 * Environment variables:
 *   SAFECLOUD_PORT      override listen port (default 8080 or config value)
 *   SAFECLOUD_CONFIG    path to app.json config file (default ./local/app.json)
 *   SAFECLOUD_DIR       working directory for Q.app.DIR (default process.cwd())
 */

var Module   = require('module');
var path     = require('path');
var fs       = require('fs');
var http     = require('http');
var https    = require('https');
var events   = require('events');

// ─── Parse CLI args ───────────────────────────────────────────────────────────
var argv = process.argv.slice(2);
var argConfig = null;
var argPort   = null;
for (var i = 0; i < argv.length; i++) {
    if (argv[i] === '--version' || argv[i] === '-v') {
        try {
            var pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
            console.log('safecloud-jet ' + pkg.version);
        } catch (e) {
            console.log('safecloud-jet (version unknown — package.json not found)');
        }
        process.exit(0);
    }
    if (argv[i] === '--config' && argv[i + 1]) { argConfig = argv[++i]; }
    else if (argv[i] === '--port' && argv[i + 1]) { argPort = parseInt(argv[++i], 10); }
    else if (argv[i].startsWith('--config=')) { argConfig = argv[i].slice(9); }
    else if (argv[i].startsWith('--port='))   { argPort = parseInt(argv[i].slice(7), 10); }
}

// ─── Locate app root ─────────────────────────────────────────────────────────
var APP_DIR = process.env.SAFECLOUD_DIR || process.cwd();

// ─── Load config ─────────────────────────────────────────────────────────────
var configPath = process.env.SAFECLOUD_CONFIG
    || argConfig
    || path.join(APP_DIR, 'local', 'app.json');

var configStore = {};

// Merge the default plugin.json first (lowest priority)
try {
    var pluginJsonPath = path.join(__dirname, '..', 'config', 'plugin.json');
    var pluginRaw = fs.readFileSync(pluginJsonPath, 'utf8');
    var pluginJson = JSON.parse(pluginRaw);
    // plugin.json wraps everything under top-level keys — flatten it
    configStore = JSON.parse(JSON.stringify(pluginJson));
} catch (e) {
    // plugin.json not found — use empty defaults; Jets.js has its own defaults
}

// Then overlay local/app.json (highest priority)
try {
    var rawText = fs.readFileSync(configPath, 'utf8');
    // Strip // line comments and /* block comments (jsonc style),
    // correctly skipping occurrences inside quoted strings.
    var cleaned = stripJsonComments(rawText);
    var appJson = JSON.parse(cleaned);
    // Deep-merge appJson over configStore
    deepMerge(configStore, appJson);
    console.log('[Safecloud] Loaded config from ' + configPath);
} catch (e) {
    if (e.code !== 'ENOENT') {
        console.warn('[Safecloud] Warning: could not parse ' + configPath + ': ' + e.message);
    } else {
        console.log('[Safecloud] No config at ' + configPath + ' — using defaults');
    }
}

/**
 * Strip // line comments and /* block comments from a JSON string,
 * honouring single- and double-quoted string literals so that
 * "http://example.com" is never trimmed.
 */
function stripJsonComments(text) {
    var out   = '';
    var i     = 0;
    var len   = text.length;
    while (i < len) {
        var ch = text[i];
        // Double-quoted string — copy verbatim, handle \" escapes
        if (ch === '"') {
            out += ch; i++;
            while (i < len) {
                var sc = text[i];
                out += sc; i++;
                if (sc === '\\') { if (i < len) { out += text[i++]; } }
                else if (sc === '"') { break; }
            }
        }
        // Single-quoted string (not standard JSON but tolerate it)
        else if (ch === "'") {
            out += ch; i++;
            while (i < len) {
                var sc2 = text[i];
                out += sc2; i++;
                if (sc2 === '\\') { if (i < len) { out += text[i++]; } }
                else if (sc2 === "'") { break; }
            }
        }
        // Block comment /* ... */
        else if (ch === '/' && text[i + 1] === '*') {
            i += 2;
            while (i < len && !(text[i] === '*' && text[i + 1] === '/')) { i++; }
            i += 2; // skip */
        }
        // Line comment // ...
        else if (ch === '/' && text[i + 1] === '/') {
            i += 2;
            while (i < len && text[i] !== '\n') { i++; }
        }
        else {
            out += ch; i++;
        }
    }
    return out;
}

/** Recursively merge src into dst (mutates dst). */
function deepMerge(dst, src) {
    if (!src || typeof src !== 'object') { return; }
    Object.keys(src).forEach(function (k) {
        var sv = src[k];
        if (sv && typeof sv === 'object' && !Array.isArray(sv)
                && dst[k] && typeof dst[k] === 'object' && !Array.isArray(dst[k])) {
            deepMerge(dst[k], sv);
        } else {
            dst[k] = sv;
        }
    });
}

// ─── Q.Config ────────────────────────────────────────────────────────────────
var QConfig = {
    /**
     * get(keys, defaultValue)
     * Walk the config store following the key path; return defaultValue if any
     * segment is missing.  Mirrors Qbix Q.Config.get() semantics exactly.
     */
    get: function (keys, def) {
        var o = configStore;
        for (var i = 0; i < keys.length; i++) {
            if (o == null || typeof o !== 'object') { return def; }
            o = o[keys[i]];
        }
        return (o === undefined || o === null) ? def : o;
    },

    /**
     * set(keys, value)
     * Write a value into the config store by key path.
     */
    set: function (keys, value) {
        var o = configStore;
        for (var i = 0; i < keys.length - 1; i++) {
            if (o[keys[i]] == null || typeof o[keys[i]] !== 'object') {
                o[keys[i]] = {};
            }
            o = o[keys[i]];
        }
        o[keys[keys.length - 1]] = value;
    }
};

// ─── Determine listen host/port ───────────────────────────────────────────────
var listenPort = argPort
    || parseInt(process.env.SAFECLOUD_PORT, 10) || 0
    || QConfig.get(['Safecloud', 'node', 'port'], 0)
    || QConfig.get(['Q', 'node', 'port'], 8080);

var listenHost = QConfig.get(['Safecloud', 'node', 'host'],
    QConfig.get(['Q', 'node', 'host'], '0.0.0.0'));

// ─── Create Express + HTTP server + socket.io ─────────────────────────────────
var express    = require('express');
var socketIo   = require('socket.io');

var app        = express();
var httpsCfg   = QConfig.get(['Q', 'node', 'https'], false) || false;

var rawServer;
if (httpsCfg && httpsCfg.key && httpsCfg.cert) {
    try {
        rawServer = https.createServer({
            key:  fs.readFileSync(httpsCfg.key),
            cert: fs.readFileSync(httpsCfg.cert),
            ca:   httpsCfg.ca ? fs.readFileSync(httpsCfg.ca) : undefined
        }, app);
        console.log('[Safecloud] HTTPS server created');
    } catch (e) {
        console.warn('[Safecloud] HTTPS config failed (' + e.message + '), falling back to HTTP');
        rawServer = http.createServer(app);
    }
} else {
    rawServer = http.createServer(app);
}

// ─── CORS: config-driven allowlist, updatable at runtime ─────────────────────
var _corsAllowed = (function () {
    var sc = configStore.Safecloud;
    return (sc && sc.cors && Array.isArray(sc.cors.allowedOrigins))
        ? sc.cors.allowedOrigins.slice()
        : ['*'];
}());

/**
 * Returns true if the given request origin should be allowed.
 * Supports exact matches and wildcard patterns:
 *   '*'                → allow all origins
 *   'https://example.com'  → exact match
 *   '*.example.com'    → matches any subdomain (https://app.example.com, https://a.b.example.com)
 *   'https://*.example.com' → matches any subdomain with https only
 */
function _corsOk(origin) {
    if (!origin) return true; // non-browser requests (curl, server-to-server)
    for (var i = 0; i < _corsAllowed.length; i++) {
        var pattern = _corsAllowed[i];
        if (pattern === '*') return true;
        if (pattern === origin) return true;
        // Wildcard: *.example.com or https://*.example.com
        if (pattern.indexOf('*') >= 0) {
            // Replace * with a placeholder, escape everything else, restore placeholder as .*
            var re = new RegExp('^' + pattern
                .replace(/\*/g, '\x00')                   // * → placeholder
                .replace(/[.+?^${}()|[\]\\]/g, '\\$&')   // escape regex chars
                .replace(/\x00/g, '.*')                   // placeholder → .*
            + '$', 'i');
            if (re.test(origin)) return true;
        }
    }
    return false;
}

/** Express CORS middleware — applied before all routes. */
app.use(function (req, res, next) {
    var origin = req.headers.origin;
    if (_corsOk(origin)) {
        if (origin) {
            res.setHeader('Access-Control-Allow-Origin', origin);
            res.setHeader('Vary', 'Origin');
        }
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-User-Id');
        res.setHeader('Access-Control-Max-Age', '86400');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
});

/** Update CORS at runtime (called by admin panel via AdminRoutes). */
function _updateAllowedOrigins(origins) {
    _corsAllowed = Array.isArray(origins) ? origins.slice() : ['*'];
    console.log('[Safecloud] CORS origins updated:', _corsAllowed);
}

function _corsOriginFn(origin, cb) {
    if (_corsOk(origin)) return cb(null, true);
    cb(new Error('CORS: origin not allowed: ' + origin));
}

var io = new socketIo.Server(rawServer, {
    cors: { origin: _corsOriginFn, methods: ['GET', 'POST'] }
});

// Serve web/ directory at the root so collab.html, sheets.html etc. are on the
// same origin as the Jet and socket.io can connect without CORS issues.
// e.g. http://localhost:9091/collab.html, http://localhost:9091/sheets.html
app.use(express.static(path.join(__dirname, '..', 'web')));

// Shared server object returned by Q.listen() — cached so repeated calls get same instance
var serverResult = {
    http:     rawServer,
    io:       io,
    attached: {
        express: app,
        io:      io
    }
};

// ─── Users.Socket shim ───────────────────────────────────────────────────────
// Jets.js calls Users.Socket.listen({host, port, https}) and expects:
//   { io: <socket.io Server> }
// We share the already-created io instance.
var UsersSocket = {
    listen: function (opts) {
        // Options already reflected in the server we created; ignore them.
        return { io: io };
    }
};
var Users = {
    Socket: UsersSocket
};

// ─── Q.makeEventEmitter ──────────────────────────────────────────────────────
function makeEventEmitter(obj) {
    var emitter = new events.EventEmitter();
    emitter.setMaxListeners(100);
    obj.on   = emitter.on.bind(emitter);
    obj.off  = emitter.off.bind(emitter);
    obj.once = emitter.once.bind(emitter);
    obj.emit = emitter.emit.bind(emitter);
    obj.removeListener       = emitter.removeListener.bind(emitter);
    obj.removeAllListeners   = emitter.removeAllListeners.bind(emitter);
    obj.addListener          = emitter.addListener.bind(emitter);
    return obj;
}

// ─── Q.getObject ─────────────────────────────────────────────────────────────
function getObject(keys, from) {
    var o = from;
    for (var i = 0; i < keys.length; i++) {
        if (o == null || typeof o !== 'object') { return undefined; }
        o = o[keys[i]];
    }
    return o;
}

// ─── Module resolution: standalone vs. Qbix-plugin paths ────────────────────
//
// STANDALONE (this file as entry point):
//   require('Q')                      → this shim, via Module._load intercept
//   require('Q/Data')                 → classes/Q/Data.js  (vendored copy)
//   require('Q/Crypto')               → classes/Q/Crypto.js (vendored copy)
//   require('Q/Crypto/OpenClaim')     → classes/Q/Crypto/OpenClaim.js
//   require('Q/Crypto/OpenClaim/EVM') → classes/Q/Crypto/OpenClaim/EVM.js
//
// AS QBIX PLUGIN (NODE_PATH includes Qbix platform's classes/ directory):
//   require('Q')      → Qbix's real Q object, resolved via NODE_PATH
//   require('Q/Data') → Qbix's own Q/Data.js, resolved via NODE_PATH
//   … etc.
//   This file is NOT the entry point; jets.js's "if (!Q.Data) Q.Data = …"
//   guards naturally use Qbix's files. The vendored classes/Q/ copies exist
//   only for standalone mode and are never touched in plugin mode.
//
// Vendored module paths used in the Module._load switch below.
var _qDataPath      = path.join(__dirname, '..', 'classes', 'Q', 'Data');
var _qCryptoPath    = path.join(__dirname, '..', 'classes', 'Q', 'Crypto');
var _qOpenClaimPath = path.join(__dirname, '..', 'classes', 'Q', 'Crypto', 'OpenClaim');
var _qEVMPath       = path.join(__dirname, '..', 'classes', 'Q', 'Crypto', 'OpenClaim', 'EVM');

// ─── Q shim object ───────────────────────────────────────────────────────────
var Q = {
    Config: QConfig,

    app: { DIR: APP_DIR },

    log: function (msg, tag) {
        var prefix = tag ? '[' + tag + '] ' : '[Safecloud] ';
        console.log(prefix + msg);
    },

    // Q.extend — mirrors Object.assign but returns the first argument
    extend: function (target) {
        for (var i = 1; i < arguments.length; i++) {
            var src = arguments[i];
            if (src && typeof src === 'object') {
                Object.assign(target, src);
            }
        }
        return target;
    },

    getObject: getObject,
    makeEventEmitter: makeEventEmitter,

    // Q.listen([opts]) — returns the shared server result regardless of options.
    // Jets.js calls this multiple times (with and without {host,port}); we give
    // back the same object every time so Express routes don't collide.
    listen: function (opts) {
        return serverResult;
    },

    // Q.require(pluginName) — used for 'Users' and 'Streams'
    require: function (pluginName) {
        if (pluginName === 'Users') { return Users; }
        throw new Error('Q.require: plugin not available in standalone mode: ' + pluginName);
    },

    // Populated by Jets.js itself (var Safecloud_Jets = Q.Safecloud.Jets = ...)
    Safecloud: {},

    // Q.Data and Q.Crypto are set lazily: Jets.js's "if (!Q.Data)" guards call
    // require('Q/Data') etc., which our Module._load intercept handles by loading
    // the vendored copies from classes/Q/ and attaching them here.
    Crypto: null,
    Data:   null,
    Assets: {},
    Socket: {},

    // Empty plugin registry — enough to avoid "Q.plugins is undefined" errors
    plugins: {}
};

// Expose Q globally so the esbuild SEA bundle can resolve require('Q').
// In SEA mode, embedderRequire bypasses Module._load, so the plugin in
// build/esbuild-q-plugin.js maps require('Q') → global.__safecloud_Q.
global.__safecloud_Q = Q;

// ─── Module._load intercept ───────────────────────────────────────────────────
// Jets.js does `var Q = require('Q')` at the top level, and later:
//   if (!Q.Data)              Q.Data = require('Q/Data');
//   if (!Q.Crypto)            Q.Crypto = require('Q/Crypto');
//   if (!Q.Crypto.OpenClaim)  require('Q/Crypto/OpenClaim');
//   if (!Q.Crypto.OpenClaim.EVM) try { require('Q/Crypto/OpenClaim/EVM'); } catch {}
// We intercept all of these before they hit Node's real resolver.
var _origLoad = Module._load;
Module._load = function (request, parent, isMain) {
    switch (request) {
        case 'Q':
            return Q;

        case 'Q/Data':
            // Load the vendored copy and self-attach to Q.Data
            if (!Q.Data) {
                Q.Data = _origLoad.call(this, _qDataPath, parent, isMain);
            }
            return Q.Data;

        case 'Q/Crypto':
            if (!Q.Crypto) {
                Q.Crypto = _origLoad.call(this, _qCryptoPath, parent, isMain);
            }
            return Q.Crypto;

        case 'Q/Crypto/OpenClaim':
            if (!Q.Crypto) {
                Q.Crypto = _origLoad.call(this, _qCryptoPath, parent, isMain);
            }
            if (!Q.Crypto.OpenClaim) {
                Q.Crypto.OpenClaim = _origLoad.call(this, _qOpenClaimPath, parent, isMain);
            }
            return Q.Crypto.OpenClaim;

        case 'Q/Crypto/OpenClaim/EVM':
            if (!Q.Crypto) {
                Q.Crypto = _origLoad.call(this, _qCryptoPath, parent, isMain);
            }
            if (!Q.Crypto.OpenClaim) {
                Q.Crypto.OpenClaim = _origLoad.call(this, _qOpenClaimPath, parent, isMain);
            }
            if (!Q.Crypto.OpenClaim.EVM) {
                Q.Crypto.OpenClaim.EVM = _origLoad.call(this, _qEVMPath, parent, isMain);
            }
            return Q.Crypto.OpenClaim.EVM;

        default:
            return _origLoad.call(this, request, parent, isMain);
    }
};

// ─── Start the server, then boot Jets ────────────────────────────────────────
console.log('[Safecloud] Starting Jet server on ' + listenHost + ':' + listenPort);

rawServer.listen(listenPort, listenHost, function () {
    var addr = rawServer.address();
    console.log('[Safecloud] Jet listening on ' + addr.address + ':' + addr.port);

    // Update config with the actual port (in case 0 was specified)
    QConfig.set(['Safecloud', 'node', 'port'], addr.port);
    QConfig.set(['Q', 'node', 'port'], addr.port);

    // Now load Jets and start it. require() triggers Module._load so Q is injected.
    try {
        var Jets = require('../classes/Safecloud/Jets');
        Jets.listen();
        console.log('[Safecloud] Jet server ready');
    } catch (e) {
        console.error('[Safecloud] Failed to start Jets:', e.message);
        console.error(e.stack);
        process.exit(1);
    }

    // Load Streams Jet — SQLite-backed Streams protocol (Tier 1)
    try {
        // Boot AdminAuth before Streams so admin routes can be registered together
        var AdminAuth;
        try {
            AdminAuth = require('../classes/Safecloud/AdminAuth');
            var JetKey = require('../classes/Safecloud/JetKey');
            AdminAuth.init(JetKey, APP_DIR,
                configStore.Safecloud && configStore.Safecloud.admin
                    ? configStore.Safecloud.admin.sessionDurationHours
                    : 8,
                _updateAllowedOrigins
            );
            console.log('[Safecloud] AdminAuth ready');
        } catch (authErr) {
            console.warn('[Safecloud] AdminAuth not loaded:', authErr.message);
        }

        // ── Package Hash Registry ────────────────────────────────────────────────
        try {
            var Registry  = require('../classes/Safecloud/Registry');
            var TreeStore = require('../data/TreeStore');
            var regTs     = new TreeStore();
            var regStore  = new Registry.Store(regTs);
            var regCfg    = configStore.registry || {};
            var regPub    = new Registry.Publisher(regStore, regCfg);
            var regVer    = new Registry.Verifier(regStore, regCfg.signatureThreshold || 3);

            // GET /Safecloud/registry/package/:name/:version
            app.get('/Safecloud/registry/package/:name/:version', function (req, res) {
                var target = req.query.target || 'default';
                var entry  = regStore.get(req.params.name, req.params.version, target);
                if (!entry) return res.status(404).json({ error: 'Not found' });
                var sigStatus = regStore.isVerified(req.params.name, req.params.version, target, regCfg.signatureThreshold || 3);
                res.json({ entry: entry, verified: sigStatus.verified, signatureCount: sigStatus.signatureCount, signers: sigStatus.signers, rootCid: regStore.rootCid() });
            });

            // GET /Safecloud/registry/hash/:sha256
            app.get('/Safecloud/registry/hash/:sha256', function (req, res) {
                var result = regVer.verifyHash(req.params.sha256);
                res.json(Object.assign(result, { rootCid: regStore.rootCid() }));
            });

            // POST /Safecloud/registry/verify
            app.post('/Safecloud/registry/verify', function (req, res) {
                var body = req.body || {};
                var manifest = Array.isArray(body) ? body : (body.binaries || body.entries || body.manifest || []);
                try {
                    var report = regVer.verifyManifest(manifest);
                    res.json(report);
                } catch (e) {
                    res.status(400).json({ error: e.message });
                }
            });

            // POST /Safecloud/registry/publish
            app.post('/Safecloud/registry/publish', function (req, res) {
                var claim = req.body && req.body.claim;
                if (!claim) return res.status(400).json({ error: 'Missing claim in request body' });
                try {
                    var result = regPub.processPublish(claim);
                    res.status(201).json({ ok: true, key: result.key, rootCid: result.rootCid });
                } catch (e) {
                    res.status(e.statusCode || 500).json({ error: e.message });
                }
            });

            // POST /Safecloud/registry/sign
            app.post('/Safecloud/registry/sign', function (req, res) {
                var claim = req.body && req.body.claim;
                if (!claim) return res.status(400).json({ error: 'Missing claim in request body' });
                try {
                    var result = regPub.processSign(claim);
                    res.status(200).json({ ok: true, rootCid: result.rootCid });
                } catch (e) {
                    res.status(e.statusCode || 500).json({ error: e.message });
                }
            });

            console.log('[Safecloud] Registry routes registered (/Safecloud/registry/*)');
        } catch (regErr) {
            console.warn('[Safecloud] Registry not loaded:', regErr.message);
        }

        // ── Attestation endpoint ─────────────────────────────────────────────────
        try {
            var Attestation = require('../classes/Safecloud/Attestation');

            // GET /Safecloud/attestation — return this Safebox's TEE report
            app.get('/Safecloud/attestation', function (req, res) {
                var fetcher = new Attestation.Fetcher(new Attestation.TrustStore());
                fetcher.fetchLocal(function (err, report) {
                    if (err) return res.status(503).json({ error: 'Attestation not available', message: err.message });
                    res.json(report);
                });
            });

            console.log('[Safecloud] Attestation endpoint registered (GET /Safecloud/attestation)');
        } catch (attErr) {
            console.warn('[Safecloud] Attestation endpoint not loaded:', attErr.message);
        }

        // Streams support: requires the Qbix Streams plugin (Q.require('Streams')).
        // Standalone Safecloud (no Qbix stack) runs without Streams — RightsManagement
        // and Delegation handle access control independently.
        // When running inside a Safebox with the Streams plugin, Streams.listen()
        // handles IPC + socket.io, and HTTP routes are exposed if config
        // Streams.node.exposeHttp is true.
        var Streams = null;
        try {
            Streams = Q.require('Streams');
            console.log('[Safecloud] Streams plugin loaded');
        } catch (e) {
            console.log('[Safecloud] Streams plugin not available — running without Streams');
        }
    } catch (e) {
        console.error('[Safecloud] Failed to start Streams Jet:', e.message);
        console.error(e.stack);
        // Non-fatal: Jet continues without Streams routes
    }
});

// ─── Editor sandbox: separate-origin HTTP server ────────────────────────────
// Serves the Editors plugin's static assets (bridge.html, vendor/, JS libs)
// on a different port so the sandboxed iframe gets a real separate origin.
// Without this, the default is opaque-origin (sandbox without allow-same-origin).
// OnlyOffice needs the separate origin for its internal XHR to work.
var editorPort = QConfig.get(['Editors', 'sandbox', 'port'], null);
if (editorPort) {
    var editorApp = express();
    // Serve the Editors web/ directory at root so bridge.html can find
    // its scripts at /js/onlyoffice-integration.js, /vendor/..., etc.
    var editorsWebDir = path.join(__dirname, '..', 'web');
    // Also serve Editors plugin assets if the plugin directory exists
    var editorsPluginDir = path.join(__dirname, '..', 'plugins', 'Editors', 'web');
    var fs3 = require('fs');
    if (fs3.existsSync(editorsPluginDir)) {
        editorApp.use(express.static(editorsPluginDir, { maxAge: '1h' }));
    }
    editorApp.use(express.static(editorsWebDir, { maxAge: '1h' }));
    var editorServer = http.createServer(editorApp);
    editorServer.listen(editorPort, listenHost, function () {
        var eAddr = editorServer.address();
        console.log('[Safecloud] Editor sandbox origin on ' + eAddr.address + ':' + eAddr.port);
        // Store the actual port back in config
        QConfig.set(['Editors', 'sandbox', 'port'], eAddr.port);
        QConfig.set(['Editors', 'sandbox', 'origin'],
            'http://localhost:' + eAddr.port);
    });
    editorServer.on('error', function (e) {
        console.warn('[Safecloud] Editor sandbox server failed:', e.message,
            '— editors will use opaque-origin sandbox');
    });
}

rawServer.on('error', function (e) {
    console.error('[Safecloud] Server error:', e.message);
    process.exit(1);
});

// Graceful shutdown
['SIGTERM', 'SIGINT'].forEach(function (sig) {
    process.on(sig, function () {
        console.log('[Safecloud] Shutting down (' + sig + ')...');
        rawServer.close(function () {
            process.exit(0);
        });
        // Force-close after 5s
        setTimeout(function () { process.exit(0); }, 5000).unref();
    });
});
