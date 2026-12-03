'use strict';

var ArchiveAdapter = require('../../classes/Safecloud/Editors/ArchiveAdapter');
var crypto = require('crypto');

var pass = 0, fail = 0;

function check(name, cond) {
    if (cond) { pass++; console.log('  ✓ ' + name); }
    else      { fail++; console.log('  ✗ ' + name); }
}

function section(name) { console.log('\n── ' + name + ' ──'); }

// ─── Mock helpers ───────────────────────────────────────────────────────────

function mockSharedFolder() {
    return {
        deriveKey: function (filePath) {
            return crypto.createHash('sha256').update('fk-' + filePath).digest();
        },
        deriveChunkKey: function (fileKey, index) {
            var key = crypto.createHash('sha256').update(Buffer.concat([fileKey, Buffer.from(String(index))])).digest();
            var iv  = key.slice(0, 12);
            return { key: key, iv: iv };
        },
        encrypt: function (data, key, iv) {
            // Simple XOR "encryption" for testing
            var out = Buffer.alloc(data.length);
            for (var i = 0; i < data.length; i++) {
                out[i] = data[i] ^ key[i % key.length];
            }
            return out;
        },
        decrypt: function (data, key, iv) {
            // XOR is its own inverse
            var out = Buffer.alloc(data.length);
            for (var i = 0; i < data.length; i++) {
                out[i] = data[i] ^ key[i % key.length];
            }
            return out;
        }
    };
}

function mockJets() {
    var store = Object.create(null);
    var cidCounter = 0;
    return {
        store: store,
        put: function (data) {
            var cid = 'chunk-' + (cidCounter++);
            store[cid] = Buffer.from(data);
            return Promise.resolve(cid);
        },
        get: function (cid) {
            return Promise.resolve(store[cid] || null);
        }
    };
}

function mockCDC() {
    return {
        split: function (data) {
            // Split into 16-byte chunks for testing
            var chunks = [];
            var chunkSize = 16;
            for (var i = 0; i < data.length; i += chunkSize) {
                var end = Math.min(i + chunkSize, data.length);
                chunks.push({ data: data.slice(i, end), size: end - i });
            }
            if (chunks.length === 0) {
                chunks.push({ data: Buffer.alloc(0), size: 0 });
            }
            return chunks;
        }
    };
}

function mockArchiveManager() {
    var archives = Object.create(null);

    return {
        // Pre-populate an archive for testing
        _addArchive: function (archivePath, manifest) {
            archives[archivePath] = {
                manifest: manifest,
                updateFile: function (filePath, info) {
                    // Walk the manifest to find or create the node
                    var parts = filePath.replace(/^\/+/, '').split('/');
                    var node = manifest;
                    for (var i = 0; i < parts.length - 1; i++) {
                        var dirName = parts[i] + '/';
                        var found = null;
                        if (node.children) {
                            for (var c = 0; c < node.children.length; c++) {
                                if (node.children[c].name === dirName) {
                                    found = node.children[c];
                                    break;
                                }
                            }
                        }
                        if (!found) {
                            found = { name: dirName, children: [] };
                            if (!node.children) { node.children = []; }
                            node.children.push(found);
                        }
                        node = found;
                    }
                    // Update or create the leaf
                    var leafName = parts[parts.length - 1];
                    var leaf = null;
                    if (node.children) {
                        for (var j = 0; j < node.children.length; j++) {
                            if (node.children[j].name === leafName) {
                                leaf = node.children[j];
                                break;
                            }
                        }
                    }
                    if (!leaf) {
                        leaf = { name: leafName };
                        if (!node.children) { node.children = []; }
                        node.children.push(leaf);
                    }
                    leaf.chunks = info.chunks;
                    leaf.size   = info.size;
                    leaf.mtime  = info.mtime;
                }
            };
        },

        open: function (archivePath) {
            return archives[archivePath] || null;
        }
    };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

section('detectFormat — text formats');
check('.md → text', ArchiveAdapter.detectFormat('readme.md') === 'text');
check('.txt → text', ArchiveAdapter.detectFormat('notes.txt') === 'text');
check('.log → text', ArchiveAdapter.detectFormat('app.log') === 'text');

section('detectFormat — html');
check('.html → html', ArchiveAdapter.detectFormat('index.html') === 'html');
check('.htm → html', ArchiveAdapter.detectFormat('page.htm') === 'html');

section('detectFormat — json');
check('.json → json', ArchiveAdapter.detectFormat('data.json') === 'json');

section('detectFormat — code');
check('.js → code', ArchiveAdapter.detectFormat('app.js') === 'code');
check('.ts → code', ArchiveAdapter.detectFormat('app.ts') === 'code');
check('.py → code', ArchiveAdapter.detectFormat('script.py') === 'code');
check('.rb → code', ArchiveAdapter.detectFormat('app.rb') === 'code');
check('.php → code', ArchiveAdapter.detectFormat('index.php') === 'code');
check('.java → code', ArchiveAdapter.detectFormat('Main.java') === 'code');
check('.c → code', ArchiveAdapter.detectFormat('main.c') === 'code');
check('.cpp → code', ArchiveAdapter.detectFormat('main.cpp') === 'code');
check('.h → code', ArchiveAdapter.detectFormat('header.h') === 'code');
check('.css → code', ArchiveAdapter.detectFormat('style.css') === 'code');
check('.scss → code', ArchiveAdapter.detectFormat('style.scss') === 'code');
check('.go → code', ArchiveAdapter.detectFormat('main.go') === 'code');
check('.rs → code', ArchiveAdapter.detectFormat('main.rs') === 'code');
check('.yaml → code', ArchiveAdapter.detectFormat('config.yaml') === 'code');
check('.xml → code', ArchiveAdapter.detectFormat('data.xml') === 'code');
check('.sql → code', ArchiveAdapter.detectFormat('schema.sql') === 'code');
check('.sh → code', ArchiveAdapter.detectFormat('deploy.sh') === 'code');

section('detectFormat — office');
check('.docx → docx', ArchiveAdapter.detectFormat('doc.docx') === 'docx');
check('.xlsx → xlsx', ArchiveAdapter.detectFormat('sheet.xlsx') === 'xlsx');
check('.pptx → pptx', ArchiveAdapter.detectFormat('deck.pptx') === 'pptx');

section('detectFormat — pdf');
check('.pdf → pdf', ArchiveAdapter.detectFormat('report.pdf') === 'pdf');

section('detectFormat — image');
check('.jpg → image', ArchiveAdapter.detectFormat('photo.jpg') === 'image');
check('.jpeg → image', ArchiveAdapter.detectFormat('photo.jpeg') === 'image');
check('.png → image', ArchiveAdapter.detectFormat('icon.png') === 'image');
check('.gif → image', ArchiveAdapter.detectFormat('anim.gif') === 'image');
check('.webp → image', ArchiveAdapter.detectFormat('img.webp') === 'image');
check('.svg → image', ArchiveAdapter.detectFormat('logo.svg') === 'image');

section('detectFormat — video');
check('.mp4 → video', ArchiveAdapter.detectFormat('clip.mp4') === 'video');
check('.webm → video', ArchiveAdapter.detectFormat('clip.webm') === 'video');
check('.mov → video', ArchiveAdapter.detectFormat('clip.mov') === 'video');

section('detectFormat — audio');
check('.mp3 → audio', ArchiveAdapter.detectFormat('song.mp3') === 'audio');
check('.wav → audio', ArchiveAdapter.detectFormat('sample.wav') === 'audio');
check('.ogg → audio', ArchiveAdapter.detectFormat('track.ogg') === 'audio');
check('.flac → audio', ArchiveAdapter.detectFormat('lossless.flac') === 'audio');

section('detectFormat — binary fallback');
check('.exe → binary', ArchiveAdapter.detectFormat('app.exe') === 'binary');
check('.bin → binary', ArchiveAdapter.detectFormat('data.bin') === 'binary');
check('.dat → binary', ArchiveAdapter.detectFormat('dump.dat') === 'binary');
check('no extension → binary', ArchiveAdapter.detectFormat('Makefile') === 'binary');

section('detectFormat — case insensitive');
check('.JS → code (lowercased)', ArchiveAdapter.detectFormat('app.JS') === 'code');
check('.Md → text (lowercased)', ArchiveAdapter.detectFormat('README.Md') === 'text');

section('isEditable');
check('text is editable', ArchiveAdapter.isEditable('readme.md'));
check('html is editable', ArchiveAdapter.isEditable('index.html'));
check('json is editable', ArchiveAdapter.isEditable('data.json'));
check('code is editable', ArchiveAdapter.isEditable('app.js'));
check('docx is editable', ArchiveAdapter.isEditable('doc.docx'));
check('xlsx is editable', ArchiveAdapter.isEditable('sheet.xlsx'));
check('pptx is editable', ArchiveAdapter.isEditable('deck.pptx'));
check('image not editable', !ArchiveAdapter.isEditable('photo.png'));
check('video not editable', !ArchiveAdapter.isEditable('clip.mp4'));
check('audio not editable', !ArchiveAdapter.isEditable('song.mp3'));
check('pdf not editable', !ArchiveAdapter.isEditable('report.pdf'));
check('binary not editable', !ArchiveAdapter.isEditable('app.exe'));

section('listEditableFormats');
var formats = ArchiveAdapter.listEditableFormats();
check('returns array', Array.isArray(formats));
check('has 7 formats', formats.length === 7);
check('includes text', formats.indexOf('text') !== -1);
check('includes html', formats.indexOf('html') !== -1);
check('includes json', formats.indexOf('json') !== -1);
check('includes code', formats.indexOf('code') !== -1);
check('includes docx', formats.indexOf('docx') !== -1);
check('includes xlsx', formats.indexOf('xlsx') !== -1);
check('includes pptx', formats.indexOf('pptx') !== -1);
check('does not include image', formats.indexOf('image') === -1);
check('does not include binary', formats.indexOf('binary') === -1);

section('constructor — validation');
var threw = false;
try { new ArchiveAdapter(); } catch (e) { threw = true; }
check('throws without options', threw);

threw = false;
try { new ArchiveAdapter({}); } catch (e) { threw = true; }
check('throws without archiveManager', threw);

threw = false;
try { new ArchiveAdapter({ archiveManager: {} }); } catch (e) { threw = true; }
check('throws without sharedFolder', threw);

section('instance methods match static');
var sf = mockSharedFolder();
var jets = mockJets();
var cdc = mockCDC();
var mgr = mockArchiveManager();
var adapter = new ArchiveAdapter({
    archiveManager: mgr, sharedFolder: sf, jets: jets, cdc: cdc
});
check('instance detectFormat works', adapter.detectFormat('app.js') === 'code');
check('instance isEditable works', adapter.isEditable('app.js') === true);
check('instance listEditableFormats works', adapter.listEditableFormats().length === 7);

// ─── Async tests ────────────────────────────────────────────────────────────

(function () {
    var sf2 = mockSharedFolder();
    var jets2 = mockJets();
    var cdc2 = mockCDC();
    var mgr2 = mockArchiveManager();

    // Create a test archive with a file
    var testContent = Buffer.from('Hello, Safecloud archive! This is test content for the adapter.');
    var fileKey = sf2.deriveKey('docs/readme.md');

    // Pre-chunk and encrypt the content to build the archive
    var chunks = cdc2.split(testContent);
    var chunkCids = [];

    var setupPromise = chunks.reduce(function (chain, chunk, i) {
        return chain.then(function () {
            var ck = sf2.deriveChunkKey(fileKey, i);
            var encrypted = sf2.encrypt(chunk.data, ck.key, ck.iv);
            return jets2.put(encrypted).then(function (cid) {
                chunkCids.push(cid);
            });
        });
    }, Promise.resolve());

    setupPromise.then(function () {
        // Build the manifest tree
        var manifest = {
            name: 'root',
            children: [
                {
                    name: 'docs/',
                    children: [
                        {
                            name: 'readme.md',
                            cid: 'file-cid',
                            size: testContent.length,
                            chunks: chunkCids,
                            mtime: 1700000000000
                        },
                        {
                            name: 'photo.png',
                            cid: 'img-cid',
                            size: 1024,
                            chunks: ['img-chunk-0'],
                            mtime: 1700000000000
                        }
                    ]
                }
            ]
        };

        mgr2._addArchive('/vol/backup.safecloud', manifest);

        var adapter2 = new ArchiveAdapter({
            archiveManager: mgr2, sharedFolder: sf2, jets: jets2, cdc: cdc2
        });

        section('openFile — reads and decrypts');
        return adapter2.openFile('/vol/backup.safecloud', 'docs/readme.md').then(function (result) {
            check('result has content', Buffer.isBuffer(result.content));
            check('content matches original', result.content.equals(testContent));
            check('format is text', result.format === 'text');
            check('size matches', result.size === testContent.length);
            check('has mtime', result.mtime === 1700000000000);

            section('openFile — missing file throws');
            return adapter2.openFile('/vol/backup.safecloud', 'nonexistent.txt')
                .then(function () {
                    check('should have thrown', false);
                })
                .catch(function (err) {
                    check('throws for missing file', err.message.indexOf('not found') !== -1);
                });
        }).then(function () {
            section('openFile — missing archive throws');
            return adapter2.openFile('/vol/nonexistent.safecloud', 'docs/readme.md')
                .then(function () {
                    check('should have thrown', false);
                })
                .catch(function (err) {
                    check('throws for missing archive', err.message.indexOf('cannot open') !== -1);
                });
        }).then(function () {
            section('saveFile — chunks, encrypts, updates manifest');
            var newContent = Buffer.from('Updated content for the archive adapter test. With extra data to make multiple chunks.');
            return adapter2.saveFile('/vol/backup.safecloud', 'docs/readme.md', newContent).then(function (result) {
                check('saveFile returns chunkCount', typeof result.chunkCount === 'number');
                check('chunkCount > 0', result.chunkCount > 0);
                check('saveFile returns size', result.size === newContent.length);
                check('saveFile returns chunks array', Array.isArray(result.chunks));
                check('chunks length matches chunkCount', result.chunks.length === result.chunkCount);

                section('round-trip — save then open returns same content');
                return adapter2.openFile('/vol/backup.safecloud', 'docs/readme.md').then(function (opened) {
                    check('round-trip content matches', opened.content.equals(newContent));
                    check('round-trip size matches', opened.size === newContent.length);
                });
            });
        }).then(function () {
            section('saveFile — creates new file in archive');
            var fileContent = Buffer.from('brand new file');
            return adapter2.saveFile('/vol/backup.safecloud', 'docs/new-file.txt', fileContent).then(function (result) {
                check('new file saved with chunks', result.chunkCount > 0);

                return adapter2.openFile('/vol/backup.safecloud', 'docs/new-file.txt').then(function (opened) {
                    check('new file round-trip works', opened.content.equals(fileContent));
                    check('new file format is text', opened.format === 'text');
                });
            });
        }).then(function () {
            section('saveFile — string content auto-converted to Buffer');
            return adapter2.saveFile('/vol/backup.safecloud', 'docs/string.txt', 'string content').then(function (result) {
                check('string content saved', result.chunkCount > 0);
                return adapter2.openFile('/vol/backup.safecloud', 'docs/string.txt').then(function (opened) {
                    check('string content round-trip', opened.content.toString() === 'string content');
                });
            });
        }).then(function () {
            console.log('\n' + '='.repeat(50));
            console.log('Archive adapter: ' + pass + ' passed, ' + fail + ' failed\n');
            process.exit(fail ? 1 : 0);
        });
    }).catch(function (err) {
        console.error('UNEXPECTED ERROR:', err);
        process.exit(1);
    });

})();
