'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const Demo=require('../../classes/Safecloud/ArchiveDemo');
const A=require('../../web/archive/codec'),N=require('../../web/archive/network'),Sync=require('../../web/archive/sync');
const Reservations=require('../../classes/Safecloud/Reservations'),S=require('../../classes/Safecloud/DB/Signed');
const pass='orange pansy copper harbor';
const file=(n,text='Leaf')=>A.fromFile(new File([text],n.split('/').pop()),n);
const data=[file('Lakes/lake.txt','A view of the lake'),file('Lakes/Footage.mov',new Uint8Array(A.CHUNK*2+137))];
function connect(d,address='customer'){
    return {origin:'https://jet.example.org',request:(op,b)=>d.handle(op,b,address)};
}
async function upload(j,items=data,options={}){
    const result=await A.create(items,pass,'Lakes',await N.target(j,A.prepare(items).estimate,options));
    return JSON.parse(JSON.stringify(result.saved.link));
}
test('Public demo admits only the allowance, charges for actual stored bytes and returns a random-access link', async()=>{
    const estimate=A.prepare(data).estimate;
    const demo=Demo.create({settings:{freeBytes:Demo.pageCost(estimate),cacheBytes:3*A.CHUNK}});
    const jet=connect(demo),observed=[],reads=[];
    let active=0,peak=0;
    const request=jet.request;
    jet.request=async(op,b)=>{
        if(op==='part'){
            observed.push(JSON.stringify(b));
            peak=Math.max(++active,peak);
            await new Promise(resolve=>setTimeout(resolve,b.index===0?20:6));
            --active;
        }
        if(op==='read')reads.push(b.cid);
        return request(op,b);
    };
    const available=await N.info(jet,estimate);
    assert(available.canSave);assert.equal(available.reservation,null);
    const link=await upload(jet);
    assert(peak>=2&&peak<=4);
    assert.equal(link.backend,'jet');
    assert.equal(link.pages.length,9);
    for(const trace of [JSON.stringify(link),...observed]){
        assert(!/Lakes|Footage|view of the lake|orange pansy/.test(trace));
    }
    assert(observed.every(trace=>!trace.includes(link.key)));
    const info=await N.info(jet,estimate);
    assert.equal(info.free.left,available.cost-N.cost(link.bytes));
    assert(!info.canSave);
    await assert.rejects(upload(jet),e=>e.status===402);
    assert((await N.info(connect(demo,'other'),estimate)).canSave);
    const src=await N.source(jet,link);
    const {opened:[vol]}=await A.open(src,pass);
    assert.equal(new Set(reads).size,1);
    assert.equal(new TextDecoder().decode(await vol.entries.at(-1).read(0,18)),'A view of the lake');
    assert(reads.length<link.pages.length);
    assert.equal((await vol.entries[1].read(A.CHUNK-4,16)).length,16);
    const broken={...link,key:A.base64(A.random(32))};
    await assert.rejects(A.open(await N.source(jet,broken),pass),/could not be opened/);
    assert.throws(()=>N.validate({...link,origin:'file:///wrong'}));
    assert.throws(()=>N.validate({...link,pages:[]}));
    assert.throws(()=>N.origin('http://jet.example.org'));
    assert.equal(N.origin('http://localhost:8234/'),'http://localhost:8234');
});
test('Cancellation returns unused quota, eviction is visible and the free window resets',async()=>{
    let now=S.seconds();
    const d=Demo.create({now:()=>now,settings:{freeBytes:100000,cacheBytes:21000,freeSeconds:60,windowSeconds:90}});
    const j=connect(d);
    const pending=await N.target(j,10000);
    const b=await N.info(j,10000);
    assert.equal(b.free.left,100000-N.cost(10000)>21000?21000:100000-N.cost(10000));
    await pending.abort();
    assert.equal((await N.info(j,10000)).free.left,21000);
    const entries=[file('note.txt',new Uint8Array(11500))];
    const first=await upload(j,entries);
    const second=await upload(j,entries);
    await assert.rejects(A.inspect(await N.source(j,first)),e=>e.status===410);
    assert.equal((await A.inspect(await N.source(j,second))).length,1);
    now+=61;
    await assert.rejects(A.inspect(await N.source(j,second)),e=>e.status===410);
    now+=31;
    assert((await N.info(j,13000)).canSave);
    await assert.rejects(j.request('quote',{estimate:12000}),/no available/);
});
test('Quota is committed before the first part and an incomplete upload cannot be finalized', async()=>{
    const j=connect(Demo.create({settings:{freeBytes:12000}}));
    const {ticket}=await j.request('begin',{estimate:10000});
    assert.equal((await N.info(j,10000)).free.left,1972);
    await assert.rejects(j.request('finish',{ticket,bytes:1000}),/Incomplete/);
    await assert.rejects(j.request('part',{ticket,index:1,chunk:{}}),/page number/);
    await assert.rejects(j.request('part',{ticket,index:0,chunk:{}}),/encrypted file/);
    await j.request('abort',{ticket});
    assert.equal((await N.info(j,10000)).free.left,12000);
    for(const o of [{privateNetwork:true},{restricted:true},{settings:{enabled:false}}]){
        await assert.rejects(N.info(connect(Demo.create(o)),123),e=>e.status===403);
    }
});
test('A quote needs whole encrypted pages on connected Drops, even when aggregate free bytes are sufficient',async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-pages-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const pool=Reservations.create(path.join(dir,'operator.json'),true,{poolBps:10000});
    const unit=N.PAGE+28;
    const drop=bytes=>({storage:{GB:bytes/2**30},reserveStore:S.randomId(),socket:{connected:true}});
    const a=drop(unit-1),b=drop(unit-1);
    pool.attach(()=>[a,b]);
    assert(pool.info().free>unit);
    assert(!pool.canStore(unit,unit));
    a.storage.GB=(unit+80)/2**30;
    assert(pool.canStore(unit+230,unit));
    const request=Reservations.request(crypto.generateKeyPairSync('ed25519').privateKey,
        {jetId:pool.info().jetId,bytes:unit+230,days:1,role:'publisher'});
    const args={unit,revision:pool.info().revision,requests:[request]};
    const {proof}=pool.change({...args,action:'review'});
    pool.change({...args,action:'allocate',proof});
    assert.equal(pool.plan(a).entries[0].bytes,unit);
    assert.equal(pool.plan(b).entries[0].bytes,230);
    const small={hasDrops:()=>true,dropBytes:()=>200,put(){},get(){}};
    const size=10000;
    assert.equal((await N.info(connect(Demo.create(small)),size)).free.backend,'jet');
    assert(!(await N.info(connect(Demo.create({...small,settings:{freeBackend:'drops'}})),size)).canSave);
});
test('Opt-in checkout requires available Drop capacity and a signed receipt for this exact quote',async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-fee-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const signer=crypto.generateKeyPairSync('ed25519').privateKey;
    const settings={freeBytes:12000,checkout:{enabled:true,url:'https://pay.example.org/reserve',
        signer:S.publicKey(signer),days:7,weiPerGiBDay:'1200000000000000000'}};
    const pool=Reservations.create(path.join(dir,'operator.json'),true);
    const drop={storage:{GB:.125},reserveStore:S.randomId(),socket:{connected:true}};
    const stored=new Map();
    const opts={settings,pool,hasDrops:()=>true,
        async put(payload){
            const grant=pool.authorize(payload);
            return pool.write(grant,payload.chunks,async(target,chunks,g)=>{
                assert.equal(target,drop);
                assert.equal(pool.plan(drop,g).claim,g.id);
                for(const chunk of chunks)stored.set(chunk.cid,chunk);
                return {results:chunks.map(c=>({cid:c.cid,stored:true,reserved:true}))};
            });
        },get:async b=>({chunks:[stored.get(b.rootCid)]})};
    const demo=Demo.create(opts),jet=connect(demo);
    const estimate=A.prepare(data).estimate;
    assert.equal((await N.info(jet,estimate)).reservation,null);
    pool.attach(()=>[drop]);
    assert.equal((await N.info(connect(Demo.create({...opts,settings:{}})),estimate)).reservation,null);
    const info=await N.info(jet,estimate);
    assert(!info.canSave);assert.equal(info.reservation.bytes,N.cost(estimate));
    const q=await N.quote(jet,estimate,info.reservation);
    assert.equal(new URL(q.checkout).searchParams.get('currency'),'Safebux');
    assert.equal(q.terms.amountWei,String((BigInt(N.cost(estimate))*7n*1200000000000000000n+(2n**30n-1n))/(2n**30n)));
    const payment=S.sign(signer,Demo.PAY,q.terms);
    for(const bad of [{...payment,sig:'0'.repeat(128)},S.sign(signer,Demo.PAY,{...q.terms,amountWei:'1'})]){
        await assert.rejects(upload(jet,data,{paid:{...q,payment:bad}}),e=>e.status===402);
        assert.equal(pool.info().grants.length,0);
    }
    const paid={...q,payment};
    const link=await upload(jet,data,{paid});
    assert.equal(link.backend,'reserved');
    assert.equal(link.reservation,pool.info().grants[0].id);
    assert.equal(pool.info().grants[0].bytes,N.cost(estimate));
    assert.equal(stored.size,link.pages.length);
    assert.equal((await A.open(await N.source(jet,link),pass)).opened[0].label,'Lakes');
    await assert.rejects(upload(jet,data,{paid}),e=>e.status===409);
    await assert.rejects(upload(connect(Demo.create(opts)),data,{paid}),e=>e.status===409);
    assert.equal(pool.info().grants.length,1);
    drop.socket.connected=false;
    assert.equal((await N.info(jet,estimate)).reservation,null);
});
test('Folder sync preserves missing files and leaves differing versions for review',async()=>{
    const entries=[file('Notes/Keep.txt'),file('Notes/New.txt','old'),file('Notes/Match.txt','same')];
    const folder=[file('New.txt','new'),file('Added.md','added'),file('Match.txt','same')];
    const diff=await Sync.compare(entries,folder,'Notes/');
    assert.deepEqual(diff.map(x=>[x.path,x.action]),[['Keep.txt','skip'],['New.txt','skip'],['Added.md','import']]);
    diff[1].action='import';
    const result=await Sync.apply(entries,diff,'Notes/');
    assert.equal(result.imported,2);assert.equal(result.restored,0);
    assert.equal(result.entries.length,5);
    assert.equal(new TextDecoder().decode(await result.entries.at(-1).read(0,3)),'new');
    assert(result.entries.find(e=>e.path==='Notes/Keep.txt'));
});
