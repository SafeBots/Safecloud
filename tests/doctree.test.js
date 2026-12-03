'use strict';

var DocTree = require('../classes/Safecloud/DocTree');

var pass = 0, fail = 0;

function check(name, cond) {
    if (cond) { pass++; console.log('  ✓ ' + name); }
    else      { fail++; console.log('  ✗ ' + name); }
}

function section(name) { console.log('\n── ' + name + ' ──'); }

// ─── Tests ──────────────────────────────────────────────────────────────────

section('put — basic file creation');
(function () {
    var tree = new DocTree();
    var cid = tree.put('readme.md', 'Hello world');
    check('returns a root CID', typeof cid === 'string' && cid.length === 64);
    check('root CID is a hex SHA-256', /^[0-9a-f]{64}$/.test(cid));
})();

section('put — nested path creates intermediate dirs');
(function () {
    var tree = new DocTree();
    tree.put('docs/api/endpoints.md', 'GET /users');
    var list = tree.list('docs');
    check('docs/ exists', list.length === 1);
    check('docs/api/ is a dir', list[0].name === 'api' && list[0].type === 'dir');
    var inner = tree.list('docs/api');
    check('docs/api/endpoints.md exists', inner.length === 1 && inner[0].name === 'endpoints.md');
})();

section('get — retrieves file content');
(function () {
    var tree = new DocTree();
    tree.put('hello.txt', 'Hello!');
    var result = tree.get('hello.txt');
    check('result not null', result !== null);
    check('content is Buffer', Buffer.isBuffer(result.content));
    check('content matches', result.content.toString() === 'Hello!');
    check('cid is set', typeof result.cid === 'string' && result.cid.length === 64);
    check('size is correct', result.size === 6);
})();

section('get — returns null for missing file');
(function () {
    var tree = new DocTree();
    check('missing file returns null', tree.get('nope.txt') === null);
    tree.put('a.txt', 'A');
    check('wrong path returns null', tree.get('b.txt') === null);
})();

section('get — metadata preserved');
(function () {
    var tree = new DocTree();
    tree.put('config.json', '{}', { author: 'alice', version: 3 });
    var result = tree.get('config.json');
    check('metadata exists', result.metadata !== null);
    check('metadata.author', result.metadata.author === 'alice');
    check('metadata.version', result.metadata.version === 3);
})();

section('delete — removes file');
(function () {
    var tree = new DocTree();
    tree.put('a.txt', 'A');
    tree.put('b.txt', 'B');
    var cidBefore = tree.rootCid();
    var cidAfter = tree.delete('a.txt');
    check('root CID changed', cidAfter !== cidBefore);
    check('a.txt gone', tree.get('a.txt') === null);
    check('b.txt still there', tree.get('b.txt') !== null);
})();

section('delete — cleans up empty directories');
(function () {
    var tree = new DocTree();
    tree.put('x/y/z.txt', 'Z');
    tree.delete('x/y/z.txt');
    var list = tree.list();
    check('root is empty after deleting only nested file', list.length === 0);
})();

section('delete — nonexistent file returns same CID');
(function () {
    var tree = new DocTree();
    tree.put('a.txt', 'A');
    var cid1 = tree.rootCid();
    var cid2 = tree.delete('nope.txt');
    check('CID unchanged', cid1 === cid2);
})();

section('list — root children');
(function () {
    var tree = new DocTree();
    tree.put('a.txt', 'A');
    tree.put('b.txt', 'B');
    tree.put('docs/c.txt', 'C');
    var items = tree.list();
    check('3 items at root', items.length === 3);
    var names = items.map(function (i) { return i.name; }).sort();
    check('a.txt present', names.indexOf('a.txt') >= 0);
    check('b.txt present', names.indexOf('b.txt') >= 0);
    check('docs present', names.indexOf('docs') >= 0);
})();

section('list — subdirectory');
(function () {
    var tree = new DocTree();
    tree.put('src/main.js', 'main');
    tree.put('src/util.js', 'util');
    var items = tree.list('src');
    check('2 files in src/', items.length === 2);
})();

section('list — empty or missing dir');
(function () {
    var tree = new DocTree();
    check('empty tree root list', tree.list().length === 0);
    check('missing dir', tree.list('nonexistent').length === 0);
})();

section('walk — visits all leaves');
(function () {
    var tree = new DocTree();
    tree.put('a.txt', 'A');
    tree.put('docs/b.txt', 'B');
    tree.put('docs/api/c.txt', 'C');
    var visited = [];
    tree.walk(function (path, node) { visited.push(path); });
    visited.sort();
    check('3 leaves visited', visited.length === 3);
    check('a.txt', visited[0] === 'a.txt');
    check('docs/api/c.txt', visited[1] === 'docs/api/c.txt');
    check('docs/b.txt', visited[2] === 'docs/b.txt');
})();

section('rootCid — changes on mutation');
(function () {
    var tree = new DocTree();
    var cid1 = tree.rootCid();
    tree.put('x.txt', 'X');
    var cid2 = tree.rootCid();
    check('CID changed after put', cid1 !== cid2);
    tree.put('y.txt', 'Y');
    var cid3 = tree.rootCid();
    check('CID changed again', cid2 !== cid3);
})();

section('rootCid — stable when no mutation');
(function () {
    var tree = new DocTree();
    tree.put('a.txt', 'A');
    var cid1 = tree.rootCid();
    var cid2 = tree.rootCid();
    check('same CID on repeated call', cid1 === cid2);
})();

section('rootCid — empty tree has a CID');
(function () {
    var tree = new DocTree();
    var cid = tree.rootCid();
    check('empty tree has CID', typeof cid === 'string' && cid.length === 64);
})();

section('overwrite file changes root CID');
(function () {
    var tree = new DocTree();
    tree.put('x.txt', 'version 1');
    var cid1 = tree.rootCid();
    tree.put('x.txt', 'version 2');
    var cid2 = tree.rootCid();
    check('CID changed on overwrite', cid1 !== cid2);
    check('content updated', tree.get('x.txt').content.toString() === 'version 2');
})();

section('snapshot / load round-trip');
(function () {
    var tree = new DocTree();
    tree.put('a.txt', 'Alpha', { tag: 'first' });
    tree.put('docs/b.txt', 'Beta');

    tree.snapshot().then(function (snapCid) {
        check('snapshot returns CID', typeof snapCid === 'string' && snapCid.length === 64);
        check('history has entry', tree.history.length === 1);
        check('history CID matches', tree.history[0].cid === snapCid);

        return DocTree.load(snapCid, tree._store);
    }).then(function (loaded) {
        check('loaded tree has same root CID', loaded.rootCid() === tree.rootCid());
        var a = loaded.get('a.txt');
        check('loaded a.txt content', a.content.toString() === 'Alpha');
        check('loaded a.txt metadata', a.metadata && a.metadata.tag === 'first');
        var b = loaded.get('docs/b.txt');
        check('loaded docs/b.txt content', b.content.toString() === 'Beta');

        runDiffTests();
    }).catch(function (err) {
        console.error('snapshot/load error:', err);
        fail += 5;
        runDiffTests();
    });
})();

function runDiffTests() {
    section('diff — detects added, modified, removed');
    (function () {
        var tree1 = new DocTree();
        tree1.put('a.txt', 'A');
        tree1.put('b.txt', 'B');
        tree1.put('c.txt', 'C');

        var tree2 = new DocTree();
        tree2.put('a.txt', 'A');       // unchanged
        tree2.put('b.txt', 'B-mod');   // modified
        tree2.put('d.txt', 'D');       // added

        var d = tree1.diff(tree2);
        check('1 added (d.txt)', d.added.length === 1 && d.added[0] === 'd.txt');
        check('1 modified (b.txt)', d.modified.length === 1 && d.modified[0] === 'b.txt');
        check('1 removed (c.txt)', d.removed.length === 1 && d.removed[0] === 'c.txt');
    })();

    section('diff — identical trees produce empty diff');
    (function () {
        var tree1 = new DocTree();
        tree1.put('x.txt', 'X');
        tree1.put('y.txt', 'Y');

        var tree2 = new DocTree();
        tree2.put('x.txt', 'X');
        tree2.put('y.txt', 'Y');

        var d = tree1.diff(tree2);
        check('no added', d.added.length === 0);
        check('no modified', d.modified.length === 0);
        check('no removed', d.removed.length === 0);
    })();

    section('diff — efficiency (skips unchanged subtrees)');
    (function () {
        var tree1 = new DocTree();
        // Large unchanged subtree
        for (var i = 0; i < 50; i++) {
            tree1.put('stable/file' + i + '.txt', 'content' + i);
        }
        tree1.put('changed/x.txt', 'old');

        var tree2 = new DocTree();
        for (var j = 0; j < 50; j++) {
            tree2.put('stable/file' + j + '.txt', 'content' + j);
        }
        tree2.put('changed/x.txt', 'new');

        var d = tree1.diff(tree2);
        check('only x.txt modified', d.modified.length === 1 && d.modified[0] === 'changed/x.txt');

        // Access count should be much less than 50 (the stable/ subtree is skipped)
        var totalAccess = tree1.getAccessCount() + tree2.getAccessCount();
        check('access count < 20 (skipped stable/)', totalAccess < 20);
    })();

    section('diff — nested additions and removals');
    (function () {
        var tree1 = new DocTree();
        tree1.put('a/b/c.txt', 'C');

        var tree2 = new DocTree();
        tree2.put('a/b/d.txt', 'D');

        var d = tree1.diff(tree2);
        check('c.txt removed', d.removed.length === 1 && d.removed[0] === 'a/b/c.txt');
        check('d.txt added', d.added.length === 1 && d.added[0] === 'a/b/d.txt');
    })();

    section('multiple snapshots in history');
    (function () {
        var tree = new DocTree();
        tree.put('v1.txt', 'version 1');
        tree.snapshot().then(function () {
            tree.put('v2.txt', 'version 2');
            return tree.snapshot();
        }).then(function () {
            check('history has 2 entries', tree.history.length === 2);
            check('history CIDs differ', tree.history[0].cid !== tree.history[1].cid);

            printResults();
        }).catch(function (err) {
            console.error('multi-snapshot error:', err);
            fail += 2;
            printResults();
        });
    })();
}

function printResults() {
    console.log('\n══════════════════════════════════════════════');
    console.log('DocTree: ' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
}
