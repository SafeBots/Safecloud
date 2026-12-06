#!/usr/bin/env node
'use strict';
/**
 * safecloud-agent — Safecloud backup and sync agent.
 *
 * Runs as a separate process from the Jet. Watches selected folders,
 * encrypts and chunks files, pushes to the Jet via the client API.
 * The Jet and web UI do not inherit the agent's filesystem privileges.
 *
 * Usage:
 *   safecloud-agent start              Start the sync agent
 *   safecloud-agent start --mode profile   Back up user profile (Desktop, Documents, etc.)
 *   safecloud-agent start --mode full      Full system backup (needs elevated permissions)
 *   safecloud-agent stop               Stop the running agent
 *   safecloud-agent status             Show sync status + permission check
 *   safecloud-agent sync [folder]      Trigger immediate sync (all or one folder)
 *   safecloud-agent pause              Pause all sync
 *   safecloud-agent resume             Resume sync
 *   safecloud-agent add <path>         Add a folder to sync
 *   safecloud-agent remove <id>        Remove a synced folder
 *   safecloud-agent permissions        Open OS settings to grant backup access
 *   safecloud-agent install            Install as system service (launchd / Windows Service / systemd)
 *
 * Config is read from ~/.safecloud/config.json and local/app.json.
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

var http = require('http');
var cp   = require('child_process');

var PROFILE_DIRS = {
    darwin:  ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Movies'],
    win32:   ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos'],
    linux:   ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos']
};

var FULL_SYSTEM_EXCLUDES = [
    'node_modules', '.git', '__pycache__', '.Trash', '$Recycle.Bin',
    'System Volume Information', '.DS_Store', 'Thumbs.db',
    '/System', '/Library/Caches', '/private/var/vm',
    'C:\\Windows', 'C:\\pagefile.sys', 'C:\\hiberfil.sys',
    '/proc', '/sys', '/dev', '/run', '/tmp', '/snap'
];

var args    = process.argv.slice(2);
var command = args[0] || 'help';

// Parse --mode flag from anywhere in args
var backupMode = null;
for (var mi = 0; mi < args.length; mi++) {
    if (args[mi] === '--mode' && args[mi + 1]) { backupMode = args[mi + 1]; }
}

switch (command) {

case 'permissions': {
    var Perm = require('../classes/Safecloud/Backup/Permissions');
    var perm = new Perm();
    var pStatus = perm.check();

    if (process.platform === 'darwin') {
        console.log('Opening macOS Full Disk Access settings...');
        var opened = perm.openMacOSSettings();
        if (opened) {
            console.log('Find "safecloud-agent" in the list and toggle it on.');
            console.log('If not listed, click "+" and add: ' + process.execPath);
        } else {
            console.log('Could not open settings automatically.');
            console.log('Go to: System Settings \u2192 Privacy & Security \u2192 Full Disk Access');
        }
    } else if (process.platform === 'win32') {
        console.log('For full backup privileges, install as a Windows Service:');
        console.log('  safecloud-agent install');
        try { cp.execSync('start ms-settings:backup'); } catch (e) {}
    } else {
        console.log('For system-wide backups on Linux, install as a systemd service:');
        console.log('  sudo safecloud-agent install');
    }
    break;
}

case 'install': {
    var execP = process.execPath;
    var scriptP = path.resolve(__filename);

    if (process.platform === 'darwin') {
        var plistDir = path.join(os.homedir(), 'Library', 'LaunchAgents');
        var plistPath = path.join(plistDir, 'com.safebots.safecloud-agent.plist');
        var logDir = path.join(os.homedir(), '.safecloud');
        var plist = '<?xml version="1.0" encoding="UTF-8"?>\n' +
            '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
            '<plist version="1.0"><dict>\n' +
            '  <key>Label</key><string>com.safebots.safecloud-agent</string>\n' +
            '  <key>ProgramArguments</key><array><string>' + execP + '</string><string>' + scriptP + '</string><string>start</string></array>\n' +
            '  <key>RunAtLoad</key><true/>\n' +
            '  <key>KeepAlive</key><true/>\n' +
            '  <key>StandardOutPath</key><string>' + path.join(logDir, 'agent.log') + '</string>\n' +
            '  <key>StandardErrorPath</key><string>' + path.join(logDir, 'agent.err') + '</string>\n' +
            '</dict></plist>';
        try {
            fs.mkdirSync(logDir, { recursive: true });
            fs.writeFileSync(plistPath, plist);
            cp.execSync('launchctl load ' + plistPath);
            console.log('Installed as macOS LaunchAgent: ' + plistPath);
            console.log('Log: ' + path.join(logDir, 'agent.log'));
            console.log('\nTo grant Full Disk Access: safecloud-agent permissions');
        } catch (e) {
            console.error('Install failed: ' + e.message);
        }
    } else if (process.platform === 'win32') {
        console.log('From an Administrator command prompt:');
        console.log('  sc create SafecloudAgent binPath= "' + execP + ' ' + scriptP + ' start" start= auto');
        console.log('  sc start SafecloudAgent');
    } else {
        var unitPath = '/etc/systemd/system/safecloud-agent.service';
        var unit = '[Unit]\nDescription=Safecloud Backup Agent\nAfter=network.target\n\n' +
            '[Service]\nType=simple\nUser=' + os.userInfo().username + '\n' +
            'ExecStart=' + execP + ' ' + scriptP + ' start\n' +
            'Restart=on-failure\nRestartSec=10\n' +
            'AmbientCapabilities=CAP_DAC_READ_SEARCH CAP_FOWNER\nNoNewPrivileges=true\n' +
            'ProtectSystem=strict\nReadWritePaths=' + os.homedir() + '\n\n' +
            '[Install]\nWantedBy=multi-user.target\n';
        if (process.getuid && process.getuid() !== 0) {
            console.log('Run with sudo:\n  sudo safecloud-agent install\n');
            console.log(unit);
        } else {
            try {
                fs.writeFileSync(unitPath, unit);
                cp.execSync('systemctl daemon-reload && systemctl enable safecloud-agent && systemctl start safecloud-agent');
                console.log('Installed: ' + unitPath);
                console.log('Capabilities: CAP_DAC_READ_SEARCH, CAP_FOWNER');
            } catch (e) { console.error('Install failed: ' + e.message); }
        }
    }
    break;
}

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

    // Apply --mode to override folder list
    var mode = backupMode || (config.sync && config.sync.mode) || 'selected';
    var folders = config.folders || [];

    if (mode === 'profile') {
        var profileDirs = PROFILE_DIRS[process.platform] || PROFILE_DIRS.linux;
        folders = profileDirs.map(function (name) {
            return { folderId: 'profile-' + name.toLowerCase(), name: name,
                     path: path.join(os.homedir(), name), folderType: 'backup',
                     ignore: ['node_modules', '.git', '__pycache__', '.DS_Store'] };
        }).filter(function (f) {
            try { fs.accessSync(f.path, fs.constants.R_OK); return true; } catch (e) { return false; }
        });
        console.log('Profile mode: backing up ' + folders.length + ' user directories');
    } else if (mode === 'full') {
        folders = [{ folderId: 'full-home', name: 'Full System', path: os.homedir(),
                     folderType: 'backup', ignore: FULL_SYSTEM_EXCLUDES }];
        console.log('Full system backup mode');
    }

    // Check permissions
    var PermCheck = require('../classes/Safecloud/Backup/Permissions');
    var permChk = new PermCheck();
    var permStatus = permChk.check();
    if (mode === 'full' && !permStatus.elevated && permStatus.fullDiskAccess === false) {
        console.warn('\n⚠  Full system backup requires elevated permissions.');
        if (permStatus.instructions) console.warn('   ' + permStatus.instructions);
        console.warn('   Run: safecloud-agent permissions\n');
    }

    var agent = new Agent({
        folders:   folders,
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
    agent.on('access_error', function (evt) {
        console.warn('[safecloud] ⚠ Cannot read: ' + evt.path + ' (' + evt.reason + ')');
    });
    agent.on('scan_incomplete', function (evt) {
        console.warn('[safecloud] ⚠ Scan incomplete: ' + evt.inaccessibleCount + ' paths inaccessible in ' + evt.folderId);
    });

    agent.start();

    // Write PID
    if (!fs.existsSync(CONFIG_DIR)) {
        fs.mkdirSync(CONFIG_DIR, { recursive: true });
    }
    fs.writeFileSync(PID_FILE, String(process.pid));

    console.log('Safecloud agent started (PID ' + process.pid + ')');
    console.log('  Mode:    ' + mode);
    console.log('  Folders: ' + folders.length);
    if (permStatus.fullDiskAccess !== null) {
        console.log('  FDA:     ' + (permStatus.fullDiskAccess ? 'Granted ✓' : 'Not granted'));
    }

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

    // Permission status
    var PermStatus = require('../classes/Safecloud/Backup/Permissions');
    var ps = new PermStatus();
    var pResult = ps.check();
    console.log('Platform:  ' + pResult.platform);
    console.log('Elevated:  ' + (pResult.elevated ? 'Yes' : 'No'));
    if (pResult.fullDiskAccess !== null) {
        console.log('Full Disk: ' + (pResult.fullDiskAccess ? 'Granted ✓' : 'Not granted ✗'));
    }
    if (pResult.inaccessible.length > 0) {
        console.log('Blocked:   ' + pResult.inaccessible.length + ' paths');
    }

    if (!folders.length) {
        console.log('\nNo folders configured');
        console.log('  safecloud-agent add <path>          Add a folder');
        console.log('  safecloud-agent start --mode profile   Back up user profile');
    } else {
        console.log('\nSynced folders:');
        folders.forEach(function (f, i) {
            var accessible = true;
            try { fs.accessSync(f.path, fs.constants.R_OK); } catch (e) { accessible = false; }
            console.log('  ' + (i + 1) + '. ' + (f.name || f.folderId) + (accessible ? '' : ' ⚠ inaccessible'));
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

case 'duress': {
    var DK = require('../classes/Safecloud/Keys/DuressKeychain');
    var readline = require('readline');
    var subCmd = args[1] || 'status';

    function askPass(prompt) {
        return new Promise(function (resolve) {
            var rl = readline.createInterface({ input: process.stdin, output: process.stdout });
            // On real TTY, would use muted output
            rl.question(prompt, function (answer) {
                rl.close();
                resolve(answer);
            });
        });
    }

    if (subCmd === 'setup') {
        console.log('Setting up duress protection.\n');
        console.log('A duress passphrase unlocks a decoy identity with plausible files.');
        console.log('Under coercion, enter it — the attacker sees a working Safecloud');
        console.log('with no sign your real data exists elsewhere.\n');

        // Check if keychain exists, migrate if v1
        if (DK.exists()) {
            askPass('Primary passphrase: ').then(function (primary) {
                try {
                    var migrated = DK.migrate(primary);
                    if (migrated.migrated) {
                        console.log('Keychain migrated from v1 to v2 format.');
                    }
                } catch (e) {
                    console.error('Error: ' + e.message);
                    process.exit(1);
                }
                askPass('Duress passphrase: ').then(function (duress) {
                    askPass('Confirm duress passphrase: ').then(function (confirm) {
                        if (duress !== confirm) {
                            console.error('Passphrases do not match.');
                            process.exit(1);
                        }
                        if (duress === primary) {
                            console.error('Duress passphrase must differ from primary.');
                            process.exit(1);
                        }
                        try {
                            var decoy = DK.generateDecoyIdentity();
                            var result = DK.setDuress(primary, duress, decoy.identityRootKey);
                            console.log('\nDuress protection enabled.');
                            console.log('Decoy identity fingerprint: ' + result.duressFingerprint);
                            console.log('\nPopulate the decoy identity with plausible files:');
                            console.log('  safecloud-agent duress populate');
                        } catch (e) {
                            console.error('Error: ' + e.message);
                            process.exit(1);
                        }
                    });
                });
            });
        } else {
            console.error('No keychain found. Run initial setup first.');
            process.exit(1);
        }
    } else if (subCmd === 'remove') {
        askPass('Primary passphrase (to verify): ').then(function (primary) {
            try {
                DK.removeDuress(primary);
                console.log('Duress protection removed.');
            } catch (e) {
                console.error('Error: ' + e.message);
                process.exit(1);
            }
        });
    } else if (subCmd === 'populate') {
        console.log('Populating decoy identity with plausible files...');
        console.log('This creates a small Documents folder and a few photos');
        console.log('under the duress identity on the Drops.\n');
        // In production, this would use the Safecloud client API to
        // push a prepared set of decoy files under the duress identity.
        console.log('Not implemented yet — use the web UI to manually');
        console.log('add files while unlocked with the duress passphrase.');
    } else {
        // status
        if (!DK.exists()) {
            console.log('No keychain found.');
        } else {
            console.log('Keychain exists at ~/.safecloud/keychain.enc');
            try {
                var env = JSON.parse(fs.readFileSync(
                    path.join(os.homedir(), '.safecloud', 'keychain.enc'), 'utf8'
                ));
                console.log('Format: v' + env.version);
                if (env.version === 2) {
                    console.log('Slots: ' + env.slots.length + ' (always ' + DK.SLOT_COUNT + ')');
                    console.log('Duress capable: yes');
                } else {
                    console.log('Duress capable: no (run "duress setup" to migrate to v2)');
                }
            } catch (e) {
                console.log('Could not read keychain: ' + e.message);
            }
        }
    }
    break;
}

default:
    console.log('Safecloud Backup Agent\n');
    console.log('Usage: safecloud-agent <command> [options]\n');
    console.log('Commands:');
    console.log('  start              Start the backup agent');
    console.log('  start --mode profile   Back up user profile (Desktop, Documents, etc.)');
    console.log('  start --mode full      Full system backup (needs elevated permissions)');
    console.log('  stop               Stop the running agent');
    console.log('  status             Show sync status and permission check');
    console.log('  sync [folder]      Trigger immediate sync');
    console.log('  add <path>         Add a folder to sync');
    console.log('  remove <id>        Remove a synced folder');
    console.log('  permissions        Open OS settings to grant backup access');
    console.log('  install            Install as system service');
    console.log('  duress [status|setup|remove|populate]');
    console.log('                     Manage duress protection (plausible deniability)');
    console.log('  pause              Pause all sync');
    console.log('  resume             Resume sync');
}
