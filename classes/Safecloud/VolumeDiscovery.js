'use strict';
/**
 * VolumeDiscovery.js — discover attached block storage volumes on Linux/BSD.
 *
 * Works on EC2 (EBS), GCP (Persistent Disk), Azure (Managed Disk), and any
 * Linux or BSD system with lsblk or mount. Reports each volume's mount point,
 * filesystem, total capacity, used space, and whether it's the root volume.
 *
 * @class Safecloud_VolumeDiscovery
 */

var child_process = require('child_process');
var fs            = require('fs');
var os            = require('os');

/**
 * Discover mounted volumes suitable for Drop storage.
 * Excludes: root filesystem, tmpfs, devtmpfs, proc, sysfs, swap, boot partitions.
 * Includes: ext4, xfs, btrfs, zfs, ufs, ffs, and any real filesystem on a block device.
 *
 * @return {Promise<Array<{ device, mountpoint, fstype, size, used, available, removable }>>}
 */
function discover() {
    return _tryLsblk().catch(function () {
        return _tryDf();
    });
}

/**
 * Get info for a specific mount point.
 * @param {String} mountpoint
 * @return {Promise<{ device, mountpoint, fstype, size, used, available }>}
 */
function volumeInfo(mountpoint) {
    return new Promise(function (resolve, reject) {
        try {
            var stat = fs.statfsSync(mountpoint);
            resolve({
                device:    null,
                mountpoint: mountpoint,
                fstype:    null,
                size:      stat.blocks * stat.bsize,
                used:      (stat.blocks - stat.bfree) * stat.bsize,
                available: stat.bavail * stat.bsize,
                removable: false
            });
        } catch (e) {
            reject(new Error('Cannot stat ' + mountpoint + ': ' + e.message));
        }
    });
}

// ─── lsblk (Linux) ─────────────────────────────────────────────────────────

function _tryLsblk() {
    return new Promise(function (resolve, reject) {
        child_process.exec('lsblk -Jbo NAME,SIZE,FSTYPE,MOUNTPOINT,TYPE,RM 2>/dev/null', {
            timeout: 5000, maxBuffer: 1024 * 1024
        }, function (err, stdout) {
            if (err) { return reject(err); }
            try {
                var data = JSON.parse(stdout);
                var volumes = [];
                _walkDevices(data.blockdevices || [], volumes);
                resolve(volumes);
            } catch (e) {
                reject(e);
            }
        });
    });
}

var SKIP_FS = new Set(['tmpfs', 'devtmpfs', 'proc', 'sysfs', 'cgroup', 'cgroup2',
    'pstore', 'debugfs', 'securityfs', 'configfs', 'fusectl', 'mqueue',
    'hugetlbfs', 'efivarfs', 'binfmt_misc', 'tracefs', 'overlay', 'squashfs']);

function _walkDevices(devices, out) {
    for (var i = 0; i < devices.length; i++) {
        var d = devices[i];
        if (d.mountpoint && d.fstype && !SKIP_FS.has(d.fstype)) {
            // Skip boot and swap
            if (/\/boot/.test(d.mountpoint) || d.fstype === 'swap' || d.fstype === 'vfat' && /boot/i.test(d.mountpoint)) {
                continue;
            }
            var isRoot = d.mountpoint === '/';
            out.push({
                device:     '/dev/' + d.name,
                mountpoint: d.mountpoint,
                fstype:     d.fstype,
                size:       d.size || 0,
                used:       0, // lsblk doesn't report used; df fills this
                available:  0,
                removable:  !!(d.rm),
                isRoot:     isRoot
            });
        }
        if (d.children) {
            _walkDevices(d.children, out);
        }
    }
    // Fill in used/available from statfs
    for (var j = 0; j < out.length; j++) {
        try {
            var stat = fs.statfsSync(out[j].mountpoint);
            out[j].used      = (stat.blocks - stat.bfree) * stat.bsize;
            out[j].available = stat.bavail * stat.bsize;
            if (!out[j].size) { out[j].size = stat.blocks * stat.bsize; }
        } catch (e) {}
    }
}

// ─── df fallback (BSD, minimal Linux) ───────────────────────────────────────

function _tryDf() {
    return new Promise(function (resolve, reject) {
        child_process.exec('df -k 2>/dev/null', {
            timeout: 5000, maxBuffer: 1024 * 1024
        }, function (err, stdout) {
            if (err) { return reject(err); }
            var lines = stdout.trim().split('\n').slice(1); // skip header
            var volumes = [];
            for (var i = 0; i < lines.length; i++) {
                var parts = lines[i].trim().split(/\s+/);
                if (parts.length < 6) { continue; }
                var device = parts[0];
                var sizeKB = parseInt(parts[1], 10);
                var usedKB = parseInt(parts[2], 10);
                var availKB = parseInt(parts[3], 10);
                var mountpoint = parts[5];
                // Skip virtual filesystems
                if (!/^\/dev\//.test(device)) { continue; }
                if (/\/boot/.test(mountpoint)) { continue; }
                volumes.push({
                    device:     device,
                    mountpoint: mountpoint,
                    fstype:     null,
                    size:       sizeKB * 1024,
                    used:       usedKB * 1024,
                    available:  availKB * 1024,
                    removable:  false,
                    isRoot:     mountpoint === '/'
                });
            }
            resolve(volumes);
        });
    });
}

/**
 * Find the best volume for Drop storage (largest available, non-root).
 * Falls back to the root volume if nothing else is mounted.
 * @param {Array} volumes  From discover()
 * @return {Object|null}
 */
function bestVolume(volumes) {
    if (!volumes || !volumes.length) { return null; }
    var nonRoot = volumes.filter(function (v) { return !v.isRoot; });
    var candidates = nonRoot.length > 0 ? nonRoot : volumes;
    candidates.sort(function (a, b) { return b.available - a.available; });
    return candidates[0];
}

/**
 * Format bytes as human-readable string.
 */
function humanBytes(n) {
    if (n >= 1099511627776) { return (n / 1099511627776).toFixed(1) + ' TB'; }
    if (n >= 1073741824)    { return (n / 1073741824).toFixed(1) + ' GB'; }
    if (n >= 1048576)       { return (n / 1048576).toFixed(1) + ' MB'; }
    return Math.round(n / 1024) + ' KB';
}

module.exports = {
    discover:   discover,
    volumeInfo: volumeInfo,
    bestVolume: bestVolume,
    humanBytes: humanBytes
};
