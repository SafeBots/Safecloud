'use strict';
// Storage-layer microbenchmark against the exact pre-v3 Git baseline. Includes
// manifest writes; does not equate old unsynced flush with new durable commit.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),{performance}=require('node:perf_hooks');
const DB=require('../../classes/Safecloud/DB'),N=100000,dir=fs.mkdtempSync(path.join(os.tmpdir(),'safedb-bench-'));
const schema={slots:Array.from({length:8},(_,i)=>({id:i+1,name:'c'+i,type:i===0?'INTEGER':'TEXT'}))};
const row=i=>Object.fromEntries(schema.slots.map((s,j)=>[s.name,j===0?i:j===1?'active':'value-'+j+'-'+i]));
const file=path.join(dir,'legacy.cjs');fs.writeFileSync(file,cp.execFileSync('git',['show','a242e70:classes/Safecloud/DB/ColumnarStore.js'],{cwd:path.resolve(__dirname,'../..')}));
function bench(Store,label){const before=process.memoryUsage(), d=path.join(dir,label),s=new Store(d,schema);for(let i=0;i<N;i++)s.set(DB.KeyCodec.encodeTuple([i]),row(i));s.flush();const memory=process.memoryUsage();const start=performance.now(),r=new Store(d,schema);r.load();const coldMs=performance.now()-start,k=DB.KeyCodec.encodeTuple([6000]),at=performance.now();r.get(k);const lookupMs=performance.now()-at;const value=row(6000);value.c1='closed';r.set(k,value);let bytes=0,writes=0,pageBytes=0,indexBytes=0;const write=fs.writeFileSync;fs.writeFileSync=function(f,data,...args){const n=Buffer.isBuffer(data)?data.length:Buffer.byteLength(data);bytes+=n;if (typeof f==='string' ? /col_|page_/.test(f) : Buffer.isBuffer(data)&&data.subarray(0,4).toString()==='SDB3') pageBytes+=n;else indexBytes+=n;writes++;return write.call(this,f,data,...args);};const t=performance.now();try{r.flush();}finally{fs.writeFileSync=write;}const flushMs=performance.now()-t;return {label,rows:N,columns:8,rssDelta:memory.rss-before.rss,heapDelta:memory.heapUsed-before.heapUsed,coldMs,lookupMs,flushMs,bytesWritten:bytes,pageBytes,indexBytes,writeCalls:writes,...(r.stats?{newPageObjects:r.stats().pageWrites}:{}),value:r.get(k).c1};}
if(process.argv[2]) {
    try { console.log(JSON.stringify(bench(process.argv[2]==='legacy-v2-json'?require(file):DB.ColumnarStore,process.argv[2]))); }
    finally { fs.rmSync(dir,{recursive:true,force:true}); }
} else {
    try {
        const rows=['legacy-v2-json','v3-paged'].map(name => JSON.parse(cp.execFileSync(process.execPath,[__filename,name])));
        if(rows.some(x=>x.value!=='closed') || rows[1].newPageObjects!==1) throw Error('Storage benchmark failed its sanity checks');
        console.log(JSON.stringify(rows,null,2));
    } finally {fs.rmSync(dir,{recursive:true,force:true});}
}
