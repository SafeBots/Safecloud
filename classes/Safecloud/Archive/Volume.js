'use strict';
/**
 * Safecloud Archive — Volume marker reader/writer and volume registry.
 *
 * The `.safecloud-volume` file at a volume root is a JSON manifest
 * listing the archives on that drive. The volume registry at
 * ~/.safecloud/volumes.json tracks known volume mount points.
 *
 * @module Safecloud/Archive/Volume
 */

var fs   = require('fs');
var path = require('path');
var os   = require('os');

var MARKER_FILENAME  = '.safecloud-volume';
var REGISTRY_DIR     = path.join(os.homedir(), '.safecloud');
var REGISTRY_PATH    = path.join(REGISTRY_DIR, 'volumes.json');

// ─── Volume ─────────────────────────────────────────────────────────────────

var Volume = {};

/**
 * Read the .safecloud-volume marker from a volume root.
 *
 * @param {string} volumeRoot - path to the volume mount point
 * @returns {Object|null} parsed marker or null if not found
 */
Volume.readMarker = function (volumeRoot) {
    var markerPath = path.join(volumeRoot, MARKER_FILENAME);
    try {
        var raw = fs.readFileSync(markerPath, 'utf8');
        return JSON.parse(raw);
    } catch (e) {
        return null;
    }
};

/**
 * Write a .safecloud-volume marker to a volume root.
 *
 * @param {string} volumeRoot
 * @param {Object} data - full marker object
 */
Volume.writeMarker = function (volumeRoot, data) {
    var markerPath = path.join(volumeRoot, MARKER_FILENAME);
    var json = JSON.stringify(data, null, 2);
    fs.writeFileSync(markerPath, json, 'utf8');
};

/**
 * Add an archive entry to the volume marker.
 * Creates the marker if it doesn't exist.
 *
 * @param {string} volumeRoot
 * @param {Object} archiveInfo - { path, name, keyFingerprint, folders, lastSync, sizeBytes }
 * @returns {Object} updated marker
 */
Volume.addArchive = function (volumeRoot, archiveInfo) {
    var marker = Volume.readMarker(volumeRoot);
    if (!marker) {
        var crypto = require('crypto');
        marker = {
            version: 1,
            volumeId: crypto.randomUUID(),
            archives: [],
            drop: {
                ownFilesFirst: true,
                serveSafebux: false,
                detachable: false
            }
        };
    }

    // Check if archive already listed
    var found = false;
    for (var i = 0; i < marker.archives.length; i++) {
        if (marker.archives[i].path === archiveInfo.path) {
            marker.archives[i] = archiveInfo;
            found = true;
            break;
        }
    }
    if (!found) {
        marker.archives.push(archiveInfo);
    }

    Volume.writeMarker(volumeRoot, marker);
    return marker;
};

/**
 * Remove an archive entry from the volume marker.
 *
 * @param {string} volumeRoot
 * @param {string} archivePath - the path field of the archive to remove
 * @returns {Object|null} updated marker, or null if marker doesn't exist
 */
Volume.removeArchive = function (volumeRoot, archivePath) {
    var marker = Volume.readMarker(volumeRoot);
    if (!marker) return null;

    marker.archives = marker.archives.filter(function (a) {
        return a.path !== archivePath;
    });

    Volume.writeMarker(volumeRoot, marker);
    return marker;
};

/**
 * List known volumes from the local registry.
 *
 * @returns {Object[]} array of { volumeId, mountPath, lastSeen }
 */
Volume.listVolumes = function () {
    try {
        var raw = fs.readFileSync(REGISTRY_PATH, 'utf8');
        var registry = JSON.parse(raw);
        return registry.volumes || [];
    } catch (e) {
        return [];
    }
};

/**
 * Register a volume mount point in the local registry.
 *
 * @param {string} volumeId
 * @param {string} mountPath
 */
Volume.registerVolume = function (volumeId, mountPath) {
    var registry;
    try {
        registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));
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

    // Ensure directory exists
    try { fs.mkdirSync(REGISTRY_DIR, { recursive: true }); } catch (e) {}
    fs.writeFileSync(REGISTRY_PATH, JSON.stringify(registry, null, 2), 'utf8');
};

/**
 * Remove a volume from the local registry.
 *
 * @param {string} volumeId
 */
Volume.unregisterVolume = function (volumeId) {
    var registry;
    try {
        registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));
    } catch (e) {
        return;
    }

    if (!registry.volumes) return;

    registry.volumes = registry.volumes.filter(function (v) {
        return v.volumeId !== volumeId;
    });

    fs.writeFileSync(REGISTRY_PATH, JSON.stringify(registry, null, 2), 'utf8');
};

/**
 * Check whether a path has a .safecloud-volume marker.
 *
 * @param {string} volumeRoot
 * @returns {boolean}
 */
Volume.hasMarker = function (volumeRoot) {
    return Volume.readMarker(volumeRoot) !== null;
};

Volume.MARKER_FILENAME = MARKER_FILENAME;
Volume.REGISTRY_PATH = REGISTRY_PATH;

module.exports = Volume;
