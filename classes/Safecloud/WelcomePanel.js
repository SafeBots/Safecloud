'use strict';
/**
 * WelcomePanel.js — Safecloud welcome & onboarding hub.
 *
 * Mounts an Express middleware that provides:
 *
 *   GET /               → Welcome page (redirects to /Safecloud/)
 *   GET /Safecloud/     → HTML single-page welcome hub
 *   GET /Safecloud/api/status  → JSON status (drops, storage, uptime)
 *
 * The welcome page is the first thing a user sees when they launch the
 * standalone binary and open localhost in their browser. It provides:
 *   - Jet status at a glance (online, drops, storage)
 *   - Quick links to all panels (admin, author, file browser)
 *   - Setup wizard for first run (admin token, domain config)
 *   - Editor sandbox port display
 *
 * Usage (in Jets.js listen()):
 *   var WelcomePanel = require('./WelcomePanel');
 *   WelcomePanel.registerRoutes(app, { port, editorPort, rightsManager });
 *
 * @module WelcomePanel
 */

var os   = require('os');
var path = require('path');

// ─── Welcome HTML ────────────────────────────────────────────────────────────

/* eslint-disable max-len */
var WELCOME_HTML = '<!doctype html>\n<html lang="en">\n<head>\n' +
'<meta charset="utf-8">\n' +
'<meta name="viewport" content="width=device-width,initial-scale=1">\n' +
'<meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no">\n' +
'<title>Safecloud</title>\n' +
'<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&display=swap">\n' +
'<style>\n' +
// ── Design tokens (space on top → blue sky on bottom, atmosphere thickens) ──
':root{\n' +
'  --void:#050810;--space:#0a0e1a;--sky-mid:#3b6fa0;--sky-bottom:#87CEEB;\n' +
'  --surface:rgba(0,10,30,0.35);--surface-hi:rgba(0,10,30,0.45);\n' +
'  --border:rgba(255,255,255,0.12);--border-hi:rgba(255,255,255,0.22);\n' +
'  --text:#e2e8f0;--text-muted:#94a3b8;--text-dim:#64748b;\n' +
'  --teal:#5eead4;--green:#4ade80;--blue:#60a5fa;--purple:#a78bfa;\n' +
'  --pink:#f472b6;--amber:#fbbf24;--red:#f87171;\n' +
'  --font-body:\'Inter\',system-ui,sans-serif;\n' +
'  --font-display:\'Space Grotesk\',\'Inter\',system-ui,sans-serif;\n' +
'  --radius:14px;--radius-sm:8px;\n' +
'}\n' +
'*{box-sizing:border-box;margin:0;padding:0}\n' +
'html,body{overflow-x:hidden;max-width:100vw}\n' +
'body{\n' +
'  font-family:var(--font-body);color:var(--text);font-size:14px;line-height:1.6;\n' +
'  min-height:100vh;\n' +
'  background:linear-gradient(180deg,var(--void) 0%,var(--space) 20%,var(--sky-mid) 60%,var(--sky-bottom) 100%);\n' +
'  background-attachment:fixed;\n' +
'}\n' +
// Stars layer
'.stars{position:fixed;inset:0;pointer-events:none;z-index:0;overflow:hidden}\n' +
'.stars::before,.stars::after{content:"";position:absolute;border-radius:50%;background:#fff}\n' +
'.stars::before{width:1px;height:1px;\n' +
'  box-shadow:\n' +
'    120px 30px 0 0 rgba(255,255,255,.7),\n' +
'    340px 80px 0 0 rgba(255,255,255,.5),\n' +
'    560px 55px 0 0.5px rgba(255,255,255,.8),\n' +
'    780px 120px 0 0 rgba(255,255,255,.6),\n' +
'    200px 160px 0 0.5px rgba(255,255,255,.9),\n' +
'    900px 45px 0 0 rgba(255,255,255,.5),\n' +
'    450px 200px 0 0 rgba(255,255,255,.7),\n' +
'    680px 15px 0 0.5px rgba(255,255,255,.6),\n' +
'    150px 250px 0 0 rgba(255,255,255,.8),\n' +
'    820px 180px 0 0 rgba(255,255,255,.5),\n' +
'    50px 100px 0 0 rgba(255,255,255,.6),\n' +
'    1000px 70px 0 0 rgba(255,255,255,.7),\n' +
'    300px 140px 0 0.5px rgba(255,255,255,.5),\n' +
'    720px 220px 0 0 rgba(255,255,255,.8),\n' +
'    1100px 35px 0 0 rgba(255,255,255,.6),\n' +
'    400px 280px 0 0 rgba(255,255,255,.4),\n' +
'    600px 310px 0 0.5px rgba(255,255,255,.7),\n' +
'    250px 90px 0 0 rgba(255,255,255,.5);\n' +
'  animation:twinkle 6s ease-in-out infinite alternate}\n' +
'.stars::after{width:1px;height:1px;\n' +
'  box-shadow:\n' +
'    80px 60px 0 0 rgba(255,255,255,.5),\n' +
'    520px 130px 0 0 rgba(255,255,255,.7),\n' +
'    960px 40px 0 0.5px rgba(255,255,255,.6),\n' +
'    180px 190px 0 0 rgba(255,255,255,.8),\n' +
'    640px 25px 0 0 rgba(255,255,255,.5),\n' +
'    1050px 150px 0 0 rgba(255,255,255,.4),\n' +
'    380px 110px 0 0 rgba(255,255,255,.6),\n' +
'    750px 240px 0 0.5px rgba(255,255,255,.7),\n' +
'    100px 270px 0 0 rgba(255,255,255,.5),\n' +
'    870px 95px 0 0 rgba(255,255,255,.6);\n' +
'  animation:twinkle 8s ease-in-out 2s infinite alternate}\n' +
'@keyframes twinkle{0%{opacity:.4}100%{opacity:1}}\n' +
// Layout
'.container{position:relative;z-index:1;max-width:800px;margin:0 auto;\n' +
'  padding:0 max(16px,env(safe-area-inset-left,0px)) 60px max(16px,env(safe-area-inset-right,0px))}\n' +
// Hero
'.hero{text-align:center;padding:60px 0 40px}\n' +
'.logo{font-size:4rem;line-height:1;margin-bottom:8px;filter:drop-shadow(0 4px 20px rgba(135,206,235,.4))}\n' +
'.hero h1{font-family:var(--font-display);font-size:2rem;font-weight:700;margin-bottom:4px;\n' +
'  background:linear-gradient(135deg,#fff 0%,var(--teal) 100%);-webkit-background-clip:text;\n' +
'  -webkit-text-fill-color:transparent;background-clip:text}\n' +
'.hero .version{font-size:.85rem;color:var(--text-muted);margin-bottom:24px}\n' +
// Status bar
'.status-bar{display:flex;justify-content:center;gap:24px;flex-wrap:wrap;margin-bottom:40px}\n' +
'.status-item{display:flex;align-items:center;gap:6px;font-size:.85rem;color:var(--text-muted)}\n' +
'.dot{width:8px;height:8px;border-radius:50%;flex-shrink:0}\n' +
'.dot-green{background:var(--green);box-shadow:0 0 8px rgba(74,222,128,.5)}\n' +
'.dot-amber{background:var(--amber);box-shadow:0 0 8px rgba(251,191,36,.5)}\n' +
'.dot-red{background:var(--red);box-shadow:0 0 8px rgba(248,113,113,.5)}\n' +
// Cards grid
'.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:14px;margin-bottom:32px}\n' +
'.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);\n' +
'  padding:20px;cursor:pointer;text-decoration:none;color:var(--text);\n' +
'  transition:background .15s,border-color .15s,transform .15s}\n' +
'.card:hover{background:var(--surface-hi);border-color:var(--border-hi);transform:translateY(-2px)}\n' +
'.card-icon{font-size:1.6rem;margin-bottom:10px;display:block}\n' +
'.card h3{font-family:var(--font-display);font-size:.95rem;font-weight:600;margin-bottom:4px}\n' +
'.card p{font-size:.8rem;color:var(--text-muted);line-height:1.5}\n' +
// Stats row
'.stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:12px;margin-bottom:32px}\n' +
'.stat{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-sm);\n' +
'  padding:16px;text-align:center}\n' +
'.stat .n{font-family:var(--font-display);font-size:1.8rem;font-weight:700;line-height:1.1}\n' +
'.stat .n.teal{color:var(--teal)}\n' +
'.stat .n.blue{color:var(--blue)}\n' +
'.stat .n.green{color:var(--green)}\n' +
'.stat .n.purple{color:var(--purple)}\n' +
'.stat .l{font-size:.75rem;color:var(--text-dim);margin-top:4px;text-transform:uppercase;\n' +
'  letter-spacing:.06em;font-weight:500}\n' +
// Setup section
'.setup{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);\n' +
'  padding:20px;margin-bottom:32px}\n' +
'.setup h2{font-family:var(--font-display);font-size:1rem;font-weight:600;margin-bottom:12px;\n' +
'  display:flex;align-items:center;gap:8px}\n' +
'.setup-step{display:flex;gap:12px;align-items:flex-start;padding:10px 0;\n' +
'  border-bottom:1px solid rgba(255,255,255,.05)}\n' +
'.setup-step:last-child{border-bottom:none}\n' +
'.step-num{width:24px;height:24px;border-radius:50%;background:rgba(94,234,212,.12);\n' +
'  color:var(--teal);font-size:.75rem;font-weight:700;display:flex;align-items:center;\n' +
'  justify-content:center;flex-shrink:0;margin-top:1px}\n' +
'.step-done{background:rgba(74,222,128,.15);color:var(--green)}\n' +
'.step-body{flex:1;min-width:0}\n' +
'.step-title{font-weight:600;font-size:.85rem;margin-bottom:2px}\n' +
'.step-desc{font-size:.8rem;color:var(--text-muted)}\n' +
'.mono{font-family:ui-monospace,monospace;font-size:.8rem;background:rgba(255,255,255,.06);\n' +
'  padding:2px 6px;border-radius:4px}\n' +
// Sandbox info
'.sandbox-info{background:rgba(94,234,212,.06);border:1px solid rgba(94,234,212,.15);\n' +
'  border-radius:var(--radius-sm);padding:14px 16px;margin-bottom:32px;\n' +
'  font-size:.85rem;color:var(--text-muted)}\n' +
'.sandbox-info strong{color:var(--teal)}\n' +
// Footer
'footer{text-align:center;padding:32px 0;font-size:.75rem;color:var(--text-dim);\n' +
'  border-top:1px solid rgba(255,255,255,.06)}\n' +
'footer a{color:var(--teal);text-decoration:none}\n' +
'footer a:hover{text-decoration:underline}\n' +
// Mobile
'@media(max-width:500px){\n' +
'  .hero{padding:40px 0 24px}\n' +
'  .logo{font-size:3rem}\n' +
'  .hero h1{font-size:1.5rem}\n' +
'  .cards{grid-template-columns:1fr}\n' +
'  .stats{grid-template-columns:repeat(2,1fr)}\n' +
'}\n' +
'</style>\n' +
'</head>\n<body>\n' +
'<div class="stars"></div>\n' +
'<div class="container">\n' +
'\n' +
'  <div class="hero">\n' +
'    <div class="logo">\u26C5</div>\n' +
'    <h1>Safecloud</h1>\n' +
'    <div class="version" id="version">loading\u2026</div>\n' +
'  </div>\n' +
'\n' +
'  <div class="status-bar" id="status-bar">\n' +
'    <div class="status-item"><span class="dot dot-amber" id="dot-jet"></span><span id="jet-status">Connecting\u2026</span></div>\n' +
'    <div class="status-item"><span class="dot dot-amber" id="dot-drops"></span><span id="drops-status">\u2014</span></div>\n' +
'    <div class="status-item"><span class="dot dot-amber" id="dot-storage"></span><span id="storage-status">\u2014</span></div>\n' +
'  </div>\n' +
'\n' +
'  <div class="stats" id="stats">\n' +
'    <div class="stat"><div class="n teal" id="s-drops">\u2014</div><div class="l">Drops</div></div>\n' +
'    <div class="stat"><div class="n blue" id="s-roots">\u2014</div><div class="l">Content Roots</div></div>\n' +
'    <div class="stat"><div class="n green" id="s-storage">\u2014</div><div class="l">Stored</div></div>\n' +
'    <div class="stat"><div class="n purple" id="s-uptime">\u2014</div><div class="l">Uptime</div></div>\n' +
'  </div>\n' +
'\n' +
'  <div class="cards">\n' +
'    <a class="card" href="/Safecloud/admin/">\n' +
'      <span class="card-icon">\u2699\uFE0F</span>\n' +
'      <h3>Control Panel</h3>\n' +
'      <p>Manage your backups, devices, and storage</p>\n' +
'    </a>\n' +
'    <a class="card" href="/Safecloud/author/panel">\n' +
'      <span class="card-icon">\uD83D\uDD11</span>\n' +
'      <h3>Author Panel</h3>\n' +
'      <p>Publish and monetize your content</p>\n' +
'    </a>\n' +
'    <a class="card" href="/Safecloud/player/console/file-browser.html">\n' +
'      <span class="card-icon">\uD83D\uDCC2</span>\n' +
'      <h3>File Browser</h3>\n' +
'      <p>Browse, preview, and restore your files</p>\n' +
'    </a>\n' +
'    <a class="card" href="/Safecloud/player/console/drop-panel.html">\n' +
'      <span class="card-icon">\uD83D\uDCE6</span>\n' +
'      <h3>Drop Panel</h3>\n' +
'      <p>Earn Safebux by sharing your storage</p>\n' +
'    </a>\n' +
'    <a class="card" id="card-editors" style="display:none">\n' +
'      <span class="card-icon">\uD83D\uDCDD</span>\n' +
'      <h3>Editors</h3>\n' +
'      <p>Edit documents, spreadsheets, and slides</p>\n' +
'    </a>\n' +
'    <a class="card" href="/Safecloud/player/embed.html">\n' +
'      <span class="card-icon">\u25B6\uFE0F</span>\n' +
'      <h3>Player</h3>\n' +
'      <p>Watch encrypted videos and media</p>\n' +
'    </a>\n' +
'  </div>\n' +
'\n' +
'  <div id="first-run-banner" style="display:none">\n' +
'    <div style="background:linear-gradient(135deg,rgba(94,234,212,.12),rgba(96,165,250,.12));border:1px solid rgba(94,234,212,.2);border-radius:14px;padding:28px 24px;text-align:center;margin-bottom:32px">\n' +
'      <div style="font-size:2rem;margin-bottom:8px">🛡️</div>\n' +
'      <div style="font-family:var(--font-display);font-size:1.15rem;font-weight:600;margin-bottom:6px">Protect your files</div>\n' +
'      <div style="color:var(--text-muted);font-size:.88rem;margin-bottom:16px;max-width:440px;margin-left:auto;margin-right:auto">Choose folders to back up with end-to-end encryption. Your files are split into chunks, encrypted on this device, and stored across the Safecloud network. Only you hold the keys.</div>\n' +
'      <a href="/Safecloud/admin/" style="display:inline-block;padding:10px 28px;background:var(--teal);color:#0a0e1a;border-radius:8px;font-weight:600;font-size:.9rem;text-decoration:none">Set up backup</a>\n' +
'    </div>\n' +
'  </div>\n' +
'  <div id="setup-section"></div>\n' +
'\n' +
'  <div class="sandbox-info" id="sandbox-info" style="display:none">\n' +
'    <strong>\uD83D\uDD12 Editor Sandbox</strong><br>\n' +
'    Editors run in a sandboxed iframe for XSS protection. <span id="sandbox-detail"></span>\n' +
'  </div>\n' +
'\n' +
'  <footer>\n' +
'    <a href="https://safebots.ai">safebots.ai</a> &middot; Safecloud is open source\n' +
'  </footer>\n' +
'\n' +
'</div>\n' +
'<script>\n' +
'(function(){\n' +
'"use strict";\n' +

// ── Fetch status from API ─────────────────────────────────────────────────
'fetch("/Safecloud/api/status").then(function(r){return r.json()}).then(function(d){\n' +
'  document.getElementById("version").textContent = "v" + (d.version||"?");\n' +
'\n' +
'  var jetDot = document.getElementById("dot-jet");\n' +
'  var jetSt  = document.getElementById("jet-status");\n' +
'  jetDot.className = "dot dot-green";\n' +
'  jetSt.textContent = "Jet online \u2014 port " + d.port;\n' +
'\n' +
'  var dropDot = document.getElementById("dot-drops");\n' +
'  var dropSt  = document.getElementById("drops-status");\n' +
'  if (d.drops > 0) {\n' +
'    dropDot.className = "dot dot-green";\n' +
'    dropSt.textContent = d.drops + " drop" + (d.drops!==1?"s":"") + " connected";\n' +
'  } else {\n' +
'    dropDot.className = "dot dot-amber";\n' +
'    dropSt.textContent = "No drops connected";\n' +
'  }\n' +
'\n' +
'  var stDot = document.getElementById("dot-storage");\n' +
'  var stSt  = document.getElementById("storage-status");\n' +
'  stDot.className = "dot dot-green";\n' +
'  stSt.textContent = formatBytes(d.storedBytes) + " stored";\n' +
'\n' +
'  document.getElementById("s-drops").textContent = d.drops;\n' +
'  document.getElementById("s-roots").textContent = d.roots;\n' +
'  document.getElementById("s-storage").textContent = formatBytes(d.storedBytes);\n' +
'  document.getElementById("s-uptime").textContent = formatUptime(d.uptimeSeconds);\n' +
'\n' +
'  // Editor sandbox info\n' +
'  if (d.editorPort) {\n' +
'    var sbInfo = document.getElementById("sandbox-info");\n' +
'    sbInfo.style.display = "";\n' +
'    document.getElementById("sandbox-detail").innerHTML =\n' +
'      "Separate origin at <span class=\\"mono\\">localhost:" + d.editorPort + "</span> for OnlyOffice.";\n' +
'  }\n' +
'\n' +
'  // First-run banner\n' +
'  if (!d.hasRoots) {\n' +
'    var frb = document.getElementById("first-run-banner");\n' +
'    if (frb) frb.style.display = "";\n' +
'  }\n' +
'\n' +
'  // Editors card\n' +
'  if (d.editorsAvailable) {\n' +
'    var edCard = document.getElementById("card-editors");\n' +
'    edCard.style.display = "";\n' +
'    edCard.href = "/Safecloud/player/console/file-browser.html";\n' +
'  }\n' +
'\n' +
'  // Setup section\n' +
'  var steps = [];\n' +
'  if (!d.adminToken) steps.push({done:false,title:"Set an admin token",desc:"Add <span class=\\"mono\\">Safecloud.admin.token</span> to <span class=\\"mono\\">local/app.json</span> to protect your control panel."});\n' +
'  else steps.push({done:true,title:"Admin token configured",desc:"Control panel is protected."});\n' +
'  if (d.drops === 0) steps.push({done:false,title:"Connect a Drop",desc:"Open a browser tab to this Jet, or run the binary on another machine."});\n' +
'  else steps.push({done:true,title:"Drop" + (d.drops!==1?"s":"") + " connected",desc:d.drops + " storage node" + (d.drops!==1?"s":"") + " online."});\n' +
'  if (!d.hasRoots) steps.push({done:false,title:"Upload content",desc:"Use the File Browser or <span class=\\"mono\\">safecloud-upload.js</span> to store encrypted files."});\n' +
'  else steps.push({done:true,title:"Content stored",desc:d.roots + " root" + (d.roots!==1?"s":"") + " registered."});\n' +
'\n' +
'  var allDone = steps.every(function(s){return s.done});\n' +
'  if (!allDone) {\n' +
'    var html = \'<div class="setup"><h2>\\u2728 Getting Started</h2>\';\n' +
'    steps.forEach(function(s,i){\n' +
'      html += \'<div class="setup-step"><div class="step-num\' + (s.done?" step-done":"") + \'">\'+(s.done?"\\u2713":(i+1))+\'</div>\';\n' +
'      html += \'<div class="step-body"><div class="step-title">\'+s.title+\'</div>\';\n' +
'      html += \'<div class="step-desc">\'+s.desc+\'</div></div></div>\';\n' +
'    });\n' +
'    html += \'</div>\';\n' +
'    document.getElementById("setup-section").innerHTML = html;\n' +
'  }\n' +
'\n' +
'}).catch(function(e){\n' +
'  document.getElementById("version").textContent = "(could not reach API)";\n' +
'  document.getElementById("jet-status").textContent = "Offline";\n' +
'  document.getElementById("dot-jet").className = "dot dot-red";\n' +
'});\n' +
'\n' +
'function formatBytes(b){\n' +
'  if(!b||b<0)return "0 B";\n' +
'  var units=["B","KB","MB","GB","TB"];\n' +
'  var i=Math.floor(Math.log(b)/Math.log(1024));\n' +
'  if(i>=units.length)i=units.length-1;\n' +
'  return (b/Math.pow(1024,i)).toFixed(i>0?1:0)+" "+units[i];\n' +
'}\n' +
'function formatUptime(s){\n' +
'  if(!s||s<0)return "0s";\n' +
'  if(s<60)return Math.floor(s)+"s";\n' +
'  if(s<3600)return Math.floor(s/60)+"m";\n' +
'  if(s<86400)return Math.floor(s/3600)+"h";\n' +
'  return Math.floor(s/86400)+"d";\n' +
'}\n' +
'})();\n' +
'</script>\n' +
'</body>\n</html>\n';
/* eslint-enable max-len */

// ─── Route registration ───────────────────────────────────────────────────────

/**
 * Register welcome panel routes on an Express app.
 *
 * @param {object} app     Express app
 * @param {object} opts
 * @param {number} opts.port          Jet's HTTP port
 * @param {number} [opts.editorPort]  Separate-origin editor sandbox port (null = opaque)
 * @param {object} [opts.rightsManager]  RightsManagement instance
 */
WelcomePanel.registerRoutes = function (app, opts) {
    opts = opts || {};
    var startTime = Date.now();

    // ── GET / → redirect to /Safecloud/ ──────────────────────────────────────
    app.get('/', function (req, res) {
        res.redirect('/Safecloud/');
    });

    // ── GET /Safecloud/ → HTML welcome hub ───────────────────────────────────
    app.get('/Safecloud/', function (req, res) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(WELCOME_HTML);
    });

    // ── GET /Safecloud/api/status → JSON ─────────────────────────────────────
    app.get('/Safecloud/api/status', function (req, res) {
        var Q;
        try { Q = require('Q'); } catch (e) { Q = null; }

        var version = '?';
        try {
            var pkg = require(path.join(__dirname, '../../package.json'));
            version = pkg.version || '?';
        } catch (e) {}

        var drops = 0;
        var storedBytes = 0;
        try {
            if (Q && Q.Safecloud && Q.Safecloud.Jets && Q.Safecloud.Jets.drops) {
                var dropObj = Q.Safecloud.Jets.drops;
                drops = Object.keys(dropObj).length;
            }
        } catch (e) {}

        var roots = 0;
        var adminToken = false;
        try {
            if (opts.rightsManager && opts.rightsManager._db) {
                var row = opts.rightsManager._db.prepare(
                    'SELECT COUNT(*) as cnt FROM root_keys'
                ).get();
                roots = row ? row.cnt : 0;
            }
            if (Q) {
                adminToken = !!Q.Config.get(['Safecloud', 'admin', 'token'], null);
            }
        } catch (e) {}

        // Check if Editors plugin vendor assets exist
        var editorsAvailable = false;
        try {
            var fs2 = require('fs');
            editorsAvailable = fs2.existsSync(
                path.join(__dirname, '../../web/vendor/web-apps')
            );
        } catch (e) {}

        res.json({
            version:           version,
            port:              opts.port || 0,
            editorPort:        opts.editorPort || null,
            drops:             drops,
            roots:             roots,
            hasRoots:          roots > 0,
            storedBytes:       storedBytes,
            uptimeSeconds:     Math.floor((Date.now() - startTime) / 1000),
            adminToken:        adminToken,
            editorsAvailable:  editorsAvailable,
            hostname:          os.hostname()
        });
    });
};

function WelcomePanel() {}

module.exports = WelcomePanel;
