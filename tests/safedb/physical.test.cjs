'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const DB=require('../../classes/Safecloud/DB');
const os=require('node:os'),fs=require('node:fs'),path=require('node:path');
const dir=t=>{
    const d=fs.mkdtempSync(path.join(os.tmpdir(),'sc-physical-'));
    t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;
};
test('statement failure in a direct transaction preserves earlier writes but removes every failed row and index entry',t=>{
    const db=new DB(dir(t));t.after(()=>db.close());
    db.exec("CREATE TABLE inventory (id INT PRIMARY KEY, sku TEXT); CREATE UNIQUE INDEX unique_sku ON inventory(sku); BEGIN; INSERT INTO inventory VALUES (4,'base'); SAVEPOINT s");
    assert.throws(()=>db.exec("INSERT INTO inventory VALUES (9,'temporary'),(10,'base')"),/UNIQUE/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM inventory').get().n,1);
    db.exec("INSERT INTO inventory VALUES (11,'temporary'); ROLLBACK TO s; INSERT INTO inventory VALUES (12,'temporary'); COMMIT");
    assert.deepEqual(db.prepare('SELECT id FROM inventory ORDER BY id').all().map(r=>r.id),[4,12]);
});
test('auto-increment high water survives WAL replay even when the largest assigned row was deleted before flush',t=>{
    const d=dir(t),db=new DB(d);
    db.exec('CREATE TABLE ids (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT); BEGIN');
    db.exec("INSERT INTO ids (value) VALUES ('keep'),('removed'); DELETE FROM ids WHERE id=2");
    db._engine.flush=()=>{throw Error('forced checkpoint failure');};
    assert.throws(()=>db.exec('COMMIT'),/unknown/);db.close();
    const reopened=new DB(d);
    assert.equal(reopened.prepare("INSERT INTO ids (value) VALUES ('next')").run().lastInsertRowid,3);
    reopened.close();
});
test('re-encoding persists per-slot policy and handles dictionary overflow after restart',t=>{
    const d=dir(t),db=new DB(d);
    db.exec("CREATE TABLE docs (id INT PRIMARY KEY, title TEXT); INSERT INTO docs VALUES(1,'first')");
    db.setEncoding('docs','title','dict');
    db.exec('ALTER TABLE docs RENAME COLUMN title TO subject');
    db.close();
    const next=new DB(d);t.after(()=>next.close());
    assert.equal(next._catalog.getTable('docs').encodings[2],'dict');
    const insert=next.prepare('INSERT INTO docs VALUES (?,?)');
    next.transaction(()=>{for(let i=2;i<450;i++)insert.run(i,'v'+i);})();
    next.setEncoding('docs','subject','rle');
    next.compact();
    assert.equal(next.prepare('SELECT subject FROM docs WHERE id=440').get().subject,'v440');
    assert.throws(()=>next.setEncoding('docs','subject','unknown'),/encoding/);
});
