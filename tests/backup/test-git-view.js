'use strict';
/**
 * Tests for Safecloud/Backup/GitView — read-only git materialization.
 */

var crypto = require('crypto');
var zlib   = require('zlib');

var pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log('  ' + (cond ? '✓' : '✗ FAIL:') + ' ' + name + (!cond && detail ? ' — ' + detail : ''));
}
function section(t) { console.log('\n── ' + t + ' ──'); }

var GitView = require('../../classes/Safecloud/Backup/GitView');

// ── commitFromMessage ────────────────────────────────────────────────────────

section('commitFromMessage');

(function () {
    var msg = {
        ordinal: 42,
        timestamp: '2026-11-22T14:30:00Z',
        deviceId: 'dev-A',
        manifestCid: 'bafy1234',
        parentCommitSha: null
    };
    var treeSha = 'a'.repeat(40);
    var content = GitView.commitFromMessage(msg, treeSha);

    check('returns a Buffer', Buffer.isBuffer(content));

    var text = content.toString('utf8');
    check('starts with tree line', text.indexOf('tree ' + treeSha) === 0);
    check('no parent line for first commit', text.indexOf('parent ') === -1);
    check('has author line', text.indexOf('author dev-A <safecloud@local>') !== -1);
    check('has committer line', text.indexOf('committer dev-A <safecloud@local>') !== -1);
    check('has ordinal in message', text.indexOf('Safecloud sync ordinal #42') !== -1);
    check('has manifest CID in body', text.indexOf('manifest: bafy1234') !== -1);

    // With parent
    var msg2 = {
        ordinal: 43,
        timestamp: 1700000000000,
        deviceId: 'dev-B',
        manifestCid: 'bafy5678',
        parentCommitSha: 'b'.repeat(40)
    };
    var content2 = GitView.commitFromMessage(msg2, treeSha);
    var text2 = content2.toString('utf8');
    check('has parent line when parentCommitSha provided', text2.indexOf('parent ' + 'b'.repeat(40)) !== -1);

    // Timestamp as unix seconds
    var msg3 = {
        ordinal: 1,
        timestamp: 1700000000,
        deviceId: 'dev-C',
        parentCommitSha: null
    };
    var content3 = GitView.commitFromMessage(msg3, treeSha);
    var text3 = content3.toString('utf8');
    check('handles unix timestamp (seconds)', text3.indexOf('1700000000 +0000') !== -1);

    // No deviceId
    var msg4 = {
        ordinal: 2,
        timestamp: 1700000000,
        parentCommitSha: null
    };
    var content4 = GitView.commitFromMessage(msg4, treeSha);
    check('defaults to safecloud when no deviceId', content4.toString().indexOf('safecloud <safecloud@local>') !== -1);
})();

// ── treeFromManifest ─────────────────────────────────────────────────────────

section('treeFromManifest');

(function () {
    var node = {
        name: 'root/',
        cid: 'rootcid',
        children: [
            { name: 'docs/', cid: 'docscid', children: [] },
            { name: 'readme.md', cid: 'readmecid' },
            { name: 'app.js', cid: 'appcid' }
        ]
    };

    var shaMap = {
        'docs': { sha: 'a'.repeat(40), isDir: true },
        'readme.md': { sha: 'b'.repeat(40), isDir: false },
        'app.js': { sha: 'c'.repeat(40), isDir: false }
    };

    var content = GitView.treeFromManifest(node, shaMap);
    check('returns a Buffer', Buffer.isBuffer(content));
    check('content is non-empty', content.length > 0);

    // Parse the tree content to verify format
    var entries = [];
    var offset = 0;
    while (offset < content.length) {
        var nullIdx = content.indexOf(0, offset);
        if (nullIdx === -1) break;
        var headerStr = content.slice(offset, nullIdx).toString('utf8');
        var parts = headerStr.split(' ');
        var mode = parts[0];
        var name = parts.slice(1).join(' ');
        var sha = content.slice(nullIdx + 1, nullIdx + 21).toString('hex');
        entries.push({ mode: mode, name: name, sha: sha });
        offset = nullIdx + 21;
    }

    check('has 3 entries', entries.length === 3, 'got ' + entries.length);

    // Entries must be sorted by name
    var names = entries.map(function (e) { return e.name; });
    var sortedNames = names.slice().sort();
    check('entries sorted by name', JSON.stringify(names) === JSON.stringify(sortedNames),
        'got ' + JSON.stringify(names));

    // Directory has mode 40000
    var docsEntry = entries.find(function (e) { return e.name === 'docs'; });
    check('directory mode is 40000', docsEntry && docsEntry.mode === '40000',
        docsEntry ? docsEntry.mode : 'not found');

    // Files have mode 100644
    var readmeEntry = entries.find(function (e) { return e.name === 'readme.md'; });
    check('file mode is 100644', readmeEntry && readmeEntry.mode === '100644');

    // SHA values match
    check('docs sha matches', docsEntry && docsEntry.sha === 'a'.repeat(40));
    check('readme sha matches', readmeEntry && readmeEntry.sha === 'b'.repeat(40));

    // Empty manifest
    var emptyNode = { name: 'root/', children: [] };
    var emptyContent = GitView.treeFromManifest(emptyNode, {});
    check('empty tree produces empty buffer', emptyContent.length === 0);

    // Skips entries without sha in map
    var partialMap = { 'app.js': { sha: 'c'.repeat(40), isDir: false } };
    var partialContent = GitView.treeFromManifest(node, partialMap);
    // Parse to count entries
    var partialEntries = [];
    offset = 0;
    while (offset < partialContent.length) {
        var nIdx = partialContent.indexOf(0, offset);
        if (nIdx === -1) break;
        partialEntries.push(true);
        offset = nIdx + 21;
    }
    check('skips entries without sha mapping', partialEntries.length === 1);
})();

// ── blobFromFile ─────────────────────────────────────────────────────────────

section('blobFromFile');

(async function () {
    var chunkA = Buffer.from('Hello, ');
    var chunkB = Buffer.from('world!');

    var fileNode = {
        name: 'greeting.txt',
        chunks: [
            { cid: 'cid-a', offset: 0, size: 7 },
            { cid: 'cid-b', offset: 7, size: 6 }
        ]
    };

    var mockJets = {
        get: async function (cid) {
            if (cid === 'cid-a') return chunkA;
            if (cid === 'cid-b') return chunkB;
            return null;
        }
    };

    // Without encryption (sharedFolder = null)
    var blob = await GitView.blobFromFile(fileNode, mockJets, null, null);
    check('blob is a Buffer', Buffer.isBuffer(blob));
    check('blob content is correct', blob.toString() === 'Hello, world!');

    // With encryption (passthrough mock)
    var mockSharedFolder = {
        deriveChunkKey: function (fileKey, index) {
            return { key: Buffer.alloc(32), iv: Buffer.alloc(12) };
        },
        decrypt: function (buf) { return buf; } // passthrough
    };
    var fileKey = Buffer.alloc(32, 0xAA);
    var blobEnc = await GitView.blobFromFile(fileNode, mockJets, mockSharedFolder, fileKey);
    check('blob with passthrough decrypt is correct', blobEnc.toString() === 'Hello, world!');

    // Missing chunk
    var badFileNode = {
        name: 'missing.txt',
        chunks: [{ cid: 'nonexistent', offset: 0, size: 10 }]
    };
    var threw = false;
    try {
        await GitView.blobFromFile(badFileNode, mockJets, null, null);
    } catch (e) {
        threw = true;
        check('error message mentions CID', e.message.indexOf('nonexistent') !== -1);
    }
    check('throws on missing chunk', threw);

    // Empty file (no chunks)
    var emptyFileNode = { name: 'empty.txt', chunks: [] };
    var emptyBlob = await GitView.blobFromFile(emptyFileNode, mockJets, null, null);
    check('empty file produces empty buffer', emptyBlob.length === 0);
})().then(function () {

// ── computeSha ───────────────────────────────────────────────────────────────

section('computeSha');

(function () {
    // Known git blob hash: "blob 5\0hello" → SHA-1
    var content = Buffer.from('hello');
    var sha = GitView.computeSha('blob', content);
    // Verify by computing it ourselves
    var expected = crypto.createHash('sha1')
        .update(Buffer.concat([Buffer.from('blob 5\0'), content]))
        .digest('hex');
    check('blob sha matches manual computation', sha === expected);

    // Empty blob
    var emptySha = GitView.computeSha('blob', Buffer.alloc(0));
    var emptyExpected = crypto.createHash('sha1')
        .update(Buffer.from('blob 0\0'))
        .digest('hex');
    check('empty blob sha matches', emptySha === emptyExpected);

    // Commit type
    var commitContent = Buffer.from('tree aaa\nauthor x\n\nmessage\n');
    var commitSha = GitView.computeSha('commit', commitContent);
    check('commit sha is 40-char hex', commitSha.length === 40 && /^[0-9a-f]+$/.test(commitSha));

    // Different content → different sha
    var sha1 = GitView.computeSha('blob', Buffer.from('aaa'));
    var sha2 = GitView.computeSha('blob', Buffer.from('bbb'));
    check('different content produces different sha', sha1 !== sha2);

    // Same content, different type → different sha
    var blobSha = GitView.computeSha('blob', Buffer.from('test'));
    var treeSha = GitView.computeSha('tree', Buffer.from('test'));
    check('different type produces different sha', blobSha !== treeSha);
})();

// ── formatObject ─────────────────────────────────────────────────────────────

section('formatObject');

(function () {
    var content = Buffer.from('Hello, world!');
    var compressed = GitView.formatObject('blob', content);

    check('returns a Buffer', Buffer.isBuffer(compressed));
    check('is compressed (smaller or zlib header)', compressed[0] === 0x78); // zlib deflate header

    // Decompress and verify
    var decompressed = zlib.inflateSync(compressed);
    var headerEnd = decompressed.indexOf(0);
    var header = decompressed.slice(0, headerEnd).toString('utf8');
    var body = decompressed.slice(headerEnd + 1);

    check('header is "blob 13"', header === 'blob 13');
    check('body matches content', body.toString() === 'Hello, world!');

    // Round-trip: format → decompress → computeSha matches
    var sha = GitView.computeSha('blob', content);
    var fullDecompressed = zlib.inflateSync(compressed);
    var roundTripSha = crypto.createHash('sha1').update(fullDecompressed).digest('hex');
    check('formatObject round-trips with computeSha', sha === roundTripSha);

    // Commit type
    var commitContent = Buffer.from('tree abc\n\nmsg\n');
    var commitCompressed = GitView.formatObject('commit', commitContent);
    var commitDecompressed = zlib.inflateSync(commitCompressed);
    var commitHeaderEnd = commitDecompressed.indexOf(0);
    var commitHeader = commitDecompressed.slice(0, commitHeaderEnd).toString('utf8');
    check('commit header correct', commitHeader === 'commit ' + commitContent.length);
})();

// ── listCommits ──────────────────────────────────────────────────────────────

section('listCommits');

(async function () {
    var mockStreams = {
        getMessages: async function () {
            return [
                { type: 'Safecloud/sync/update', ordinal: 3, timestamp: '2026-11-22T14:00:00Z', byDeviceId: 'dev-A', content: 'cid3' },
                { type: 'Safecloud/sync/delegate', ordinal: 2, content: 'delegation-payload' },
                { type: 'Safecloud/sync/update', ordinal: 1, timestamp: '2026-11-22T13:00:00Z', byDeviceId: 'dev-A', content: 'cid1' },
                { type: 'Safecloud/sync/update', ordinal: 5, timestamp: '2026-11-22T16:00:00Z', byDeviceId: 'dev-B', content: 'cid5' }
            ];
        }
    };

    var commits = await GitView.listCommits(mockStreams, 'folder-1');

    check('filters to sync/update only', commits.length === 3);
    check('sorted by ordinal ascending', commits[0].ordinal === 1 && commits[1].ordinal === 3 && commits[2].ordinal === 5);
    check('preserves manifestCid', commits[0].manifestCid === 'cid1');
    check('preserves deviceId', commits[0].deviceId === 'dev-A');
    check('preserves timestamp', commits[0].timestamp === '2026-11-22T13:00:00Z');

    // Empty messages
    var emptyStreams = { getMessages: async function () { return []; } };
    var empty = await GitView.listCommits(emptyStreams, 'folder-2');
    check('empty messages returns empty array', empty.length === 0);

    // Messages with insertedTime instead of timestamp
    var altStreams = {
        getMessages: async function () {
            return [
                { type: 'Safecloud/sync/update', ordinal: 1, insertedTime: '2026-01-01T00:00:00Z', deviceId: 'alt-dev', content: 'cid-alt' }
            ];
        }
    };
    var altCommits = await GitView.listCommits(altStreams, 'folder-3');
    check('falls back to insertedTime', altCommits[0].timestamp === '2026-01-01T00:00:00Z');
    check('falls back to deviceId field', altCommits[0].deviceId === 'alt-dev');
})().then(function () {

// ── diffCommits ──────────────────────────────────────────────────────────────

section('diffCommits');

(function () {
    var manifestA = {
        children: [
            { name: 'docs/', cid: 'docs-v1', children: [
                { name: 'readme.md', cid: 'readme-v1' },
                { name: 'old.txt', cid: 'old-v1' }
            ]},
            { name: 'app.js', cid: 'app-v1' }
        ]
    };

    var manifestB = {
        children: [
            { name: 'docs/', cid: 'docs-v2', children: [
                { name: 'readme.md', cid: 'readme-v2' },  // modified
                { name: 'new.txt', cid: 'new-v1' }        // added (old.txt removed)
            ]},
            { name: 'app.js', cid: 'app-v1' },            // unchanged
            { name: 'config.json', cid: 'config-v1' }     // added
        ]
    };

    var diff = GitView.diffCommits(manifestA, manifestB);

    check('diff returns object with added/modified/removed',
        diff && Array.isArray(diff.added) && Array.isArray(diff.modified) && Array.isArray(diff.removed));

    check('detects added files',
        diff.added.indexOf('docs/new.txt') !== -1 && diff.added.indexOf('config.json') !== -1,
        'added: ' + JSON.stringify(diff.added));

    check('detects modified files',
        diff.modified.indexOf('docs/readme.md') !== -1,
        'modified: ' + JSON.stringify(diff.modified));

    check('detects removed files',
        diff.removed.indexOf('docs/old.txt') !== -1,
        'removed: ' + JSON.stringify(diff.removed));

    check('unchanged files not in any list',
        diff.added.indexOf('app.js') === -1 &&
        diff.modified.indexOf('app.js') === -1 &&
        diff.removed.indexOf('app.js') === -1);

    // Same manifest → no changes
    var noDiff = GitView.diffCommits(manifestA, manifestA);
    check('identical manifests produce no changes',
        noDiff.added.length === 0 && noDiff.modified.length === 0 && noDiff.removed.length === 0);

    // Empty manifests
    var emptyDiff = GitView.diffCommits({ children: [] }, { children: [] });
    check('empty manifests produce no changes',
        emptyDiff.added.length === 0 && emptyDiff.modified.length === 0 && emptyDiff.removed.length === 0);

    // One empty, one not
    var fromEmpty = GitView.diffCommits({ children: [] }, manifestA);
    check('all files added when comparing from empty',
        fromEmpty.added.length === 3, // docs/readme.md, docs/old.txt, app.js
        'added: ' + fromEmpty.added.length);

    var toEmpty = GitView.diffCommits(manifestA, { children: [] });
    check('all files removed when comparing to empty',
        toEmpty.removed.length === 3,
        'removed: ' + toEmpty.removed.length);
})();

// ── writePackfile ────────────────────────────────────────────────────────────

section('writePackfile');

(function () {
    var objects = [
        { type: 'blob', content: Buffer.from('hello world') },
        { type: 'blob', content: Buffer.from('goodbye') },
        { type: 'commit', content: Buffer.from('tree abc\n\nmessage\n') }
    ];

    var pack = GitView.writePackfile(objects);
    check('packfile is a Buffer', Buffer.isBuffer(pack));

    // Verify PACK header
    check('starts with PACK magic', pack.slice(0, 4).toString() === 'PACK');

    // Version
    var version = pack.readUInt32BE(4);
    check('version is 2', version === 2);

    // Object count
    var count = pack.readUInt32BE(8);
    check('object count matches', count === 3);

    // Trailing 20-byte SHA-1 checksum
    var packData = pack.slice(0, pack.length - 20);
    var checksum = pack.slice(pack.length - 20);
    var expectedChecksum = crypto.createHash('sha1').update(packData).digest();
    check('trailing SHA-1 checksum is valid',
        checksum.equals(expectedChecksum));

    // Parse first object header to verify type encoding
    var firstByte = pack[12];
    var objType = (firstByte >> 4) & 0x07;
    check('first object type is blob (3)', objType === 3);

    // Empty pack
    var emptyPack = GitView.writePackfile([]);
    check('empty pack has header + checksum only', emptyPack.length === 12 + 20);
    check('empty pack count is 0', emptyPack.readUInt32BE(8) === 0);

    // Single large object
    var bigContent = Buffer.alloc(1024 * 64, 0x42); // 64KB of 'B'
    var bigPack = GitView.writePackfile([{ type: 'blob', content: bigContent }]);
    check('large object packfile is valid', bigPack.slice(0, 4).toString() === 'PACK');
    check('large object count is 1', bigPack.readUInt32BE(8) === 1);
})();

// ── _flattenManifest ─────────────────────────────────────────────────────────

section('_flattenManifest (internal)');

(function () {
    var tree = {
        children: [
            { name: 'src/', cid: 'srccid', children: [
                { name: 'index.js', cid: 'indexcid' },
                { name: 'lib/', cid: 'libcid', children: [
                    { name: 'utils.js', cid: 'utilscid' }
                ]}
            ]},
            { name: 'README.md', cid: 'readmecid' }
        ]
    };

    var flat = GitView._flattenManifest(tree, '');

    check('flattens to correct number of files', Object.keys(flat).length === 3);
    check('top-level file path correct', flat['README.md'] === 'readmecid');
    check('nested file path correct', flat['src/index.js'] === 'indexcid');
    check('deeply nested file path correct', flat['src/lib/utils.js'] === 'utilscid');
    check('directories not in flat map', !flat['src'] && !flat['src/lib']);

    // Empty tree
    var emptyFlat = GitView._flattenManifest({ children: [] }, '');
    check('empty tree produces empty map', Object.keys(emptyFlat).length === 0);
})();

// ── Final ────────────────────────────────────────────────────────────────────

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

}).catch(function (err) {
    console.error('Test error:', err);
    process.exit(1);
});
}).catch(function (err) {
    console.error('Test error:', err);
    process.exit(1);
});
