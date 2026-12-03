#!/usr/bin/env node
'use strict';
/**
 * safecloud-restore — CLI tool for browsing and restoring backup versions.
 *
 * Usage:
 *   safecloud-restore list <folderId>                     List available versions
 *   safecloud-restore browse <folderId> <ordinal>         Show file tree at a version
 *   safecloud-restore restore <folderId> <ordinal> <path> [dest]  Restore a file or folder
 */

var fs   = require('fs');
var path = require('path');
var os   = require('os');

var CONFIG_DIR = path.join(os.homedir(), '.safecloud');
var DB_FILE    = path.join(CONFIG_DIR, 'index.db');

var args    = process.argv.slice(2);
var command = args[0] || 'help';

switch (command) {

case 'list': {
    var folderId = args[1];
    if (!folderId) {
        console.error('Usage: safecloud-restore list <folderId>');
        process.exit(1);
    }

    var Restore = require('../classes/Safecloud/Backup/Restore');
    var restore = new Restore({ folderId: folderId });

    var versions = restore.listVersions();
    if (versions && typeof versions.then === 'function') {
        versions.then(function (list) {
            printVersions(list);
        }).catch(function (err) {
            console.error('Error:', err.message);
            process.exit(1);
        });
    } else if (Array.isArray(versions)) {
        printVersions(versions);
    }

    function printVersions(list) {
        if (!list || !list.length) {
            console.log('No backup versions found for folder: ' + folderId);
            return;
        }
        console.log('Backup versions for ' + folderId + ':\n');
        console.log('  Ordinal   Timestamp                    Manifest CID');
        console.log('  ' + '-'.repeat(70));
        list.forEach(function (v) {
            var date = new Date(v.timestamp).toISOString();
            var cid  = v.manifestCid || '(unknown)';
            if (cid.length > 24) { cid = cid.substring(0, 24) + '…'; }
            console.log('  ' + String(v.ordinal).padEnd(10) + date.padEnd(29) + cid);
        });
        console.log('\n  Total: ' + list.length + ' version(s)');
    }
    break;
}

case 'browse': {
    var browseFolderId = args[1];
    var browseOrdinal  = parseInt(args[2], 10);

    if (!browseFolderId || isNaN(browseOrdinal)) {
        console.error('Usage: safecloud-restore browse <folderId> <ordinal>');
        process.exit(1);
    }

    var BrowseRestore = require('../classes/Safecloud/Backup/Restore');
    var browseRestore = new BrowseRestore({ folderId: browseFolderId });

    var tree = browseRestore.browseVersion(browseOrdinal);
    if (tree && typeof tree.then === 'function') {
        tree.then(function (t) {
            printTree(t, 0);
        }).catch(function (err) {
            console.error('Error:', err.message);
            process.exit(1);
        });
    } else if (tree) {
        printTree(tree, 0);
    }

    function printTree(node, depth) {
        if (!node) { return; }
        var indent = '  '.repeat(depth);
        if (node.children) {
            console.log(indent + (node.name || '/') + '/');
            node.children.forEach(function (child) {
                printTree(child, depth + 1);
            });
        } else {
            var size = formatBytes(node.size || 0);
            console.log(indent + node.name + '  (' + size + ')');
        }
    }

    function formatBytes(bytes) {
        if (!bytes) { return '0 B'; }
        var units = ['B', 'KB', 'MB', 'GB', 'TB'];
        var i = Math.floor(Math.log(bytes) / Math.log(1024));
        return (bytes / Math.pow(1024, i)).toFixed(1) + ' ' + units[i];
    }
    break;
}

case 'restore': {
    var restoreFolderId = args[1];
    var restoreOrdinal  = parseInt(args[2], 10);
    var restorePath     = args[3];
    var destPath        = args[4] || process.cwd();

    if (!restoreFolderId || isNaN(restoreOrdinal) || !restorePath) {
        console.error('Usage: safecloud-restore restore <folderId> <ordinal> <path> [dest]');
        process.exit(1);
    }

    var RestoreClass = require('../classes/Safecloud/Backup/Restore');
    var restorer = new RestoreClass({ folderId: restoreFolderId });

    restorer.on('progress', function (info) {
        process.stdout.write('\r  Restoring: ' + info.file
            + ' (' + Math.round(info.bytesRestored / info.totalBytes * 100) + '%)');
    });
    restorer.on('complete', function () {
        console.log('\n  Restore complete');
    });
    restorer.on('error', function (err) {
        console.error('\n  Restore error:', err.message);
    });

    console.log('Restoring ' + restorePath + ' from ordinal ' + restoreOrdinal + '…');
    console.log('Destination: ' + destPath);

    // Determine whether path is a file or directory by checking for extension
    var hasExt = path.extname(restorePath).length > 0;
    var result;
    if (hasExt) {
        result = restorer.restoreFile(null, restorePath, path.join(destPath, path.basename(restorePath)));
    } else {
        result = restorer.restoreFolder(null, restorePath, destPath);
    }

    if (result && typeof result.then === 'function') {
        result.then(function () {
            console.log('Done');
            process.exit(0);
        }).catch(function (err) {
            console.error('Restore failed:', err.message);
            process.exit(1);
        });
    }
    break;
}

default:
    console.log('Safecloud Restore\n');
    console.log('Usage: safecloud-restore <command>\n');
    console.log('Commands:');
    console.log('  list <folderId>                             List backup versions');
    console.log('  browse <folderId> <ordinal>                 Show file tree at a version');
    console.log('  restore <folderId> <ordinal> <path> [dest]  Restore a file or folder');
}
