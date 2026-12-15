'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const root=path.resolve(__dirname,'../..'),dbModule=path.join(root,'classes/Safecloud/DB'),DB=require(dbModule),Durable=require(dbModule+'/DurableFile');
function fixture(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'safedb-durable-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));const db=new DB(d);db.exec('CREATE TABLE a (id INTEGER PRIMARY KEY, v BLOB); CREATE TABLE b (id INTEGER PRIMARY KEY, v TEXT); CREATE INDEX b_v ON b(v)');db.prepare('INSERT INTO a VALUES (?,?)').run(1,Buffer.from('old'));db.exec("INSERT INTO b VALUES (1,'old')");db.close();return d;}
function child(d,code){return cp.spawnSync(process.execPath,['-e',`const DB=require(${JSON.stringify(dbModule)}),d=${JSON.stringify(d)},db=new DB(d);${code}`],{encoding:'utf8',timeout:30000});}
function verify(d,a,b){const db=new DB(d);try{assert.equal(db.prepare('SELECT v FROM a WHERE id=1').get().v.toString(),a);assert.equal(db.prepare('SELECT v FROM b WHERE id=1').get().v,b);}finally{db.close();}}
const mutate=`db.prepare('UPDATE a SET v=? WHERE id=1').run(Buffer.from('new'));db.exec("UPDATE b SET v='new' WHERE id=1");`;
const kill=`process.kill(process.pid,'SIGKILL')`;
test('autocommit survives immediate process death without close',t=>{const d=fixture(t);const r=child(d,`db.prepare('UPDATE a SET v=? WHERE id=1').run(Buffer.from('new'));${kill}`);assert.equal(r.signal,'SIGKILL',r.stderr);verify(d,'new','old');});
test('uncommitted transaction and close rollback never materialize dirty pages',t=>{const d=fixture(t);const r=child(d,`db.exec('BEGIN');${mutate}${kill}`);assert.equal(r.signal,'SIGKILL',r.stderr);verify(d,'old','old');const db=new DB(d);db.exec('BEGIN');db.exec("UPDATE b SET v='bad' WHERE id=1");assert.throws(()=>db.flush(),/active transaction/);db.close();verify(d,'old','old');});
for(const stage of ['after-wal','after-first-table','before-checkpoint'])test('SIGKILL '+stage+' recovers atomic cross-table commit',t=>{
 const d=fixture(t);let hook;
 if(stage==='after-wal')hook=`const w=db._engine._wal,o=w.commit.bind(w);w.commit=(...a)=>{o(...a);${kill}};`;
 else if(stage==='after-first-table')hook=`const s=db._engine._store('a'),o=s.flush.bind(s);s.flush=()=>{o();${kill}};`;
 else hook=`db._engine._wal.checkpoint=()=>{${kill}};`;
 const r=child(d,`db.exec('BEGIN');${mutate}${hook}db.exec('COMMIT');`);assert.equal(r.signal,'SIGKILL',r.stderr);verify(d,'new','new');verify(d,'new','new');
});
test('ambiguous commit poisons handle; reopening recovers committed transaction',t=>{
 const d=fixture(t),db=new DB(d);const s=db._engine._store('a');s.flush=()=>{throw Error('injected I/O failure')};
 assert.throws(()=>db.prepare('UPDATE a SET v=? WHERE id=1').run(Buffer.from('new')),e=>e.code==='COMMIT_UNKNOWN');assert.throws(()=>db.prepare('SELECT * FROM a').all(),/reopen/);db.close();verify(d,'new','old');
});
test('fdatasync failure is never acknowledged; malformed complete WAL fails closed',t=>{
 const d=fixture(t),db=new DB(d),sync=fs.fdatasyncSync;fs.fdatasyncSync=()=>{throw Error('injected sync failure')};
 try{assert.throws(()=>db.exec("UPDATE b SET v='new' WHERE id=1"),e=>e.code==='COMMIT_UNKNOWN');}finally{fs.fdatasyncSync=sync;db.close();}
 // A sync error is ambiguous: the bytes may already be durable. Do not assume rollback.
 const f=path.join(d,'wal.ndjson');const raw=fs.readFileSync(f,'utf8');fs.writeFileSync(f,raw.replace('"v":"new"','"v":"bad"'));assert.throws(()=>new DB(d),/checksum/);
 fs.writeFileSync(f,raw);verify(d,'old','new');fs.appendFileSync(f,'{bad complete record}\n');assert.throws(()=>new DB(d));
});
test('torn uncommitted WAL tail discarded, complete committed history retained',t=>{
 const d=fixture(t),f=path.join(d,'wal.ndjson');fs.appendFileSync(f,'{"op":"set","tx":999');verify(d,'old','old');assert.ok(fs.readFileSync(f,'utf8').endsWith('\n'));
 const db=new DB(d);db.exec("UPDATE b SET v='next' WHERE id=1");db.close();verify(d,'old','next');
});
test('same-process and independent-process writer exclusion, SIGKILL releases lock',t=>{
 const d=fixture(t),db=new DB(d);assert.throws(()=>new DB(d),/writer already open/);const r=child(d,'db.close()');assert.notEqual(r.status,0);assert.match(r.stderr,/writer unavailable/);db.close();
 const k=child(d,kill);assert.equal(k.signal,'SIGKILL');verify(d,'old','old');
});
test('savepoint restores previously changed row and index; failed autocommit statement rolls back',t=>{
 const d=fixture(t),db=new DB(d);db.exec('BEGIN');db.exec("UPDATE b SET v='first' WHERE id=1");db.exec('SAVEPOINT s');db.exec("UPDATE b SET v='second' WHERE id=1");db.exec('ROLLBACK TO s');assert.equal(db.prepare('SELECT v FROM b').get().v,'first');db.exec('COMMIT');
 assert.throws(()=>db.exec("INSERT INTO b VALUES (2,'ok'),(1,'duplicate')"),/UNIQUE/);assert.equal(db.prepare('SELECT count(*) AS n FROM b').get().n,1);db.close();verify(d,'old','first');
});
test('catalog storage names are single portable components',t=>{
 const d=fixture(t),db=new DB(d);try{for(const name of ['..','a/b','a\\b','__idx__shadow','NUL','a.json'])assert.throws(()=>db._catalog.createTable(name,[{name:'id',type:'INTEGER',primaryKey:true}],[]),/Invalid storage identifier/);assert.throws(()=>db._catalog.dropTable('..',true),/Invalid storage identifier/);}finally{db.close();}
});
