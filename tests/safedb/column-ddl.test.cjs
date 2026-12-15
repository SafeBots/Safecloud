'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const Database = require('../../classes/Safecloud/DB');
const Durable = require('../../classes/Safecloud/DB/DurableFile');

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safedb-column-ddl-'));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    return dir;
}

test('column renames preserve primary and unique index keys across restart', t => {
    const dir = fixture(t);
    let db = new Database(dir);
    try {
        db.exec("CREATE TABLE docs (id INTEGER PRIMARY KEY, slug TEXT UNIQUE, body TEXT); CREATE UNIQUE INDEX docs_body ON docs(body); INSERT INTO docs VALUES (1, 'name', 'data')");
        const oldId = db._catalog.getColumn('docs', 'id').slotId;
        db.exec('ALTER TABLE docs RENAME COLUMN id TO doc_id; ALTER TABLE docs RENAME COLUMN slug TO address; ALTER TABLE docs RENAME COLUMN body TO content');
        assert.equal(db._catalog.getColumn('docs', 'doc_id').slotId, oldId);
        db.close();
        db = new Database(dir);
        assert.deepEqual(db.prepare('SELECT * FROM docs').raw().all(), [[1, 'name', 'data']]);
        assert.throws(() => db.exec("INSERT INTO docs VALUES (1, 'new-name', 'new-data')"), /UNIQUE/);
        assert.throws(() => db.exec("INSERT INTO docs VALUES (2, 'name', 'new-data')"), /UNIQUE/);
        assert.throws(() => db.exec("INSERT INTO docs VALUES (2, 'new-name', 'data')"), /UNIQUE/);
        assert.throws(() => db.exec('ALTER TABLE docs DROP COLUMN content'), /dependent index/);
        assert.throws(() => db.exec('ALTER TABLE docs RENAME COLUMN content TO address'), /already exists/);
        assert.throws(() => db.exec('ALTER TABLE docs MODIFY COLUMN content INT'), /Unsupported ALTER/);
    } finally {
        db.close();
    }
});

test('drop column publishes schema first and compaction removes only obsolete slots', t => {
    const dir = fixture(t);
    let db = new Database(dir);
    try {
        db.exec("CREATE TABLE docs (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO docs VALUES (1, 'old')");
        const oldSlot = db._catalog.getColumn('docs', 'body').slotId;
        db.exec('ALTER TABLE docs DROP COLUMN body');
        db.close();
        db = new Database(dir);
        assert.deepEqual(db.prepare('SELECT * FROM docs').raw().all(), [[1]]);
        assert.ok(db.compact() > 0);
        db.exec("ALTER TABLE docs ADD COLUMN body TEXT DEFAULT 'new'; INSERT INTO docs VALUES (2, 'next')");
        assert.notEqual(db._catalog.getColumn('docs', 'body').slotId, oldSlot);
        db.close();
        db = new Database(dir);
        assert.deepEqual(db.prepare('SELECT * FROM docs ORDER BY id').raw().all(), [[1, 'new'], [2, 'next']]);
    } finally {
        db.close();
    }
});

test('column DDL with an uncertain catalog write requires reopening', t => {
    const dir = fixture(t);
    let db = new Database(dir);
    try {
        db.exec("CREATE TABLE docs (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO docs VALUES (1, 'old')");
        const atomic = Durable.atomic;
        Durable.atomic = (file, bytes) => {
            atomic(file, bytes);
            if (file.endsWith('catalog.json')) throw Error('injected post-rename error');
        };
        try {
            assert.throws(() => db.exec('ALTER TABLE docs RENAME COLUMN body TO content'), {code: 'COMMIT_UNKNOWN'});
            assert.throws(() => db.prepare('SELECT * FROM docs').get(), /reopen/);
        } finally {
            Durable.atomic = atomic;
        }
        db.close();
        db = new Database(dir);
        assert.equal(db.prepare('SELECT content FROM docs').pluck().get(), 'old');
    } finally {
        db.close();
    }
});
