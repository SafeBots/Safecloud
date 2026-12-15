'use strict';
// Exercises the actual browser PUT method with fake-indexeddb in CI.
// SC5_IDB_FIXTURE=1 uses a small transaction fixture for offline logic tests only.
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const fixture=process.env.SC5_IDB_FIXTURE==='1';
if(!fixture) require('fake-indexeddb/auto');
function memoryDB(){const maps={chunks:new Map(),lru:new Map()};return {transaction(names,mode){const tx={objectStore(name){const m=maps[name];return{get(key){const r={};setImmediate(()=>{r.result=m.get(key);r.onsuccess?.({target:r})});return r},put(value){const r={};m.set(value.cid,structuredClone(value));setImmediate(()=>r.onsuccess?.({target:r}));return r},delete(key){m.delete(key)},getAll(){const r={};setImmediate(()=>{r.result=[...m.values()];r.onsuccess?.({target:r})});return r},index(){return{openCursor(){const r={},values=[...m.values()].sort((a,b)=>a.lastAccessed-b.lastAccessed||a.cid.localeCompare(b.cid));let i=0;const step=()=>setImmediate(()=>{r.result=i<values.length?{value:values[i++],continue:step}:null;r.onsuccess?.({target:r})});step();return r}}}}}};if(mode==='readwrite')setImmediate(()=>tx.oncomplete?.());return tx}}}
async function database(){if(fixture)return memoryDB();return new Promise((resolve,reject)=>{const r=indexedDB.open('drop-quota-'+crypto.randomUUID(),1);r.onupgradeneeded=()=>{r.result.createObjectStore('chunks',{keyPath:'cid'});r.result.createObjectStore('lru',{keyPath:'cid'}).createIndex('lastAccessed','lastAccessed')};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}
const all=(db,name)=>new Promise((resolve,reject)=>{const r=db.transaction(name,'readonly').objectStore(name).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
const change=(db,name,row)=>new Promise((resolve,reject)=>{const tx=db.transaction(name,'readwrite');tx.objectStore(name).put(row);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error)});
function hash(data){return crypto.createHash('sha256').update(Buffer.from(data)).digest('hex')}
function chunk(n,fill,size){const ct=Buffer.alloc(n,fill),tag=Buffer.alloc(16,fill),iv=Buffer.alloc(12,fill);return{cid:hash(Buffer.concat([ct,tag])),ciphertext:ct.toString('base64'),tag:tag.toString('base64'),iv:iv.toString('base64'),size}}
async function setup(cap){const db=await database();let put,clock=0;const state={usedBytes:0,storedChunks:0};const _={STORES:{chunks:'chunks',lru:'lru'},_state:state,openDB:async()=>db,cidFromData:async b=>hash(b),chunkKey:c=>c,lruKey:c=>c,nowSec:()=>++clock,logActivity:()=>{},applyDiff:async()=>String(clock)};const Q={Config:{get:()=>cap/1073741824},Data:{fromBase64:s=>new Uint8Array(Buffer.from(s,'base64'))},Safecloud:{Drops:{announce:async()=>{}}},exports:f=>{put=f(Q,_)}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../web/js/methods/Safecloud/Drops/put.js'),'utf8'),{Q,console});return{db,put,state,setCap:n=>cap=n,advance:n=>{clock+=n;}}}
test('actual PUT: dishonest size ignored, oversize refused, dedup preserves stored IV',async()=>{const {db,put,state}=await setup(80);const a=chunk(8,1,-1000);let r=await put([a]);assert.equal(r.results[0].size,36);assert.equal(state.usedBytes,36);let d=await put([{...a,iv:Buffer.alloc(12,2).toString('base64'),size:1}]);assert.equal(d.results[0].iv,a.iv);assert.equal(state.usedBytes,36);r=await put([chunk(100,2,1)]);assert.equal(r.results[0].stored,false);assert.equal((await all(db,'chunks')).length,1)});
test('actual PUT: same-batch accepted chunks never evicted to make room for later chunks',async()=>{const {db,put,state}=await setup(60);const a=chunk(8,1,1),b=chunk(8,2,1);const r=await put([a,b]);assert.equal(r.results[0].stored,true);assert.equal(r.results[1].stored,false);assert.equal((await all(db,'chunks'))[0].cid,a.cid);assert.equal(state.usedBytes,36)});
test('actual PUT: concurrent batches serialized, committed eviction updates statistics',async()=>{const {db,put,state}=await setup(60);const a=chunk(8,1,1),b=chunk(8,2,1);const r=await Promise.all([put([a]),put([b])]);assert.ok(r.every(x=>x.results[0].stored));const rows=await all(db,'chunks');assert.equal(rows.length,1);assert.equal(rows[0].cid,b.cid);assert.equal(state.usedBytes,36);assert.equal(state.storedChunks,1)});
test('actual PUT: invalid legacy LRU accounting fails closed; queue recovers',async()=>{const {db,put}=await setup(60);const a=chunk(8,1,1),b=chunk(8,2,1);await put([a]);await change(db,'lru',{cid:a.cid,size:-1,lastAccessed:1});await assert.rejects(put([b]),/Invalid stored chunk accounting/);await change(db,'lru',{cid:a.cid,size:36,lastAccessed:1});assert.equal((await put([b])).results[0].stored,true)});

function reservation(state,claim,entries,jet='c'.repeat(64)){
    state.reserveStore='a'.repeat(64);
    return {reservations:{v:1,jet,store:state.reserveStore,claim,entries}};
}
test('unused space is borrowed, then reclaimed only for a valid write and released at expiry',async()=>{
    const {db,put,state,advance}=await setup(108);
    const id='d'.repeat(64),entries=[{id,bytes:72,until:100}],plan=reservation(state,id,entries);
    const [a,b,c,d,e]=[1,2,3,4,5].map(i=>chunk(8,i,0));
    const rows=async()=> (await all(db,'chunks')).map(r=>r.cid).sort();
    for(const data of [a,b,c])await put([data],reservation(state,null,entries));
    assert.equal(state.usedBytes,108);
    assert.equal(state.evictedChunks,0);
    assert(!(await put([chunk(60,9,0)],plan)).results[0].stored);
    assert.equal(state.evictedChunks,0);
    assert((await put([d,e],plan)).results.every(r=>r.stored&&r.reserved));
    assert.equal(state.evictedChunks,2);
    assert.equal(state.protectedBytes,72);
    assert.deepEqual(await rows(),[c.cid,d.cid,e.cid].sort());
    assert(!(await put([chunk(48,7,0)])).results[0].stored);
    assert.equal(state.evictedChunks,2);
    advance(100);
    assert((await put([chunk(48,7,0)],reservation(state,null,entries))).results[0].stored);
    assert.equal(state.protectedBytes,0);
    assert.equal(state.usedBytes,76);
    assert.equal(state.evictedChunks,5);
});
test('two holders sharing one chunk, planned reassignment and explicit owner shrink',async()=>{
    const {db,put,state,setCap}=await setup(108);
    const id='d'.repeat(64),other='e'.repeat(64);
    const entries=[id,other].map(id=>({id,bytes:36,until:1000}));
    const [a,b,c,d]=[1,2,3,4].map(i=>chunk(8,i,0));
    await put([a,b,c]);
    for(const who of [id,other])assert((await put([a],reservation(state,who,entries))).results[0].reserved);
    assert.equal(state.protectedBytes,36);
    assert.equal(state.usedBytes,108);
    assert.equal((await all(db,'lru')).find(r=>r.cid===a.cid).leases.length,2);
    await put([d],reservation(state,null,[entries[1]]));
    assert.equal((await all(db,'lru')).find(r=>r.cid===a.cid).leases.length,1);
    assert.equal(state.protectedBytes,36);
    setCap(36);
    await put([],{trim:true});
    assert.equal(state.usedBytes,36);
    assert.equal((await all(db,'chunks'))[0].cid,a.cid);
    setCap(35);
    await put([],{trim:true});
    assert.equal(state.usedBytes,0);
    assert.equal(state.protectedBytes,0);
});
test('invalid plans cannot exceed the Drop ceiling or claim a different profile',async()=>{
    const {put,state}=await setup(60),id='d'.repeat(64),a=chunk(8,1,1);
    const entries=[{id,bytes:61,until:100}];
    await assert.rejects(put([a],reservation(state,id,entries)),/capacity/);
    entries[0].bytes=36;
    const wrong=reservation(state,id,entries);
    wrong.reservations.store='f'.repeat(64);
    await assert.rejects(put([a],wrong),/plan/);
    assert.equal(state.usedBytes,0);
    assert((await put([a],reservation(state,id,entries))).results[0].reserved);
});
