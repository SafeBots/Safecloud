'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {spawnSync} = require('node:child_process');
const crypto = require('node:crypto');
const DB = require('../../classes/Safecloud/DB');
const Durable = require('../../classes/Safecloud/DB/DurableFile');
const modulePath = require.resolve('../../classes/Safecloud/DB');

function temp(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safedb-v2-ddl-'));
    t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
    return dir;
}
function dbFor(t, options) {
    const db = new DB(temp(t), options);
    t.after(() => db.close());
    return db;
}
const limited = {code:'SAFEDB_LIMIT'};

test('one database shares eviction, dirty, index and transaction budgets across tables and connections', t => {
    const db = dbFor(t, {limits:{maxDirtyPages:2,maxBytes:256*1024,maxTransactionBytes:20000}});
    db.exec("CREATE TABLE a(id INT PRIMARY KEY, name TEXT); CREATE TABLE b(id INT PRIMARY KEY, name TEXT); INSERT INTO a VALUES(1,'one')");
    assert.throws(() => db.exec("BEGIN; INSERT INTO b VALUES(1,'one'); UPDATE a SET name='bad'"), limited);
    assert.equal(db.stats().dirtyPages,0);
    assert.equal(db.prepare('SELECT name FROM a').pluck().get(),'one');
    assert.equal(db.prepare('SELECT COUNT(*) FROM b').pluck().get(),0);
    const s = db.openSession();
    s.execute('BEGIN');
    s.execute('SAVEPOINT before_write');
    assert.throws(() => s.execute('UPDATE a SET name=?',['x'.repeat(20000)]), limited);
    s.execute('UPDATE a SET name=?',['x'.repeat(6000)]);
    assert.throws(() => db.openSession().execute('UPDATE a SET name=?',['y'.repeat(6000)]), limited);
    s.execute('ROLLBACK TO before_write');
    s.close();
    assert.equal(db.stats().transactionBytes,0);
    db.exec("UPDATE a SET name='valid'");
    assert.equal(db.prepare('SELECT name FROM a').pluck().get(),'valid');
    const small = dbFor(t, {maxIndexBytes:180});
    small.exec('CREATE TABLE t(id INT PRIMARY KEY); INSERT INTO t VALUES(1)');
    assert.throws(() => small.exec('INSERT INTO t VALUES(2)'), limited);
    assert.deepEqual(small.prepare('SELECT id FROM t').pluck().all(),[1]);
});

test('history backpressure precedes WAL publication and releases on reader close', t => {
    const db = dbFor(t,{maxHistoryBytes:800});
    db.exec("CREATE TABLE t(id INT PRIMARY KEY, n TEXT); INSERT INTO t VALUES(1,'a')");
    const reader = db.openSession();
    reader.execute('BEGIN');
    db.prepare('UPDATE t SET n=?').run('x'.repeat(512));
    const checkpoint = db.stats().checkpoint;
    assert.ok(db.stats().historyBytes > 0);
    assert.throws(() => db.exec("UPDATE t SET n='discard'"), limited);
    assert.equal(db.stats().checkpoint, checkpoint);
    assert.equal(reader.prepare('SELECT n FROM t').pluck().get(),'a');
    reader.close();
    assert.equal(db.stats().historyBytes,0);
    db.exec("UPDATE t SET n='now'");
    assert.equal(db.prepare('SELECT n FROM t').pluck().get(),'now');
});

test('indexed execution and conservative zones agree with scans, including dirty data, mixed types, OR and MVCC', t => {
    const db = dbFor(t);
    db.exec('CREATE TABLE samples (id INT PRIMARY KEY, category TEXT, amount INT, payload BLOB)');
    const ins = db.prepare('INSERT INTO samples VALUES (?,?,?,?)');
    db.transaction(() => { for (let i=0;i<10030;i++) ins.run(i, i%9 === 0 ? null : 'g'+(i%11), i, Buffer.from([i%251])); })();
    db.exec('CREATE INDEX by_group ON samples(category, id)');
    const plan = () => db._engine.lastPlan;
    const store = db._engine._store('samples');
    store.all = () => assert.fail('no all-row materialization');
    assert.equal(db.prepare('SELECT amount FROM samples WHERE id=?').pluck().get(4301),4301);
    assert.equal(plan().access,'primary');
    assert.equal(plan().examined,1);
    const result = db.prepare('SELECT id FROM samples WHERE category=? AND id BETWEEN ? AND ? ORDER BY id').pluck().all('g2', 110, 3100);
    const expected = Array.from({length:2991},(_,i)=>i+110).filter(i => i%9 && i%11===2);
    assert.deepEqual(result, expected);
    assert.equal(plan().index,'by_group');
    assert.equal(plan().examined, expected.length);
    assert.equal(db.prepare('SELECT COUNT(*) FROM samples WHERE amount >= ?').pluck().get(9500),530);
    assert.equal(plan().prunedPages,2);
    assert.ok(plan().batches > 1);
    db.exec('BEGIN; UPDATE samples SET amount=12000 WHERE id=11');
    assert.equal(db.prepare('SELECT COUNT(*) FROM samples WHERE amount >= 9500').pluck().get(),531);
    db.exec('ROLLBACK');
    assert.equal(db.prepare('SELECT COUNT(*) FROM samples WHERE id=? OR id=?').pluck().get(1,2),2);
    assert.equal(plan().access,'scan');
    assert.equal(db.prepare('SELECT id FROM samples WHERE id=?').pluck().get('001'),1);
    assert.equal(plan().access,'scan');
    const r = db.openSession(); r.execute('BEGIN');
    db.exec("UPDATE samples SET category='moved' WHERE id=2; DELETE FROM samples WHERE id=13");
    assert.deepEqual(r.prepare('SELECT id FROM samples WHERE category=? AND id<20 ORDER BY id').pluck().all('g2'),[2,13]);
    r.execute("UPDATE samples SET category='private' WHERE id=2");
    assert.deepEqual(r.prepare('SELECT id FROM samples WHERE category=?').pluck().all('private'),[2]);
    assert.equal(r.lastPlan.access,'secondary');
    r.close();
    assert.equal(db.prepare('SELECT id FROM samples WHERE category=?').pluck().get('moved'),2);
});

test('bounded streaming iteration, scoped distinct, grouped aggregates and correct placeholder positions', t => {
    const db = dbFor(t,{maxResultBytes:4096});
    db.exec('CREATE TABLE items(id INT PRIMARY KEY, g TEXT, qty INT)');
    const put = db.prepare('INSERT INTO items VALUES(?,?,?)');
    db.transaction(() => { for (let i=0;i<515;i++) put.run(i,i%5===0?null:'g'+(i%3),i); })();
    db.exec('DELETE FROM items WHERE id=1');
    assert.throws(() => db.prepare('SELECT * FROM items').all(), limited);
    const stream = db.prepare('SELECT id FROM items WHERE id>=?').pluck().iterate(2);
    assert.equal(stream.next().value,2);
    assert.equal(db._engine.lastPlan.examined,1);
    assert.equal([...stream].length,512);
    assert.equal(db.prepare('SELECT COUNT(DISTINCT g) FROM items WHERE id<4').pluck().get(),2);
    assert.equal(db.prepare('SELECT COUNT(*) FROM items WHERE id<0').pluck().get(),0);
    assert.equal(db.prepare('SELECT ? AS a FROM items WHERE (id=? OR qty=?) AND id>=? LIMIT ? OFFSET ?').pluck().get('bound',2,3,2,1,1),'bound');
    assert.deepEqual(db.prepare('SELECT g, COUNT(*) AS n, SUM(qty) AS total FROM items WHERE id<9 GROUP BY g HAVING COUNT(*)>? ORDER BY g').raw().all(1),
        [[null,2,5],['g0',2,9],['g1',2,11],['g2',2,10]]);
    const it = db.prepare('SELECT id FROM items').iterate();
    it.next();
    db.exec('UPDATE items SET qty=1000 WHERE id=3');
    assert.throws(() => it.next(),/invalidated/);
    assert.equal(db.prepare("SELECT 'REAL AUTOINCREMENT' AS v").pluck().get(),'REAL AUTOINCREMENT');
});

test('catalog v2 preserves identities and prevents stale rows after type change, rename and name reuse', t => {
    const dir = temp(t);
    let db = new DB(dir); t.after(() => db.close());
    db.exec("CREATE TABLE things (id INT PRIMARY KEY, n TEXT); INSERT INTO things VALUES(1,'123'),(2,'456'); CREATE UNIQUE INDEX num ON things(n)");
    const {id,columns} = db._catalog.getTable('things');
    db.exec('ALTER TABLE things CHANGE COLUMN n quantity INT NOT NULL; RENAME TABLE things TO inventory');
    assert.equal(db._catalog.getTable('inventory').id, id);
    assert.equal(db._catalog.getColumn('inventory','quantity').slotId,columns[1].slotId);
    db.exec("CREATE TABLE things (id INT PRIMARY KEY, label TEXT); INSERT INTO things VALUES (1,'new')");
    assert.throws(() => db.exec('ALTER TABLE inventory MODIFY quantity VARCHAR(2)'), /lose data/);
    db.exec('ALTER TABLE inventory MODIFY quantity BIGINT NOT NULL; ALTER TABLE things RENAME TO labels');
    db.close(); db = new DB(dir);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'catalog.json'))).v, 2);
    assert.deepEqual(db.prepare('SELECT * FROM inventory WHERE quantity=456').raw().all(),[[2,456]]);
    assert.equal(db._engine.lastPlan.index,'num');
    assert.throws(() => db.exec('INSERT INTO inventory VALUES(3,456)'),/UNIQUE/);
    assert.equal(db.prepare('SELECT label FROM labels').pluck().get(),'new');
    db.exec('DROP TABLE inventory; CREATE TABLE inventory (id INT PRIMARY KEY, n TEXT)');
    assert.equal(db.prepare('SELECT COUNT(*) FROM inventory').pluck().get(),0);
    assert.notEqual(db._catalog.getTable('inventory').id,id);
    assert.throws(() => db.exec('CREATE TABLE ref(k INT, FOREIGN KEY(k) REFERENCES labels(id))'),/Unsupported/);
});

test('legacy row and catalog migration preserves the source and rejects catalog rollback', t => {
    const dir = temp(t), file = path.join(dir,'catalog.json');
    const v1 = {v:1,tables:{a:{name:'a',primaryKey:['id'],autoRowid:false,_nextRowid:2,
        columns:[{name:'id',type:'INT',primaryKey:true},{name:'value',type:'BLOB'}],constraints:[]}},indexes:{}};
    fs.writeFileSync(file,JSON.stringify(v1));
    const legacy = path.join(dir,'tables','a.json');
    fs.mkdirSync(path.dirname(legacy));
    const store = new DB.TableStore(legacy);
    store.set(DB.KeyCodec.encodeTuple([1]),{id:1,value:Buffer.from([1,2,255])}); store.flush();
    const db = new DB(dir);
    try { assert.deepEqual(db.prepare('SELECT value FROM a').pluck().get(),Buffer.from([1,2,255])); }
    finally { db.close(); }
    assert.ok(fs.existsSync(legacy));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'catalog-v1.backup'))), v1);
    fs.writeFileSync(file, JSON.stringify(v1));
    assert.throws(() => new DB(dir),/Invalid database catalog/);
});

test('failed unique builds and catalog publication leave prior schema readable', t => {
    const db = dbFor(t);
    db.exec("CREATE TABLE t(id INT PRIMARY KEY,v TEXT); INSERT INTO t VALUES(1,'a'),(2,'a')");
    assert.throws(() => db.exec('CREATE UNIQUE INDEX vx ON t(v)'),/UNIQUE/);
    assert.equal(db._catalog.getIndex('vx'),null);
    db.exec('CREATE INDEX vx ON t(v)');
    assert.equal(db.prepare("SELECT COUNT(*) FROM t WHERE v='a'").pluck().get(),2);
    const write = Durable.atomic;
    Durable.atomic = (file,...args) => {
        if (file.endsWith('catalog.json')) throw Error('disk failure');
        return write(file,...args);
    };
    try { assert.throws(() => db.exec('DROP TABLE t'),{code:'COMMIT_UNKNOWN'}); }
    finally { Durable.atomic = write; }
    db.close();
    const restored = new DB(db.name);
    try { assert.equal(restored.prepare("SELECT COUNT(*) FROM t WHERE v='a'").pluck().get(),2); }
    finally { restored.close(); }
});

for (const after of [false,true]) test('SIGKILL ' + (after?'after':'before') + ' DDL catalog switch', t => {
    const dir = temp(t), db = new DB(dir);
    db.exec("CREATE TABLE t(id INT PRIMARY KEY,v TEXT); INSERT INTO t VALUES(1,'40'); CREATE INDEX idx ON t(v)");
    db.close();
    const code = 'const DB=require('+JSON.stringify(modulePath)+'),D=require('+JSON.stringify(require.resolve('../../classes/Safecloud/DB/DurableFile'))+');' +
        'const db=new DB('+JSON.stringify(dir)+'),write=D.atomic;D.atomic=(f,...a)=>{if(!f.endsWith("catalog.json"))return write(f,...a);' +
        (after?'write(f,...a);':'') + 'process.kill(process.pid,"SIGKILL")};db.exec("ALTER TABLE t CHANGE v qty INT")';
    const r = spawnSync(process.execPath,['-e',code],{encoding:'utf8',timeout:15000});
    assert.equal(r.signal,'SIGKILL',r.stderr);
    const reopened = new DB(dir);
    try {
        const column = after ? 'qty' : 'v', wanted = after ? 40 : '40';
        assert.equal(reopened.prepare('SELECT '+column+' FROM t WHERE '+column+'=?').pluck().get(wanted),wanted);
        assert.equal(reopened._engine.lastPlan.index,'idx');
    } finally { reopened.close(); }
});

test('encrypted WAL, pages, indexes and catalog contain no tenant markers, fail closed on wrong key', t => {
    const dir=temp(t), key=crypto.randomBytes(32);
    const options = {key,tenant:'tenant-A'};
    const db = new DB(dir,options);
    db.exec("CREATE TABLE never_visible(id INT PRIMARY KEY, private_value TEXT); CREATE INDEX sensitive_idx ON never_visible(private_value)");
    const flush = db._engine.flush;
    db._engine.flush = () => { throw Error('interrupted checkpoint'); };
    assert.throws(() => db.exec("INSERT INTO never_visible VALUES(8,'private tenant marker')"),{code:'COMMIT_UNKNOWN'});
    db._engine.flush = flush;
    db.close();
    function opaque() {
        for (const file of fs.readdirSync(dir,{recursive:true})) {
            const f = path.join(dir,file);
            if (fs.statSync(f).isFile()) {
                assert.doesNotMatch(file,/never_visible|sensitive|private_value/);
                assert.doesNotMatch(fs.readFileSync(f,'latin1'),/private tenant marker|never_visible|private_value/);
            }
        }
    }
    opaque();
    assert.throws(() => new DB(dir,{key:crypto.randomBytes(32),tenant:'tenant-A'}));
    assert.throws(() => new DB(dir,{key,tenant:'tenant-B'}));
    const recovered = new DB(dir,options);
    try { assert.equal(recovered.prepare('SELECT private_value FROM never_visible').pluck().get(),'private tenant marker'); }
    finally { recovered.close(); }
    opaque();
});
