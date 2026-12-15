'use strict';
// Exercise the unchanged browser worker with controlled storage results.
// Browser coverage with real origins and passkeys lives in drop-continuity.cjs.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash,webcrypto}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {IDBFactory}=require('fake-indexeddb');
const worker=fs.readFileSync(path.join(__dirname,'../../web/js/drop-worker.js'),'utf8');
const base='https://north.jet.test';
const app='Safecloud.DropApp.v1';
const shell=['/Drop/recover','/Drop/widget','/Safecloud/player/js/drop-widget.js'];

function profile() {
    const index=new IDBFactory(), buckets=new Map();
    return {index,buckets};
}

function boot({index,buckets},version,opts={}) {
    const events={},state={waiting:true,claimed:false};
    const content=Object.fromEntries(shell.map(p=>[p,version+' '+p]));
    const manifest=Object.fromEntries(shell.map(p=>[p,createHash('sha256').update(content[p]).digest('hex')]));
    const self={location:new URL(base),registration:{scope:base+'/Drop'},
        clients:{claim(){state.claimed=true;}},
        skipWaiting(){state.waiting=false;},addEventListener(name,f){events[name]=f;}};
    const caches={
        async open(key) {
            if (!buckets.has(key)) buckets.set(key,new Map());
            const bucket=buckets.get(key);
            return {
                async put(url,record) {
                    const p=new URL(url).pathname;
                    if (p===opts.denied) throw Error('Quota exceeded');
                    if (opts.omit?.includes(p)) return;
                    bucket.set(url,p===opts.corrupt ? new Response('changed') : record.clone());
                },
                async match(url){return bucket.get(url)?.clone();}
            };
        },
        async match(url,{cacheName}){return buckets.get(cacheName)?.get(url)?.clone();},
        async delete(name){return buckets.delete(name);},
        async keys(){return [...buckets.keys()];}
    };
    const fetch=async(url,init)=>{
        const p=new URL(url).pathname;
        assert.equal(url,base+p);
        assert(shell.includes(p));
        assert.equal(init.credentials,'omit');
        assert.equal(init.cache,'no-store');
        assert.equal(init.redirect,'error');
        return new Response(p===opts.badSource?'changed':content[p],{headers:{
            'content-type':p.endsWith('.js')?'text/javascript':'text/html',
            'content-security-policy':"default-src 'none'",
            'x-test-metadata':'not part of the public file'
        }});
    };
    vm.runInNewContext(worker,{self,CONTENT:manifest,VERSION:version,URL,crypto:webcrypto,
        Response,AbortSignal,caches,fetch,indexedDB:opts.noDatabase?null:index});
    async function emit(type,data={}) {
        let task;
        events[type]({...data,waitUntil(p){task=p;}});
        assert(task);
        await task;
    }
    function read(p,method='GET'){
        let answer;
        events.fetch({request:{url:base+p,method,mode:'same-origin'},respondWith(p){answer=p;}});
        return answer;
    }
    async function ready() {
        let answer;
        await emit('message',{data:'safecloud.drop.ready.v1',ports:[{postMessage(value){answer=value;}}]});
        return answer;
    }
    return {read,state,ready,install:()=>emit('install'),activate:()=>emit('activate')};
}

async function entries({index},change) {
    const db=await new Promise((resolve,reject)=>{
        const req=index.open(app);
        req.onsuccess=()=>resolve(req.result);
        req.onerror=()=>reject(req.error);
    });
    try {
        return await new Promise((resolve,reject)=>{
            const tx=db.transaction('public','readwrite'),store=tx.objectStore('public');
            change?.(store);
            const keys=store.getAllKeys();
            tx.oncomplete=()=>resolve(keys.result);
            tx.onabort=()=>reject(tx.error);
        });
    } finally {db.close();}
}

test('working Cache Storage retains the complete public shell without a second file store',async()=>{
    const p=profile(),w=boot(p,'a');
    await w.install();await w.activate();
    assert.equal(w.state.claimed,true);
    assert.equal(await w.ready(),true);
    assert.deepEqual(await p.index.databases(),[]);
    for(const url of shell)assert.equal(await (await w.read(url)).text(),'a '+url);
});
for(const omit of [shell,[shell[0],shell[2]]]){
    test('a resolved but missing cache write is copied and verified for '+omit.length+' public files',async()=>{
        const p=profile(),w=boot(p,'b',{omit});
        await w.install();await w.activate();
        assert.equal(w.state.claimed,true);
        assert.deepEqual((await entries(p)).map(k=>k[1]).sort(),[...omit].sort());
        const restarted=boot(p,'b');
        assert.equal(await restarted.ready(),true);
        for(const name of shell) {
            const r=await restarted.read(name);
            assert.equal(await r.text(),'b '+name);
            assert.equal(r.headers.get('content-security-policy'),"default-src 'none'");
            assert.equal(r.headers.get('content-type'),name.endsWith('.js')?'text/javascript':'text/html');
            if(omit.includes(name))assert.equal(r.headers.get('x-test-metadata'),null);
        }
        assert.equal(restarted.read('/Drop/continuity/notice'),undefined);
        assert.equal(restarted.read('/Drop/continuity/proof'),undefined);
        assert.equal(restarted.read('/Drop/widget?query'),undefined);
        assert.equal(restarted.read('/Drop/widget','POST'),undefined);
    });
}

test('a changed fallback file cannot be served after restart or reported as saved',async()=>{
    const p=profile();
    await boot(p,'a',{omit:shell}).install();
    await entries(p,store=>store.put({bytes:new TextEncoder().encode('changed')},['a','/Drop/widget']));
    const restarted=boot(p,'a');
    assert.equal((await restarted.read('/Drop/widget')).status,503);
    assert.equal(await restarted.ready(),false);
});
for(const [why,opts] of [['quota',{denied:shell[0]}],['changed source',{badSource:shell[1]}],
    ['changed cache',{corrupt:shell[2]}],['missing storage',{omit:shell,noDatabase:true}]]){
    test('failed installation keeps the previous version available when there is a '+why+' error',async()=>{
        const p=profile(),first=boot(p,'a',{omit:shell}),next=boot(p,'b',opts);
        await first.install();await first.activate();
        await assert.rejects(next.install());
        assert.deepEqual(next.state,{waiting:true,claimed:false});
        assert.equal(await first.ready(),true);
        assert.deepEqual((await entries(p)).map(k=>k[0]),['a','a','a']);
    });
}
test('activation removes older public pages only after verifying the new bundle',async()=>{
    const p=profile(),older=boot(p,'older',{omit:shell}),newer=boot(p,'newer',{omit:[shell[0]]});
    await older.install();await older.activate();
    await newer.install();
    assert.equal((await entries(p)).length,4);
    assert.equal(await older.ready(),true);
    await newer.activate();
    assert.deepEqual(await entries(p),[['newer','/Drop/recover']]);
    assert.equal(await newer.ready(),true);
    assert.equal(await older.ready(),false);
    assert.equal(p.buckets.has('safecloud/drop/app/v1/older'),false);
});
