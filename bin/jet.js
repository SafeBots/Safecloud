#!/usr/bin/env node
'use strict';
if (require('./about.cjs')('jet', process.argv[2])) return;
if (process.argv[2] === 'app') {
    require('../classes/Safecloud/Activities/CLI').run(process.argv.slice(3),'jet').catch(error=>{
        console.error('[Safecloud application] ' + error.message);
        process.exitCode=1;
    });
    return;
}
if (process.argv[2] === '--activity-worker') {
    require('../classes/Safecloud/Activities/PhaseWorker').serve();
    return;
}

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
 *   SAFECLOUD_HOST      fallback for an unconfigured host (default 127.0.0.1)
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
// Only desktop-owned roles receive the inherited IPC channel. A lost parent
// must not leave a local service listening after a crash or forced quit.
if (process.env.SAFECLOUD_DESKTOP_CHILD === '1') {
    if (!process.connected) throw Error('Desktop control channel unavailable');
    process.once('disconnect', () => process.exit(0));
}
var argv = process.argv.slice(2);
if (argv.includes('--help')||argv.includes('-h')) {
    require('./about.cjs')('jet','--help');
    return;
}
if(argv[0]==='--swarm-bootstrap'){
    require('../classes/Safecloud/SwarmBootstrap').run(argv.slice(1)).catch(err=>{
        console.error('[Safecloud] '+err.message);process.exitCode=1;
    });
    return;
}
if(argv.some(x=>x.startsWith('--swarm-') && x!=='--swarm-key'))
    throw Error('Choose --swarm-key or start a separate --swarm-bootstrap process.');
if (argv[0] === '--storage-drop') {
    require('./db-drop.js')(argv.slice(1)).catch(err=>{console.error(err.message);process.exitCode=1;});
    return;
}
var Dashboard = require('../classes/Safecloud/JetDashboard');
var portalFlags = Dashboard.flags(argv);
var argConfig = null;
var argPort   = null;
for (var i = 0; i < argv.length; i++) {
    if (argv[i] === '--check-addons') {
        // Load both native dependencies without joining any public swarm.
        require('sodium-native');
        require('udx-native');
        console.log('Embedded native modules loaded for ' + process.platform + '-' + process.arch);
        process.exit(0);
    }
    if (argv[i] === '--version' || argv[i] === '-v') {
        try {
            var pkg = require('../package.json');
            console.log('safecloud-jet ' + pkg.version);
        } catch (e) {
            console.log('safecloud-jet (version unknown — package.json not found)');
        }
        process.exit(0);
    }
    if (argv[i] === '--config' || argv[i] === '--port') {
        var option = argv[i];
        if (!argv[i+1] || argv[i+1].startsWith('--')) throw new Error('Missing value for ' + option);
        if (option === '--config') argConfig = argv[++i];
        else argPort = argv[++i];
    } else if (argv[i].startsWith('--config=')) {
        argConfig = argv[i].slice(9);
        if (!argConfig) throw new Error('Missing value for --config');
    } else if (argv[i].startsWith('--port=')) argPort = argv[i].slice(7);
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
    var pluginJson = require('../config/plugin.json');
    // plugin.json wraps everything under top-level keys — flatten it
    configStore = JSON.parse(JSON.stringify(pluginJson));
} catch (e) {
    // plugin.json not found — use empty defaults; Jets.js has its own defaults
}

// Only the absent implicit local/app.json may use defaults. A typo in a
// supplied configuration must never start a listener with different policy.
var rawText;
try {
    rawText = fs.readFileSync(configPath, 'utf8');
} catch (e) {
    if (e.code !== 'ENOENT' || argConfig !== null || process.env.SAFECLOUD_CONFIG !== undefined) {
        throw new Error('Unable to read Jet configuration (' + e.code + ') at ' + configPath);
    }
    console.log('[Safecloud] No config at ' + configPath + ' — using defaults');
}
if (rawText !== undefined) {
    var parseErrors = [];
    var appJson = require('jsonc-parser').parse(rawText, parseErrors, {allowTrailingComma: true});
    function record(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }
    if (parseErrors.length || !record(appJson)) throw new Error('Invalid Jet configuration at ' + configPath);
    for (var section of ['Q', 'Safecloud']) {
        if (Object.hasOwn(appJson,section) && (!record(appJson[section]) ||
            (Object.hasOwn(appJson[section],'node') && !record(appJson[section].node)))) {
            throw new Error('Invalid listener configuration in ' + section);
        }
    }
    deepMerge(configStore, appJson);
    console.log('[Safecloud] Loaded config from ' + configPath);
}

/** Recursively merge src into dst (mutates dst). */
function deepMerge(dst, src) {
    if (!src || typeof src !== 'object') { return; }
    Object.keys(src).forEach(function (k) {
        if (k === '__proto__' || k === 'prototype' || k === 'constructor') throw new Error('Invalid configuration key');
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

// This command creates or reads only the Jet's local Noise identity. No
// listener, directory, account services or DHT is started to print a key.
var SwarmProfile = require('../classes/Safecloud/SwarmProfile');
if (argv.includes('--swarm-key')) {
    const identity=SwarmProfile.identity(configPath, QConfig.get(['Safecloud','swarm','seed'],null));
    console.log('[Safecloud] Swarm public key: '+identity.publicKey.toString('hex'));
    return;
}
var meshProfile = SwarmProfile.resolve(configStore.Safecloud,configPath);

// Decide on visibility before registering routes or starting telemetry.
var dashboardAccess = Dashboard.policy(configStore.Safecloud || {}, portalFlags, configPath);
var portalManager, portalMetrics;
var reservationPool = require('../classes/Safecloud/Reservations').create(configPath,portalFlags.manage,
    QConfig.get(['Safecloud','reservations'],{}));
var operatorSites = require('../classes/Safecloud/JetDomains').create(
    QConfig.get(['Safecloud','admin'],{}),configPath,portalFlags.manage);

// ─── Determine listen host/port ───────────────────────────────────────────────
var portValue = argPort ?? process.env.SAFECLOUD_PORT ?? QConfig.get(['Safecloud', 'node', 'port'],
    QConfig.get(['Q', 'node', 'port'], 8080));
if (!['number','string'].includes(typeof portValue) || !/^\d+$/.test(String(portValue))) throw new Error('Invalid port');
var listenPort = Number(portValue);
if (!Number.isInteger(listenPort) || listenPort < 0 || listenPort > 65535) throw new Error('Invalid port');
var listenHost = QConfig.get(['Safecloud', 'node', 'host'],
    QConfig.get(['Q', 'node', 'host'], process.env.SAFECLOUD_HOST ?? '127.0.0.1'));
if (typeof listenHost !== 'string' || !listenHost.trim()) throw new Error('Invalid listener host');

// ─── Create Express + HTTP server + socket.io ─────────────────────────────────
if (QConfig.get(['Safecloud','ui','mode'], 'jet') === 'local' && !['127.0.0.1','::1','localhost'].includes(listenHost)) {
    throw new Error('Safecloud local mode requires a loopback listener');
}
var express    = require('express');
var socketIo   = require('socket.io');

var app        = express();
var httpsCfg = configStore.Q?.node?.https;
if (httpsCfg === undefined) httpsCfg = false;
var rawServer;
if (httpsCfg === false) {
    rawServer = http.createServer(app);
} else {
    if (!httpsCfg || typeof httpsCfg.key !== 'string' || !httpsCfg.key ||
            typeof httpsCfg.cert !== 'string' || !httpsCfg.cert ||
            (httpsCfg.ca !== undefined && (typeof httpsCfg.ca !== 'string' || !httpsCfg.ca))) {
        throw new Error('HTTPS requires key and certificate file paths in Q.node.https');
    }
    try {
        rawServer = https.createServer({
            key: fs.readFileSync(httpsCfg.key),
            cert: fs.readFileSync(httpsCfg.cert),
            ca: httpsCfg.ca ? fs.readFileSync(httpsCfg.ca) : undefined,
            minVersion: 'TLSv1.2'
        }, app);
        console.log('[Safecloud] HTTPS server created');
    } catch (e) {
        throw new Error('Unable to initialize Jet HTTPS (' + (e.code || 'invalid certificate configuration') + ')');
    }
}

// Signed publications are inert data. This route never installs a package.
require('../classes/Safecloud/Activities/Distribution').mount(app,express,(configStore.Safecloud||{}).packageStore,APP_DIR);

// Opt-in user identity service; mounted before permissive legacy CORS.
var identity = require('../classes/Safecloud/Identity/Service').createService((configStore.Safecloud || {}).identity || {},APP_DIR);
if (identity) identity.mount(app, express);
var secureStreams = require('../classes/Safecloud/Streams/SecureService').create((configStore.Safecloud || {}).secureStreams, identity, APP_DIR, listenHost);
if (secureStreams) secureStreams.mount(app, express);
var beacon = require('../classes/Safecloud/Intercloud/beacon-service').create((configStore.Safecloud || {}).intercloud?.beacon, APP_DIR, listenHost);
if (beacon) {
    if (httpsCfg) throw new Error('Beacon pilot requires direct loopback HTTP');
    beacon.mount(app, express);
}

// Keep recovery notices and proofs outside the general CORS policy.
require('../classes/Safecloud/DropContinuity').mount(app,
    configStore.Safecloud?.dropContinuity, configPath, listenHost);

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
if (secureStreams) secureStreams.attach(io);

// Serve web/ directory at the root so collab.html, sheets.html etc. are on the
// same origin as the Jet and socket.io can connect without CORS issues.
// e.g. http://localhost:9091/collab.html, http://localhost:9091/sheets.html
var JetPortal = require('../classes/Safecloud/JetPortal');
app.use(JetPortal.guard(configStore.Safecloud || {}));
app.get(['/console/drop-panel.html','/Safecloud/player/console/drop-panel.html','/onboard-drop.html','/drop-dashboard.html','/Safecloud/player/onboard-drop.html','/Safecloud/player/drop-dashboard.html'], function(req,res){res.redirect('/Drop');});
var intercloud = require('../classes/Safecloud/Intercloud/lifecycle').createLifecycle((configStore.Safecloud || {}).intercloud || {}, APP_DIR);
intercloud.mount(app, express);
var finality = require('../classes/Safecloud/Intercloud/finality-service').create((configStore.Safecloud || {}).intercloud?.finality, APP_DIR, listenHost);
if (finality) finality.mount(app, express);
var statsJets;
var networkStats = require('../classes/Safecloud/NetworkStats').create(configStore.Safecloud || {}, APP_DIR, function () {
    var s = JetPortal.status({jets: statsJets, signing: function(){return false}, payments: function(){return false}});
    return {...s, clients: identity ? identity.activeClientCount() : null};
}, function () { return jetDirectory ? jetDirectory.view() : null; });
if (networkStats) networkStats.mount(app);
var registration = require('../classes/Safecloud/Registration/Agent');
var jetRegistration = registration.create(configStore.Safecloud || {}, APP_DIR);
var jetDirectory = registration.createDirectory(configStore.Safecloud || {}, APP_DIR);
if (jetRegistration) {
    if (listenHost !== '127.0.0.1' || httpsCfg) throw new Error('Managed Jet registration requires loopback HTTP behind Caddy');
    jetRegistration.mount(app, express);
}
if (jetDirectory) jetDirectory.mount(app);
// Keep the public documentation paths identical in source and native builds.
app.get(['/developers','/Safecloud/developers'],(_req,res)=>res.redirect('/developers/index.html'));
app.get('/Safecloud/docs',(_req,res)=>res.redirect('/console/docs/index.html'));
app.get(/^\/Safecloud\/docs\/([a-z0-9-]+\.(?:html|css))$/, (req,res)=>res.redirect('/console/docs/'+req.params[0]));
app.use(require('../classes/Safecloud/JetAssets')());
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

    app: { DIR: APP_DIR, configPath: configPath },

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
        Jets.listen({
            archiveOriginAllowed: _corsOk,
            dashboardAccess: dashboardAccess, operatorSites: operatorSites, reservationPool: reservationPool,
            swarmProfile: function () { return meshProfile; },
            externalShutdown: true,
            addresses: function () {
                var addresses = operatorSites ? operatorSites.addresses() : [];
                var assigned = jetRegistration && jetRegistration.activeOrigin();
                if (assigned && !addresses.includes(assigned)) addresses.push(assigned);
                return addresses;
            },
            accountPageAllowed: identity && identity.accountPageAllowed,
            accounts: function () { return identity ? identity.activeClientCount() : null; },
            onDashboard: function (view) { portalMetrics = view; }
        });
        statsJets = Jets;
        if (networkStats) void networkStats.start();
        if (jetRegistration) jetRegistration.start(addr);
        if (jetDirectory) jetDirectory.start();
        if (!portalMetrics) throw Error('Jet dashboard did not start');
        var jetURL = (httpsCfg ? 'https://' : 'http://') + (addr.address.includes(':') ? '[' + addr.address + ']' : addr.address) + ':' + addr.port;
        console.log('[Safecloud] Visitor dashboard: ' + dashboardAccess.mode + '. Storage and Drop enrollment are separate.');
        if (['127.0.0.1','::1'].includes(addr.address)) {
            console.log('[Safecloud] Visit ' + (httpsCfg ? jetURL : 'http://localhost:' + addr.port) + '/Safecloud/');
        }
        if (portalFlags.manage) {
            var localURL = !httpsCfg && ['127.0.0.1','0.0.0.0','::','::1'].includes(addr.address)
                ? 'http://localhost:' + addr.port : jetURL;
            portalManager = require('../classes/Safecloud/JetManager').start(portalMetrics, localURL, operatorSites, reservationPool);
        }
        console.log('[Safecloud] Jet server ready');
        void intercloud.start();
        if (finality) void finality.start();
        if (beacon) void beacon.start();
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

// Graceful shutdown: let DHT unannounce before exiting, bounded by the deadline.
var shuttingDown = false;
['SIGTERM', 'SIGINT'].forEach(function (sig) {
    process.on(sig, function () {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log('[Safecloud] Shutting down (' + sig + ')...');
        intercloud.close();
        if (finality) finality.close();
        if (beacon) beacon.close();
        var statsClosed = networkStats ? networkStats.close() : Promise.resolve();
        if (jetRegistration) jetRegistration.close();
        if (jetDirectory) jetDirectory.close();
        if (secureStreams) secureStreams.close();
        if (portalManager) portalManager.close();
        if (portalMetrics) portalMetrics.close();
        if (identity) identity.close();
        var meshClosed = statsJets && statsJets.shutdownSwarm ? statsJets.shutdownSwarm() : Promise.resolve();
        var httpClosed = new Promise(function (resolve) { io.close(resolve); });
        Promise.allSettled([statsClosed, meshClosed, httpClosed]).then(function () { process.exit(0); });
        // Force-close after 5s
        setTimeout(function () { process.exit(0); }, 5000).unref();
    });
});
