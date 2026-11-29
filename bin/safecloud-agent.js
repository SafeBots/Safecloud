#!/usr/bin/env node
'use strict';
/**
 * safecloud-agent — CLI entry point for the Safecloud 4.2 sync agent.
 *
 * Usage:
 *   safecloud-agent start          Start the sync agent (daemonize)
 *   safecloud-agent stop           Stop the running agent
 *   safecloud-agent status         Show sync status for all folders
 *   safecloud-agent sync [folder]  Trigger immediate sync (all or one folder)
 *   safecloud-agent pause          Pause all sync
 *   safecloud-agent resume         Resume sync
 *   safecloud-agent add <path>     Add a folder to sync
 *   safecloud-agent remove <id>    Remove a synced folder
 *
 * Config is read from ~/.safecloud/config.json.
 */

var fs   = require('fs');
var path = require('path');
var os   = require('os');

// ── Config ───────────────────────────────────────────────────────────────────

var CONFIG_DIR  = path.join(os.homedir(), '.safecloud');
var CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
var PID_FILE    = path.join(CONFIG_DIR, 'agent.pid');
var DB_FILE     = path.join(CONFIG_DIR, 'index.db');

function loadConfig() {
    if (!fs.existsSync(CONFIG_FILE)) {
        return { folders: [], bandwidth: {}, sync: {} };
    }
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
}

function saveConfig(config) {
    if (!fs.existsSync(CONFIG_DIR)) {
        fs.mkdirSync(CONFIG_DIR, { recursive: true });
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
}

// ── Commands ─────────────────────────────────────────────────────────────────

var args    = process.argv.slice(2);
var command = args[0] || 'help';

switch (command) {

case 'start': {
    if (fs.existsSync(PID_FILE)) {
        var existingPid = parseInt(fs.readFileSync(PID_FILE, 'utf8'), 10);
        try {
            process.kill(existingPid, 0); // check if alive
            console.log('Agent already running (PID ' + existingPid + ')');
            process.exit(0);
        } catch (e) {
            // stale pid file
            fs.unlinkSync(PID_FILE);
        }
    }

    var config = loadConfig();

    // Lazy-require the Agent class
    var Agent     = require('../classes/Safecloud/Backup/Agent');
    var Index     = require('../classes/Safecloud/Backup/Index');
    var Scheduler = require('../classes/Safecloud/Backup/Scheduler');

    var index = new Index(DB_FILE);
    var scheduler = new Scheduler({
        rescanIntervalMs: (config.sync && config.sync.rescanIntervalMs) || 3600000,
        debounceMs:       (config.sync && config.sync.debounceMs) || 2000,
        bandwidth:        config.bandwidth || {}
    });

    var agent = new Agent({
        folders:   config.folders || [],
        index:     index,
        scheduler: scheduler
    });

    agent.on('synced', function (folderId) {
        console.log('[safecloud] Synced: ' + folderId);
    });
    agent.on('conflict', function (info) {
        console.log('[safecloud] Conflict: ' + info.path + ' → ' + info.conflictPath);
    });
    agent.on('error', function (err) {
        console.error('[safecloud] Error:', err.message);
    });

    agent.start();

    // Write PID
    if (!fs.existsSync(CONFIG_DIR)) {
        fs.mkdirSync(CONFIG_DIR, { recursive: true });
    }
    fs.writeFileSync(PID_FILE, String(process.pid));

    console.log('Safecloud agent started (PID ' + process.pid + ')');
    console.log('Watching ' + (config.folders || []).length + ' folder(s)');

    // Graceful shutdown
    process.on('SIGTERM', function () {
        console.log('Stopping agent…');
        agent.stop();
        index.close();
        try { fs.unlinkSync(PID_FILE); } catch (e) { /* ignore */ }
        process.exit(0);
    });
    process.on('SIGINT', function () {
        process.emit('SIGTERM');
    });
    break;
}

case 'stop': {
    if (!fs.existsSync(PID_FILE)) {
        console.log('No agent running');
        process.exit(0);
    }
    var pid = parseInt(fs.readFileSync(PID_FILE, 'utf8'), 10);
    try {
        process.kill(pid, 'SIGTERM');
        console.log('Sent SIGTERM to agent (PID ' + pid + ')');
    } catch (e) {
        console.log('Agent not running (stale PID file)');
        fs.unlinkSync(PID_FILE);
    }
    break;
}

case 'status': {
    if (!fs.existsSync(PID_FILE)) {
        console.log('Agent: not running');
    } else {
        var statusPid = parseInt(fs.readFileSync(PID_FILE, 'utf8'), 10);
        try {
            process.kill(statusPid, 0);
            console.log('Agent: running (PID ' + statusPid + ')');
        } catch (e) {
            console.log('Agent: not running (stale PID)');
        }
    }

    var statusConfig = loadConfig();
    var folders = statusConfig.folders || [];
    if (!folders.length) {
        console.log('No folders configured');
    } else {
        console.log('\nSynced folders:');
        folders.forEach(function (f, i) {
            console.log('  ' + (i + 1) + '. ' + (f.name || f.folderId));
            console.log('     Path: ' + f.path);
            console.log('     Type: ' + (f.folderType || 'sync'));
            if (f.lastSync) {
                console.log('     Last sync: ' + new Date(f.lastSync).toLocaleString());
            }
        });
    }
    break;
}

case 'sync': {
    var syncFolder = args[1] || null;
    console.log('Triggering sync' + (syncFolder ? ' for ' + syncFolder : ' for all folders') + '…');

    var syncConfig = loadConfig();
    var SyncAgent  = require('../classes/Safecloud/Backup/Agent');
    var SyncIndex  = require('../classes/Safecloud/Backup/Index');

    var syncIndex = new SyncIndex(DB_FILE);
    var syncAgent = new SyncAgent({
        folders: syncConfig.folders || [],
        index:   syncIndex
    });

    var promise = syncFolder
        ? syncAgent.syncNow(syncFolder)
        : syncAgent.syncAll();

    if (promise && typeof promise.then === 'function') {
        promise.then(function () {
            console.log('Sync complete');
            syncIndex.close();
            process.exit(0);
        }).catch(function (err) {
            console.error('Sync error:', err.message);
            syncIndex.close();
            process.exit(1);
        });
    } else {
        console.log('Sync triggered');
        syncIndex.close();
    }
    break;
}

case 'pause': {
    console.log('Pause not yet implemented in CLI (use the web UI)');
    break;
}

case 'resume': {
    console.log('Resume not yet implemented in CLI (use the web UI)');
    break;
}

case 'add': {
    var addPath = args[1];
    if (!addPath) {
        console.error('Usage: safecloud-agent add <path>');
        process.exit(1);
    }

    var absPath  = path.resolve(addPath);
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isDirectory()) {
        console.error('Not a directory: ' + absPath);
        process.exit(1);
    }

    var addConfig = loadConfig();
    if (!addConfig.folders) { addConfig.folders = []; }

    var existing = addConfig.folders.some(function (f) { return f.path === absPath; });
    if (existing) {
        console.log('Folder already synced: ' + absPath);
        process.exit(0);
    }

    var folderId = path.basename(absPath).toLowerCase().replace(/[^a-z0-9]/g, '-');
    addConfig.folders.push({
        folderId:   folderId,
        name:       path.basename(absPath),
        path:       absPath,
        folderType: 'sync'
    });
    saveConfig(addConfig);
    console.log('Added folder: ' + absPath + ' (id: ' + folderId + ')');
    break;
}

case 'remove': {
    var removeId = args[1];
    if (!removeId) {
        console.error('Usage: safecloud-agent remove <folderId>');
        process.exit(1);
    }

    var rmConfig = loadConfig();
    var before   = (rmConfig.folders || []).length;
    rmConfig.folders = (rmConfig.folders || []).filter(function (f) {
        return f.folderId !== removeId;
    });

    if (rmConfig.folders.length === before) {
        console.log('Folder not found: ' + removeId);
    } else {
        saveConfig(rmConfig);
        console.log('Removed folder: ' + removeId);
    }
    break;
}

default:
    console.log('Safecloud Sync Agent\n');
    console.log('Usage: safecloud-agent <command>\n');
    console.log('Commands:');
    console.log('  start          Start the sync agent');
    console.log('  stop           Stop the running agent');
    console.log('  status         Show sync status');
    console.log('  sync [folder]  Trigger immediate sync');
    console.log('  pause          Pause all sync');
    console.log('  resume         Resume sync');
    console.log('  add <path>     Add a folder to sync');
    console.log('  remove <id>    Remove a synced folder');
}
