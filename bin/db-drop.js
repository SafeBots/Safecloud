#!/usr/bin/env node
'use strict';
// An opt-in storage-only Drop for private local integration. No SQL, user
// authentication keys, Intercloud credentials or application code here.
const fs=require('node:fs'),path=require('node:path');
const {socketFor,request}=require('../classes/Safecloud/DB/JetStorage');
const Durable=require('../classes/Safecloud/DB/DurableFile');
const Track=require('../classes/Safecloud/DB/Track');
const Drops=require('../classes/Safecloud/Drops');
const Store=require('../classes/Safecloud/Storage/Filesystem');

async function run([url,location,dropId,quota='268435456']) {
    const capacity=Number(quota);
    if (!location || !/^[a-z0-9-]{4,64}$/.test(dropId||'') || !Number.isSafeInteger(capacity) ||
        capacity<1024*1024 || capacity>2**40) throw Error('Usage: db-drop.js URL DATA_DIR DROP_ID [MAX_BYTES]');
    const dir=path.resolve(location);
    Durable.mkdir(dir);
    await Store.init({storageDir:dir});
    const valid=id=>typeof id==='string' && /^b[a-z2-7]{58}$/.test(id);
    let used=0,objects=0;
    function report() {
        if (process.env.SAFECLOUD_DESKTOP_CHILD==='1' && process.connected) {
            process.send({type:'usage',used,objects},()=>{});
        }
    }
    for (const ent of fs.readdirSync(dir,{recursive:true,withFileTypes:true})) {
        if (ent.isFile()) {
            used+=fs.statSync(path.join(ent.parentPath,ent.name)).size;
            objects++;
        }
    }
    // A successful PUT must include a durable file and parent directory.
    Drops.initStorage({
        async put(id,buf) {
            if (!valid(id) || buf.length>263000) throw Error('Invalid Drop object');
            const file=Store._pathFor(id);
            const existed=fs.existsSync(file), old=existed?fs.lstatSync(file).size:0;
            if (used-old+buf.length>capacity) throw Error('Drop quota exceeded');
            if (existed && old===buf.length && Durable.read(file,263000).equals(buf)) return;
            Durable.atomic(file,buf);
            used+=buf.length-old;
            if (!existed) objects++;
            report();
        },
        async get(id) {
            if (!valid(id)) return null;
            const file=Store._pathFor(id);
            return fs.existsSync(file)?Durable.read(file,263000):null;
        }
    });
    const socket=socketFor(url);
    socket.on('connect',async()=>{
        try {
            const reply=await request(socket,'drop/register',{dropId,storage:{GB:capacity/(2**30)},used,minPerChunkWei:'0'});
            if (reply?.dropId!==dropId) throw Error();
            report();
            console.log('Drop ready '+dropId);
        } catch { socket.close(); process.exitCode=1; console.error('Drop registration failed'); }
    });
    socket.on('Safecloud/drop/put',async(p,ack)=>{
        try {
            if (p?.chunks?.length!==1) throw Error();
            Track.decode(p.chunks[0]);
            ack(null,await Drops.putChunks(p.chunks));
        } catch { ack({error:{code:'InvalidChunk'}}); }
    });
    socket.on('Safecloud/drop/get',async(p,ack)=>{
        try {
            if (p?.cids?.length!==1 || !valid(p.cids[0])) throw Error();
            ack(null,await Drops.getChunks(p.cids));
        } catch { ack({error:{code:'InvalidChunk'}}); }
    });
    socket.on('Safecloud/drop/challenge',async(p,ack)=>{
        const {chunks}=await Drops.getChunks([p?.cid]);
        ack(null,chunks[0]||null);
    });
    for (const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>socket.close());
    socket.connect();
}
if (require.main===module) run(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports=run;
