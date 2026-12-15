'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),fsp=fs.promises,os=require('node:os'),path=require('node:path');
const {ArchiveVolumes,linuxMounts,DATA_MAX}=require('../../desktop/ArchiveVolumes');
const A=require('../../web/archive/codec'),Manager=require('../../classes/Safecloud/Archive/Manager');
const pass='coffee velvet music sky';
async function fixture(t){
    const home=await fsp.mkdtemp(path.join(os.tmpdir(),'sc-mount-'));
    const local=path.join(home,'local'),drive=path.join(home,'Film drive');
    await fsp.mkdir(local);await fsp.mkdir(drive);
    const api=new ArchiveVolumes(local,{archiveVolumes:[drive,local]});
    t.after(async()=>{await api.close();await fsp.rm(home,{recursive:true,force:true});});
    const list=await api.list();
    assert.equal(list.places.length,2);
    const d=list.places.find(x=>!x.local);
    assert.equal(d.name,'Film drive');assert(d.free>0&&d.writable);
    assert(!JSON.stringify(list).includes(home));
    return {api,drive,local,dir:path.join(drive,'Safecloud'),place:d.id,free:d.free};
}
async function save(api,place,items){
    const {id}=await api.begin({place,estimate:A.prepare(items).estimate});
    let at=0;
    return A.create(items,pass,'Journal',{
        async write(bytes){const out=await api.operate(id,'write',at,bytes);at+=bytes.length;assert.equal(out.offset,at);},
        async close(){return api.operate(id,'finish',at);},
        async abort(){await api.operate(id,'abort').catch(()=>{});}
    });
}
test('Linux includes mounted user drives, decodes mountinfo escapes and skips system and virtual mounts',()=>{
    const sample=String.raw`51 1 8:17 / /media/ada/My\040Drive rw - ext4 /dev/sdb1 rw
52 1 8:33 / /run/media/ada/Backup rw - vfat /dev/sdc1 rw
53 1 8:34 / /mnt/photos rw - ext4 /dev/sdc2 rw
54 1 0:23 / /proc rw - proc proc rw
55 1 0:24 / / rw - ext4 /dev/sda1 rw`;
    assert.deepEqual(linuxMounts(sample),['/media/ada/My Drive','/run/media/ada/Backup','/mnt/photos']);
});
test('Space checks happen before creating a destination. Interrupted writes do not publish a partial archive',async t=>{
    const {api,place,free,dir}=await fixture(t);
    await assert.rejects(api.begin({place,estimate:free+1024}),e=>e.status===507);
    assert(!fs.existsSync(dir));
    const {id}=await api.begin({place,estimate:1024});
    await api.operate(id,'write',0,Buffer.alloc(70));
    await api.operate(id,'abort');
    assert.deepEqual(await fsp.readdir(dir),[]);
    const bad=await api.begin({place,estimate:1024});
    await api.operate(bad.id,'write',0,Buffer.alloc(80));
    await assert.rejects(api.operate(bad.id,'finish',80),/Incomplete/);
    assert.deepEqual(await fsp.readdir(dir),[]);
    const stopped=await api.begin({place,estimate:1024});
    await api.operate(stopped.id,'write',0,Buffer.alloc(80));await api.close();
    assert.deepEqual(await fsp.readdir(dir),[]);
});
test('Two versions coexist and a file can be read by range after reconnecting',async t=>{
    const {api,place,dir,drive}=await fixture(t);
    const items=[A.directory('Empty'),A.fromFile(new File(['Tin roof'],'First.txt'),'Notes/First.txt')];
    const one=await save(api,place,items);
    const two=await save(api,place,items);
    assert.notEqual(one.saved.name,two.saved.name);
    assert(Manager.verify(path.join(dir,one.saved.name)).valid);
    const {archives}=await api.list();
    assert.equal(archives.length,2);
    const first=archives.find(x=>x.name===one.saved.name);
    const read=(start,length)=>api.read(first.id,start,length);
    await assert.rejects(read(0,DATA_MAX+1),e=>e.status===416);
    const original=await A.open({size:first.bytes,read},pass);
    const note=original.opened[0].entries.find(e=>e.path==='Notes/First.txt');
    assert.equal(new TextDecoder().decode(await note.read(4,4)),'roof');
    await fsp.rename(drive,drive+'-gone');await fsp.mkdir(drive);
    await assert.rejects(read(0,1),/drive changed/);
    assert.equal((await api.list()).archives.length,0);
    await fsp.rmdir(drive);await fsp.rename(drive+'-gone',drive);
    assert.equal((await api.list()).archives.length,2);
    assert.equal(new TextDecoder().decode(await note.read(0,3)),'Tin');
    original.opened[0].lock();
});
