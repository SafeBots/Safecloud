'use strict';
/**
 * Savepoint tests for the Engine.
 */
var path     = require('path');
var os       = require('os');
var fs       = require('fs');
var Database = require('../../classes/Safecloud/DB/Database');

var db = new Database(':memory:');
db.exec('CREATE TABLE sp (id INTEGER PRIMARY KEY, val TEXT)');

var passed = 0, failed = 0;
function ok(msg)   { passed++; console.log('  ✓ ' + msg); }
function fail(msg, got) { failed++; console.error('  ✗ ' + msg + (got !== undefined ? ' — got: ' + JSON.stringify(got) : '')); }
function eq(a, b, msg) { JSON.stringify(a) === JSON.stringify(b) ? ok(msg) : fail(msg, a); }
function ids() { return db.prepare('SELECT id FROM sp ORDER BY id').all().map(function(r){return r.id}); }

console.log('── Savepoints ─────────────────────────────');

// Basic savepoint
db._engine.beginTx();
db.exec("INSERT INTO sp VALUES (1, 'a')");
db._engine.savepoint('sp1');
db.exec("INSERT INTO sp VALUES (2, 'b')");
db._engine.rollbackToSavepoint('sp1');
eq(ids(), [1], 'rollback to savepoint removes row 2');
db._engine.commitTx();
eq(ids(), [1], 'commit after rollback to savepoint');

// Savepoint release (no rollback)
db._engine.beginTx();
db._engine.savepoint('sp2');
db.exec("INSERT INTO sp VALUES (3, 'c')");
db._engine.releaseSavepoint('sp2');
db._engine.commitTx();
eq(ids(), [1, 3], 'release savepoint keeps data');

// Nested savepoints
db._engine.beginTx();
db.exec("INSERT INTO sp VALUES (10, 'outer')");
db._engine.savepoint('outer');
db.exec("INSERT INTO sp VALUES (11, 'mid')");
db._engine.savepoint('inner');
db.exec("INSERT INTO sp VALUES (12, 'inner')");
db._engine.rollbackToSavepoint('inner');
eq(ids(), [1, 3, 10, 11], 'inner rollback removes 12, keeps 10,11');
db.exec("INSERT INTO sp VALUES (13, 'after_inner')");
db._engine.rollbackToSavepoint('outer');
eq(ids(), [1, 3, 10], 'outer rollback removes 11,13');
db._engine.commitTx();
eq(ids(), [1, 3, 10], 'commit after nested savepoint rollback');

// Rollback undoes UPDATE within savepoint
db._engine.beginTx();
db._engine.savepoint('upd');
db.exec("UPDATE sp SET val = 'changed' WHERE id = 1");
eq(db.prepare('SELECT val FROM sp WHERE id=1').all()[0].val, 'changed', 'update visible inside savepoint');
db._engine.rollbackToSavepoint('upd');
eq(db.prepare('SELECT val FROM sp WHERE id=1').all()[0].val, 'a', 'update rolled back by savepoint');
db._engine.commitTx();

// Rollback undoes DELETE within savepoint
db._engine.beginTx();
db._engine.savepoint('del');
db.exec("DELETE FROM sp WHERE id = 3");
eq(ids(), [1, 10], 'delete visible inside savepoint');
db._engine.rollbackToSavepoint('del');
eq(ids(), [1, 3, 10], 'delete rolled back by savepoint');
db._engine.commitTx();

// Error: unknown savepoint
try {
    db._engine.beginTx();
    db._engine.rollbackToSavepoint('nonexistent');
    fail('should throw on unknown savepoint');
} catch (e) {
    ok('throws on unknown savepoint: ' + e.message);
}
try { db._engine.rollbackTx(); } catch(e) {}

// Savepoint via execute() (SQL interface)
db._engine.execute('BEGIN');
db._engine.execute("INSERT INTO sp VALUES (20, 'x')");
db._engine.execute('SAVEPOINT my_sp');
db._engine.execute("INSERT INTO sp VALUES (21, 'y')");
db._engine.execute('ROLLBACK TO SAVEPOINT my_sp');
eq(ids(), [1, 3, 10, 20], 'SQL SAVEPOINT/ROLLBACK TO works through execute()');
db._engine.execute('COMMIT');

db.close();

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed > 0) process.exit(1);
