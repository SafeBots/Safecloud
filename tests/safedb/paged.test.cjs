'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const DB=require('../../classes/Safecloud/DB'),C=DB.PageCodec,Store=DB.ColumnarStore,Pool=DB.BufferPool,KC=DB.KeyCodec;
const temp=t=>{const d=fs.mkdtempSync(path.join(os.tmpdir(),'safedb-paged-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;};
const schema={slots:[{id:1,name:'id',type:'INTEGER'},{id:2,name:'value',type:'TEXT'},{id:3,name:'amount',type:'REAL'}]};
test('bounded CBOR roundtrip, binary values, Unicode, all encodings and zstd',()=>{
 const a=[null,true,false,0,-1,23,24,255,256,65536,2**40,Number.MAX_SAFE_INTEGER,-Number.MAX_SAFE_INTEGER,1.25,-0,'\ufeffhello 🌍',Buffer.from([0,255,3])];
 for(const encoding of ['plain','dict','rle','auto'])assert.deepEqual(C.unpack(C.pack(a,{encoding})),a);
 const dict=Array.from({length:4096},(_,i)=>['active','pending','closed'][i%3]);
 assert.ok(C.pack(dict,{encoding:'dict',compress:false}).length<C.pack(dict,{encoding:'plain',compress:false}).length/4);
 const runs=Array(4096).fill('active');assert.ok(C.pack(runs,{encoding:'rle',compress:false}).length<100);
 const z=C.pack(Array.from({length:4096},(_,i)=>'repeated long text '+i),{encoding:'plain'});assert.equal(z[4],1);assert.equal(C.unpack(z).length,4096);
 assert.deepEqual(C.zoneMap([null,1,-3,7]),[-3,7]);assert.equal(C.zoneMap([1,'2']),null);
});
test('malformed CBOR, checksum, truncated data, invalid flags and expansion limits fail closed',()=>{
 for(const b of [Buffer.from([0x9f]),Buffer.from([0x81]),Buffer.from([0x01,0x02]),Buffer.from([0x18,0x01]),Buffer.from([0x63,0xff,0xff,0xff])])assert.throws(()=>C.decode(b));
 const good=C.pack([1,2,3]);const bad=Buffer.from(good);bad[bad.length-1]^=1;assert.throws(()=>C.unpack(bad),/checksum/);assert.throws(()=>C.unpack(good.subarray(0,-1)));
 const flags=Buffer.from(good);flags[4]=2;assert.throws(()=>C.unpack(flags));
 const len=Buffer.from(good);len.writeUInt32BE(C.MAX_BYTES+1,5);assert.throws(()=>C.unpack(len),/size/);
 assert.throws(()=>C.pack(Array(4097).fill(1)));assert.throws(()=>C.pack([NaN]));assert.throws(()=>C.pack(['\ud800']));
 assert.throws(()=>C.pack(Array.from({length:257},(_,i)=>i),{encoding:'dict'}));
});
test('LRU evicts clean pages, never spills dirty pages',()=>{
 const p=new Pool(2);p.get('a',()=>[1]);p.get('b',()=>[2]);p.get('a',()=>assert.fail());p.get('c',()=>[3]);assert.ok(!p.pages.has('b'));
 p.dirty('a',()=>assert.fail())[0]=4;p.dirty('c',()=>assert.fail())[0]=5;p.dirty('d',()=>[6]);assert.equal(p.stats().dirty,3);p.committed();assert.equal(p.stats().cached,2);assert.equal(p.stats().dirty,0);
});
test('actual paged table, one changed column page, cold cache, hole recycling and compaction',t=>{
 const dir=temp(t),s=new Store(dir,schema,{maxPages:2});
 for(let i=0;i<10000;i++)s.set(KC.encodeTuple([i]),{id:i,value:'active',amount:i*0.5});
 s.flush();assert.equal(s.stats().referencedPages,9);assert.equal(s.stats().cached,2);
 const s2=new Store(dir,schema,{maxPages:2});s2.load();assert.equal(s2.stats().loads,0);assert.equal(s2.count(),10000);
 const k=KC.encodeTuple([6000]);assert.equal(s2.get(k).amount,3000);assert.equal(s2.stats().loads,3);
 s2.set(k,{id:6000,value:'closed',amount:3000});s2.flush();assert.equal(s2.stats().pageWrites,1);assert.equal(s2.zone(3,1)[0],2048);
 const s3=new Store(dir,schema,{maxPages:4});s3.load();assert.equal(s3.get(k).value,'closed');assert.equal(s3.get(KC.encodeTuple([5999])).value,'active');
 assert.equal(s3.delete(k),true);s3.set(KC.encodeTuple([10001]),{id:10001,value:'new',amount:1});s3.flush();assert.equal(s3.count(),10000);
 assert.ok(s3.compact()>0);const s4=new Store(dir,schema,{maxPages:4});s4.load();let count=0,sum=0;for(const r of s4.iterate()){count++;sum+=r.value.amount;}
 assert.equal(count,10000);assert.equal(sum,9999*10000/4-3000+1);assert.ok(s4.stats().cached<=4);
});
test('legacy JSON migration retains source and preserves binary, holes, values, DDL',t=>{
 const dir=temp(t),cat=new DB.Catalog(dir);cat.createTable('t',[{name:'id',type:'INTEGER',primaryKey:true},{name:'v',type:'BLOB'}],[]);
 const folder=path.join(dir,'tables/t');fs.mkdirSync(folder,{recursive:true});
 const write=(f,v)=>fs.writeFileSync(path.join(folder,f),JSON.stringify(v));
 write('index.json',{v:2,posToKey:[KC.encodeTuple([1]),null,KC.encodeTuple([3])]});write('col_1.json',{v:2,slot:1,values:[1,null,3]});write('col_2.json',{v:2,slot:2,values:[Buffer.from([0,255]),null,Buffer.from('old')]});
 let db=new DB(dir);assert.deepEqual(db.prepare('SELECT v FROM t WHERE id=1').get().v,Buffer.from([0,255]));assert.equal(db.prepare('SELECT count(*) AS n FROM t').get().n,2);db.exec("ALTER TABLE t ADD COLUMN extra TEXT DEFAULT 'new'");db.close();
 assert.ok(fs.existsSync(path.join(folder,'index.json')));assert.ok(fs.existsSync(path.join(folder,'index.cbor')));
 db=new DB(dir);assert.equal(db.prepare('SELECT extra FROM t WHERE id=3').get().extra,'new');db.prepare('UPDATE t SET v=? WHERE id=1').run(Buffer.from('changed'));db.close();
 db=new DB(dir);assert.deepEqual(db.prepare('SELECT v FROM t WHERE id=1').get().v,Buffer.from('changed'));db.close();
 fs.unlinkSync(path.join(folder,'index.cbor'));db=new DB(dir);assert.throws(()=>db.prepare('SELECT * FROM t').all(),/Missing v3/);db.close();
});
test('page corruption is not treated as null data',t=>{
 const dir=temp(t),s=new Store(dir,schema);s.set('k',{id:1,value:'abc',amount:2});s.flush();
 const col=path.join(dir,'col_2'),f=path.join(col,fs.readdirSync(col)[0]);const b=fs.readFileSync(f);b[b.length-1]^=1;fs.writeFileSync(f,b);
 const s2=new Store(dir,schema);s2.load();assert.throws(()=>s2.get('k'),/hash mismatch/);
});
