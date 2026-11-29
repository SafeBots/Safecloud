'use strict';
/**
 * Safecloud Remote — Internet-facing server mode
 *
 * Runs the Safecloud Console on a cloud server (AWS EC2, etc.) exposed
 * on a public port with TLS support. Uses WebAuthn for authentication
 * and bearer tokens for API sessions.
 *
 * Key differences from desktop/launcher.js (localhost mode):
 *   - Binds to 0.0.0.0 (not 127.0.0.1)
 *   - Bearer token (Authorization: Bearer <token>) instead of page-token CSRF
 *   - WebAuthn for authentication instead of OS Keychain
 *   - First-access ownership model (first visitor claims, CLI resets)
 *   - CORS headers for cross-origin access
 *   - Per-IP rate limiting on auth endpoints
 *
 * Usage:
 *   safecloud --remote                             Start on port 80
 *   safecloud --remote --port 443 --tls cert.pem key.pem
 *   safecloud --remote --reset-owner               Clear ownership
 *   safecloud --remote --domain example.com
 *
 * @module desktop/remote
 */

var http   = require('http');
var https  = require('https');
var fs     = require('fs');
var path   = require('path');
var crypto = require('crypto');
var url    = require('url');

// ─── Constants ──────────────────────────────────────────────────────────────

var RATE_LIMIT_WINDOW = 60000;     // 1 minute window
var RATE_LIMIT_MAX    = 20;        // max auth requests per window per IP
var SESSION_TIMEOUT   = 3600000;   // 1 hour inactivity timeout
var SESSION_MAX       = 86400000;  // 24 hour absolute max
var BODY_LIMIT        = 1048576;   // 1 MB POST body limit
var AUTH_BODY_LIMIT   = 65536;     // 64 KB for auth endpoints

var MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css':  'text/css; charset=utf-8',
    '.js':   'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png':  'image/png',
    '.jpg':  'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif':  'image/gif',
    '.svg':  'image/svg+xml',
    '.ico':  'image/x-icon',
    '.woff': 'font/woff',
    '.woff2':'font/woff2',
    '.ttf':  'font/ttf',
    '.webp': 'image/webp',
    '.mp4':  'video/mp4',
    '.webm': 'video/webm'
};

// ─── State ──────────────────────────────────────────────────────────────────

var _server            = null;
var _port              = 80;
var _domain            = null;
var _webRoot           = null;
var _stateFile         = null;
var _cleanupInterval   = null;

// Owner
var _ownerCredentialId = null;
var _ownerPublicKey    = null;

// Sessions: bearerToken → { userId, createdAt, lastActivity }
var _sessions   = {};

// Rate limits: ip → { count, resetAt }
var _rateLimits = {};

// Challenges: challengeId → { challenge, createdAt }
var _challenges = {};

// ─── RemoteServer module ────────────────────────────────────────────────────

var RemoteServer = {};

/**
 * Start the remote server.
 *
 * @param {Object} options
 * @param {number}  [options.port=80]        Port to listen on
 * @param {string}  [options.domain]         Domain name (for CORS and WebAuthn rpId)
 * @param {string}  [options.webRoot]        Path to web/ directory
 * @param {string}  [options.stateFile]      Path to persist owner credential
 * @param {string}  [options.tlsCert]        TLS certificate file path
 * @param {string}  [options.tlsKey]         TLS private key file path
 * @param {boolean} [options.noListen]       Create server but don't listen (for testing)
 */
RemoteServer.start = function (options) {
    options = options || {};
    _port      = options.port || 80;
    _domain    = options.domain || null;
    _webRoot   = options.webRoot || path.join(__dirname, '..', 'web');
    _stateFile = options.stateFile || path.join(__dirname, '..', '.safecloud-owner.json');

    _loadOwner();

    var handler = function (req, res) { _handleRequest(req, res); };

    if (options.tlsCert && options.tlsKey) {
        _server = https.createServer({
            cert: fs.readFileSync(options.tlsCert),
            key:  fs.readFileSync(options.tlsKey)
        }, handler);
    } else {
        _server = http.createServer(handler);
    }

    if (options.noListen) {
        return;
    }

    _server.listen(_port, '0.0.0.0', function () {
        _port = _server.address().port;
        var proto = options.tlsCert ? 'https' : 'http';
        var host  = _domain || '0.0.0.0';
        console.log('[Safecloud Remote] Running at ' + proto + '://' + host + ':' + _port);
        if (!_ownerCredentialId) {
            console.log('[Safecloud Remote] No owner registered. First visitor will claim ownership.');
        }
    });

    _server.on('error', function (err) {
        console.error('[Safecloud Remote] Server error:', err.message);
    });

    // Session cleanup every 5 min
    _cleanupInterval = setInterval(_cleanupSessions, 300000);

    process.on('SIGINT', function () { RemoteServer.stop(); });
    process.on('SIGTERM', function () { RemoteServer.stop(); });
};

/**
 * Stop the server and persist state.
 */
RemoteServer.stop = function () {
    _saveOwner();
    if (_cleanupInterval) {
        clearInterval(_cleanupInterval);
        _cleanupInterval = null;
    }
    if (_server) {
        _server.close();
        _server = null;
    }
};

/**
 * Reset the owner — clears credential and all sessions.
 * Requires CLI access (not callable from the web).
 */
RemoteServer.resetOwner = function () {
    _ownerCredentialId = null;
    _ownerPublicKey    = null;
    _sessions          = {};
    _challenges        = {};
    _saveOwner();
};

// ─── Accessors ──────────────────────────────────────────────────────────────

RemoteServer.hasOwner       = function () { return !!_ownerCredentialId; };
RemoteServer.getPort        = function () { return _port; };
RemoteServer.getDomain      = function () { return _domain; };
RemoteServer.getSessionCount = function () { return Object.keys(_sessions).length; };
RemoteServer.getServer      = function () { return _server; };

// For testing: inject state without file I/O
RemoteServer._setOwner = function (credentialId, publicKey) {
    _ownerCredentialId = credentialId;
    _ownerPublicKey    = publicKey;
};
RemoteServer._createSession = function (userId) { return _createSession(userId); };
RemoteServer._getSessions   = function () { return _sessions; };
RemoteServer._clearState    = function () {
    _ownerCredentialId = null;
    _ownerPublicKey    = null;
    _sessions          = {};
    _rateLimits        = {};
    _challenges        = {};
};

// ─── Owner persistence ──────────────────────────────────────────────────────

function _loadOwner() {
    try {
        if (fs.existsSync(_stateFile)) {
            var data = JSON.parse(fs.readFileSync(_stateFile, 'utf8'));
            _ownerCredentialId = data.credentialId || null;
            _ownerPublicKey    = data.publicKey || null;
        }
    } catch (e) {
        // Ignore read errors — start fresh
    }
}

function _saveOwner() {
    try {
        var data = {
            credentialId: _ownerCredentialId,
            publicKey:    _ownerPublicKey,
            savedAt:      new Date().toISOString()
        };
        fs.writeFileSync(_stateFile, JSON.stringify(data, null, 2));
    } catch (e) {
        // Ignore write errors — log in production
    }
}

// ─── Rate limiting ──────────────────────────────────────────────────────────

function _checkRateLimit(ip) {
    var now = Date.now();
    if (!_rateLimits[ip] || _rateLimits[ip].resetAt < now) {
        _rateLimits[ip] = { count: 0, resetAt: now + RATE_LIMIT_WINDOW };
    }
    _rateLimits[ip].count++;
    return _rateLimits[ip].count <= RATE_LIMIT_MAX;
}

// ─── Session management ─────────────────────────────────────────────────────

function _createSession(userId) {
    var token = crypto.randomBytes(48).toString('base64url');
    _sessions[token] = {
        userId:       userId,
        createdAt:    Date.now(),
        lastActivity: Date.now()
    };
    return token;
}

function _validateSession(token) {
    if (!token) { return null; }
    var session = _sessions[token];
    if (!session) { return null; }
    var now = Date.now();
    if (now - session.createdAt > SESSION_MAX) {
        delete _sessions[token];
        return null;
    }
    if (now - session.lastActivity > SESSION_TIMEOUT) {
        delete _sessions[token];
        return null;
    }
    session.lastActivity = now;
    return session;
}

function _cleanupSessions() {
    var now    = Date.now();
    var tokens = Object.keys(_sessions);
    for (var i = 0; i < tokens.length; i++) {
        var s = _sessions[tokens[i]];
        if (now - s.createdAt > SESSION_MAX || now - s.lastActivity > SESSION_TIMEOUT) {
            delete _sessions[tokens[i]];
        }
    }
    // Clean stale rate limit entries
    var ips = Object.keys(_rateLimits);
    for (var j = 0; j < ips.length; j++) {
        if (_rateLimits[ips[j]].resetAt < now) {
            delete _rateLimits[ips[j]];
        }
    }
    // Clean expired challenges (older than 5 min)
    var cids = Object.keys(_challenges);
    for (var k = 0; k < cids.length; k++) {
        if (now - _challenges[cids[k]].createdAt > 300000) {
            delete _challenges[cids[k]];
        }
    }
}

// ─── HTTP request handler ───────────────────────────────────────────────────

function _handleRequest(req, res) {
    var parsed   = url.parse(req.url, true);
    var pathname = parsed.pathname;
    var ip       = req.headers['x-forwarded-for'] || req.connection.remoteAddress || '0.0.0.0';

    // CORS headers
    var origin = _domain ? ('https://' + _domain) : '*';
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');

    // Preflight
    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
    }

    // ── Static files (no auth) ──────────────────────────────────────────
    if (pathname === '/' || pathname === '/index.html') {
        _serveConsole(res);
        return;
    }
    if (pathname.indexOf('/static/') === 0 || pathname.indexOf('/js/') === 0 ||
        pathname.indexOf('/css/') === 0 || pathname.indexOf('/icons/') === 0) {
        _serveStatic(pathname, res);
        return;
    }

    // ── Auth routes (rate limited, no session required) ─────────────────
    if (pathname.indexOf('/auth/') === 0) {
        if (!_checkRateLimit(ip)) {
            _jsonResponse(res, 429, { error: 'Too many requests. Try again later.' });
            return;
        }
        _collectBody(req, AUTH_BODY_LIMIT, function (data) {
            _dispatchAuth(req, res, pathname, parsed.query, data);
        });
        return;
    }

    // ── API routes (bearer token required) ──────────────────────────────
    if (pathname.indexOf('/api/') === 0) {
        var authHeader  = req.headers['authorization'] || '';
        var bearerToken = '';
        if (authHeader.indexOf('Bearer ') === 0 || authHeader.indexOf('bearer ') === 0) {
            bearerToken = authHeader.slice(7);
        }
        var session = _validateSession(bearerToken);
        if (!session) {
            _jsonResponse(res, 401, { error: 'Invalid or expired session' });
            return;
        }
        _collectBody(req, BODY_LIMIT, function (data) {
            _dispatchAPI(req, res, pathname, parsed.query, data);
        });
        return;
    }

    _jsonResponse(res, 404, { error: 'Not found' });
}

function _collectBody(req, limit, callback) {
    if (req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'DELETE') {
        callback({});
        return;
    }
    var body = '';
    req.on('data', function (chunk) {
        body += chunk;
        if (body.length > limit) {
            req.destroy();
        }
    });
    req.on('end', function () {
        var data = {};
        try { data = JSON.parse(body); } catch (e) { /* empty */ }
        callback(data);
    });
}

// ─── Auth route dispatch ────────────────────────────────────────────────────

function _dispatchAuth(req, res, pathname, query, data) {
    // GET /auth/status
    if (pathname === '/auth/status') {
        _jsonResponse(res, 200, {
            hasOwner:     !!_ownerCredentialId,
            sessionCount: Object.keys(_sessions).length
        });
        return;
    }

    // GET /auth/webauthn/challenge
    if (pathname === '/auth/webauthn/challenge') {
        var challenge = crypto.randomBytes(32).toString('base64url');
        var challengeId = crypto.randomBytes(16).toString('hex');
        _challenges[challengeId] = { challenge: challenge, createdAt: Date.now() };
        _jsonResponse(res, 200, {
            challengeId: challengeId,
            challenge:   challenge,
            rpId:        _domain || 'localhost',
            rpName:      'Safecloud',
            hasOwner:    !!_ownerCredentialId,
            timeout:     300000
        });
        return;
    }

    // POST /auth/register — WebAuthn registration (only if no owner)
    if (pathname === '/auth/register' && req.method === 'POST') {
        if (_ownerCredentialId) {
            _jsonResponse(res, 403, {
                error: 'Owner already registered. Use CLI --reset-owner to clear.'
            });
            return;
        }
        if (!data.credentialId || !data.publicKey) {
            _jsonResponse(res, 400, { error: 'credentialId and publicKey required' });
            return;
        }
        _ownerCredentialId = data.credentialId;
        _ownerPublicKey    = data.publicKey;
        _saveOwner();
        var token = _createSession('owner');
        _jsonResponse(res, 200, {
            registered:  true,
            bearerToken: token
        });
        return;
    }

    // POST /auth/authenticate — WebAuthn authentication
    if (pathname === '/auth/authenticate' && req.method === 'POST') {
        if (!_ownerCredentialId) {
            _jsonResponse(res, 400, { error: 'No owner registered. Register first.' });
            return;
        }
        if (data.credentialId !== _ownerCredentialId) {
            _jsonResponse(res, 401, { error: 'Invalid credential' });
            return;
        }
        // In production: verify data.signature against _ownerPublicKey and challenge
        var token = _createSession('owner');
        _jsonResponse(res, 200, {
            authenticated: true,
            bearerToken:   token
        });
        return;
    }

    // POST /auth/logout
    if (pathname === '/auth/logout' && req.method === 'POST') {
        var authHeader = req.headers['authorization'] || '';
        var bt = '';
        if (authHeader.indexOf('Bearer ') === 0) {
            bt = authHeader.slice(7);
        }
        if (_sessions[bt]) {
            delete _sessions[bt];
        }
        _jsonResponse(res, 200, { loggedOut: true });
        return;
    }

    _jsonResponse(res, 404, { error: 'Unknown auth route' });
}

// ─── API route dispatch ─────────────────────────────────────────────────────

function _dispatchAPI(req, res, pathname, query, data) {
    // /api/status
    if (pathname === '/api/status') {
        _jsonResponse(res, 200, {
            mode:         'remote',
            domain:       _domain,
            port:         _port,
            hasOwner:     !!_ownerCredentialId,
            sessionCount: Object.keys(_sessions).length
        });
        return;
    }

    // /api/volumes — detected volumes (EBS, attached disks)
    if (pathname === '/api/volumes') {
        // VolumeWatcher populates this in a real deployment
        _jsonResponse(res, 200, { volumes: [] });
        return;
    }

    // /api/archives — discovered .safecloud files
    if (pathname === '/api/archives') {
        _jsonResponse(res, 200, { archives: [] });
        return;
    }

    // /api/archive/create
    if (pathname === '/api/archive/create' && req.method === 'POST') {
        if (!data.path || !data.name) {
            _jsonResponse(res, 400, { error: 'path and name required' });
            return;
        }
        // In production, calls Manager.create
        _jsonResponse(res, 200, { created: true, path: data.path, name: data.name });
        return;
    }

    // /api/archive/info
    if (pathname === '/api/archive/info') {
        if (!query || !query.path) {
            _jsonResponse(res, 400, { error: 'path query param required' });
            return;
        }
        // In production, calls Manager.getArchiveInfo
        _jsonResponse(res, 200, { path: query.path, info: {} });
        return;
    }

    // /api/archive/delete
    if (pathname === '/api/archive/delete' && req.method === 'POST') {
        if (!data.path) {
            _jsonResponse(res, 400, { error: 'path required' });
            return;
        }
        if (!data.confirmed) {
            _jsonResponse(res, 400, { error: 'confirmed flag required for deletion' });
            return;
        }
        _jsonResponse(res, 200, { deleted: true, path: data.path });
        return;
    }

    // /api/folders
    if (pathname === '/api/folders') {
        _jsonResponse(res, 200, { folders: [] });
        return;
    }

    // /api/devices
    if (pathname === '/api/devices') {
        _jsonResponse(res, 200, { devices: [] });
        return;
    }

    // /api/tree — directory listing
    if (pathname === '/api/tree') {
        _jsonResponse(res, 200, { entries: [] });
        return;
    }

    _jsonResponse(res, 404, { error: 'Unknown API route: ' + pathname });
}

// ─── Response helpers ───────────────────────────────────────────────────────

function _jsonResponse(res, status, data) {
    var body = JSON.stringify(data);
    res.writeHead(status, {
        'Content-Type':            'application/json; charset=utf-8',
        'Content-Length':          Buffer.byteLength(body),
        'Cache-Control':          'no-store',
        'X-Content-Type-Options': 'nosniff'
    });
    res.end(body);
}

function _serveConsole(res) {
    var consolePath = path.join(_webRoot, 'console', 'file-browser.html');
    var html;
    try {
        html = fs.readFileSync(consolePath, 'utf8');
    } catch (e) {
        html = _defaultHTML();
    }

    // Inject mode indicator so the client JS knows it's remote
    var modeMeta = '<meta name="safecloud-mode" content="remote">';
    if (html.indexOf('<head>') !== -1) {
        html = html.replace('<head>', '<head>\n    ' + modeMeta);
    } else {
        html = modeMeta + '\n' + html;
    }

    var buf = Buffer.from(html, 'utf8');
    res.writeHead(200, {
        'Content-Type':   'text/html; charset=utf-8',
        'Content-Length':  buf.length,
        'Cache-Control':  'no-store'
    });
    res.end(buf);
}

function _serveStatic(pathname, res) {
    var safePath    = path.normalize(pathname).replace(/^(\.\.[\/\\])+/, '');
    var filePath    = path.join(_webRoot, safePath);
    var resolvedPath = path.resolve(filePath);
    var resolvedRoot = path.resolve(_webRoot);

    if (resolvedPath.indexOf(resolvedRoot) !== 0) {
        _jsonResponse(res, 403, { error: 'Forbidden' });
        return;
    }

    fs.readFile(filePath, function (err, data) {
        if (err) {
            _jsonResponse(res, 404, { error: 'File not found' });
            return;
        }
        var ext = path.extname(filePath).toLowerCase();
        var contentType = MIME_TYPES[ext] || 'application/octet-stream';
        res.writeHead(200, {
            'Content-Type':   contentType,
            'Content-Length': data.length,
            'Cache-Control':  'public, max-age=3600'
        });
        res.end(data);
    });
}

function _defaultHTML() {
    return [
        '<!DOCTYPE html>',
        '<html lang="en">',
        '<head>',
        '  <meta charset="utf-8">',
        '  <meta name="viewport" content="width=device-width, initial-scale=1">',
        '  <meta name="safecloud-mode" content="remote">',
        '  <title>Safecloud Remote Console</title>',
        '  <style>',
        '    :root { --bg: #0f1117; --fg: #e4e4e7; --accent: #3b82f6; --muted: #71717a }',
        '    @media (prefers-color-scheme: light) {',
        '      :root { --bg: #f8fafc; --fg: #1e293b; --accent: #2563eb; --muted: #94a3b8 }',
        '    }',
        '    * { box-sizing: border-box }',
        '    html, body { overflow-x: hidden; max-width: 100vw }',
        '    body { background: var(--bg); color: var(--fg); font-family: system-ui, -apple-system, sans-serif;',
        '           display: flex; align-items: center; justify-content: center; min-height: 100vh;',
        '           margin: 0; padding: 1rem }',
        '    .card { text-align: center; max-width: 420px; width: 100%; padding: 2rem }',
        '    h1 { font-size: 1.5rem; margin: 0 0 0.5rem; font-weight: 600 }',
        '    p { color: var(--muted); margin: 0 0 1.5rem; line-height: 1.5 }',
        '    button { background: var(--accent); color: white; border: none; padding: 0.75rem 2rem;',
        '            border-radius: 8px; font-size: 1rem; cursor: pointer; width: 100%; max-width: 280px;',
        '            touch-action: manipulation }',
        '    button:hover { opacity: 0.9 }',
        '    button:active { transform: scale(0.98) }',
        '    .status { margin-top: 1rem; font-size: 0.875rem; color: var(--muted) }',
        '    .lock-icon { font-size: 2.5rem; margin-bottom: 1rem }',
        '  </style>',
        '</head>',
        '<body>',
        '  <div class="card">',
        '    <div class="lock-icon">&#x1f512;</div>',
        '    <h1>Safecloud Remote Console</h1>',
        '    <p id="desc">Authenticate with your security key to continue</p>',
        '    <button id="authBtn" onclick="authenticate()">Authenticate</button>',
        '    <div class="status" id="status"></div>',
        '  </div>',
        '  <script>',
        '    function ap(path, method, body) {',
        '      var opts = { method: method || "GET", headers: { "Content-Type": "application/json" } };',
        '      var t = sessionStorage.getItem("safecloud-bearer");',
        '      if (t) opts.headers["Authorization"] = "Bearer " + t;',
        '      if (body) opts.body = JSON.stringify(body);',
        '      return fetch(path, opts).then(function(r) { return r.json(); });',
        '    }',
        '',
        '    function authenticate() {',
        '      document.getElementById("status").textContent = "Checking...";',
        '      ap("/auth/status").then(function(r) {',
        '        if (!r.hasOwner) {',
        '          document.getElementById("desc").textContent = "No owner set. You will become the owner.";',
        '          return register();',
        '        }',
        '        return login();',
        '      });',
        '    }',
        '',
        '    function register() {',
        '      return ap("/auth/webauthn/challenge").then(function(c) {',
        '        return navigator.credentials.create({',
        '          publicKey: {',
        '            challenge: Uint8Array.from(atob(c.challenge.replace(/-/g,"+").replace(/_/g,"/")), function(c){return c.charCodeAt(0)}),',
        '            rp: { id: c.rpId, name: c.rpName },',
        '            user: { id: new Uint8Array(16), name: "owner", displayName: "Owner" },',
        '            pubKeyCredParams: [{ alg: -7, type: "public-key" }],',
        '            timeout: c.timeout',
        '          }',
        '        });',
        '      }).then(function(cred) {',
        '        return ap("/auth/register", "POST", {',
        '          credentialId: btoa(String.fromCharCode.apply(null, new Uint8Array(cred.rawId))),',
        '          publicKey: btoa(String.fromCharCode.apply(null, new Uint8Array(cred.response.getPublicKey())))',
        '        });',
        '      }).then(function(r) {',
        '        if (r.bearerToken) {',
        '          sessionStorage.setItem("safecloud-bearer", r.bearerToken);',
        '          document.getElementById("status").textContent = "Registered as owner";',
        '          setTimeout(function() { location.reload(); }, 500);',
        '        } else {',
        '          document.getElementById("status").textContent = "Registration failed: " + (r.error || "unknown");',
        '        }',
        '      }).catch(function(e) {',
        '        document.getElementById("status").textContent = "Error: " + e.message;',
        '      });',
        '    }',
        '',
        '    function login() {',
        '      return ap("/auth/webauthn/challenge").then(function(c) {',
        '        return navigator.credentials.get({',
        '          publicKey: {',
        '            challenge: Uint8Array.from(atob(c.challenge.replace(/-/g,"+").replace(/_/g,"/")), function(c){return c.charCodeAt(0)}),',
        '            rpId: c.rpId,',
        '            timeout: c.timeout',
        '          }',
        '        });',
        '      }).then(function(cred) {',
        '        return ap("/auth/authenticate", "POST", {',
        '          credentialId: btoa(String.fromCharCode.apply(null, new Uint8Array(cred.rawId)))',
        '        });',
        '      }).then(function(r) {',
        '        if (r.bearerToken) {',
        '          sessionStorage.setItem("safecloud-bearer", r.bearerToken);',
        '          document.getElementById("status").textContent = "Authenticated";',
        '          setTimeout(function() { location.reload(); }, 500);',
        '        } else {',
        '          document.getElementById("status").textContent = "Auth failed: " + (r.error || "unknown");',
        '        }',
        '      }).catch(function(e) {',
        '        document.getElementById("status").textContent = "Error: " + e.message;',
        '      });',
        '    }',
        '',
        '    // Auto-check on load',
        '    var existing = sessionStorage.getItem("safecloud-bearer");',
        '    if (existing) {',
        '      ap("/api/status").then(function(r) {',
        '        if (r.mode) {',
        '          document.getElementById("status").textContent = "Already authenticated";',
        '        }',
        '      }).catch(function() {',
        '        sessionStorage.removeItem("safecloud-bearer");',
        '      });',
        '    }',
        '  </script>',
        '</body>',
        '</html>'
    ].join('\n');
}

module.exports = RemoteServer;
