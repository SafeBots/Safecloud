'use strict';
/**
 * Tests for Safecloud/Archive/VolumeWatcher — platform volume detection.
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

var VolumeWatcher = require('../../classes/Safecloud/Archive/VolumeWatcher');
var Volume        = require('../../classes/Safecloud/Archive/Volume');

var TMP = path.join(os.tmpdir(), 'safecloud-test-vwatcher-' + process.pid);
fs.mkdirSync(TMP, { recursive: true });

// ── Constructor ─────────────────────────────────────────────────────────────

section('Constructor');

var watcher = new VolumeWatcher({ pollInterval: 100 });
check('creates instance', watcher instanceof VolumeWatcher);
check('is EventEmitter', typeof watcher.on === 'function');
check('has start method', typeof watcher.start === 'function');
check('has stop method', typeof watcher.stop === 'function');
check('has getKnownVolumes', typeof watcher.getKnownVolumes === 'function');
check('known volumes empty initially', watcher.getKnownVolumes().length === 0);

// ── Platform detection ──────────────────────────────────────────────────────

section('Platform detection');

var darwinWatcher = new VolumeWatcher({ platform: 'darwin', pollInterval: 50 });
check('darwin watcher created', darwinWatcher._platform === 'darwin');

var win32Watcher = new VolumeWatcher({ platform: 'win32', pollInterval: 50 });
check('win32 watcher created', win32Watcher._platform === 'win32');

var linuxWatcher = new VolumeWatcher({ platform: 'linux', pollInterval: 50 });
check('linux watcher created', linuxWatcher._platform === 'linux');

// ── Mock mount/unmount via directory scanning ───────────────────────────────

section('Mount/unmount detection (simulated)');

// Create a watcher that scans our TMP as the "volumes" directory
var mockVolumesDir = path.join(TMP, 'MockVolumes');
fs.mkdirSync(mockVolumesDir, { recursive: true });

// We'll test using _scanDirectory and _diffVolumes directly
var testWatcher = new VolumeWatcher({ platform: 'darwin', pollInterval: 50 });

// Simulate initial scan (empty)
testWatcher._scanDirectory(mockVolumesDir);
check('initial scan finds no volumes', testWatcher.getKnownVolumes().length === 0);

// Create a mock volume
var mockVol1 = path.join(mockVolumesDir, 'USB-Drive');
fs.mkdirSync(mockVol1, { recursive: true });

// Track events
var mountEvents = [];
var unmountEvents = [];
var archiveDetectedEvents = [];

testWatcher.on('mount', function (vol) { mountEvents.push(vol); });
testWatcher.on('unmount', function (vol) { unmountEvents.push(vol); });
testWatcher.on('archive-detected', function (vol, marker) {
    archiveDetectedEvents.push({ vol: vol, marker: marker });
});

// Scan again — should detect new mount
testWatcher._scanDirectory(mockVolumesDir);
check('mount event emitted', mountEvents.length === 1);
check('mount event path correct', mountEvents[0] === mockVol1);
check('known volumes updated', testWatcher.getKnownVolumes().length === 1);

// Scan again — no new events (already known)
mountEvents = [];
testWatcher._scanDirectory(mockVolumesDir);
check('no duplicate mount event', mountEvents.length === 0);

// Add a volume with a .safecloud-volume marker
var mockVol2 = path.join(mockVolumesDir, 'SafecloudDrive');
fs.mkdirSync(mockVol2, { recursive: true });
Volume.writeMarker(mockVol2, {
    version: 1,
    volumeId: 'test-vol-2',
    archives: [{ path: 'backup.safecloud', name: 'Backup' }],
    drop: { ownFilesFirst: true, serveSafebux: false, detachable: false }
});

testWatcher._scanDirectory(mockVolumesDir);
check('archive-detected event emitted', archiveDetectedEvents.length === 1);
check('archive-detected vol correct', archiveDetectedEvents[0].vol === mockVol2);
check('archive-detected marker has volumeId', archiveDetectedEvents[0].marker.volumeId === 'test-vol-2');

// Simulate unmount
fs.rmSync(mockVol1, { recursive: true, force: true });
testWatcher._scanDirectory(mockVolumesDir);
check('unmount event emitted', unmountEvents.length === 1);
check('unmount event path correct', unmountEvents[0] === mockVol1);
check('known volumes after unmount', testWatcher.getKnownVolumes().length === 1);

// ── Start/stop lifecycle ────────────────────────────────────────────────────

section('Start/stop lifecycle');

var lifecycleWatcher = new VolumeWatcher({ platform: 'darwin', pollInterval: 50 });
check('not running initially', lifecycleWatcher._running === false);

lifecycleWatcher.start();
check('running after start', lifecycleWatcher._running === true);
check('timer set', lifecycleWatcher._timer !== null);

lifecycleWatcher.stop();
check('not running after stop', lifecycleWatcher._running === false);
check('timer cleared', lifecycleWatcher._timer === null);

// Double start is no-op
lifecycleWatcher.start();
var timer1 = lifecycleWatcher._timer;
lifecycleWatcher.start();
check('double start is no-op', lifecycleWatcher._timer === timer1);
lifecycleWatcher.stop();

// ── Linux mount parsing ─────────────────────────────────────────────────────

section('Linux mount parsing');

// Create a mock /proc/mounts file
var mockMountsFile = path.join(TMP, 'mock-mounts');
fs.writeFileSync(mockMountsFile, [
    'rootfs / rootfs rw 0 0',
    'proc /proc proc rw 0 0',
    'sysfs /sys sysfs rw 0 0',
    '/dev/sda1 /media/usb0 ext4 rw 0 0',
    '/dev/sdb1 /mnt/backup vfat rw 0 0',
    'tmpfs /run/user/1000 tmpfs rw 0 0'
].join('\n'), 'utf8');

var linuxTestWatcher = new VolumeWatcher({ platform: 'linux', pollInterval: 50 });
var linuxMounts = [];
linuxTestWatcher.on('mount', function (vol) { linuxMounts.push(vol); });

linuxTestWatcher._scanMounts(mockMountsFile);
check('linux detects /media mount', linuxMounts.includes('/media/usb0'));
check('linux detects /mnt mount', linuxMounts.includes('/mnt/backup'));
check('linux skips /proc', !linuxMounts.includes('/proc'));
check('linux skips /sys', !linuxMounts.includes('/sys'));
check('linux skips /run', !linuxMounts.includes('/run/user/1000'));
check('linux finds 2 volumes', linuxTestWatcher.getKnownVolumes().length === 2);

// ── Windows drive scanning ──────────────────────────────────────────────────

section('Windows drive scanning (mock)');

// We can't truly test Windows drives on Linux, but we verify the method exists
// and handles the scan without crashing
var winWatcher = new VolumeWatcher({ platform: 'win32', pollInterval: 50 });
check('_scanDrives method exists', typeof winWatcher._scanDrives === 'function');

// Call _scanDrives — on non-Windows it finds nothing, which is expected
winWatcher._scanDrives();
check('_scanDrives runs without error', true);

// ── Cleanup ─────────────────────────────────────────────────────────────────

fs.rmSync(TMP, { recursive: true, force: true });

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
