'use strict';
/**
 * Safecloud Editors — Archive Adapter
 *
 * Bridges the Console's archive API with Editors.  Opens files from
 * .safecloud archives for editing and saves changes back through
 * the CDC → encrypt → upload pipeline.
 *
 * Usage:
 *   var adapter = new ArchiveAdapter({
 *     archiveManager: manager,
 *     sharedFolder:   sf,
 *     jets:           jetsClient,
 *     cdc:            cdcModule
 *   });
 *
 *   adapter.openFile('/vol/backup.safecloud', 'docs/readme.md')
 *     .then(function (result) {
 *       // result.content — Buffer with decrypted file
 *       // result.format  — 'text', 'code', 'docx', etc.
 *       // result.size    — byte count
 *     });
 *
 * @module Safecloud/Editors/ArchiveAdapter
 */

var path = require('path');

// ─── Format detection ───────────────────────────────────────────────────────

var FORMAT_MAP = {
    // Text
    '.md':    'text',
    '.txt':   'text',
    '.log':   'text',
    '.rst':   'text',

    // HTML
    '.html':  'html',
    '.htm':   'html',

    // JSON
    '.json':  'json',

    // Code
    '.js':    'code',
    '.ts':    'code',
    '.jsx':   'code',
    '.tsx':   'code',
    '.py':    'code',
    '.rb':    'code',
    '.php':   'code',
    '.java':  'code',
    '.c':     'code',
    '.cpp':   'code',
    '.h':     'code',
    '.hpp':   'code',
    '.css':   'code',
    '.scss':  'code',
    '.less':  'code',
    '.sass':  'code',
    '.go':    'code',
    '.rs':    'code',
    '.swift': 'code',
    '.kt':    'code',
    '.sh':    'code',
    '.bash':  'code',
    '.zsh':   'code',
    '.yaml':  'code',
    '.yml':   'code',
    '.toml':  'code',
    '.xml':   'code',
    '.sql':   'code',
    '.r':     'code',
    '.lua':   'code',

    // Office
    '.docx':  'docx',
    '.xlsx':  'xlsx',
    '.pptx':  'pptx',

    // PDF
    '.pdf':   'pdf',

    // Images
    '.jpg':   'image',
    '.jpeg':  'image',
    '.png':   'image',
    '.gif':   'image',
    '.webp':  'image',
    '.svg':   'image',
    '.bmp':   'image',
    '.ico':   'image',

    // Video
    '.mp4':   'video',
    '.webm':  'video',
    '.mov':   'video',
    '.avi':   'video',
    '.mkv':   'video',

    // Audio
    '.mp3':   'audio',
    '.wav':   'audio',
    '.ogg':   'audio',
    '.flac':  'audio',
    '.aac':   'audio',
    '.m4a':   'audio'
};

var EDITABLE_FORMATS = ['text', 'html', 'json', 'code', 'docx', 'xlsx', 'pptx'];

// ─── ArchiveAdapter ─────────────────────────────────────────────────────────

/**
 * @class ArchiveAdapter
 *
 * @param {Object} options
 * @param {Object} options.archiveManager  Archive.Manager instance
 * @param {Object} options.sharedFolder    SharedFolder instance (encrypt/decrypt/deriveKey)
 * @param {Object} options.jets            Jets transport (put/get)
 * @param {Object} options.cdc             CDC module (split)
 */
function ArchiveAdapter(options) {
    if (!options) {
        throw new Error('ArchiveAdapter: options required');
    }
    if (!options.archiveManager) {
        throw new Error('ArchiveAdapter: archiveManager is required');
    }
    if (!options.sharedFolder) {
        throw new Error('ArchiveAdapter: sharedFolder is required');
    }
    if (!options.jets) {
        throw new Error('ArchiveAdapter: jets is required');
    }
    if (!options.cdc) {
        throw new Error('ArchiveAdapter: cdc is required');
    }

    this.archiveManager = options.archiveManager;
    this.sharedFolder   = options.sharedFolder;
    this.jets           = options.jets;
    this.cdc            = options.cdc;
}

/**
 * Detect the format category from a file path's extension.
 *
 * @method detectFormat
 * @param  {String} filePath
 * @return {String}  One of: text, html, json, code, docx, xlsx, pptx,
 *                   pdf, image, video, audio, binary
 */
ArchiveAdapter.prototype.detectFormat = function detectFormat(filePath) {
    var ext = path.extname(filePath).toLowerCase();
    return FORMAT_MAP[ext] || 'binary';
};

/**
 * List formats that Editors can open for editing.
 *
 * @method listEditableFormats
 * @return {Array<String>}
 */
ArchiveAdapter.prototype.listEditableFormats = function listEditableFormats() {
    return EDITABLE_FORMATS.slice();
};

/**
 * Check whether a file can be opened in Editors.
 *
 * @method isEditable
 * @param  {String} filePath
 * @return {Boolean}
 */
ArchiveAdapter.prototype.isEditable = function isEditable(filePath) {
    var fmt = this.detectFormat(filePath);
    return EDITABLE_FORMATS.indexOf(fmt) !== -1;
};

/**
 * Open a file from a .safecloud archive for editing.
 *
 * 1. Opens the archive via archiveManager
 * 2. Finds the file node in the manifest
 * 3. Fetches and decrypts each chunk
 * 4. Concatenates into a single Buffer
 * 5. Detects format from extension
 *
 * @method openFile
 * @param  {String} archivePath  Path to the .safecloud archive file
 * @param  {String} filePath     Relative path within the archive
 * @return {Promise<Object>}  { content: Buffer, format: String, size: Number, mtime: Number }
 */
ArchiveAdapter.prototype.openFile = function openFile(archivePath, filePath) {
    var self = this;

    return Promise.resolve().then(function () {
        // Open the archive and get its manifest
        var archive = self.archiveManager.open(archivePath);
        if (!archive) {
            throw new Error('ArchiveAdapter: cannot open archive at ' + archivePath);
        }

        var manifest = archive.manifest || archive;
        var node = null;

        // Find the file node — support both resolve() method and direct tree walk
        if (typeof manifest.resolve === 'function') {
            node = manifest.resolve(filePath);
        } else if (manifest.tree && typeof manifest.tree === 'function') {
            var tree = manifest.tree();
            node = _findNode(tree, filePath);
        } else {
            node = _findNode(manifest, filePath);
        }

        if (!node) {
            throw new Error('ArchiveAdapter: file not found in archive: ' + filePath);
        }

        if (!node.chunks || !node.chunks.length) {
            // Empty file
            return {
                content: Buffer.alloc(0),
                format:  self.detectFormat(filePath),
                size:    0,
                mtime:   node.mtime || Date.now()
            };
        }

        // Fetch and decrypt each chunk
        var fileKey = self.sharedFolder.deriveKey(filePath);
        var chunkPromises = node.chunks.map(function (chunk, i) {
            var chunkCid = typeof chunk === 'string' ? chunk : chunk.cid;
            var ck = self.sharedFolder.deriveChunkKey(fileKey, i);
            return self.jets.get(chunkCid).then(function (encrypted) {
                if (!encrypted) {
                    throw new Error('ArchiveAdapter: chunk not found: ' + chunkCid);
                }
                return self.sharedFolder.decrypt(encrypted, ck.key, ck.iv);
            });
        });

        return Promise.all(chunkPromises).then(function (decrypted) {
            var totalSize = 0;
            for (var i = 0; i < decrypted.length; i++) {
                totalSize += decrypted[i].length;
            }
            var content = Buffer.concat(decrypted, totalSize);

            return {
                content: content,
                format:  self.detectFormat(filePath),
                size:    totalSize,
                mtime:   node.mtime || Date.now()
            };
        });
    });
};

/**
 * Save a file back to a .safecloud archive.
 *
 * 1. Split content with CDC
 * 2. Encrypt each chunk
 * 3. Upload chunks via jets
 * 4. Update the manifest node
 *
 * @method saveFile
 * @param  {String} archivePath  Path to the .safecloud archive file
 * @param  {String} filePath     Relative path within the archive
 * @param  {Buffer} content      File content to save
 * @return {Promise<Object>}  { chunkCount: Number, size: Number, chunks: Array<String> }
 */
ArchiveAdapter.prototype.saveFile = function saveFile(archivePath, filePath, content) {
    var self = this;

    return Promise.resolve().then(function () {
        if (!Buffer.isBuffer(content)) {
            content = Buffer.from(content);
        }

        // Split with CDC
        var rawChunks = self.cdc.split(content);
        var fileKey = self.sharedFolder.deriveKey(filePath);
        var chunkCids = [];

        // Encrypt and upload each chunk
        var uploadPromises = rawChunks.map(function (chunk, i) {
            var ck = self.sharedFolder.deriveChunkKey(fileKey, i);
            var data = chunk.data || chunk;
            var encrypted = self.sharedFolder.encrypt(data, ck.key, ck.iv);
            return self.jets.put(encrypted).then(function (cid) {
                chunkCids[i] = cid;
            });
        });

        return Promise.all(uploadPromises).then(function () {
            // Update the archive manifest
            var archive = self.archiveManager.open(archivePath);
            if (archive && typeof archive.updateFile === 'function') {
                archive.updateFile(filePath, {
                    chunks: chunkCids,
                    size:   content.length,
                    mtime:  Date.now()
                });
            }

            return {
                chunkCount: chunkCids.length,
                size:       content.length,
                chunks:     chunkCids
            };
        });
    });
};

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Walk a manifest tree to find a node by path.
 * @private
 */
function _findNode(tree, filePath) {
    if (!tree) { return null; }
    var parts = filePath.replace(/^\/+/, '').split('/');
    var node = tree;

    for (var i = 0; i < parts.length; i++) {
        if (!node.children) { return null; }
        var target = (i < parts.length - 1) ? parts[i] + '/' : parts[i];
        var found = null;
        for (var c = 0; c < node.children.length; c++) {
            if (node.children[c].name === target) {
                found = node.children[c];
                break;
            }
        }
        if (!found) { return null; }
        node = found;
    }

    return node;
}

// Also expose as static
ArchiveAdapter.detectFormat = function detectFormat(filePath) {
    var ext = path.extname(filePath).toLowerCase();
    return FORMAT_MAP[ext] || 'binary';
};

ArchiveAdapter.isEditable = function isEditable(filePath) {
    return EDITABLE_FORMATS.indexOf(ArchiveAdapter.detectFormat(filePath)) !== -1;
};

ArchiveAdapter.listEditableFormats = function listEditableFormats() {
    return EDITABLE_FORMATS.slice();
};

module.exports = ArchiveAdapter;
