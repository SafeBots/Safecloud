'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');
const {test} = require('node:test');
const mysql = require('mysql2/promise');
const Database = require('../../classes/Safecloud/DB');

function fixture(t, name = ':memory:') {
    const db = new Database(name);
    t.after(() => db.close());
    db.exec(`
        CREATE TABLE balances (id INTEGER PRIMARY KEY, amount INTEGER, note BLOB);
        CREATE INDEX by_amount ON balances(amount);
        INSERT INTO balances (id, amount) VALUES (1, 10), (2, 20);
        CREATE TABLE ledger (id INTEGER PRIMARY KEY, label TEXT);
    `);
    return db;
}

const amounts = connection => connection.prepare('SELECT amount FROM balances ORDER BY id').pluck().all();
const conflict = error => error.code === 'SERIALIZATION_FAILURE' && error.sqlState === '40001';

test('private writes and repeatable snapshots survive commits, checkpoint, and compaction', t => {
    const db = fixture(t);
    const reader = db.openSession();
    const writer = db.openSession();
    reader.execute('BEGIN');
    writer.execute('BEGIN');
    writer.execute('DELETE FROM balances WHERE id = 1');
    writer.execute('UPDATE balances SET amount = 30 WHERE id = 2');
    writer.execute('INSERT INTO balances (id, amount) VALUES (3, 40)');
    assert.deepEqual(amounts(writer), [30, 40]);
    assert.deepEqual(amounts(reader), [10, 20]);
    assert.deepEqual(amounts(db), [10, 20]);
    assert.equal(db.compact(), 0);
    writer.execute('COMMIT');
    assert.deepEqual(amounts(db), [30, 40]);
    assert.equal(db.compact() > 0, true);
    assert.deepEqual(amounts(reader), [10, 20]);

    const later = db.openSession();
    later.execute('BEGIN');
    db.exec('UPDATE balances SET amount = 31 WHERE id = 2');
    reader.close();
    assert.deepEqual(amounts(later), [30, 40]);
    later.execute('COMMIT');
    assert.equal(db._engine._deltaIndex.stores.size, 0);
});

test('READ COMMITTED refreshes per statement and retains first-write conflict checks', t => {
    const db = fixture(t);
    const client = db.openSession({isolation: 'READ COMMITTED'});
    client.execute('BEGIN');
    client.execute('UPDATE balances SET amount = 12 WHERE id = 1');
    db.exec('UPDATE balances SET amount = 11 WHERE id = 1; INSERT INTO balances (id, amount) VALUES (3, 30)');
    assert.deepEqual(amounts(client), [12, 20, 30]);
    assert.throws(() => client.execute('COMMIT'), conflict);
    assert.equal(client.inTransaction, false);
    assert.deepEqual(amounts(client), [11, 20, 30]);

    client.execute('BEGIN');
    db.exec('UPDATE balances SET amount = 31 WHERE id = 3');
    client.execute('UPDATE balances SET amount = amount + 1 WHERE id = 3');
    client.execute('COMMIT');
    assert.deepEqual(amounts(client), [11, 20, 32]);
});

test('snapshot isolation allows disjoint writes and aborts the second writer on the same row', t => {
    const db = fixture(t);
    const a = db.openSession();
    const b = db.openSession();
    a.execute('BEGIN');
    b.execute('BEGIN');
    a.execute('UPDATE balances SET amount = 1 WHERE id = 1');
    b.execute('UPDATE balances SET amount = 2 WHERE id = 2');
    a.execute('COMMIT');
    b.execute('COMMIT');
    assert.deepEqual(amounts(db), [1, 2]);

    a.execute('BEGIN');
    b.execute('BEGIN');
    a.execute('UPDATE balances SET amount = 10 WHERE id = 1');
    b.execute('UPDATE balances SET amount = 100 WHERE id = 1');
    b.execute('COMMIT');
    assert.throws(() => a.execute('COMMIT'), conflict);
    assert.deepEqual(amounts(db), [100, 2]);
});

test('SERIALIZABLE rejects write skew and phantoms across tables', t => {
    const db = fixture(t);
    const a = db.openSession({isolation: 'SERIALIZABLE'});
    const b = db.openSession({isolation: 'SERIALIZABLE'});
    a.execute('BEGIN');
    b.execute('BEGIN');
    assert.deepEqual(amounts(a), [10, 20]);
    assert.deepEqual(amounts(b), [10, 20]);
    a.execute('UPDATE balances SET amount = 0 WHERE id = 1');
    b.execute('UPDATE balances SET amount = 0 WHERE id = 2');
    a.execute('COMMIT');
    assert.throws(() => b.execute('COMMIT'), conflict);

    a.execute('BEGIN');
    b.execute('BEGIN');
    assert.deepEqual(a.execute('SELECT id FROM ledger WHERE id > 0').rows, []);
    assert.deepEqual(amounts(b), [0, 20]);
    b.execute("INSERT INTO ledger VALUES (1, 'phantom')");
    a.execute('UPDATE balances SET amount = 99 WHERE id = 2');
    b.execute('COMMIT');
    assert.throws(() => a.execute('COMMIT'), conflict);
    assert.deepEqual(amounts(db), [0, 20]);
});

test('separate savepoints, failed statements, and binary values keep a private write set', t => {
    const db = fixture(t);
    const a = db.openSession();
    const b = db.openSession();
    a.execute('BEGIN');
    b.execute('BEGIN');
    const payload = Buffer.from('private');
    a.prepare('UPDATE balances SET note = ? WHERE id = 1').run(payload);
    payload.fill(0);
    a.execute('SAVEPOINT s');
    b.execute('SAVEPOINT s');
    assert.throws(() => a.execute('INSERT INTO balances (id, amount) VALUES (4, 4), (1, 99)'), /UNIQUE/);
    a.execute('UPDATE balances SET amount = 50 WHERE id = 1');
    b.execute('UPDATE balances SET amount = 60 WHERE id = 2');
    a.execute('ROLLBACK TO s');
    assert.deepEqual(amounts(a), [10, 20]);
    assert.deepEqual(amounts(b), [10, 60]);
    const selection = a.prepare('SELECT note FROM balances WHERE id = 1').pluck();
    const returned = selection.get();
    assert.equal(returned.toString(), 'private');
    returned.fill(0);
    assert.equal(selection.get().toString(), 'private');
    b.execute('COMMIT');
    a.execute('RELEASE SAVEPOINT s');
    a.execute('COMMIT');
    assert.equal(db.prepare('SELECT note FROM balances WHERE id = 1').pluck().get().toString(), 'private');
    assert.deepEqual(amounts(db), [10, 60]);
});

test('concurrent inserts cannot publish duplicate secondary unique keys', t => {
    const db = fixture(t);
    db.exec('CREATE UNIQUE INDEX unique_label ON ledger(label)');
    const a = db.openSession();
    const b = db.openSession();
    a.execute('BEGIN');
    b.execute('BEGIN');
    a.execute("INSERT INTO ledger VALUES (1, 'same')");
    b.execute("INSERT INTO ledger VALUES (2, 'same')");
    a.execute('COMMIT');
    assert.throws(() => b.execute('COMMIT'), conflict);
    assert.throws(() => b.execute("INSERT INTO ledger VALUES (2, 'same')"), /UNIQUE/);
    assert.equal(db._engine._idxStore('unique_label').count(), 1);
});

test('direct transactions, row locks, and schema changes respect active snapshots', t => {
    const db = fixture(t);
    const a = db.openSession();
    const b = db.openSession();
    a.execute('BEGIN');
    a.execute('SELECT id FROM balances WHERE id = 1', [], 'X');
    assert.deepEqual(amounts(b), [10, 20]);
    assert.throws(() => b.execute('UPDATE balances SET amount = 90 WHERE id = 1'), {code: 'LOCK_CONFLICT'});
    assert.throws(() => db.exec('UPDATE balances SET amount = 90 WHERE id = 1'), {code: 'LOCK_CONFLICT'});
    assert.throws(() => db.exec('DROP INDEX by_amount'), /snapshots/);
    assert.throws(() => a.execute('CREATE TABLE disallowed (id INT)'), /inside transaction/);
    db.exec('BEGIN');
    assert.throws(() => amounts(b), /direct database transaction/);
    db.exec('ROLLBACK');
    a.close();
    b.execute('UPDATE balances SET amount = 90 WHERE id = 1');
    b.execute('DROP INDEX by_amount');
    b.execute('BEGIN');
    db.close();
    assert.throws(() => amounts(b), /closed/);
});

test('session commits replay from the durable WAL, and private changes disappear after SIGKILL', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safedb-mvcc-'));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    fixture(t, dir).close();
    const modulePath = require.resolve('../../classes/Safecloud/DB');
    const run = body => spawnSync(process.execPath, ['-e', `
        const db = new (require(${JSON.stringify(modulePath)}))(${JSON.stringify(dir)});
        const session = db.openSession();
        session.execute('BEGIN');
        session.execute('UPDATE balances SET amount = 77 WHERE id = 1');
        session.execute("INSERT INTO ledger VALUES (1, 'paid')");
        ${body}
        process.kill(process.pid, 'SIGKILL');
    `], {encoding: 'utf8', timeout: 10000});
    let child = run('');
    assert.equal(child.signal, 'SIGKILL', child.stderr);
    let db = new Database(dir);
    assert.deepEqual(amounts(db), [10, 20]);
    assert.equal(db.prepare('SELECT count(*) AS n FROM ledger').pluck().get(), 0);
    db.close();

    child = run(`db._engine._wal.checkpoint = () => process.kill(process.pid, 'SIGKILL');
        session.execute('COMMIT');`);
    assert.equal(child.signal, 'SIGKILL', child.stderr);
    db = new Database(dir);
    try {
        assert.deepEqual(amounts(db), [77, 20]);
        assert.equal(db.prepare('SELECT label FROM ledger').pluck().get(), 'paid');
        assert.equal(db._engine._idxStore('by_amount').count(), 2);
    } finally {
        db.close();
    }
});

test('two real MySQL clients use independent text and binary transactions', {timeout: 12000}, async t => {
    const db = fixture(t);
    const password = 'Fixture!Passw0rd#743';
    const server = new Database.MySQLServer(db, {port: 0, password});
    await new Promise((resolve, reject) => server.listen(err => err ? reject(err) : resolve()));
    const connect = () => mysql.createConnection({
        host: '127.0.0.1', port: server.address().port, user: 'fixture', password
    });
    const clients = [];
    try {
        const a = await connect();
        clients.push(a);
        const b = await connect();
        clients.push(b);
        await a.beginTransaction();
        await b.beginTransaction();
        await a.execute('UPDATE balances SET amount = ? WHERE id = ?', [88, 1]);
        assert.equal((await a.execute('SELECT amount FROM balances WHERE id = ?', [1]))[0][0].amount, '88');
        assert.equal((await b.query('SELECT amount FROM balances WHERE id = 1'))[0][0].amount, 10);
        await b.query('SAVEPOINT same_name');
        await b.execute('UPDATE balances SET amount = ? WHERE id = ?', [22, 2]);
        await a.query('SAVEPOINT same_name');
        await a.execute('UPDATE balances SET amount = ? WHERE id = ?', [99, 1]);
        await a.query('ROLLBACK TO SAVEPOINT same_name');
        await a.commit();
        assert.equal((await b.query('SELECT amount FROM balances WHERE id = 1'))[0][0].amount, 10);
        await b.commit();
        assert.deepEqual(amounts(db), [88, 22]);

        await a.query('SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED');
        assert.equal((await a.query('SELECT @@transaction_isolation AS level'))[0][0].level, 'READ-COMMITTED');
        assert.equal((await b.query('SELECT @@transaction_isolation AS level'))[0][0].level, 'REPEATABLE-READ');
        await a.beginTransaction();
        await b.query('UPDATE balances SET amount = 51 WHERE id = 1');
        assert.equal((await a.execute('SELECT amount FROM balances WHERE id = ?', [1]))[0][0].amount, '51');
        await a.query('UPDATE balances SET amount = 52 WHERE id = 1');
        await b.query('UPDATE balances SET amount = 53 WHERE id = 1');
        await assert.rejects(a.commit(), {errno: 1213, sqlState: '40001'});
        assert.equal((await a.query('SELECT amount FROM balances WHERE id = 1'))[0][0].amount, 53);

        await a.query('SET autocommit = 0');
        await a.query('UPDATE balances SET amount = 54 WHERE id = 1');
        assert.equal((await b.query('SELECT amount FROM balances WHERE id = 1'))[0][0].amount, 53);
        await a.query('SET autocommit = 1');
        assert.equal((await b.query('SELECT amount FROM balances WHERE id = 1'))[0][0].amount, 54);
        assert.deepEqual((await b.query('SELECT * FROM balances WHERE id = 999'))[0], []);

        await a.beginTransaction();
        await a.query('UPDATE balances SET amount = 100 WHERE id = 1');
        a.destroy();
        for (let attempt = 0; db._engine._deltaIndex.active.size && attempt < 50; attempt++) await delay(10);
        assert.equal(db._engine._deltaIndex.active.size, 0);
        assert.deepEqual(amounts(db), [54, 22]);
    } finally {
        for (const client of clients) client.destroy();
        await new Promise(resolve => server.close(resolve));
    }
});

test('primary-key moves validate both keys and a failed constraint leaves the transaction intact', t => {
    const db = fixture(t);
    const a = db.openSession();
    const b = db.openSession();
    a.execute('BEGIN');
    b.execute('BEGIN');
    a.execute('UPDATE balances SET id = 3, amount = 33 WHERE id = 1');
    assert.throws(() => a.execute('UPDATE balances SET id = 2 WHERE id = 3'), /UNIQUE/);
    b.execute('INSERT INTO balances (id, amount) VALUES (3, 333)');
    b.execute('COMMIT');
    assert.throws(() => a.execute('COMMIT'), conflict);
    assert.deepEqual(amounts(db), [10, 20, 333]);
    a.execute('UPDATE balances SET id = 4 WHERE id = 1');
    assert.throws(() => a.execute('UPDATE balances SET id = NULL WHERE id = 4'), /NOT NULL/);
    assert.deepEqual(a.prepare('SELECT id FROM balances ORDER BY id').pluck().all(), [2, 3, 4]);
    assert.equal(db._engine._idxStore('by_amount').count(), 3);
});

test('ambiguous session commit invalidates the database and every active snapshot', t => {
    const db = fixture(t);
    const writer = db.openSession();
    const reader = db.openSession();
    reader.execute('BEGIN');
    writer.execute('BEGIN');
    writer.execute('UPDATE balances SET amount = 42 WHERE id = 1');
    db._engine._store('balances').flush = () => { throw Error('injected materialization failure'); };
    assert.throws(() => writer.commitTx(), {code: 'COMMIT_UNKNOWN'});
    assert.equal(writer.inTransaction, false);
    assert.throws(() => amounts(reader), /reopen database|requires reopen/);
    db.close();
    assert.equal(db._engine._deltaIndex.active.size, 0);
});
