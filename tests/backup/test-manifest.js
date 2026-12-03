'use strict';
/**
 * Tests for Safecloud/Backup/Manifest — archive manifest builder.
 */

let pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log(`  ${cond ? '✓' : '✗ FAIL:'} ${name}${!cond && detail ? ' — ' + detail : ''}`);
}
function section(t) { console.log('\n── ' + t + ' ──'); }

const Manifest = require('../../classes/Safecloud/Backup/Manifest');

// ── Build tree from flat entries ─────────────────────────────────────────────

section('Build tree from flat entries');

var entries = [
    { path: 'docs/report.pdf',    cid: 'cid-report',  size: 50000, chunks: ['c1', 'c2'] },
    { path: 'docs/notes.txt',     cid: 'cid-notes',   size: 200,   chunks: ['c3'] },
    { path: 'photos/2024/a.jpg',  cid: 'cid-a',       size: 30000, chunks: ['c4'] },
    { path: 'photos/2024/b.jpg',  cid: 'cid-b',       size: 40000, chunks: ['c5', 'c6'] },
    { path: 'readme.md',          cid: 'cid-readme',   size: 100,   chunks: ['c7'] }
];

var m = new Manifest();
var tree = m.build(entries);

check('root has children', tree && Array.isArray(tree.children) && tree.children.length > 0);

// Find the docs directory node
var docsNode = tree.children.find(c => c.name === 'docs/');
check('docs/ directory node exists', !!docsNode);
check('docs/ has 2 children', docsNode && docsNode.children && docsNode.children.length === 2);
check('docs/ size is sum of children',
    docsNode && docsNode.size === 50200,
    docsNode ? 'got ' + docsNode.size : 'no node');

// Nested dirs
var photosNode = tree.children.find(c => c.name === 'photos/');
check('photos/ directory node exists', !!photosNode);
var photos2024 = photosNode && photosNode.children && photosNode.children.find(c => c.name === '2024/');
check('photos/2024/ nested directory exists', !!photos2024);
check('photos/2024/ has 2 files', photos2024 && photos2024.children && photos2024.children.length === 2);

// Leaf nodes have chunks, not children
var readmeNode = tree.children.find(c => c.name === 'readme.md');
check('leaf node has chunks array', readmeNode && Array.isArray(readmeNode.chunks));
check('leaf node chunks correct', readmeNode && readmeNode.chunks[0] === 'c7');

// ── Serialize / Deserialize ──────────────────────────────────────────────────

section('Serialize / Deserialize round-trip');

var serialized = m.serialize(tree);
check('serialize returns a Buffer', Buffer.isBuffer(serialized));
check('serialized is compressed (smaller than JSON)',
    serialized.length < JSON.stringify(tree).length,
    'compressed=' + serialized.length + ' json=' + JSON.stringify(tree).length);

var deserialized = Manifest.deserialize(serialized).tree();
check('deserialize recovers root children count',
    deserialized.children.length === tree.children.length);
check('deserialize recovers nested structure',
    JSON.stringify(deserialized) === JSON.stringify(tree));

// ── Diff ─────────────────────────────────────────────────────────────────────

section('Diff');

var oldEntries = [
    { path: 'a.txt', cid: 'old-a', size: 10, chunks: ['x1'] },
    { path: 'b.txt', cid: 'old-b', size: 20, chunks: ['x2'] },
    { path: 'c.txt', cid: 'old-c', size: 30, chunks: ['x3'] }
];

var newEntries = [
    { path: 'a.txt', cid: 'old-a',   size: 10, chunks: ['x1'] },  // unchanged
    { path: 'b.txt', cid: 'new-b',   size: 25, chunks: ['x4'] },  // modified
    { path: 'd.txt', cid: 'new-d',   size: 40, chunks: ['x5'] }   // added
    // c.txt removed
];

var m2 = new Manifest();
var oldTree = m2.build(oldEntries);
var newTree = m2.build(newEntries);
var diff = Manifest.diff(oldTree, newTree);

check('diff: added files', diff.added && diff.added.includes('d.txt'));
check('diff: modified files (changed CID)', diff.modified && diff.modified.includes('b.txt'));
check('diff: removed files', diff.removed && diff.removed.includes('c.txt'));
check('diff: unchanged not in any list',
    !diff.added.includes('a.txt') &&
    !diff.modified.includes('a.txt') &&
    !diff.removed.includes('a.txt'));

// ── Edge cases ───────────────────────────────────────────────────────────────

section('Edge cases');

var m3 = new Manifest();
var emptyTree = m3.build([]);
check('empty manifest: root exists', !!emptyTree);
check('empty manifest: no children', emptyTree.children && emptyTree.children.length === 0);

var singleTree = m3.build([{ path: 'only.txt', cid: 'solo', size: 42, chunks: ['s1'] }]);
check('single file manifest', singleTree.children.length === 1);
check('single file: correct name', singleTree.children[0].name === 'only.txt');

// Diff with empty manifests
var diffFromEmpty = Manifest.diff(m3.build([]), singleTree);
check('diff from empty: everything added', diffFromEmpty.added.includes('only.txt'));
check('diff from empty: nothing removed', diffFromEmpty.removed.length === 0);

var diffToEmpty = Manifest.diff(singleTree, m3.build([]));
check('diff to empty: everything removed', diffToEmpty.removed.includes('only.txt'));
check('diff to empty: nothing added', diffToEmpty.added.length === 0);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
