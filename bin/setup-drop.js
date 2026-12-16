#!/usr/bin/env node
'use strict';
/**
 * bin/setup-drop.js — one-command setup for a Safecloud Jet + Drop.
 *
 * Usage:
 *   node bin/setup-drop.js [--dir /path/to/storage] [--port 8080] [--earn] [--free]
 *
 * What it does:
 *   1. Discovers attached block volumes (EBS, GCP PD, Azure MD, local disk)
 *   2. Picks the best volume (largest non-root) or uses --dir
 *   3. Creates the storage directory and initialises the filesystem backend
 *   4. Generates an admin token
 *   5. Starts the Jet with the Drop mounted
 *   6. Prints the admin URL and token
 *
 * Flags:
 *   --dir <path>   Use this directory for storage (skip volume discovery)
 *   --port <n>     Listen on this port (default 8080)
 *   --earn         Enable Safebux earning (online tier, default price)
 *   --free         Run as a free local Drop for your own website (local tier)
 *   --price <n>    Set Safebux price per GB-month (default 1)
 *   --config <path> Path to app.json config file
 *
 * Example (EC2 with an EBS volume mounted at /data):
 *   node bin/setup-drop.js --dir /data/safecloud --earn
 *
 * Example (free self-hosted Jet+Drop):
 *   node bin/setup-drop.js --free --port 8443
 */

var path = require('path');
var fs   = require('fs');

// ─── Parse args ─────────────────────────────────────────────────────────────

var argv = process.argv.slice(2);
var opts = { dir: null, port: 8080, earn: false, free: false, price: 1, config: null };

for (var i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir'    && argv[i + 1]) { opts.dir    = argv[++i]; }
    if (argv[i] === '--port'   && argv[i + 1]) { opts.port   = parseInt(argv[++i], 10); }
    if (argv[i] === '--price'  && argv[i + 1]) { opts.price  = parseFloat(argv[++i]); }
    if (argv[i] === '--config' && argv[i + 1]) { opts.config = argv[++i]; }
    if (argv[i] === '--earn') { opts.earn = true; }
    if (argv[i] === '--free') { opts.free = true; }
    if (argv[i] === '--help' || argv[i] === '-h') {
        console.log('Usage: node bin/setup-drop.js [--dir <path>] [--port <n>] [--earn|--free]');
        console.log('  --dir <path>   Storage directory (auto-detected if omitted)');
        console.log('  --port <n>     Listen port (default 8080)');
        console.log('  --earn         Online tier, earn Safebux');
        console.log('  --free         Local tier, free use for your own site');
        console.log('  --price <n>    Safebux per GB-month (default 1)');
        process.exit(0);
    }
}

var tier = opts.free ? 'local' : (opts.earn ? 'online' : 'local');
var pricePerGBMonth = opts.earn ? opts.price : 0;

// ─── Discover and select volume ─────────────────────────────────────────────

var VolumeDiscovery = require(path.join(__dirname, '..', 'classes', 'Safecloud', 'VolumeDiscovery'));

async function run() {
    console.log('');
    console.log('  ⛅  Safecloud Drop Setup');
    console.log('  ' + '─'.repeat(40));
    console.log('');

    var storageDir = opts.dir;

    if (!storageDir) {
        console.log('  Discovering volumes...');
        try {
            var volumes = await VolumeDiscovery.discover();
            if (volumes.length) {
                console.log('  Found ' + volumes.length + ' volume(s):');
                volumes.forEach(function (v) {
                    var label = v.isRoot ? ' (root)' : '';
                    console.log('    ' + (v.device || '?') + '  ' + v.mountpoint +
                        '  ' + VolumeDiscovery.humanBytes(v.available) + ' free' + label);
                });
                var best = VolumeDiscovery.bestVolume(volumes);
                storageDir = path.join(best.mountpoint, 'safecloud', 'drops');
                console.log('  Selected: ' + best.mountpoint + ' (' + VolumeDiscovery.humanBytes(best.available) + ' free)');
            } else {
                storageDir = path.join(process.cwd(), 'local', 'drops');
                console.log('  No volumes detected, using: ' + storageDir);
            }
        } catch (e) {
            storageDir = path.join(process.cwd(), 'local', 'drops');
            console.log('  Volume discovery unavailable, using: ' + storageDir);
        }
    }

    console.log('  Storage: ' + storageDir);
    fs.mkdirSync(storageDir, { recursive: true });

    // ── Initialize ServerDrop ────────────────────────────────────────────

    var ServerDrop = require(path.join(__dirname, '..', 'classes', 'Safecloud', 'ServerDrop'));
    var serverDrop = ServerDrop.create({
        storageDir:      storageDir,
        tier:            tier,
        pricePerGBMonth: pricePerGBMonth,
        log:             function (m) { console.log('  ' + m); }
    });
    await serverDrop.init();

    // ── Build config for the Jet ─────────────────────────────────────────

    var configDir = path.join(storageDir, '..', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    var configPath = opts.config || path.join(configDir, 'app.json');

    if (!fs.existsSync(configPath)) {
        var crypto = require('crypto');
        var config = {
            Safecloud: {
                jet: {
                    privateKey: '0x' + crypto.randomBytes(32).toString('hex')
                },
                storage: {
                    backend: 'filesystem',
                    filesystem: {
                        storageDir: storageDir
                    }
                },
                tus: {
                    dir: path.join(storageDir, '..', 'tus')
                }
            }
        };
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
        console.log('  Created config: ' + configPath);
    }

    // ── Start the Jet ────────────────────────────────────────────────────

    console.log('');
    console.log('  Starting Jet + Drop on port ' + opts.port + '...');
    console.log('  Tier: ' + tier + (pricePerGBMonth > 0 ? ' (' + pricePerGBMonth + ' SBUX/GB-month)' : ''));

    // Set env vars for the Jet entry point
    process.env.SAFECLOUD_PORT   = String(opts.port);
    process.env.SAFECLOUD_CONFIG = configPath;
    process.env.SAFECLOUD_DIR    = path.resolve(storageDir, '..');

    // Boot the jet
    var express = require('express');
    var http    = require('http');
    var app     = express();
    var server  = http.createServer(app);

    // Mount the Drop admin panel
    var DropAdmin = require(path.join(__dirname, '..', 'classes', 'Safecloud', 'DropAdmin'));
    var admin = DropAdmin.mount(app, serverDrop, {
        log: function (m) { console.log('  ' + m); }
    });

    // Mount Drop stats at /drop/stats (for Jet integration)
    app.get('/Safecloud/drop/stats', function (req, res) {
        res.json(serverDrop.stats());
    });

    // Initialize the filesystem storage backend for Drops
    var Drops;
    try {
        // In standalone mode we may not have Q; that's fine
        Drops = require(path.join(__dirname, '..', 'classes', 'Safecloud', 'Drops'));
        Drops.initStorage(serverDrop.store);
        console.log('  Drops: filesystem backend initialized');
    } catch (e) {
        console.log('  Drops: running standalone (no Q shim)');
    }

    server.listen(opts.port, function () {
        console.log('');
        console.log('  ' + '─'.repeat(40));
        console.log('  ⛅  Jet + Drop running');
        console.log('');
        console.log('  Admin panel:  http://localhost:' + opts.port + '/drop-admin/');
        console.log('  Admin token:  ' + admin.adminToken);
        console.log('  Drop ID:      ' + serverDrop.state.dropId);
        console.log('  Storage:      ' + storageDir);
        console.log('  Stats API:    http://localhost:' + opts.port + '/Safecloud/drop/stats');
        console.log('');
        if (opts.earn) {
            console.log('  Earning Safebux at ' + pricePerGBMonth + ' SBUX/GB-month.');
            console.log('  Your Drop will appear in the storage market.');
        } else {
            console.log('  Running as a free local Drop for your own use.');
            console.log('  Add --earn to start earning Safebux.');
        }
        console.log('');

        // Save state periodically
        setInterval(function () { serverDrop.saveState(); }, 60000);
    });
}

run().catch(function (e) {
    console.error('Setup failed:', e.message);
    process.exit(1);
});
