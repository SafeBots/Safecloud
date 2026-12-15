#!/usr/bin/env node
'use strict';
/**
 * Safecloud Desktop — Lightweight launcher
 *
 * No Electron, no bundled browser. Starts an HTTP server on a random port
 * and opens the user's default browser. Auth state lives server-side.
 * A random page token guards against CSRF.
 *
 * Usage:
 *   safecloud                      Start the Console
 *   safecloud <file.safecloud>     Open an archive
 *   safecloud --register           Register .safecloud file association
 *   safecloud --unregister         Remove file association
 *   safecloud --port <n>           Use a specific port (default: random)
 *   safecloud --no-open            Start server without opening browser
 *
 * @module desktop/launcher
 */

var http = require('http');
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var child_process = require('child_process');
var url = require('url');

var Auth = require('./auth');
var FileAssociation = require('./file-association');
var Tray = require('./tray');

// ─── MIME types ──────────────────────────────────────────────────────────────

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
    '.map':  'application/json'
};

// ─── Launcher ────────────────────────────────────────────────────────────────

var Launcher = {};

var _server = null;
var _port = 0;
var _pageToken = null;
var _webRoot = null;
var _archivePath = null;  // set if launched with a .safecloud file

/**
 * Start the local HTTP server and open the browser.
 *
 * @param {object} options
 * @param {number}  [options.port]      Specific port (0 = random)
 * @param {boolean} [options.noOpen]    Don't open browser
 * @param {string}  [options.webRoot]   Path to web/ directory
 * @param {string}  [options.archivePath] Open this archive on launch
 */
Launcher.start = function (options) {
    options = options || {};

    _pageToken = crypto.randomBytes(32).toString('hex');
    _webRoot = options.webRoot || path.join(__dirname, '..', 'web');
    _archivePath = options.archivePath || null;

    _server = http.createServer(_handleRequest);

    var requestedPort = options.port || 0;

    _server.listen(requestedPort, '127.0.0.1', function () {
        _port = _server.address().port;
        console.log('[Safecloud] Console running at http://127.0.0.1:' + _port);

        // Create tray icon
        Tray.create({
            port: _port,
            onAction: _handleTrayAction
        });
        Tray.update('up-to-date');

        // Open browser
        if (!options.noOpen) {
            var openUrl = 'http://127.0.0.1:' + _port + '/?token=' + _pageToken;
            if (_archivePath) {
                openUrl += '&archive=' + encodeURIComponent(_archivePath);
            }
            _openBrowser(openUrl);
        }
    });

    _server.on('error', function (err) {
        console.error('[Safecloud] Server error:', err.message);
        process.exit(1);
    });

    // Graceful shutdown
    process.on('SIGINT', function () { Launcher.stop(); });
    process.on('SIGTERM', function () { Launcher.stop(); });

    // OS sleep detection (Unix: SIGTSTP)
    process.on('SIGTSTP', function () {
        Auth.lockout();
        Tray.update('paused', 'Locked (system sleep)');
    });
};

/**
 * Stop the server and clean up.
 */
Launcher.stop = function () {
    console.log('\n[Safecloud] Shutting down...');
    Auth.lockout();
    Tray.destroy();

    if (_server) {
        _server.close(function () {
            process.exit(0);
        });
        // Force exit after 3 seconds if server won't close
        setTimeout(function () { process.exit(0); }, 3000);
    } else {
        process.exit(0);
    }
};

/**
 * @returns {number} the port the server is listening on
 */
Launcher.getPort = function () {
    return _port;
};

/**
 * @returns {string} the page token
 */
Launcher.getPageToken = function () {
    return _pageToken;
};

// ─── HTTP request handler ────────────────────────────────────────────────────

function _handleRequest(req, res) {
    var parsed = url.parse(req.url, true);
    var pathname = parsed.pathname;

    // ── Static files (no token required) ─────────────────────────────────
    if (pathname === '/' || pathname === '/index.html') {
        _serveConsole(res);
        return;
    }

    if (pathname.indexOf('/static/') === 0 || pathname.indexOf('/js/') === 0 ||
        pathname.indexOf('/css/') === 0) {
        _serveStatic(pathname, res);
        return;
    }

    // ── API routes (token required) ──────────────────────────────────────
    if (pathname.indexOf('/auth/') === 0 || pathname.indexOf('/api/') === 0) {
        // Verify page token
        var token = req.headers['x-safecloud-token'];
        if (token !== _pageToken) {
            _jsonResponse(res, 403, { error: 'Invalid or missing page token' });
            return;
        }

        // Reset inactivity timer on every authenticated request
        Auth.resetInactivityTimer();

        _routeAPI(req, res, pathname, parsed.query);
        return;
    }

    // ── 404 ──────────────────────────────────────────────────────────────
    _jsonResponse(res, 404, { error: 'Not found' });
}

function _routeAPI(req, res, pathname, query) {
    // Collect POST body
    if (req.method === 'POST') {
        var body = '';
        req.on('data', function (chunk) {
            body += chunk;
            if (body.length > 1048576) { // 1MB limit
                req.destroy();
            }
        });
        req.on('end', function () {
            var data = {};
            try { data = JSON.parse(body); } catch (e) {}
            _dispatchAPI(req, res, pathname, query, data);
        });
    } else {
        _dispatchAPI(req, res, pathname, query, {});
    }
}

function _dispatchAPI(req, res, pathname, query, data) {
    // ── Auth routes ──────────────────────────────────────────────────────
    if (pathname === '/auth/unlock' && req.method === 'POST') {
        var result = Auth.unlock(data.source, { passphrase: data.passphrase });
        _jsonResponse(res, result.authenticated ? 200 : 401, result);
        return;
    }

    if (pathname === '/auth/password' && req.method === 'POST') {
        var pResult = Auth.authorizePassword(data.password);
        // Don't send the actual key to the browser
        _jsonResponse(res, pResult.authorized ? 200 : 401, {
            authorized: pResult.authorized,
            cid: pResult.cid,
            error: pResult.error
        });
        return;
    }

    if (pathname === '/auth/lock' && req.method === 'POST') {
        Auth.lockout();
        Tray.update('paused', 'Locked');
        _jsonResponse(res, 200, { locked: true });
        return;
    }

    if (pathname === '/auth/shamir-share' && req.method === 'POST') {
        var sResult = Auth.addShamirShare(data.share || data.qrData);
        _jsonResponse(res, 200, sResult);
        return;
    }

    if (pathname === '/auth/auto-lock' && req.method === 'POST') {
        Auth.setAutoLock(data.minutes || 15);
        _jsonResponse(res, 200, { autoLockMinutes: data.minutes || 15 });
        return;
    }

    // ── API routes ───────────────────────────────────────────────────────
    if (pathname === '/api/status' && req.method === 'GET') {
        _jsonResponse(res, 200, {
            session: Auth.getSessionInfo(),
            port: _port,
            tray: Tray.isAvailable(),
            trayStatus: Tray.getStatus()
        });
        return;
    }

    if (pathname === '/api/folders' && req.method === 'GET') {
        if (!Auth.isAuthenticated()) {
            _jsonResponse(res, 401, { error: 'Not authenticated' });
            return;
        }
        // Placeholder — the Agent populates this in a real deployment
        _jsonResponse(res, 200, { folders: [] });
        return;
    }

    if (pathname === '/api/devices' && req.method === 'GET') {
        if (!Auth.isAuthenticated()) {
            _jsonResponse(res, 401, { error: 'Not authenticated' });
            return;
        }
        _jsonResponse(res, 200, { devices: [] });
        return;
    }

    if (pathname === '/api/archive' && req.method === 'GET') {
        if (!Auth.isAuthenticated()) {
            _jsonResponse(res, 401, { error: 'Not authenticated' });
            return;
        }
        _jsonResponse(res, 200, { archives: [] });
        return;
    }

    if (pathname === '/api/archive/open' && req.method === 'POST') {
        if (!Auth.isAuthenticated()) {
            _jsonResponse(res, 401, { error: 'Not authenticated' });
            return;
        }
        try {
            var archivePath = data.path || (query && query.path);
            var urlPath = FileAssociation.handleOpen(archivePath);
            _jsonResponse(res, 200, { opened: true, urlPath: urlPath });
        } catch (err) {
            _jsonResponse(res, 400, { error: err.message });
        }
        return;
    }

    _jsonResponse(res, 404, { error: 'Unknown route: ' + pathname });
}

// ─── Response helpers ────────────────────────────────────────────────────────

function _jsonResponse(res, status, data) {
    var body = JSON.stringify(data);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
        // No Access-Control-Allow-Origin — blocks cross-origin requests
    });
    res.end(body);
}

function _serveConsole(res) {
    // Serve the Console HTML with the page token injected
    var consolePath = path.join(_webRoot, 'index.html');

    // If no index.html, serve a minimal bootstrap page
    var html;
    try {
        html = fs.readFileSync(consolePath, 'utf8');
    } catch (e) {
        html = _bootstrapHTML();
    }

    // Inject page token as a meta tag at the top of <head> or start of file
    var tokenMeta = '<meta name="safecloud-token" content="' + _pageToken + '">';
    if (html.indexOf('<head>') !== -1) {
        html = html.replace('<head>', '<head>\n    ' + tokenMeta);
    } else if (html.indexOf('<HEAD>') !== -1) {
        html = html.replace('<HEAD>', '<HEAD>\n    ' + tokenMeta);
    } else {
        html = tokenMeta + '\n' + html;
    }

    var buf = Buffer.from(html, 'utf8');
    res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': buf.length,
        'Cache-Control': 'no-store'
    });
    res.end(buf);
}

function _serveStatic(pathname, res) {
    // Sanitize path to prevent directory traversal
    var safePath = path.normalize(pathname).replace(/^(\.\.[\/\\])+/, '');
    var filePath = path.join(_webRoot, safePath);

    // Ensure the resolved path is under webRoot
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
            'Content-Type': contentType,
            'Content-Length': data.length,
            'Cache-Control': 'public, max-age=3600'
        });
        res.end(data);
    });
}

function _bootstrapHTML() {
    return [
        '<!DOCTYPE html>',
        '<html lang="en">',
        '<head>',
        '  <meta charset="utf-8">',
        '  <meta name="viewport" content="width=device-width, initial-scale=1">',
        '  <title>Safecloud Console</title>',
        '  <style>',
        '    *{box-sizing:border-box}html,body{overflow-x:hidden;max-width:100vw;margin:0;padding:0}',
        '    body{min-height:100vh;display:flex;align-items:center;justify-content:center;',
        '         background:linear-gradient(170deg,#0f172a 0%,#020617 100%);',
        '         color:#e2e8f0;font-family:system-ui,sans-serif}',
        '    @media(prefers-color-scheme:light){body{background:linear-gradient(170deg,#87CEEB 0%,#1a5276 100%);color:#1a1a2e}}',
        '    .card{text-align:center;max-width:400px;padding:2.5rem;',
        '          background:rgba(30,41,59,0.72);border:1px solid rgba(148,163,184,0.12);',
        '          border-radius:16px;backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px)}',
        '    @media(prefers-color-scheme:light){.card{background:rgba(255,255,255,0.78);border-color:rgba(255,255,255,0.35)}}',
        '    .logo{font-size:3.5rem;margin-bottom:0.5rem}',
        '    h1{font-size:1.5rem;margin:0 0 0.25rem;letter-spacing:-0.02em}',
        '    p{color:#94a3b8;margin:0 0 1.5rem;font-size:0.9rem}',
        '    @media(prefers-color-scheme:light){p{color:#4a5568}}',
        '    button{background:#3b82f6;color:#fff;border:none;padding:0.75rem 2rem;',
        '           border-radius:10px;font-size:1rem;font-weight:500;cursor:pointer}',
        '    button:hover{opacity:0.88}',
        '    .status{margin-top:1rem;font-size:0.85rem;color:#94a3b8}',
        '  </style>',
        '</head>',
        '<body>',
        '  <div class="card">',
        '    <div class="logo">⛅️</div>',
        '    <h1>Safecloud</h1>',
        '    <p>Encrypted file sync and backup</p>',
        '    <button onclick="unlock()">Unlock</button>',
        '    <div class="status" id="status"></div>',
        '  </div>',
        '  <script>',
        '    var token = document.querySelector("meta[name=safecloud-token]").content;',
        '    function api(path, method, body) {',
        '      return fetch(path, {',
        '        method: method || "GET",',
        '        headers: { "X-Safecloud-Token": token, "Content-Type": "application/json" },',
        '        body: body ? JSON.stringify(body) : undefined',
        '      }).then(function(r) { return r.json() });',
        '    }',
        '    function unlock() {',
        '      document.getElementById("status").textContent = "Authenticating...";',
        '      api("/auth/unlock", "POST", { source: "os-keychain" }).then(function(r) {',
        '        document.getElementById("status").textContent = r.authenticated',
        '          ? "Unlocked (" + r.source + ")"',
        '          : "Failed: " + r.error;',
        '      });',
        '    }',
        '    api("/api/status").then(function(r) {',
        '      if (r.session && r.session.authenticated) {',
        '        document.getElementById("status").textContent = "Already unlocked";',
        '      }',
        '    });',
        '  </script>',
        '</body>',
        '</html>'
    ].join('\n');
}

// ─── Browser opening ─────────────────────────────────────────────────────────

function _openBrowser(url) {
    var cmd;
    var platform = process.platform;

    if (platform === 'darwin') {
        cmd = 'open "' + url + '"';
    } else if (platform === 'win32') {
        cmd = 'start "" "' + url + '"';
    } else {
        cmd = 'xdg-open "' + url + '"';
    }

    child_process.exec(cmd, function (err) {
        if (err) {
            console.log('[Safecloud] Could not open browser. Visit: ' + url);
        }
    });
}

// ─── Tray actions ────────────────────────────────────────────────────────────

function _handleTrayAction(action) {
    if (action === 'sync-now') {
        // Trigger sync via the Agent
        console.log('[Safecloud] Manual sync triggered');
    } else if (action === 'pause') {
        Tray.update('paused');
    } else if (action === 'resume') {
        Tray.update('up-to-date');
    } else if (action === 'settings') {
        _openBrowser('http://127.0.0.1:' + _port + '/?token=' + _pageToken + '#settings');
    } else if (action === 'restore') {
        _openBrowser('http://127.0.0.1:' + _port + '/?token=' + _pageToken + '#restore');
    } else if (action === 'quit') {
        Launcher.stop();
    }
}

// ─── CLI entry point ─────────────────────────────────────────────────────────

if (require.main === module && !process.argv.includes("--legacy-launcher")) {
    require("../bin/client.js");
} else if (require.main === module) {
    var args = process.argv.slice(2);
    var options = {};

    // Parse flags
    for (var i = 0; i < args.length; i++) {
        if (args[i] === '--register') {
            FileAssociation.register();
            console.log('[Safecloud] File association registered');
            process.exit(0);
        }
        if (args[i] === '--unregister') {
            FileAssociation.unregister();
            console.log('[Safecloud] File association removed');
            process.exit(0);
        }
        if (args[i] === '--port' && args[i + 1]) {
            options.port = parseInt(args[i + 1], 10);
            i++;
        }
        if (args[i] === '--no-open') {
            options.noOpen = true;
        }
    }

    // Check for .safecloud file argument
    var archiveFile = FileAssociation.checkArgs();
    if (archiveFile) {
        options.archivePath = archiveFile;
    }

    Launcher.start(options);
}

module.exports = Launcher;
