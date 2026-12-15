'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), fsp=fs.promises, path=require('node:path'), os=require('node:os');
const {createHash}=require('node:crypto');
const Codec=require('../../web/archive/codec');
const Manager=require('../../classes/Safecloud/Archive/Manager');
const {CHUNK}=Codec;
const PASSWORD='copper maple harbour', SECOND='aster honey canvas';
function memory(){
    const buffers=[];
    return {write:b=>buffers.push(b.slice()),close:()=>new File(buffers,'test.safecloud'),abort(){buffers.length=0;}};
}
function input(text='a new beginning',path='Kitchen/Recipes/Ideas.txt'){
    return Codec.fromFile(new File([text],'Ideas.txt'),path);
}
function dir(t){
    const base=fs.mkdtempSync(path.join(os.tmpdir(),'sfcl-unit-'));
    t.after(()=>fsp.rm(base,{recursive:true,force:true}));
    return (...p)=>path.join(base,...p);
}
async function sink(name){
    const file=await fsp.open(name,'wx');
    return {async write(b){assert(b.length<=CHUNK+28);await file.writeFile(b);},
        async close(){await file.close();return name;},abort(){return file.close();}};
}
async function disk(name){return Codec.asSource(await fs.openAsBlob(name));}
test('A video larger than 32 MiB uses concurrent bounded reads, native SFCL offsets and exact range restores',async t=>{
    const at=dir(t), target=at('backup.safecloud');
    let active=0, peak=0, consumed=0;
    const size=64*CHUNK+1742;
    const pattern=(offset,length)=>new Uint8Array(length).fill(offset/CHUNK%251+1);
    const expected=createHash('sha256');
    for(let i=0;i<size;i+=CHUNK)expected.update(pattern(i,Math.min(CHUNK,size-i)));
    const video={kind:'file',path:'Film/Family.mov',size,async read(offset,length){
        assert(offset%CHUNK===0&&length<=CHUNK);
        peak=Math.max(peak,++active);
        await new Promise(resolve=>setTimeout(resolve,offset===0?18:1));
        active--;return pattern(offset,length);
    }};
    const result=await Codec.create([video,input(),Codec.directory('empty folder'),input('','zero length')],PASSWORD,'Family',await sink(target),
        {concurrency:4,progress(x,n){assert(x>consumed&&x<=n);consumed=x;}});
    assert.equal(peak,4);
    assert.equal(consumed,size+15);
    const info=Manager.open(target);
    assert.equal(info.footer.version,2);
    assert.equal(info.tree.children[0].offset,Buffer.byteLength(Manager.PREAMBLE));
    assert.equal(info.tree.cid,result.cid);assert.equal(info.chunkCount,66);
    assert.equal(result.bytes,fs.statSync(target).size);
    assert.deepEqual(Manager.verify(target),{valid:true,total:66,failed:[]});
    assert.doesNotMatch(JSON.stringify(info.tree),/Family|Kitchen|Ideas\.txt|a new beginning|empty folder/);
    let readBytes=0;
    const base=await disk(target),read=base.read;
    base.read=async(o,n)=>{readBytes+=n;return read(o,n);};
    const {opened:[vol]}=await Codec.open(base,PASSWORD);
    assert(readBytes<CHUNK,'the tree opens without reading the file payload');
    assert.deepEqual(vol.entries.map(e=>e.path),['Film','Film/Family.mov','Kitchen','Kitchen/Recipes','Kitchen/Recipes/Ideas.txt','empty folder','zero length']);
    assert.equal(vol.entries.at(-1).size,0);
    const item=vol.entries[1];
    assert.deepEqual([...await item.read(CHUNK-2,4)],[1,1,2,2]);
    const real=createHash('sha256');
    await Codec.restore(item,{write:bytes=>real.update(bytes),close:()=>{}});
    assert.equal(real.digest('hex'),expected.digest('hex'));
    vol.lock();await assert.rejects(item.read(0,1),/Unlock/);
});
test('Two separate passwords survive native merge, slice, browser compose and an edited new version', async t=>{
    const at=dir(t);
    await Codec.create([input()],PASSWORD,'Notes',await sink(at('a.safecloud')));
    await Codec.create([input('private letters','Letters/Secret.txt')],SECOND,'Letters',await sink(at('b.safecloud')));
    const {chunkCount}=Manager.merge(at('a.safecloud'),at('b.safecloud'),at('combined.safecloud'));
    assert.equal(chunkCount,2);
    const native=await disk(at('combined.safecloud'));
    const volumes=await Codec.inspect(native);
    assert.equal(volumes.length,2);
    const output=await Codec.compose(volumes,await sink(at('browser.safecloud')));
    assert(Manager.verify(output.saved).valid);
    for(const src of [native,await disk(output.saved)]){
        const a=await Codec.open(src,PASSWORD), b=await Codec.open(src,SECOND);
        assert.equal(a.locked,1);assert.equal(b.locked,1);
        assert.equal(b.opened[0].label,'Letters');assert.equal(a.opened[0].label,'Notes');
        assert.equal(b.opened[0].entries.find(e=>e.kind==='file').path,'Letters/Secret.txt');
        await assert.rejects(Codec.open(src,'the wrong password'),/Incorrect password/);
    }
    Manager.slice(output.saved,volumes[1].node.cid,at('slice.safecloud'));
    const {opened:[slice]}=await Codec.open(await disk(at('slice.safecloud')),SECOND);
    const changed=slice.entries.map(e=>e.kind==='file'?{...e,path:'Letters/Kept.txt'}:e);
    const edited=await Codec.create([...changed,input('Notes','Letters/Add.md')],SECOND,'Edition 2',memory());
    const {opened:[next]}=await Codec.open(Codec.asSource(edited.saved),SECOND);
    assert.equal(new TextDecoder().decode(await next.entries.at(-1).read(0,15)),'private letters');
    assert.equal(slice.entries.at(-1).path,'Letters/Secret.txt');
    const revision=await Codec.create(changed,SECOND,'Revised',await sink(at('updated.safecloud')),
        {preserve:[volumes[0]],position:1});
    assert(Manager.verify(revision.saved).valid);
    const src=await disk(revision.saved);
    const kept=await Codec.open(src,PASSWORD),changedView=await Codec.open(src,SECOND);
    assert.equal(kept.volumes[0].node.cid,volumes[0].node.cid);
    assert.deepEqual(kept.volumes[0].node.meta,volumes[0].node.meta);
    assert.equal(kept.locked,1);assert.equal(changedView.locked,1);
    assert.equal(changedView.opened[0].entries.at(-1).path,'Letters/Kept.txt');
    assert.equal(new TextDecoder().decode(await kept.opened[0].entries.at(-1).read(0,15)),'a new beginning');
});
test('Empty directories and empty files, input validation, failed writes and cancellation',async()=>{
    const entries=[input('','zero'),Codec.directory('Empty')];
    const result=await Codec.create(entries,PASSWORD,'Empties',memory());
    assert.equal(result.pieces,0);
    assert.equal((await Codec.open(Codec.asSource(result.saved),PASSWORD)).opened[0].entries.length,2);
    for(const p of ['../path','a/./b','a//f','C:/Data','/photos','music\\Data','a\u0000']){
        assert.throws(()=>Codec.directory(p));
    }
    assert.throws(()=>Codec.prepare([input(),input()]),/same path/);
    assert.throws(()=>Codec.prepare([input('','x'),input('','x/y')]),/same path/);
    await assert.rejects(Codec.create([input()],'123','Test',memory()),/12 to 256/);
    let aborts=0;
    const failed={write:()=>{throw Error('full');},abort:()=>aborts++};
    await assert.rejects(Codec.create([input()],PASSWORD,'Test',failed),/full/);
    assert.equal(aborts,1);
    const ctrl=new AbortController();
    const cancel={write(){ctrl.abort();},abort:()=>aborts++};
    await assert.rejects(Codec.create([input()],PASSWORD,'Test',cancel,{signal:ctrl.signal}),{name:'AbortError'});
    assert.equal(aborts,2);
});
test('Corrupted parts and truncated output produce a useful error, never a successful restore', async()=>{
    const {saved}=await Codec.create([input()],PASSWORD,'Docs',memory());
    const bytes=new Uint8Array(await saved.arrayBuffer());
    const source={size:bytes.length,read:(o,n)=>bytes.slice(o,o+n)};
    const {opened:[vol]}=await Codec.open(source,PASSWORD);
    bytes[vol.volume.node.offset]^=1;
    await assert.rejects(Codec.restore(vol.entries.at(-1),memory()),/damaged/);
    await assert.rejects(Codec.compose([vol.volume],memory()),/damaged/);
    await assert.rejects(Codec.inspect(Codec.asSource(saved.slice(0,-1))),/complete/);
});
