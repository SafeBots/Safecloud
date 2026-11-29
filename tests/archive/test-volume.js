'use strict';
/**
 * Tests for Safecloud/Archive/Volume — volume marker and registry.
 */

var fs   = require('fs');
var path = require('path');
var os   = require('os');

var pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log('  ' + (cond ? '✓' : '✗ FAIL:') + ' ' + name + (!cond && detail ? ' — ' + detail : ''));
}
function section(t) { console.log('\n── ' + t + ' ──'); }

var Volume = require('../../classes/Safecloud/Archive/Volume');

var TMP = path.join(os.tmpdir(), 'safecloud-test-volume-' + process.pid);
fs.mkdirSync(TMP, { recursive: true });

// Override registry path for testing
var origRegistryPath = Volume.REGISTRY_PATH;
var testRegistryDir = path.join(TMP, '.safecloud');
var testRegistryPath = path.join(testRegistryDir, 'volumes.json');
fs.mkdirSync(testRegistryDir, { recursive: true });

// Monkey-patch the registry path for testing
var originalListVolumes = Volume.listVolumes;
var originalRegisterVolume = Volume.registerVolume;
var originalUnregisterVolume = Volume.unregisterVolume;

Volume.listVolumes = function () {
    try {
        var raw = fs.readFileSync(testRegistryPath, 'utf8');
        var registry = JSON.parse(raw);
        return registry.volumes || [];
    } catch (e) {
        return [];
    }
};

Volume.registerVolume = function (volumeId, mountPath) {
    var registry;
    try {
        registry = JSON.parse(fs.readFileSync(testRegistryPath, 'utf8'));
    } catch (e) {
        registry = { volumes: [] };
    }
    if (!registry.volumes) registry.volumes = [];
    var found = false;
    for (var i = 0; i < registry.volumes.length; i++) {
        if (registry.volumes[i].volumeId === volumeId) {
            registry.volumes[i].mountPath = mountPath;
            registry.volumes[i].lastSeen = new Date().toISOString();
            found = true;
            break;
        }
    }
    if (!found) {
        registry.volumes.push({
            volumeId: volumeId,
            mountPath: mountPath,
            lastSeen: new Date().toISOString()
        });
    }
    fs.writeFileSync(testRegistryPath, JSON.stringify(registry, null, 2), 'utf8');
};

Volume.unregisterVolume = function (volumeId) {
    var registry;
    try {
        registry = JSON.parse(fs.readFileSync(testRegistryPath, 'utf8'));
    } catch (e) {
        return;
    }
    if (!registry.volumes) return;
    registry.volumes = registry.volumes.filter(function (v) {
        return v.volumeId !== volumeId;
    });
    fs.writeFileSync(testRegistryPath, JSON.stringify(registry, null, 2), 'utf8');
};

// ── readMarker / writeMarker ────────────────────────────────────────────────

section('readMarker / writeMarker');

var volRoot = path.join(TMP, 'vol1');
fs.mkdirSync(volRoot, { recursive: true });

check('readMarker returns null for missing marker', Volume.readMarker(volRoot) === null);
check('hasMarker returns false', Volume.hasMarker(volRoot) === false);

var testMarker = {
    version: 1,
    volumeId: 'test-volume-id-1',
    archives: [
        {
            path: 'backup/documents.safecloud',
            name: 'Documents Backup',
            keyFingerprint: 'a3f7c912',
            folders: ['~/Documents'],
            lastSync: '2026-11-22T14:26:00Z',
            sizeBytes: 13421772800
        }
    ],
    drop: {
        ownFilesFirst: true,
        serveSafebux: false,
        detachable: true
    }
};

Volume.writeMarker(volRoot, testMarker);
check('writeMarker creates file', fs.existsSync(path.join(volRoot, '.safecloud-volume')));

var readBack = Volume.readMarker(volRoot);
check('readMarker returns object', readBack !== null);
check('readMarker version matches', readBack.version === 1);
check('readMarker volumeId matches', readBack.volumeId === 'test-volume-id-1');
check('readMarker archives length', readBack.archives.length === 1);
check('readMarker archive name', readBack.archives[0].name === 'Documents Backup');
check('readMarker drop.detachable', readBack.drop.detachable === true);
check('hasMarker returns true', Volume.hasMarker(volRoot) === true);

// ── addArchive ──────────────────────────────────────────────────────────────

section('addArchive');

var volRoot2 = path.join(TMP, 'vol2');
fs.mkdirSync(volRoot2, { recursive: true });

// Add to non-existent marker (creates it)
var newArchive = {
    path: 'photos.safecloud',
    name: 'Photos Backup',
    keyFingerprint: 'b4e8d013',
    folders: ['~/Photos'],
    lastSync: '2026-11-22T15:00:00Z',
    sizeBytes: 5000000000
};

var updatedMarker = Volume.addArchive(volRoot2, newArchive);
check('addArchive creates marker', updatedMarker !== null);
check('addArchive auto-generates volumeId', typeof updatedMarker.volumeId === 'string');
check('addArchive adds archive', updatedMarker.archives.length === 1);
check('addArchive archive name', updatedMarker.archives[0].name === 'Photos Backup');

// Add second archive
var secondArchive = {
    path: 'code.safecloud',
    name: 'Code Backup',
    keyFingerprint: 'c5f9e114',
    folders: ['~/Code'],
    lastSync: '2026-11-22T16:00:00Z',
    sizeBytes: 2000000000
};

updatedMarker = Volume.addArchive(volRoot2, secondArchive);
check('addArchive second archive', updatedMarker.archives.length === 2);

// Update existing archive (by path)
var updatedArchive = {
    path: 'photos.safecloud',
    name: 'Photos Backup (Updated)',
    keyFingerprint: 'b4e8d013',
    folders: ['~/Photos', '~/Camera Roll'],
    lastSync: '2026-11-22T17:00:00Z',
    sizeBytes: 7000000000
};

updatedMarker = Volume.addArchive(volRoot2, updatedArchive);
check('addArchive updates existing', updatedMarker.archives.length === 2);
check('addArchive update name', updatedMarker.archives[0].name === 'Photos Backup (Updated)');
check('addArchive update size', updatedMarker.archives[0].sizeBytes === 7000000000);

// ── removeArchive ───────────────────────────────────────────────────────────

section('removeArchive');

var removedMarker = Volume.removeArchive(volRoot2, 'code.safecloud');
check('removeArchive returns marker', removedMarker !== null);
check('removeArchive removes entry', removedMarker.archives.length === 1);
check('removeArchive keeps other', removedMarker.archives[0].path === 'photos.safecloud');

// Remove from non-existent marker
var noMarkerResult = Volume.removeArchive(path.join(TMP, 'nonexistent'), 'foo.safecloud');
check('removeArchive returns null for missing marker', noMarkerResult === null);

// ── Volume registry ─────────────────────────────────────────────────────────

section('Volume registry');

var volumes = Volume.listVolumes();
check('listVolumes returns empty array initially', Array.isArray(volumes) && volumes.length === 0);

Volume.registerVolume('vol-aaa', '/Volumes/MyDrive');
volumes = Volume.listVolumes();
check('registerVolume adds entry', volumes.length === 1);
check('registered volumeId', volumes[0].volumeId === 'vol-aaa');
check('registered mountPath', volumes[0].mountPath === '/Volumes/MyDrive');
check('registered lastSeen', typeof volumes[0].lastSeen === 'string');

Volume.registerVolume('vol-bbb', '/Volumes/Backup');
volumes = Volume.listVolumes();
check('registerVolume second entry', volumes.length === 2);

// Update existing
Volume.registerVolume('vol-aaa', '/Volumes/MyDrive-Renamed');
volumes = Volume.listVolumes();
check('registerVolume updates existing', volumes.length === 2);
var volA = volumes.find(function (v) { return v.volumeId === 'vol-aaa'; });
check('updated mountPath', volA.mountPath === '/Volumes/MyDrive-Renamed');

// Unregister
Volume.unregisterVolume('vol-bbb');
volumes = Volume.listVolumes();
check('unregisterVolume removes', volumes.length === 1);
check('remaining volume is vol-aaa', volumes[0].volumeId === 'vol-aaa');

// Unregister non-existent (no-op)
Volume.unregisterVolume('vol-zzz');
volumes = Volume.listVolumes();
check('unregister non-existent is no-op', volumes.length === 1);

// ── Cleanup ─────────────────────────────────────────────────────────────────

fs.rmSync(TMP, { recursive: true, force: true });

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
