'use strict';
/**
 * Safecloud Backup — Agent
 *
 * Main backup agent that orchestrates the sync pipeline:
 *   watcher → changeQueue → CDC split → encrypt → upload → Streams post
 *
 * Receives remote changes via Streams socket.io push and applies them
 * locally according to the folder type (sync/publish/mirror/backup).
 *
 * @module Safecloud/Backup/Agent
 */

var EventEmitter = require('events');
var path         = require('path');
var fs           = require('fs');
var CDC          = require('./CDC');
var ChangeQueue  = require('./ChangeQueue');
var Index        = require('./Index');

/**
 * @class Agent
 * @extends EventEmitter
 *
 * @param {Object} options
 *   @param {Array}  options.folders      Array of {path, folderId, folderType, ignore}
 *   @param {Object} options.index        Index instance or factory
 *   @param {Object} options.sync         Sync class constructor
 *   @param {Object} options.sharedFolder SharedFolder class constructor
 *   @param {Object} options.scheduler    Scheduler instance
 *   @param {Object} options.watcher      Watcher class (platform-specific)
 *   @param {Object} options.jets         Jets client for chunk storage
 *   @param {Object} options.bandwidth    Bandwidth config {uploadKBps, downloadKBps}
 *   @param {Object} [options.streams]    Streams client for message posting
 *   @param {Object} [options.cdc]        CDC options override
 */
function Agent(options) {
    EventEmitter.call(this);

    this._folders      = options.folders || [];
    this._IndexClass   = options.index   || Index;
    this._SyncClass    = options.sync;
    this._SharedFolder = options.sharedFolder;
    this._scheduler    = options.scheduler;
    this._WatcherClass = options.watcher;
    this._jets         = options.jets;
    this._bandwidth    = options.bandwidth || {};
    this._streams      = options.streams || null;
    this._cdcOptions   = options.cdc || {};

    this._state        = 'idle';    // idle | syncing | paused | stopped
    this._watchers     = {};        // folderId → Watcher
    this._queues       = {};        // folderId → ChangeQueue
    this._indexes      = {};        // folderId → Index
    this._syncs        = {};        // folderId → Sync
    this._sharedFolders = {};       // folderId → SharedFolder
    this._folderStats  = {};        // folderId → {lastSync, filesTracked, storageUsed}
    this._socketConn   = null;
}

Agent.prototype = Object.create(EventEmitter.prototype);
Agent.prototype.constructor = Agent;

/**
 * Initialize watchers for all folders, connect to Streams for
 * incoming messages.
 * @method start
 * @return {Promise}
 */
Agent.prototype.start = function start() {
    var self = this;
    self._state = 'idle';

    return Promise.all(self._folders.map(function (folderCfg) {
        return self._initFolder(folderCfg);
    })).then(function () {
        // Connect to Streams socket.io for remote updates
        if (self._streams && self._streams.socket) {
            self._socketConn = self._streams.socket;
            self._socketConn.on('Safecloud/sync/update', function (message) {
                self._handleRemoteMessage(message);
            });
            self._socketConn.on('Safecloud/sync/delegate', function (message) {
                self._handleDelegation(message);
            });
            self._socketConn.on('Safecloud/sync/rekey', function (message) {
                self._handleRekey(message);
            });
        }

        // Start scheduler if present
        if (self._scheduler) {
            self._scheduler.start(self);
        }

        self.emit('started');
    });
};

/**
 * Tear down watchers and connections.
 * @method stop
 */
Agent.prototype.stop = function stop() {
    var self = this;
    self._state = 'stopped';

    Object.keys(self._watchers).forEach(function (folderId) {
        self._watchers[folderId].stop();
    });
    Object.keys(self._queues).forEach(function (folderId) {
        self._queues[folderId].destroy();
    });
    Object.keys(self._indexes).forEach(function (folderId) {
        self._indexes[folderId].close();
    });

    if (self._scheduler) {
        self._scheduler.stop();
    }
    if (self._socketConn) {
        self._socketConn.removeAllListeners('Safecloud/sync/update');
        self._socketConn.removeAllListeners('Safecloud/sync/delegate');
        self._socketConn.removeAllListeners('Safecloud/sync/rekey');
    }

    self._watchers = {};
    self._queues   = {};
    self._indexes  = {};
    self._syncs    = {};
    self.emit('stopped');
};

/**
 * Trigger immediate full scan + sync for one folder.
 * @method syncNow
 * @param {String} folderId
 * @return {Promise}
 */
Agent.prototype.syncNow = function syncNow(folderId) {
    var self = this;
    var folderCfg = self._findFolder(folderId);
    if (!folderCfg) {
        return Promise.reject(new Error('Unknown folder: ' + folderId));
    }

    return self._fullScan(folderCfg).then(function (changes) {
        if (changes.length > 0) {
            return self._processChanges(folderId, changes);
        }
    });
};

/**
 * Sync all folders immediately.
 * @method syncAll
 * @return {Promise}
 */
Agent.prototype.syncAll = function syncAll() {
    var self = this;
    return Promise.all(self._folders.map(function (cfg) {
        return self.syncNow(cfg.folderId);
    }));
};

/**
 * Pause all watchers and sync.
 * @method pause
 */
Agent.prototype.pause = function pause() {
    this._state = 'paused';
    Object.keys(this._queues).forEach(function (id) {
        this._queues[id].pause();
    }.bind(this));
    this.emit('paused');
};

/**
 * Resume all watchers and sync.
 * @method resume
 */
Agent.prototype.resume = function resume() {
    this._state = 'idle';
    Object.keys(this._queues).forEach(function (id) {
        this._queues[id].resume();
    }.bind(this));
    this.emit('resumed');
};

/**
 * Returns current agent status.
 * @method status
 * @return {Object} {state, folders: [{folderId, state, lastSync, filesTracked, storageUsed}]}
 */
Agent.prototype.status = function status() {
    var self = this;
    var folders = self._folders.map(function (cfg) {
        var stats = self._folderStats[cfg.folderId] || {};
        return {
            folderId:     cfg.folderId,
            path:         cfg.path,
            folderType:   cfg.folderType,
            state:        self._state,
            lastSync:     stats.lastSync || null,
            filesTracked: stats.filesTracked || 0,
            storageUsed:  stats.storageUsed || 0
        };
    });
    return { state: self._state, folders: folders };
};

// ─── Internal ────────────────────────────────────────────────────────────────

/**
 * Initialize a single folder: index, watcher, change queue, sync engine.
 * @private
 */
Agent.prototype._initFolder = function _initFolder(folderCfg) {
    var self     = this;
    var folderId = folderCfg.folderId;
    var dirPath  = folderCfg.path;

    // Index
    var dbPath = path.join(dirPath, '.safecloud', 'index.db');
    _ensureDir(path.dirname(dbPath));
    var index = new self._IndexClass(dbPath);
    self._indexes[folderId] = index;

    // SharedFolder for encryption
    if (self._SharedFolder) {
        self._sharedFolders[folderId] = new self._SharedFolder({
            syncRoot: null, // set via delegation
            folderId: folderId
        });
    }

    // Sync engine
    if (self._SyncClass) {
        self._syncs[folderId] = new self._SyncClass({
            index:        index,
            jets:         self._jets,
            streams:      self._streams,
            folderKey:    null, // set after delegation
            folderId:     folderId,
            folderType:   folderCfg.folderType || 'sync'
        });
    }

    // Change queue
    var queue = new ChangeQueue({
        debounceMs: (self._scheduler && self._scheduler._debounceMs) || 2000
    });
    queue.on('batch', function (batch) {
        if (self._state === 'paused' || self._state === 'stopped') { return; }
        self._processChanges(folderId, batch).catch(function (err) {
            self.emit('error', { folderId: folderId, error: err });
        });
    });
    self._queues[folderId] = queue;

    // Watcher
    if (self._WatcherClass) {
        var watcher = new self._WatcherClass(dirPath, {
            ignore: folderCfg.ignore || []
        });
        watcher.on('change', function (eventType, filePath) {
            queue.push(eventType, filePath);
        });
        watcher.on('error', function (err) {
            self.emit('error', { folderId: folderId, error: err });
        });
        watcher.start();
        self._watchers[folderId] = watcher;
    }

    // Stats
    self._folderStats[folderId] = {
        lastSync:     null,
        filesTracked: 0,
        storageUsed:  0
    };

    return Promise.resolve();
};

/**
 * Process a batch of local file changes: CDC → encrypt → upload → post.
 * @private
 * @param {String} folderId
 * @param {Array}  changes  Array of {eventType, filePath}
 * @return {Promise}
 */
Agent.prototype._processChanges = function _processChanges(folderId, changes) {
    var self       = this;
    var index      = self._indexes[folderId];
    var sync       = self._syncs[folderId];
    var sf         = self._sharedFolders[folderId];
    var folderCfg  = self._findFolder(folderId);

    if (!sync || !folderCfg) {
        return Promise.reject(new Error('Folder not initialized: ' + folderId));
    }

    self._state = 'syncing';
    self.emit('syncing', { folderId: folderId, fileCount: changes.length });

    var cdc = new CDC(self._cdcOptions);

    return Promise.resolve().then(function () {
        // Filter by folder type
        if (sync.applyFolderType) {
            changes = sync.applyFolderType(changes);
        }
        if (changes.length === 0) { return []; }

        // Process each changed file
        return Promise.all(changes.map(function (change) {
            if (change.eventType === 'delete') {
                index.remove(change.filePath);
                return { path: change.filePath, deleted: true };
            }

            var absPath = path.resolve(folderCfg.path, change.filePath);
            var buf;
            try {
                buf = fs.readFileSync(absPath);
            } catch (e) {
                // File may have been deleted between event and processing
                if (e.code === 'ENOENT') {
                    index.remove(change.filePath);
                    return { path: change.filePath, deleted: true };
                }
                throw e;
            }

            // CDC split
            var chunks = cdc.split(buf);

            // Encrypt each chunk
            var encryptedChunks = chunks.map(function (chunk, i) {
                var chunkKey = sf
                    ? sf.deriveChunkKey(sf.deriveKey(change.filePath), i)
                    : { key: null, iv: null };
                var encrypted = sf
                    ? sf.encrypt(chunk.data, chunkKey.key, chunkKey.iv)
                    : chunk.data;
                return {
                    data:   encrypted,
                    size:   encrypted.length,
                    index:  i
                };
            });

            return {
                path:   change.filePath,
                size:   buf.length,
                chunks: encryptedChunks
            };
        }));
    }).then(function (processed) {
        if (!processed || processed.length === 0) { return; }

        // Upload chunks to Jets
        var uploadPromises = [];
        processed.forEach(function (entry) {
            if (entry.deleted || !entry.chunks) { return; }
            entry.chunks.forEach(function (chunk) {
                uploadPromises.push(
                    self._jets.put(chunk.data).then(function (cid) {
                        chunk.cid = cid;
                    })
                );
            });
        });

        return Promise.all(uploadPromises).then(function () {
            // Update index
            processed.forEach(function (entry) {
                if (entry.deleted) { return; }
                var chunkCids = entry.chunks.map(function (c) { return c.cid; });
                index.put(entry.path, {
                    cid:    chunkCids.join(':'),
                    size:   entry.size,
                    mtime:  Date.now(),
                    chunks: chunkCids
                });
            });

            // Post sync message via Streams
            if (sync.pushLocal) {
                return sync.pushLocal(processed);
            }
        });
    }).then(function () {
        self._state = 'idle';
        self._folderStats[folderId].lastSync     = Date.now();
        self._folderStats[folderId].filesTracked = index.list('').length;
        self.emit('synced', { folderId: folderId });
    }).catch(function (err) {
        self._state = 'idle';
        self.emit('error', { folderId: folderId, error: err });
        throw err;
    });
};

/**
 * Handle a remote Streams message: pull changes and apply locally.
 * @private
 * @param {Object} message  Streams message with type Safecloud/sync/update
 */
Agent.prototype._handleRemoteMessage = function _handleRemoteMessage(message) {
    var self     = this;
    var folderId = message.folderId || (message.instructions && message.instructions.folderId);
    var sync     = self._syncs[folderId];
    var sf       = self._sharedFolders[folderId];
    var folderCfg = self._findFolder(folderId);

    if (!sync || !folderCfg) { return; }

    sync.pullRemote(message).then(function (result) {
        if (!result) { return; }

        // Apply writes
        (result.toWrite || []).forEach(function (entry) {
            var absPath = path.resolve(folderCfg.path, entry.path);
            _ensureDir(path.dirname(absPath));
            fs.writeFileSync(absPath, entry.data);
        });

        // Apply deletes
        (result.toDelete || []).forEach(function (entry) {
            var absPath = path.resolve(folderCfg.path, entry.path);
            try { fs.unlinkSync(absPath); } catch (e) { /* already gone */ }
        });

        self.emit('synced', { folderId: folderId, remote: true });
    }).catch(function (err) {
        self.emit('error', { folderId: folderId, error: err });
    });
};

/**
 * Handle a delegation message (new participant receiving folderKey).
 * @private
 */
Agent.prototype._handleDelegation = function _handleDelegation(message) {
    var folderId = message.instructions && message.instructions.folderId;
    var sf = this._sharedFolders[folderId];
    if (sf && sf.acceptDelegation) {
        sf.acceptDelegation(message.content);
    }
};

/**
 * Handle a rekey message (folderKey rotation after participant removal).
 * @private
 */
Agent.prototype._handleRekey = function _handleRekey(message) {
    var folderId = message.instructions && message.instructions.folderId;
    var sf = this._sharedFolders[folderId];
    if (sf && sf.acceptDelegation) {
        // The rekey message contains a new delegation for this participant
        sf.acceptDelegation(message.content);
    }
};

/**
 * Full filesystem scan for a folder — compares current state to index.
 * @private
 * @return {Promise<Array>} changed paths as {eventType, filePath}
 */
/**
 * Error codes that indicate a permission or access problem, not a deletion.
 * @private
 */
var ACCESS_ERRORS = {
    EACCES: 'permission_denied',
    EPERM:  'permission_denied',
    EBUSY:  'file_locked',
    ENOENT: 'deleted',
    ENOTDIR: 'deleted'
};

/**
 * Classify a filesystem error into an actionable category.
 * @private
 * @return {string} 'deleted' | 'permission_denied' | 'file_locked' | 'volume_disconnected' | 'unknown'
 */
function _classifyError(err, filePath) {
    if (!err || !err.code) return 'unknown';
    if (ACCESS_ERRORS[err.code]) return ACCESS_ERRORS[err.code];
    // EIO, ENXIO, ENETDOWN — volume or device went away
    if (err.code === 'EIO' || err.code === 'ENXIO' || err.code === 'ENETDOWN' ||
        err.code === 'ESTALE' || err.code === 'EHOSTDOWN') {
        return 'volume_disconnected';
    }
    return 'unknown';
}

Agent.prototype._fullScan = function _fullScan(folderCfg) {
    var self    = this;
    var index   = this._indexes[folderCfg.folderId];
    var dirPath = folderCfg.path;
    var ignore  = folderCfg.ignore || [];
    var changes = [];
    var inaccessible = [];  // paths we could not read (never treat as deleted)

    function walk(dir, rel) {
        var entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch (e) {
            var reason = _classifyError(e, dir);
            if (reason !== 'deleted') {
                inaccessible.push({ path: rel || dir, reason: reason, code: e.code });
                self.emit('access_error', { path: rel || dir, reason: reason, code: e.code });
            }
            return;
        }

        entries.forEach(function (entry) {
            var relPath  = rel ? rel + '/' + entry.name : entry.name;
            var fullPath = path.join(dir, entry.name);

            // Simple ignore check
            for (var i = 0; i < ignore.length; i++) {
                if (relPath.indexOf(ignore[i]) !== -1) { return; }
            }

            if (entry.isDirectory()) {
                walk(fullPath, relPath);
            } else if (entry.isFile()) {
                var stat;
                try {
                    stat = fs.statSync(fullPath);
                } catch (e) {
                    var fileReason = _classifyError(e, fullPath);
                    if (fileReason !== 'deleted') {
                        inaccessible.push({ path: relPath, reason: fileReason, code: e.code });
                        self.emit('access_error', { path: relPath, reason: fileReason, code: e.code });
                    }
                    return;
                }
                var existing = index.get(relPath);
                if (!existing || existing.mtime < stat.mtimeMs || existing.size !== stat.size) {
                    changes.push({ eventType: 'change', filePath: relPath });
                }
            }
        });
    }

    walk(dirPath, '');

    // Build a set of inaccessible paths — NEVER treat these as deleted
    var inaccessibleSet = {};
    inaccessible.forEach(function (item) { inaccessibleSet[item.path] = true; });

    // Check for deleted files — only if we could actually read the parent directory
    var indexed = index.list('');
    indexed.forEach(function (entry) {
        // If this path (or any ancestor) is in the inaccessible set, skip it
        if (inaccessibleSet[entry.path]) return;
        var parts = entry.path.split('/');
        var ancestor = '';
        for (var i = 0; i < parts.length - 1; i++) {
            ancestor = ancestor ? ancestor + '/' + parts[i] : parts[i];
            if (inaccessibleSet[ancestor]) return;
        }

        var fullPath = path.join(dirPath, entry.path);
        try {
            fs.accessSync(fullPath, fs.constants.F_OK);
        } catch (e) {
            var delReason = _classifyError(e, fullPath);
            if (delReason === 'deleted') {
                changes.push({ eventType: 'delete', filePath: entry.path });
            } else {
                // Permission denied, locked, disconnected — NOT a deletion
                inaccessible.push({ path: entry.path, reason: delReason, code: e.code });
                self.emit('access_error', { path: entry.path, reason: delReason, code: e.code });
            }
        }
    });

    // Emit summary
    if (inaccessible.length > 0) {
        self.emit('scan_incomplete', {
            folderId: folderCfg.folderId,
            inaccessibleCount: inaccessible.length,
            inaccessible: inaccessible.slice(0, 50)  // cap the list for the event
        });
    }

    return Promise.resolve(changes);
};

/**
 * @private
 */
Agent.prototype._findFolder = function _findFolder(folderId) {
    for (var i = 0; i < this._folders.length; i++) {
        if (this._folders[i].folderId === folderId) {
            return this._folders[i];
        }
    }
    return null;
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

function _ensureDir(dir) {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

module.exports = Agent;
