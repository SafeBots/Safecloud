#!/usr/bin/env node
'use strict';
/**
 * safecloud-archive — CLI for archive and volume management.
 *
 * Usage:
 *   safecloud-archive create <path> --name "Name" --folders ~/Documents
 *   safecloud-archive open <path>
 *   safecloud-archive stats <path>
 *   safecloud-archive verify <path>
 *   safecloud-archive merge <pathA> <pathB> --out <dest>
 *   safecloud-archive slice <path> --subtree <cid> --out <dest>
 *   safecloud-archive prune <path> --keep-versions 5
 *   safecloud-archive compact <path>
 *   safecloud-archive volume list
 *   safecloud-archive volume info <volumeId>
 */

var fs   = require('fs');
var path = require('path');

var args    = process.argv.slice(2);
var command = args[0] || 'help';

// ── Argument helpers ────────────────────────────────────────────────────────

function getFlag(name) {
    var idx = args.indexOf('--' + name);
    if (idx === -1) { return null; }
    return args[idx + 1] || null;
}

function requireArg(index, label) {
    if (!args[index]) {
        console.error('Missing required argument: ' + label);
        process.exit(1);
    }
    return args[index];
}

// ── Commands ────────────────────────────────────────────────────────────────

switch (command) {

case 'create': {
    var archivePath = requireArg(1, '<path>');
    var name    = getFlag('name') || path.basename(archivePath, '.safecloud');
    var folders = getFlag('folders');
    var folderList = folders ? folders.split(',').map(function (f) { return f.trim(); }) : [];

    var Manager = require('../classes/Safecloud/Archive/Manager');
    Manager.create(archivePath, {
        name: name,
        folders: folderList
    }).then(function (result) {
        console.log('Archive created: ' + archivePath);
        console.log('  Name:      ' + result.name);
        console.log('  Folders:   ' + (folderList.join(', ') || '(none)'));
        console.log('  Format:    .safecloud v2');
    }).catch(function (err) {
        console.error('Error creating archive:', err.message);
        process.exit(1);
    });
    break;
}

case 'open': {
    var archivePath = requireArg(1, '<path>');

    var Manager = require('../classes/Safecloud/Archive/Manager');
    Manager.open(archivePath).then(function (archive) {
        console.log('Archive opened: ' + archivePath);
        console.log('  Name:        ' + (archive.name || '(unnamed)'));
        console.log('  Chunks:      ' + archive.chunkCount);
        console.log('  Tree depth:  ' + archive.treeDepth);
        console.log('  Format:      v' + archive.version);
    }).catch(function (err) {
        console.error('Error opening archive:', err.message);
        process.exit(1);
    });
    break;
}

case 'stats': {
    var archivePath = requireArg(1, '<path>');

    var Manager = require('../classes/Safecloud/Archive/Manager');
    Manager.stats(archivePath).then(function (s) {
        console.log('Archive: ' + archivePath);
        console.log('  Name:          ' + s.name);
        console.log('  Total size:    ' + formatBytes(s.totalSize));
        console.log('  Chunk count:   ' + s.chunkCount);
        console.log('  File count:    ' + s.fileCount);
        console.log('  Dir count:     ' + s.dirCount);
        console.log('  Tree depth:    ' + s.treeDepth);
        console.log('  Dedup ratio:   ' + (s.dedupRatio * 100).toFixed(1) + '%');
    }).catch(function (err) {
        console.error('Error:', err.message);
        process.exit(1);
    });
    break;
}

case 'verify': {
    var archivePath = requireArg(1, '<path>');

    var Manager = require('../classes/Safecloud/Archive/Manager');
    console.log('Verifying ' + archivePath + '...');
    Manager.verify(archivePath).then(function (result) {
        if (result.valid) {
            console.log('OK — ' + result.chunksChecked + ' chunks verified, all CIDs match.');
        } else {
            console.error('FAILED — ' + result.errors.length + ' error(s):');
            result.errors.forEach(function (e) {
                console.error('  ' + e.cid + ': ' + e.reason);
            });
            process.exit(1);
        }
    }).catch(function (err) {
        console.error('Error:', err.message);
        process.exit(1);
    });
    break;
}

case 'merge': {
    var pathA  = requireArg(1, '<pathA>');
    var pathB  = requireArg(2, '<pathB>');
    var output = getFlag('out');
    if (!output) {
        console.error('--out <dest> is required for merge');
        process.exit(1);
    }

    var Manager = require('../classes/Safecloud/Archive/Manager');
    console.log('Merging ' + pathA + ' + ' + pathB + ' → ' + output);
    Manager.merge(pathA, pathB, output).then(function (result) {
        console.log('Merged archive written to ' + output);
        console.log('  Total chunks:    ' + result.chunkCount);
        console.log('  Deduplicated:    ' + result.deduplicatedChunks + ' chunks');
        console.log('  Saved:           ' + formatBytes(result.savedBytes));
    }).catch(function (err) {
        console.error('Error:', err.message);
        process.exit(1);
    });
    break;
}

case 'slice': {
    var archivePath = requireArg(1, '<path>');
    var subtreeCid  = getFlag('subtree');
    var output      = getFlag('out');
    if (!subtreeCid) {
        console.error('--subtree <cid> is required for slice');
        process.exit(1);
    }
    if (!output) {
        console.error('--out <dest> is required for slice');
        process.exit(1);
    }

    var Manager = require('../classes/Safecloud/Archive/Manager');
    console.log('Slicing subtree ' + subtreeCid.substring(0, 16) + '… from ' + archivePath);
    Manager.slice(archivePath, subtreeCid, output).then(function (result) {
        console.log('Subtree archive written to ' + output);
        console.log('  Chunks:  ' + result.chunkCount);
        console.log('  Size:    ' + formatBytes(result.totalSize));
    }).catch(function (err) {
        console.error('Error:', err.message);
        process.exit(1);
    });
    break;
}

case 'prune': {
    var archivePath  = requireArg(1, '<path>');
    var keepVersions = parseInt(getFlag('keep-versions') || '5', 10);

    var Manager = require('../classes/Safecloud/Archive/Manager');
    console.log('Pruning ' + archivePath + ' (keeping ' + keepVersions + ' versions)...');
    Manager.prune(archivePath, { keepVersions: keepVersions }).then(function (result) {
        console.log('Pruned ' + result.removedChunks + ' unreferenced chunks');
        console.log('  Freed:     ' + formatBytes(result.freedBytes));
        console.log('  Remaining: ' + result.remainingChunks + ' chunks');
    }).catch(function (err) {
        console.error('Error:', err.message);
        process.exit(1);
    });
    break;
}

case 'compact': {
    var archivePath = requireArg(1, '<path>');

    var Manager = require('../classes/Safecloud/Archive/Manager');
    console.log('Compacting ' + archivePath + '...');
    Manager.compact(archivePath).then(function (result) {
        console.log('Compacted archive');
        console.log('  Before:  ' + formatBytes(result.beforeSize));
        console.log('  After:   ' + formatBytes(result.afterSize));
        console.log('  Saved:   ' + formatBytes(result.beforeSize - result.afterSize));
    }).catch(function (err) {
        console.error('Error:', err.message);
        process.exit(1);
    });
    break;
}

case 'volume': {
    var subcommand = args[1] || 'help';

    if (subcommand === 'list') {
        var Volume = require('../classes/Safecloud/Archive/Volume');
        Volume.listVolumes().then(function (volumes) {
            if (!volumes.length) {
                console.log('No Safecloud volumes detected.');
                return;
            }
            console.log('Detected volumes:\n');
            console.log('  Volume ID                              Mount Point              Archives');
            console.log('  ' + '-'.repeat(80));
            volumes.forEach(function (v) {
                var id    = v.volumeId.substring(0, 36);
                var mount = v.mountPoint.length > 24
                    ? '…' + v.mountPoint.slice(-23)
                    : v.mountPoint;
                console.log('  ' + id.padEnd(41) + mount.padEnd(25) + v.archiveCount);
            });
            console.log('\n  Total: ' + volumes.length + ' volume(s)');
        }).catch(function (err) {
            console.error('Error:', err.message);
            process.exit(1);
        });
    } else if (subcommand === 'info') {
        var volumeId = requireArg(2, '<volumeId>');
        var Volume = require('../classes/Safecloud/Archive/Volume');
        Volume.getVolumeInfo(volumeId).then(function (info) {
            console.log('Volume: ' + info.volumeId);
            console.log('  Mount:       ' + info.mountPoint);
            console.log('  Detachable:  ' + (info.detachable ? 'yes' : 'no'));
            console.log('  Archives:    ' + info.archives.length);
            if (info.archives.length) {
                console.log('');
                info.archives.forEach(function (a) {
                    console.log('  ' + a.name);
                    console.log('    Path:       ' + a.path);
                    console.log('    Size:       ' + formatBytes(a.sizeBytes));
                    console.log('    Folders:    ' + (a.folders || []).join(', '));
                    console.log('    Last sync:  ' + (a.lastSync || 'never'));
                    console.log('');
                });
            }
        }).catch(function (err) {
            console.error('Error:', err.message);
            process.exit(1);
        });
    } else {
        console.log('Usage:');
        console.log('  safecloud-archive volume list');
        console.log('  safecloud-archive volume info <volumeId>');
    }
    break;
}

case 'help':
default:
    console.log('safecloud-archive — archive and volume management\n');
    console.log('Usage:');
    console.log('  safecloud-archive create <path> --name "Name" --folders ~/Documents');
    console.log('  safecloud-archive open <path>');
    console.log('  safecloud-archive stats <path>');
    console.log('  safecloud-archive verify <path>');
    console.log('  safecloud-archive merge <pathA> <pathB> --out <dest>');
    console.log('  safecloud-archive slice <path> --subtree <cid> --out <dest>');
    console.log('  safecloud-archive prune <path> --keep-versions 5');
    console.log('  safecloud-archive compact <path>');
    console.log('  safecloud-archive volume list');
    console.log('  safecloud-archive volume info <volumeId>');
    break;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function formatBytes(bytes) {
    if (bytes === 0) { return '0 B'; }
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var i = Math.floor(Math.log(bytes) / Math.log(1024));
    return (bytes / Math.pow(1024, i)).toFixed(1) + ' ' + units[i];
}
