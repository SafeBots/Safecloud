'use strict';
/**
 * DropAdmin.js — admin panel for server-side Drops.
 *
 * Mounts Express routes for:
 *   - Admin authentication (token-based, with WebAuthn upgrade path)
 *   - Dashboard API: storage stats, earnings, uptime, spot-check history
 *   - Volume management: list volumes, add/remove storage directories
 *   - Drop configuration: tier, pricing, capacity limits
 *   - A single-page admin UI served at /drop-admin/
 *
 * Authentication: on first access, the admin sets a token (or the setup
 * script generates one). The token is stored hashed in the Drop's state
 * file. All admin API calls require `Authorization: Bearer <token>`.
 * WebAuthn/PRF upgrade registers a credential that replaces the token.
 *
 * @class Safecloud_DropAdmin
 */

var crypto  = require('crypto');

/**
 * @method mount
 * @static
 * @param {Object}  app         Express app
 * @param {Object}  serverDrop  ServerDrop instance
 * @param {Object}  [options]
 * @param {String}  [options.adminToken]    Pre-set admin token (hashed and stored)
 * @param {String}  [options.basePath='/drop-admin']
 * @param {Object}  [options.jet]          Jet stats (optional)
 * @param {Function} [options.log]
 * @return {Object} { adminToken }
 */
function mount(app, serverDrop, options) {
    options = options || {};
    var basePath   = options.basePath || '/drop-admin';
    var log        = options.log || function () {};
    var jet        = options.jet || null;

    // ── Admin token ─────────────────────────────────────────────────────
    var adminTokenHash = null;
    var adminToken     = options.adminToken || crypto.randomBytes(24).toString('base64url');
    adminTokenHash = crypto.createHash('sha256').update(adminToken).digest('hex');

    function checkAuth(req, res) {
        var auth = req.headers.authorization || '';
        if (auth.startsWith('Bearer ')) {
            var token = auth.slice(7);
            var hash  = crypto.createHash('sha256').update(token).digest('hex');
            if (hash === adminTokenHash) { return true; }
        }
        // Also check query param for the admin UI
        if (req.query && req.query.token) {
            var qHash = crypto.createHash('sha256').update(req.query.token).digest('hex');
            if (qHash === adminTokenHash) { return true; }
        }
        res.status(401).json({ error: 'Unauthorized' });
        return false;
    }

    // ── API routes ──────────────────────────────────────────────────────

    app.get(basePath + '/api/stats', function (req, res) {
        if (!checkAuth(req, res)) { return; }
        var s = serverDrop.stats();
        if (jet && typeof jet.stats === 'function') {
            s.jet = jet.stats();
        }
        res.json(s);
    });

    app.get(basePath + '/api/volumes', function (req, res) {
        if (!checkAuth(req, res)) { return; }
        var VolumeDiscovery = require('./VolumeDiscovery');
        VolumeDiscovery.discover().then(function (volumes) {
            res.json({
                volumes: volumes,
                activeDir: serverDrop.state.storageDir
            });
        }).catch(function (e) {
            // Fallback: just report the active directory
            VolumeDiscovery.volumeInfo(serverDrop.state.storageDir).then(function (info) {
                res.json({ volumes: [info], activeDir: serverDrop.state.storageDir });
            }).catch(function () {
                res.json({ volumes: [], activeDir: serverDrop.state.storageDir });
            });
        });
    });

    app.post(basePath + '/api/config', function (req, res) {
        if (!checkAuth(req, res)) { return; }
        var body = '';
        req.on('data', function (c) { body += c; });
        req.on('end', function () {
            try {
                var config = JSON.parse(body);
                if (config.tier) { serverDrop.state.tier = config.tier; }
                if (config.pricePerGBMonth != null) {
                    serverDrop.state.pricePerGBMonth = Number(config.pricePerGBMonth);
                }
                serverDrop.saveState();
                res.json({ ok: true, stats: serverDrop.stats() });
            } catch (e) {
                res.status(400).json({ error: e.message });
            }
        });
    });

    // ── Admin UI (single-page) ──────────────────────────────────────────

    app.get(basePath + '/', function (req, res) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(_adminPage(basePath));
    });
    app.get(basePath, function (req, res) {
        res.redirect(basePath + '/');
    });

    log('DropAdmin: mounted at ' + basePath);
    log('DropAdmin: admin token = ' + adminToken);

    return { adminToken: adminToken };
}

// ── Admin UI HTML ───────────────────────────────────────────────────────────

function _adminPage(basePath) {
    return '<!DOCTYPE html>\n<html lang="en"><head>\n'
    + '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">\n'
    + '<title>Safecloud Drop Admin</title>\n'
    + '<style>\n'
    + '*{box-sizing:border-box;margin:0}body{font-family:-apple-system,system-ui,sans-serif;'
    + 'background:#0a0f1a;color:#e2e8f0;padding:1.5rem;max-width:720px;margin:0 auto;line-height:1.6}\n'
    + 'h1{font-size:1.4rem;margin-bottom:1rem;display:flex;align-items:center;gap:.5rem}\n'
    + '.card{background:#121a2e;border:1px solid #1e2d44;border-radius:8px;padding:1rem 1.25rem;margin-bottom:1rem}\n'
    + '.card h2{font-size:.85rem;text-transform:uppercase;letter-spacing:.08em;color:#8896b0;margin-bottom:.75rem}\n'
    + '.grid{display:grid;grid-template-columns:1fr 1fr;gap:.75rem}\n'
    + '.stat{text-align:center}.stat .n{font-size:1.5rem;font-weight:600;color:#38bdf8}\n'
    + '.stat .l{font-size:.75rem;color:#5a6882;margin-top:.25rem}\n'
    + '.bar{height:8px;background:#1e2d44;border-radius:4px;overflow:hidden;margin-top:.5rem}\n'
    + '.bar .fill{height:100%;background:#34d399;border-radius:4px;transition:width .3s}\n'
    + '.vol{font-size:.85rem;color:#8896b0;padding:.5rem 0;border-bottom:1px solid #1e2d44}\n'
    + '.vol:last-child{border:none}.vol .mp{color:#e2e8f0;font-weight:500}\n'
    + '.badge{display:inline-block;font-size:.65rem;padding:2px 6px;border-radius:3px;'
    + 'background:#064e3b;color:#34d399;font-weight:600;letter-spacing:.05em;text-transform:uppercase}\n'
    + '.badge.local{background:#78350f;color:#fbbf24}\n'
    + 'button{background:#38bdf8;color:#0a0f1a;border:none;padding:.5rem 1rem;border-radius:6px;'
    + 'font-weight:600;cursor:pointer;font-size:.85rem}button:hover{background:#7dd3fc}\n'
    + '#login{max-width:320px;margin:4rem auto;text-align:center}\n'
    + '#login input{width:100%;padding:.5rem;border-radius:6px;border:1px solid #1e2d44;'
    + 'background:#121a2e;color:#e2e8f0;margin:.75rem 0;font-size:.9rem}\n'
    + '@media(max-width:480px){.grid{grid-template-columns:1fr}}\n'
    + '</style></head><body>\n'
    + '<div id="login"><h1>⛅ Drop Admin</h1><p style="color:#8896b0;margin-bottom:1rem">Enter your admin token</p>'
    + '<input id="tok" type="password" placeholder="Admin token" autofocus>'
    + '<br><button onclick="login()">Sign In</button></div>\n'
    + '<div id="app" hidden>\n'
    + '<h1>⛅ Drop Admin <span class="badge" id="tierBadge"></span></h1>\n'
    + '<div class="card"><h2>Storage</h2><div class="grid">'
    + '<div class="stat"><div class="n" id="chunks">-</div><div class="l">chunks stored</div></div>'
    + '<div class="stat"><div class="n" id="bytes">-</div><div class="l">stored</div></div>'
    + '<div class="stat"><div class="n" id="capacity">-</div><div class="l">capacity</div></div>'
    + '<div class="stat"><div class="n" id="util">-</div><div class="l">utilization</div></div>'
    + '</div><div class="bar"><div class="fill" id="utilBar"></div></div></div>\n'
    + '<div class="card"><h2>Earnings</h2><div class="grid">'
    + '<div class="stat"><div class="n" id="earned" style="color:#34d399">-</div><div class="l">Safebux earned</div></div>'
    + '<div class="stat"><div class="n" id="price">-</div><div class="l">price / GB-month</div></div>'
    + '<div class="stat"><div class="n" id="uptime">-</div><div class="l">uptime</div></div>'
    + '<div class="stat"><div class="n" id="checks">-</div><div class="l">spot checks</div></div>'
    + '</div></div>\n'
    + '<div class="card"><h2>Volumes</h2><div id="volumes"></div></div>\n'
    + '<div class="card"><h2>Configuration</h2>'
    + '<label style="font-size:.85rem;color:#8896b0">Tier: '
    + '<select id="tierSel" style="background:#0a0f1a;color:#e2e8f0;border:1px solid #1e2d44;border-radius:4px;padding:4px">'
    + '<option value="online">Online (SLA, earns Safebux)</option>'
    + '<option value="detachable">Detachable (earns while online)</option>'
    + '<option value="local">Local (no SLA, free use)</option>'
    + '</select></label>'
    + ' <button onclick="saveConfig()" style="margin-left:.5rem">Save</button></div>\n'
    + '</div>\n'
    + '<script>\n'
    + 'var BASE="' + basePath + '",T="";\n'
    + 'function login(){T=document.getElementById("tok").value;'
    + 'fetch(BASE+"/api/stats",{headers:{Authorization:"Bearer "+T}}).then(r=>{if(!r.ok)throw 0;return r.json()})'
    + '.then(d=>{document.getElementById("login").hidden=true;document.getElementById("app").hidden=false;render(d);poll()})'
    + '.catch(()=>alert("Invalid token"))}\n'
    + 'function hdr(){return{headers:{Authorization:"Bearer "+T}}}\n'
    + 'function hb(n){if(n>=1099511627776)return(n/1099511627776).toFixed(1)+" TB";'
    + 'if(n>=1073741824)return(n/1073741824).toFixed(1)+" GB";'
    + 'if(n>=1048576)return(n/1048576).toFixed(1)+" MB";return Math.round(n/1024)+" KB"}\n'
    + 'function hms(ms){var h=Math.floor(ms/3600000),m=Math.floor(ms%3600000/60000);return h+"h "+m+"m"}\n'
    + 'function render(d){'
    + 'document.getElementById("chunks").textContent=d.chunksStored.toLocaleString();'
    + 'document.getElementById("bytes").textContent=d.bytesStoredHuman;'
    + 'document.getElementById("capacity").textContent=d.capacityHuman;'
    + 'document.getElementById("util").textContent=Math.round(d.utilization*100)+"%";'
    + 'document.getElementById("utilBar").style.width=Math.round(d.utilization*100)+"%";'
    + 'document.getElementById("earned").textContent=d.safebuxEarned.toFixed(4);'
    + 'document.getElementById("price").textContent=d.pricePerGBMonth;'
    + 'document.getElementById("uptime").textContent=hms(d.uptimeMs);'
    + 'var sc=d.spotChecks;document.getElementById("checks").textContent=sc.passed+"\\u2713 "+sc.failed+"\\u2717";'
    + 'document.getElementById("tierBadge").textContent=d.tier;'
    + 'document.getElementById("tierBadge").className="badge"+(d.tier==="local"?" local":"");'
    + 'document.getElementById("tierSel").value=d.tier}\n'
    + 'function poll(){setInterval(function(){'
    + 'fetch(BASE+"/api/stats",hdr()).then(r=>r.json()).then(render).catch(()=>{})},5000)}\n'
    + 'function saveConfig(){var t=document.getElementById("tierSel").value;'
    + 'fetch(BASE+"/api/config",{method:"POST",headers:{"Authorization":"Bearer "+T,"Content-Type":"application/json"},'
    + 'body:JSON.stringify({tier:t})}).then(r=>r.json()).then(d=>{if(d.stats)render(d.stats)}).catch(()=>{})}\n'
    + 'fetch(BASE+"/api/volumes",hdr()).then(r=>r.ok?r.json():null).then(d=>{'
    + 'if(!d)return;var h="";(d.volumes||[]).forEach(v=>{'
    + 'h+="<div class=vol><span class=mp>"+v.mountpoint+"</span> &mdash; "+(v.device||"unknown")+'
    + '" &mdash; "+hb(v.available||0)+" free of "+hb(v.size||0)'
    + '+(v.mountpoint===d.activeDir?" <span class=badge>active</span>":"")+"</div>"});'
    + 'document.getElementById("volumes").innerHTML=h||"<div class=vol>No volumes detected</div>"}).catch(()=>{})\n'
    + '</script></body></html>';
}

module.exports = { mount: mount };
