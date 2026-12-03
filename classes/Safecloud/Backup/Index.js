'use strict';
/**
 * Safecloud Backup — Local SQLite Index
 *
 * Maintains a per-device mapping of filesystem paths to their chunk CIDs,
 * modification times, sizes, and version counters.  Used by the sync agent
 * to detect local changes (mtime/size diff) without re-hashing every file.
 *
 * Schema:
 *   files  — path → { cid, mtime, size, version, chunks (JSON array) }
 *   config — key/value store for agent-local settings
 *
 * Requires `better-sqlite3`.  It is loaded lazily so the rest of the
 * Safecloud plugin can run without it in environments that don't need a
 * local index (browsers, Jets, Drops).
 *
 * @module Safecloud/Backup/Index
 */

var _Database = null;

function _getDatabase() {
    if (_Database) { return _Database; }
    try {
        _Database = require('better-sqlite3');
    } catch (e) {
        throw new Error(
            'Safecloud Backup Index requires better-sqlite3. ' +
            'Run: npm install better-sqlite3  ' +
            'Original: ' + e.message
        );
    }
    return _Database;
}

// ─── Index class ─────────────────────────────────────────────────────────────

/**
 * @class Index
 * @constructor
 * @param {String} dbPath  Path to the SQLite database file
 */
function Index(dbPath) {
    var Database = _getDatabase();
    this._db = new Database(dbPath);
    this._db.pragma('journal_mode = WAL');
    this._db.pragma('synchronous = NORMAL');
    this._migrate();
    this._prepareStatements();
}

/**
 * Create tables if they don't exist.
 * @method _migrate
 * @private
 */
Index.prototype._migrate = function _migrate() {
    this._db.exec([
        'CREATE TABLE IF NOT EXISTS files (',
        '  path    TEXT PRIMARY KEY,',
        '  cid     TEXT NOT NULL,',
        '  mtime   INTEGER NOT NULL,',
        '  size    INTEGER NOT NULL,',
        '  version INTEGER NOT NULL DEFAULT 1,',
        '  chunks  TEXT NOT NULL DEFAULT "[]",',
        '  editorManaged INTEGER NOT NULL DEFAULT 0',
        ');',
        '',
        'CREATE TABLE IF NOT EXISTS config (',
        '  key   TEXT PRIMARY KEY,',
        '  value TEXT',
        ');'
    ].join('\n'));
};

/**
 * Prepare commonly used statements for performance.
 * @method _prepareStatements
 * @private
 */
Index.prototype._prepareStatements = function _prepareStatements() {
    this._stmts = {
        get:    this._db.prepare('SELECT * FROM files WHERE path = ?'),
        put:    this._db.prepare(
            'INSERT OR REPLACE INTO files (path, cid, mtime, size, version, chunks, editorManaged) ' +
            'VALUES (@path, @cid, @mtime, @size, @version, @chunks, @editorManaged)'
        ),
        setEditorManaged: this._db.prepare(
            'UPDATE files SET editorManaged = ? WHERE path = ?'
        ),
        remove: this._db.prepare('DELETE FROM files WHERE path = ?'),
        has:    this._db.prepare('SELECT 1 FROM files WHERE path = ? LIMIT 1'),
        list:   this._db.prepare('SELECT * FROM files WHERE path LIKE ? ORDER BY path'),
        all:    this._db.prepare('SELECT * FROM files ORDER BY path'),

        getConfig: this._db.prepare('SELECT value FROM config WHERE key = ?'),
        setConfig: this._db.prepare(
            'INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)'
        ),
        delConfig: this._db.prepare('DELETE FROM config WHERE key = ?')
    };
};

/**
 * Get a file entry by path.
 * @method get
 * @param  {String} filePath
 * @return {Object|null}  { path, cid, mtime, size, version, chunks }
 */
Index.prototype.get = function get(filePath) {
    var row = this._stmts.get.get(filePath);
    if (!row) { return null; }
    row.chunks = JSON.parse(row.chunks);
    return row;
};

/**
 * Insert or update a file entry.
 * @method put
 * @param  {String} filePath
 * @param  {Object} entry  { cid, mtime, size, version?, chunks, editorManaged? }
 */
Index.prototype.put = function put(filePath, entry) {
    this._stmts.put.run({
        path:    filePath,
        cid:     entry.cid,
        mtime:   entry.mtime,
        size:    entry.size,
        version: entry.version || 1,
        chunks:  JSON.stringify(entry.chunks || []),
        editorManaged: entry.editorManaged ? 1 : 0
    });
};

/**
 * Mark a file as editor-managed (Yjs CRDT handles conflict resolution).
 * @method setEditorManaged
 * @param  {String}  filePath
 * @param  {Boolean} managed  true to mark, false/null to unmark
 */
Index.prototype.setEditorManaged = function setEditorManaged(filePath, managed) {
    this._stmts.setEditorManaged.run(managed ? 1 : 0, filePath);
};

/**
 * Check if a file is editor-managed.
 * @method getEditorManaged
 * @param  {String} filePath
 * @return {Boolean}
 */
Index.prototype.getEditorManaged = function getEditorManaged(filePath) {
    var row = this._stmts.get.get(filePath);
    return row ? !!row.editorManaged : false;
};

/**
 * Remove a file entry.
 * @method remove
 * @param  {String} filePath
 * @return {Boolean}  True if a row was deleted
 */
Index.prototype.remove = function remove(filePath) {
    var info = this._stmts.remove.run(filePath);
    return info.changes > 0;
};

/**
 * Check if a path exists in the index.
 * @method has
 * @param  {String} filePath
 * @return {Boolean}
 */
Index.prototype.has = function has(filePath) {
    return !!this._stmts.has.get(filePath);
};

/**
 * List all file entries under a path prefix.
 * Pass '' or '/' to list everything.
 * @method list
 * @param  {String} [prefix='']
 * @return {Array}  Array of { path, cid, mtime, size, version, chunks }
 */
Index.prototype.list = function list(prefix) {
    var pattern = (prefix || '') + '%';
    var rows = this._stmts.list.all(pattern);
    for (var i = 0; i < rows.length; i++) {
        rows[i].chunks = JSON.parse(rows[i].chunks);
    }
    return rows;
};

/**
 * Compare an array of filesystem entries against the index to find changes.
 * Each entry must have { path, mtime, size }.
 *
 * Returns { added, modified, removed } arrays of paths.
 *   - added:    path exists in entries but not in the index
 *   - modified: path exists in both but mtime or size differs
 *   - removed:  path exists in the index but not in entries
 *
 * @method diff
 * @param  {Array} entries  Array of { path, mtime, size }
 * @return {Object}  { added: String[], modified: String[], removed: String[] }
 */
Index.prototype.diff = function diff(entries) {
    var entryMap = Object.create(null);
    for (var i = 0; i < entries.length; i++) {
        entryMap[entries[i].path] = entries[i];
    }

    var indexed = this._stmts.all.all();
    var indexMap = Object.create(null);
    for (var j = 0; j < indexed.length; j++) {
        indexMap[indexed[j].path] = indexed[j];
    }

    var added    = [];
    var modified = [];
    var removed  = [];

    // Check entries against index
    var paths = Object.keys(entryMap);
    for (var k = 0; k < paths.length; k++) {
        var p = paths[k];
        var e = entryMap[p];
        var ix = indexMap[p];
        if (!ix) {
            added.push(p);
        } else if (e.mtime !== ix.mtime || e.size !== ix.size) {
            modified.push(p);
        }
    }

    // Check index for removed
    var indexPaths = Object.keys(indexMap);
    for (var m = 0; m < indexPaths.length; m++) {
        if (!entryMap[indexPaths[m]]) {
            removed.push(indexPaths[m]);
        }
    }

    return { added: added, modified: modified, removed: removed };
};

// ─── Config helpers ──────────────────────────────────────────────────────────

/**
 * Get a config value.
 * @method getConfig
 * @param  {String} key
 * @return {String|null}
 */
Index.prototype.getConfig = function getConfig(key) {
    var row = this._stmts.getConfig.get(key);
    return row ? row.value : null;
};

/**
 * Set a config value.
 * @method setConfig
 * @param  {String} key
 * @param  {String} value
 */
Index.prototype.setConfig = function setConfig(key, value) {
    this._stmts.setConfig.run(key, value);
};

/**
 * Delete a config value.
 * @method deleteConfig
 * @param  {String} key
 */
Index.prototype.deleteConfig = function deleteConfig(key) {
    this._stmts.delConfig.run(key);
};

/**
 * Close the database connection.
 * @method close
 */
Index.prototype.close = function close() {
    if (this._db) {
        this._db.close();
        this._db = null;
    }
};

module.exports = Index;
