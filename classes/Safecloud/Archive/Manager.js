'use strict';
/**
 * Safecloud Archive Manager
 *
 * High-level operations on .safecloud archive files:
 * create, open, merge, slice, prune, verify, stats, diff, compact, setMeta.
 *
 * Builds on the low-level Storage/Archive.js format (v2):
 *   Plaintext preamble → encrypted chunks → zlib tree descriptor → 32-byte footer (SFCL).
 *
 * @module Safecloud/Archive/Manager
 */

var fs     = require('fs');
var path   = require('path');
var zlib   = require('zlib');
var crypto = require('crypto');

var MAGIC       = Buffer.from('SFCL');
var VERSION     = 2;
var FOOTER_SIZE = 32;
var PREAMBLE    = 'This is an encrypted Safecloud archive.\n'
               + 'Install Safecloud from https://github.com/Safebots/Safecloud to open it.\n'
               + '─────────────────────────────────────────\n';

// ─── Helpers ────────────────────────────────────────────────────────────────

function readUint48(buf, offset) {
    return buf.readUIntBE(offset, 6);
}

function writeUint48(buf, value, offset) {
    buf.writeUIntBE(value, offset, 6);
}

function writeFooter(treeOffset, treeSize, chunkCount) {
    var footer = Buffer.alloc(FOOTER_SIZE);
    writeUint48(footer, treeOffset, 0);
    writeUint48(footer, treeSize, 6);
    footer.writeUInt32BE(chunkCount, 12);
    footer.writeUInt16BE(VERSION, 16);
    MAGIC.copy(footer, FOOTER_SIZE - 4);
    return footer;
}

function readFooter(buf) {
    // Support both canonical end-aligned v2 layout (safecloud-pack / Storage/Archive.js:
    // treeOffset@-22, treeSize@-16, chunkCount@-10, version@-6, magic@-4) and legacy
    // start-aligned layout (treeOffset@0, treeSize@6, chunkCount@12, version@16, magic@-4).
    var endVersion = buf.readUInt16BE(FOOTER_SIZE - 6);
    if (endVersion === VERSION) {
        return {
            treeOffset: readUint48(buf, FOOTER_SIZE - 22),
            treeSize:   readUint48(buf, FOOTER_SIZE - 16),
            chunkCount: buf.readUInt32BE(FOOTER_SIZE - 10),
            version:    endVersion,
            magic:      buf.slice(FOOTER_SIZE - 4)
        };
    }
    return {
        treeOffset: readUint48(buf, 0),
        treeSize:   readUint48(buf, 6),
        chunkCount: buf.readUInt32BE(12),
        version:    buf.readUInt16BE(16),
        magic:      buf.slice(FOOTER_SIZE - 4)
    };
}

function deflateSync(data) {
    return zlib.deflateSync(data);
}

function inflateSync(data) {
    return zlib.inflateSync(data);
}

function walkCids(node, out) {
    if (node.chunks) {
        for (var i = 0; i < node.chunks.length; i++) {
            out.push(node.chunks[i].cid);
        }
    }
    if (node.children) {
        for (var j = 0; j < node.children.length; j++) {
            walkCids(node.children[j], out);
        }
    }
}

function walkChunks(node, out) {
    if (node.chunks) {
        for (var i = 0; i < node.chunks.length; i++) {
            out.push(node.chunks[i]);
        }
    }
    if (node.children) {
        for (var j = 0; j < node.children.length; j++) {
            walkChunks(node.children[j], out);
        }
    }
}

function treeDepth(node) {
    if (!node.children || node.children.length === 0) return 0;
    var max = 0;
    for (var i = 0; i < node.children.length; i++) {
        var d = treeDepth(node.children[i]);
        if (d > max) max = d;
    }
    return max + 1;
}

function findNodeByCid(node, cid) {
    if (node.cid === cid) return node;
    if (node.children) {
        for (var i = 0; i < node.children.length; i++) {
            var found = findNodeByCid(node.children[i], cid);
            if (found) return found;
        }
    }
    return null;
}

function cloneNode(node) {
    var n = {
        name: node.name,
        cid: node.cid,
        size: node.size,
        chunkCount: node.chunkCount,
        offset: node.offset,
        length: node.length
    };
    if (node.chunks) {
        n.chunks = node.chunks.map(function (c) {
            return { cid: c.cid, offset: c.offset, size: c.size };
        });
    }
    if (node.children) {
        n.children = node.children.map(cloneNode);
    }
    if (node.meta) {
        n.meta = JSON.parse(JSON.stringify(node.meta));
    }
    return n;
}

function rebaseOffsets(node, baseOffset) {
    var current = baseOffset;
    if (node.chunks) {
        for (var i = 0; i < node.chunks.length; i++) {
            node.chunks[i].offset = current;
            current += node.chunks[i].size;
        }
    }
    node.offset = baseOffset;
    if (node.children) {
        for (var j = 0; j < node.children.length; j++) {
            current = rebaseOffsets(node.children[j], current);
        }
    }
    node.length = current - baseOffset;
    return current;
}

function pruneTree(node, keepSet) {
    if (node.chunks) {
        node.chunks = node.chunks.filter(function (c) {
            return keepSet.has(c.cid);
        });
        node.chunkCount = node.chunks.length;
        node.size = 0;
        for (var i = 0; i < node.chunks.length; i++) {
            node.size += node.chunks[i].size;
        }
    }
    if (node.children) {
        for (var j = 0; j < node.children.length; j++) {
            pruneTree(node.children[j], keepSet);
        }
        node.children = node.children.filter(function (child) {
            if (child.chunks) return child.chunks.length > 0;
            if (child.children) return child.children.length > 0;
            return false;
        });
    }
}

// ─── Manager ────────────────────────────────────────────────────────────────

var Manager = {};

/**
 * Create a new .safecloud archive with a plaintext preamble,
 * an empty tree descriptor, and an SFCL footer.
 *
 * @param {string} archivePath
 * @param {Object} [opts]
 * @param {string} [opts.name]
 * @param {string[]} [opts.folders]
 * @param {string} [opts.keyFingerprint]
 * @returns {{ path: string, tree: Object }}
 */
Manager.create = function (archivePath, opts) {
    opts = opts || {};
    var tree = {
        name: '/',
        cid: null,
        size: 0,
        chunkCount: 0,
        offset: 0,
        length: 0,
        children: [],
        meta: {
            name: opts.name || path.basename(archivePath, '.safecloud'),
            folders: opts.folders || [],
            keyFingerprint: opts.keyFingerprint || null,
            createdAt: new Date().toISOString()
        }
    };

    var preambleBuf = Buffer.from(PREAMBLE, 'utf8');
    var treeJson = Buffer.from(JSON.stringify(tree), 'utf8');
    var treeCompressed = deflateSync(treeJson);

    var treeOffset = preambleBuf.length; // no chunks yet
    var footer = writeFooter(treeOffset, treeCompressed.length, 0);

    var fd = fs.openSync(archivePath, 'w');
    fs.writeSync(fd, preambleBuf, 0, preambleBuf.length, 0);
    fs.writeSync(fd, treeCompressed, 0, treeCompressed.length, preambleBuf.length);
    fs.writeSync(fd, footer, 0, FOOTER_SIZE, preambleBuf.length + treeCompressed.length);
    fs.closeSync(fd);

    return { path: archivePath, tree: tree };
};

/**
 * Open an existing .safecloud archive.
 * Reads the SFCL footer from the end, then the zlib tree descriptor.
 *
 * @param {string} archivePath
 * @returns {{ path: string, tree: Object, chunkCount: number, footer: Object }}
 */
Manager.open = function (archivePath) {
    var stat = fs.statSync(archivePath);
    if (stat.size < FOOTER_SIZE) {
        throw new Error('Archive too small: ' + archivePath);
    }

    var fd = fs.openSync(archivePath, 'r');
    var footerBuf = Buffer.alloc(FOOTER_SIZE);
    fs.readSync(fd, footerBuf, 0, FOOTER_SIZE, stat.size - FOOTER_SIZE);

    // Verify magic
    var magicSlice = footerBuf.slice(FOOTER_SIZE - 4);
    if (!magicSlice.equals(MAGIC)) {
        fs.closeSync(fd);
        throw new Error('Not a valid .safecloud archive (bad magic): ' + archivePath);
    }

    var footer = readFooter(footerBuf);
    if (footer.version !== VERSION) {
        fs.closeSync(fd);
        throw new Error('Unsupported archive version: ' + footer.version);
    }

    // Read tree descriptor
    var treeBuf = Buffer.alloc(footer.treeSize);
    fs.readSync(fd, treeBuf, 0, footer.treeSize, footer.treeOffset);
    fs.closeSync(fd);

    var treeJson = inflateSync(treeBuf);
    var tree = JSON.parse(treeJson.toString('utf8'));

    return {
        path: archivePath,
        tree: tree,
        chunkCount: footer.chunkCount,
        footer: footer
    };
};

/**
 * Merge two archives into a destination, deduplicating by CID.
 *
 * @param {string} pathA
 * @param {string} pathB
 * @param {string} destPath
 * @returns {{ path: string, chunkCount: number, deduped: number }}
 */
Manager.merge = function (pathA, pathB, destPath) {
    var a = Manager.open(pathA);
    var b = Manager.open(pathB);

    // Collect all chunks from both archives
    var chunksA = [];
    walkChunks(a.tree, chunksA);
    var chunksB = [];
    walkChunks(b.tree, chunksB);

    // Dedup: keep track of seen CIDs
    var seen = {};
    var allChunks = [];
    var deduped = 0;

    function addChunks(chunks, archivePath) {
        for (var i = 0; i < chunks.length; i++) {
            if (seen[chunks[i].cid]) {
                deduped++;
                continue;
            }
            seen[chunks[i].cid] = true;
            allChunks.push({
                cid: chunks[i].cid,
                size: chunks[i].size,
                sourcePath: archivePath,
                sourceOffset: chunks[i].offset
            });
        }
    }

    addChunks(chunksA, pathA);
    addChunks(chunksB, pathB);

    // Write merged archive
    var preambleBuf = Buffer.from(PREAMBLE, 'utf8');
    var fd = fs.openSync(destPath, 'w');
    fs.writeSync(fd, preambleBuf, 0, preambleBuf.length, 0);

    var offset = preambleBuf.length;
    var cidMap = {};

    for (var i = 0; i < allChunks.length; i++) {
        var c = allChunks[i];
        var buf = Buffer.alloc(c.size);
        var srcFd = fs.openSync(c.sourcePath, 'r');
        fs.readSync(srcFd, buf, 0, c.size, c.sourceOffset);
        fs.closeSync(srcFd);

        fs.writeSync(fd, buf, 0, buf.length, offset);
        cidMap[c.cid] = { offset: offset, size: c.size };
        offset += c.size;
    }

    // Build merged tree
    var mergedTree = cloneNode(a.tree);
    // Add children from B that aren't in A
    if (b.tree.children) {
        if (!mergedTree.children) mergedTree.children = [];
        var aNames = {};
        mergedTree.children.forEach(function (c) { aNames[c.name] = true; });
        b.tree.children.forEach(function (c) {
            if (!aNames[c.name]) {
                mergedTree.children.push(cloneNode(c));
            }
        });
    }

    // Rebase offsets
    rebaseOffsets(mergedTree, preambleBuf.length);

    // Update offsets to match actual written positions
    _remapOffsets(mergedTree, cidMap);

    var treeJson = Buffer.from(JSON.stringify(mergedTree), 'utf8');
    var treeCompressed = deflateSync(treeJson);

    fs.writeSync(fd, treeCompressed, 0, treeCompressed.length, offset);
    var footer = writeFooter(offset, treeCompressed.length, allChunks.length);
    fs.writeSync(fd, footer, 0, FOOTER_SIZE, offset + treeCompressed.length);
    fs.closeSync(fd);

    return { path: destPath, chunkCount: allChunks.length, deduped: deduped };
};

function _remapOffsets(node, cidMap) {
    if (node.chunks) {
        for (var i = 0; i < node.chunks.length; i++) {
            var entry = cidMap[node.chunks[i].cid];
            if (entry) {
                node.chunks[i].offset = entry.offset;
                node.chunks[i].size = entry.size;
            }
        }
    }
    if (node.children) {
        for (var j = 0; j < node.children.length; j++) {
            _remapOffsets(node.children[j], cidMap);
        }
    }
}

/**
 * Extract a subtree by CID into a new archive.
 *
 * @param {string} archivePath
 * @param {string} subtreeCid
 * @param {string} destPath
 * @returns {{ path: string, chunkCount: number }}
 */
Manager.slice = function (archivePath, subtreeCid, destPath) {
    var archive = Manager.open(archivePath);
    var subtree = findNodeByCid(archive.tree, subtreeCid);
    if (!subtree) {
        throw new Error('Subtree CID not found: ' + subtreeCid);
    }

    var chunks = [];
    walkChunks(subtree, chunks);

    var preambleBuf = Buffer.from(PREAMBLE, 'utf8');
    var fd = fs.openSync(destPath, 'w');
    fs.writeSync(fd, preambleBuf, 0, preambleBuf.length, 0);

    var offset = preambleBuf.length;
    var cidMap = {};
    var srcFd = fs.openSync(archivePath, 'r');

    for (var i = 0; i < chunks.length; i++) {
        var buf = Buffer.alloc(chunks[i].size);
        fs.readSync(srcFd, buf, 0, chunks[i].size, chunks[i].offset);
        fs.writeSync(fd, buf, 0, buf.length, offset);
        cidMap[chunks[i].cid] = { offset: offset, size: chunks[i].size };
        offset += chunks[i].size;
    }
    fs.closeSync(srcFd);

    var newTree = cloneNode(subtree);
    _remapOffsets(newTree, cidMap);

    var treeJson = Buffer.from(JSON.stringify(newTree), 'utf8');
    var treeCompressed = deflateSync(treeJson);

    fs.writeSync(fd, treeCompressed, 0, treeCompressed.length, offset);
    var footer = writeFooter(offset, treeCompressed.length, chunks.length);
    fs.writeSync(fd, footer, 0, FOOTER_SIZE, offset + treeCompressed.length);
    fs.closeSync(fd);

    return { path: destPath, chunkCount: chunks.length };
};

/**
 * Remove chunks whose CIDs are not in keepCids.
 * Rewrites the archive in place (via temp file).
 *
 * @param {string} archivePath
 * @param {string[]} keepCids
 * @returns {{ kept: number, removed: number }}
 */
Manager.prune = function (archivePath, keepCids) {
    var archive = Manager.open(archivePath);
    var keepSet = new Set(keepCids);

    var allChunks = [];
    walkChunks(archive.tree, allChunks);

    var kept = [];
    var removed = 0;
    for (var i = 0; i < allChunks.length; i++) {
        if (keepSet.has(allChunks[i].cid)) {
            kept.push(allChunks[i]);
        } else {
            removed++;
        }
    }

    // Clone tree and prune it
    var newTree = cloneNode(archive.tree);
    pruneTree(newTree, keepSet);

    // Rewrite to temp file
    var tmpPath = archivePath + '.tmp';
    var preambleBuf = Buffer.from(PREAMBLE, 'utf8');
    var fd = fs.openSync(tmpPath, 'w');
    fs.writeSync(fd, preambleBuf, 0, preambleBuf.length, 0);

    var offset = preambleBuf.length;
    var cidMap = {};
    var srcFd = fs.openSync(archivePath, 'r');

    for (var j = 0; j < kept.length; j++) {
        var buf = Buffer.alloc(kept[j].size);
        fs.readSync(srcFd, buf, 0, kept[j].size, kept[j].offset);
        fs.writeSync(fd, buf, 0, buf.length, offset);
        cidMap[kept[j].cid] = { offset: offset, size: kept[j].size };
        offset += kept[j].size;
    }
    fs.closeSync(srcFd);

    _remapOffsets(newTree, cidMap);

    var treeJson = Buffer.from(JSON.stringify(newTree), 'utf8');
    var treeCompressed = deflateSync(treeJson);

    fs.writeSync(fd, treeCompressed, 0, treeCompressed.length, offset);
    var footer = writeFooter(offset, treeCompressed.length, kept.length);
    fs.writeSync(fd, footer, 0, FOOTER_SIZE, offset + treeCompressed.length);
    fs.closeSync(fd);

    // Replace original
    fs.renameSync(tmpPath, archivePath);

    return { kept: kept.length, removed: removed };
};

/**
 * Walk the tree and verify every chunk CID matches its SHA-256 content hash.
 *
 * @param {string} archivePath
 * @returns {{ valid: boolean, total: number, failed: string[] }}
 */
Manager.verify = function (archivePath) {
    var archive = Manager.open(archivePath);
    var chunks = [];
    walkChunks(archive.tree, chunks);

    var fd = fs.openSync(archivePath, 'r');
    var failed = [];

    for (var i = 0; i < chunks.length; i++) {
        var buf = Buffer.alloc(chunks[i].size);
        fs.readSync(fd, buf, 0, chunks[i].size, chunks[i].offset);
        var hash = crypto.createHash('sha256').update(buf).digest('hex');
        if (hash !== chunks[i].cid) {
            failed.push(chunks[i].cid);
        }
    }
    fs.closeSync(fd);

    return {
        valid: failed.length === 0,
        total: chunks.length,
        failed: failed
    };
};

/**
 * Get statistics about an archive.
 *
 * @param {string} archivePath
 * @returns {{ name: string, totalSize: number, chunkCount: number, uniqueCids: number, dedupRatio: number, treeDepth: number }}
 */
Manager.stats = function (archivePath) {
    var archive = Manager.open(archivePath);
    var chunks = [];
    walkChunks(archive.tree, chunks);

    var uniqueCids = {};
    var totalSize = 0;
    for (var i = 0; i < chunks.length; i++) {
        uniqueCids[chunks[i].cid] = true;
        totalSize += chunks[i].size;
    }

    var uniqueCount = Object.keys(uniqueCids).length;
    var dedupRatio = chunks.length > 0
        ? 1 - (uniqueCount / chunks.length)
        : 0;

    return {
        name: (archive.tree.meta && archive.tree.meta.name) || path.basename(archivePath, '.safecloud'),
        totalSize: totalSize,
        fileSize: fs.statSync(archivePath).size,
        chunkCount: chunks.length,
        uniqueCids: uniqueCount,
        dedupRatio: dedupRatio,
        treeDepth: treeDepth(archive.tree)
    };
};

/**
 * Diff two archives. Returns CIDs in A but not B, and vice versa.
 *
 * @param {string} pathA
 * @param {string} pathB
 * @returns {{ onlyInA: string[], onlyInB: string[], common: string[] }}
 */
Manager.diff = function (pathA, pathB) {
    var a = Manager.open(pathA);
    var b = Manager.open(pathB);

    var cidsA = [];
    walkCids(a.tree, cidsA);
    var cidsB = [];
    walkCids(b.tree, cidsB);

    var setA = new Set(cidsA);
    var setB = new Set(cidsB);

    var onlyInA = cidsA.filter(function (c) { return !setB.has(c); });
    var onlyInB = cidsB.filter(function (c) { return !setA.has(c); });
    var common  = cidsA.filter(function (c) { return setB.has(c); });

    return { onlyInA: onlyInA, onlyInB: onlyInB, common: common };
};

/**
 * Rewrite the archive without gaps left by pruned chunks.
 * Equivalent to prune with all existing CIDs as keepCids.
 *
 * @param {string} archivePath
 * @returns {{ chunkCount: number, savedBytes: number }}
 */
Manager.compact = function (archivePath) {
    var archive = Manager.open(archivePath);
    var chunks = [];
    walkChunks(archive.tree, chunks);

    var allCids = chunks.map(function (c) { return c.cid; });
    var sizeBefore = fs.statSync(archivePath).size;

    Manager.prune(archivePath, allCids);

    var sizeAfter = fs.statSync(archivePath).size;

    return {
        chunkCount: allCids.length,
        savedBytes: sizeBefore - sizeAfter
    };
};

/**
 * Update the archive's metadata (name, description, folder associations).
 *
 * @param {string} archivePath
 * @param {Object} meta
 */
Manager.setMeta = function (archivePath, meta) {
    var archive = Manager.open(archivePath);

    if (!archive.tree.meta) archive.tree.meta = {};
    var keys = Object.keys(meta);
    for (var i = 0; i < keys.length; i++) {
        archive.tree.meta[keys[i]] = meta[keys[i]];
    }

    // Rewrite just the tree descriptor and footer (chunks unchanged)
    var stat = fs.statSync(archivePath);
    var treeOffset = archive.footer.treeOffset;

    var treeJson = Buffer.from(JSON.stringify(archive.tree), 'utf8');
    var treeCompressed = deflateSync(treeJson);

    // Truncate the file at treeOffset, write new tree + footer
    var fd = fs.openSync(archivePath, 'r+');
    fs.ftruncateSync(fd, treeOffset);
    fs.writeSync(fd, treeCompressed, 0, treeCompressed.length, treeOffset);
    var footer = writeFooter(treeOffset, treeCompressed.length, archive.chunkCount);
    fs.writeSync(fd, footer, 0, FOOTER_SIZE, treeOffset + treeCompressed.length);
    fs.closeSync(fd);
};

/**
 * List .safecloud archive files in a directory.
 * Returns basic metadata for each archive without decrypting.
 *
 * @param {string} directory
 * @returns {Array<{ path: string, name: string, size: number, version: number, chunkCount: number, createdAt: string|null }>}
 */
Manager.listArchives = function (directory) {
    var results = [];
    var entries;
    try {
        entries = fs.readdirSync(directory);
    } catch (e) {
        return results;
    }

    for (var i = 0; i < entries.length; i++) {
        if (path.extname(entries[i]).toLowerCase() !== '.safecloud') {
            continue;
        }
        var fullPath = path.join(directory, entries[i]);
        try {
            var info = Manager.getArchiveInfo(fullPath);
            results.push(info);
        } catch (e) {
            // Skip invalid archives
        }
    }
    return results;
};

/**
 * Get metadata about an archive without decrypting its contents.
 * Reads the footer and tree descriptor to extract name, version,
 * chunk count, and creation date.
 *
 * @param {string} archivePath
 * @returns {{ path: string, name: string, size: number, version: number, chunkCount: number, createdAt: string|null, treeDepth: number }}
 */
Manager.getArchiveInfo = function (archivePath) {
    var stat = fs.statSync(archivePath);
    if (stat.size < FOOTER_SIZE) {
        throw new Error('Archive too small: ' + archivePath);
    }

    var fd = fs.openSync(archivePath, 'r');
    var footerBuf = Buffer.alloc(FOOTER_SIZE);
    fs.readSync(fd, footerBuf, 0, FOOTER_SIZE, stat.size - FOOTER_SIZE);

    var magicSlice = footerBuf.slice(FOOTER_SIZE - 4);
    if (!magicSlice.equals(MAGIC)) {
        fs.closeSync(fd);
        throw new Error('Not a valid .safecloud archive: ' + archivePath);
    }

    var footer = readFooter(footerBuf);

    // Read tree to extract metadata
    var treeBuf = Buffer.alloc(footer.treeSize);
    fs.readSync(fd, treeBuf, 0, footer.treeSize, footer.treeOffset);
    fs.closeSync(fd);

    var treeJson = inflateSync(treeBuf);
    var tree = JSON.parse(treeJson.toString('utf8'));

    var meta = tree.meta || {};
    return {
        path:       archivePath,
        name:       meta.name || path.basename(archivePath, '.safecloud'),
        size:       stat.size,
        version:    footer.version,
        chunkCount: footer.chunkCount,
        createdAt:  meta.createdAt || null,
        treeDepth:  treeDepth(tree)
    };
};

/**
 * Delete an archive file. Requires explicit confirmation.
 *
 * @param {string} archivePath
 * @param {Object} [opts]
 * @param {boolean} [opts.confirmed]  Must be true to actually delete
 * @returns {{ deleted: boolean, path: string }}
 */
Manager.deleteArchive = function (archivePath, opts) {
    opts = opts || {};
    if (!opts.confirmed) {
        throw new Error('Deletion requires opts.confirmed = true');
    }

    // Verify it is actually a .safecloud file before deleting
    if (path.extname(archivePath).toLowerCase() !== '.safecloud') {
        throw new Error('Not a .safecloud file: ' + archivePath);
    }

    // Verify magic bytes
    var stat = fs.statSync(archivePath);
    if (stat.size >= FOOTER_SIZE) {
        var fd = fs.openSync(archivePath, 'r');
        var footerBuf = Buffer.alloc(FOOTER_SIZE);
        fs.readSync(fd, footerBuf, 0, FOOTER_SIZE, stat.size - FOOTER_SIZE);
        fs.closeSync(fd);
        var magicSlice = footerBuf.slice(FOOTER_SIZE - 4);
        if (!magicSlice.equals(MAGIC)) {
            throw new Error('Not a valid .safecloud archive: ' + archivePath);
        }
    }

    fs.unlinkSync(archivePath);
    return { deleted: true, path: archivePath };
};

/**
 * Get the plaintext preamble text.
 * @returns {string}
 */
Manager.PREAMBLE = PREAMBLE;
Manager.MAGIC = MAGIC;
Manager.VERSION = VERSION;
Manager.FOOTER_SIZE = FOOTER_SIZE;

module.exports = Manager;
