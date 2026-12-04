'use strict';
/**
 * Row-level locking tests for the Engine + LockManager.
 */
var Database = require('../../classes/Safecloud/DB/Database');

var db  = new Database(':memory:');
var eng = db._engine;

db.exec('CREATE TABLE accts (id INTEGER PRIMARY KEY, balance INTEGER)');
db.exec("INSERT INTO accts VALUES (1, 100)");
db.exec("INSERT INTO accts VALUES (2, 200)");
db.exec("INSERT INTO accts VALUES (3, 300)");

var passed = 0, failed = 0;
function ok(msg)   { passed++; console.log('  ✓ ' + msg); }
function fail(msg, got) { failed++; console.error('  ✗ ' + msg + (got !== undefined ? ' — got: ' + JSON.stringify(got) : '')); }
function eq(a, b, msg) { JSON.stringify(a) === JSON.stringify(b) ? ok(msg) : fail(msg, a); }

function withConn(id, fn) {
    var prev = eng._connId;
    eng._connId = id;
    try { fn(); } finally { eng._connId = prev; }
}

console.log('── Row-level Locking ───────────────────────');

// 1. FOR UPDATE blocks other connection's writes
withConn('c1', function () {
    eng.beginTx();
    eng._lockMode = 'X';
    db.prepare('SELECT * FROM accts WHERE id = 1').all();
    eng._lockMode = null;
});
withConn('c2', function () {
    eng.beginTx();
    try {
        db.prepare('UPDATE accts SET balance = 999 WHERE id = 1').run();
        fail('FOR UPDATE should block other conn UPDATE');
    } catch (e) {
        eq(e.code, 'LOCK_CONFLICT', 'FOR UPDATE blocks other conn UPDATE');
    }
    eng.rollbackTx();
});
withConn('c1', function () { eng.commitTx(); });

// 2. FOR UPDATE does NOT block writes to other rows
withConn('c1', function () {
    eng.beginTx();
    eng._lockMode = 'X';
    db.prepare('SELECT * FROM accts WHERE id = 1').all();
    eng._lockMode = null;
});
withConn('c2', function () {
    eng.beginTx();
    db.prepare('UPDATE accts SET balance = 250 WHERE id = 2').run();
    ok('FOR UPDATE on row 1 does not block row 2');
    eng.commitTx();
});
withConn('c1', function () { eng.commitTx(); });

// 3. FOR SHARE allows concurrent reads
withConn('c1', function () {
    eng.beginTx();
    eng._lockMode = 'S';
    db.prepare('SELECT * FROM accts WHERE id = 1').all();
    eng._lockMode = null;
});
withConn('c2', function () {
    eng.beginTx();
    eng._lockMode = 'S';
    db.prepare('SELECT * FROM accts WHERE id = 1').all();
    eng._lockMode = null;
    ok('FOR SHARE: two connections can S-lock same row');
    eng.commitTx();
});
withConn('c1', function () { eng.commitTx(); });

// 4. FOR SHARE blocks exclusive writes
withConn('c1', function () {
    eng.beginTx();
    eng._lockMode = 'S';
    db.prepare('SELECT * FROM accts WHERE id = 1').all();
    eng._lockMode = null;
});
withConn('c2', function () {
    eng.beginTx();
    try {
        db.prepare('UPDATE accts SET balance = 999 WHERE id = 1').run();
        fail('FOR SHARE should block other conn UPDATE');
    } catch (e) {
        eq(e.code, 'LOCK_CONFLICT', 'FOR SHARE blocks other conn UPDATE');
    }
    eng.rollbackTx();
});
withConn('c1', function () { eng.commitTx(); });

// 5. INSERT acquires X lock
withConn('c1', function () {
    eng.beginTx();
    db.prepare("INSERT INTO accts VALUES (10, 1000)").run();
});
withConn('c2', function () {
    eng.beginTx();
    try {
        db.prepare('UPDATE accts SET balance = 0 WHERE id = 10').run();
        fail('INSERT should X-lock the new row');
    } catch (e) {
        eq(e.code, 'LOCK_CONFLICT', 'INSERT X-locks the new row');
    }
    eng.rollbackTx();
});
withConn('c1', function () { eng.commitTx(); });

// 6. DELETE acquires X lock
withConn('c1', function () {
    eng.beginTx();
    eng._lockMode = 'X';
    db.prepare('SELECT * FROM accts WHERE id = 3').all();
    eng._lockMode = null;
});
withConn('c2', function () {
    eng.beginTx();
    try {
        db.prepare('DELETE FROM accts WHERE id = 3').run();
        fail('X-lock should block DELETE');
    } catch (e) {
        eq(e.code, 'LOCK_CONFLICT', 'X-lock blocks DELETE from other conn');
    }
    eng.rollbackTx();
});
withConn('c1', function () { eng.commitTx(); });

// 7. Lock released on rollback
withConn('c1', function () {
    eng.beginTx();
    eng._lockMode = 'X';
    db.prepare('SELECT * FROM accts WHERE id = 1').all();
    eng._lockMode = null;
    eng.rollbackTx();
});
withConn('c2', function () {
    eng.beginTx();
    db.prepare('UPDATE accts SET balance = 150 WHERE id = 1').run();
    ok('Lock released on rollback, other conn can write');
    eng.commitTx();
});

// 8. Same connection can re-lock its own rows
withConn('c1', function () {
    eng.beginTx();
    eng._lockMode = 'X';
    db.prepare('SELECT * FROM accts WHERE id = 1').all();
    eng._lockMode = null;
    // Same conn updates its own locked row — should succeed
    db.prepare('UPDATE accts SET balance = 175 WHERE id = 1').run();
    ok('Same connection can update its own X-locked row');
    eng.commitTx();
});

// 9. Lock released on savepoint rollback
withConn('c1', function () {
    eng.beginTx();
    eng.savepoint('sp1');
    eng._lockMode = 'X';
    db.prepare('SELECT * FROM accts WHERE id = 2').all();
    eng._lockMode = null;
    eng.rollbackToSavepoint('sp1');
});
withConn('c2', function () {
    eng.beginTx();
    db.prepare('UPDATE accts SET balance = 222 WHERE id = 2').run();
    ok('Lock released on savepoint rollback');
    eng.commitTx();
});
withConn('c1', function () { eng.commitTx(); });

// 10. Lock NOT released on savepoint that wasn't rolled back
withConn('c1', function () {
    eng.beginTx();
    eng.savepoint('sp2');
    eng._lockMode = 'X';
    db.prepare('SELECT * FROM accts WHERE id = 2').all();
    eng._lockMode = null;
    eng.releaseSavepoint('sp2'); // release savepoint, but locks persist
});
withConn('c2', function () {
    eng.beginTx();
    try {
        db.prepare('UPDATE accts SET balance = 999 WHERE id = 2').run();
        fail('Released savepoint should not release locks');
    } catch (e) {
        ok('Released savepoint keeps locks until commit');
    }
    eng.rollbackTx();
});
withConn('c1', function () { eng.commitTx(); });

// 11. lockCount diagnostics
eq(eng._lockMgr.lockCount(), 0, 'All locks released after all txs committed');

db.close();

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed > 0) process.exit(1);
