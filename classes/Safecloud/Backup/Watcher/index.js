'use strict';
/**
 * Safecloud Backup — Watcher (platform abstraction)
 *
 * Auto-detects the platform and exports the appropriate file watcher:
 *   - macOS:   FSEvents via the `fsevents` npm package
 *   - Windows: ReadDirectoryChangesW via chokidar
 *   - Linux:   inotify via chokidar (with fanotify notes for large dirs)
 *
 * All watchers implement the same interface:
 *   constructor(path, options)
 *   .on('change', (eventType, filePath) => {})
 *   .on('error', (err) => {})
 *   .start()
 *   .stop()
 *
 * eventType is one of: 'add', 'change', 'delete', 'rename'
 *
 * @module Safecloud/Backup/Watcher
 */

var platform = process.platform;

if (platform === 'darwin') {
    module.exports = require('./macos');
} else if (platform === 'win32') {
    module.exports = require('./windows');
} else {
    // linux, freebsd, etc.
    module.exports = require('./linux');
}
