'use strict';

const path = require('node:path');
const Prolly = require('../../Q/Data/Prolly');
const C = require('./PageCodec');
const Pages = require('./IndexPages');
const B = require('./RemoteBlocks');
const {hex,exact} = require('./Signed');
const {check,json,hash} = B;

// Only active encrypted storage generations. The bootstrap registry,
// access tokens, compiler cache, OS locks, local journal and WAL stay local.
const filePattern = /^(?:catalog\.json|catalog-v2|catalog\/[a-f0-9]{64}\.cbor|tables\/[a-f0-9]{32}\/(?:index\.cbor|format-v3|keys\/[a-f0-9]{64}\.cbor|col_[1-9]\d*\/page_\d+-[a-f0-9]{64}\.cbor)|indexes\/[a-f0-9]{32}\/(?:root|[a-f0-9]{64})\.cbor)$/;
function filename(name) {
    check(typeof name === 'string' && name.length < 256 && filePattern.test(name),'Invalid snapshot path');
    return name;
}
const pageIdentity = (table,slot,n) => ['page',table,slot,n];

function enumerate(db, visit) {
    db.flush();
    const { _engine:engine, _catalog:catalog, _io:io } = db;
    check(io.protected,'Private snapshots require encrypted Client storage');
    const emit = (file, expected, identity) => {
        const key = filename(path.relative(db._dbPath,file).split(path.sep).join('/'));
        const bytes = io.read(file,B.MAX);
        if (expected) check(io.digest(bytes) === expected,'Corrupt snapshot source');
        if (identity) C.unpack(bytes);
        return visit(key,identity || ['file',key],bytes);
    };
    emit(catalog._catalogPath);
    emit(path.join(db._dbPath,'catalog-v2'));
    for (const id of catalog._refs) emit(Pages.objectFile(catalog._pages,id),id);
    const views = Object.create(null);
    for (const table of Object.values(catalog._tables)) {
        const store = engine._store(table.name);
        if (!store._manifest) { store._indexDirty = true; store.flush(); }
        emit(path.join(store._dir,'index.cbor'));
        emit(path.join(store._dir,'format-v3'));
        for (const id of store._keyPages) emit(Pages.objectFile(store._keyDir,id),id);
        const positions = Buffer.alloc(Math.ceil(store._nextPos/8));
        for (let p=0;p<store._nextPos;p++) if (store._posToKey[p] !== null) positions[p>>3] |= 1 << (p&7);
        const columns = table.columns.filter(c=>c.active !== false).map(c=>({
            name:c.name, slot:c.slotId, type:c.type, pages:[]
        }));
        const bySlot = new Map(columns.map(c=>[c.slot,c]));
        for (const [key,page] of store._pages) {
            const [slot,n] = key.split(':').map(Number);
            const ref = emit(store._file(key,page.hash),page.hash,pageIdentity(table.id,slot,n));
            if (bySlot.has(slot)) bySlot.get(slot).pages[n]=ref;
        }
        views[table.id] = {name:table.name,primary:table.primaryKey,columns,length:store._nextPos,
            positions:positions.toString('base64')};
    }
    for (const index of Object.values(catalog._indexes)) {
        const store = engine._idxStore(index.name);
        store.flush();
        emit(store._path);
        for (const id of store._refs) emit(Pages.objectFile(store._dir,id),id);
    }
    return views;
}

function capture(db, stage) {
    const entries = [];
    const views = enumerate(db,(key,identity,bytes)=>{
        const ref = stage.put(identity,bytes);
        entries.push({key,value:{identity,ref}});
        return ref;
    });
    return {views, entries, commit:db.stats().checkpoint, revision:db._catalog._revision};
}
async function build(stage, snapshot) {
    const nodes = Object.create(null);
    const tree = await Prolly.build(snapshot.entries,{
        async put(id,node) { nodes[id] = stage.put(['prolly',id],json(node)); }
    });
    const {commit,revision} = snapshot;
    const ref = stage.put(['root'],json({v:1,commit,revision,tree,nodes}));
    return {ref,tree};
}

async function restore({stores,tenant,epoch,key,head,io,maxBytes,maxFiles}) {
    const root = B.domain(key,tenant,epoch);
    let bytes = 0, files = 0;
    const get = async cid => {
        check(++files <= maxFiles,'Snapshot object count limit');
        const b = await B.fetchChunk(stores,cid);
        bytes += b.length;
        check(bytes<=maxBytes,'Snapshot size limit');
        return b;
    };
    const read = (identity,ref) => B.open({tenant,epoch,key:B.pageKey(root,identity),identity},ref,get);
    const doc = JSON.parse(await read(['root'],head.root));
    check(exact(doc,['v','commit','revision','tree','nodes']) && doc.v===1 &&
        doc.commit===head.commit && doc.revision===head.revision && hex(doc.tree) &&
        doc.nodes && Object.keys(doc.nodes).length<=maxFiles,'Invalid snapshot manifest');
    const visited=new Set(), paths=new Map(), entries=[];
    const walk = async (id,depth) => {
        check(depth<=32 && hex(id) && Object.hasOwn(doc.nodes,id) && !visited.has(id),'Invalid Prolly node');
        visited.add(id);
        const encoded=await read(['prolly',id],doc.nodes[id]);
        check(hash(encoded)===id,'Prolly node hash mismatch');
        const node=JSON.parse(encoded);
        check(Array.isArray(node.keys) && node.keys.length && node.keys.length<=maxFiles,'Invalid Prolly keys');
        if (node.isLeaf===false) {
            check(Array.isArray(node.children) && node.children.length===node.keys.length);
            for (const child of node.children) await walk(child,depth+1);
            return;
        }
        check(node.isLeaf===true && Array.isArray(node.values) && node.values.length===node.keys.length);
        for (let i=0;i<node.keys.length;i++) {
            const name=filename(node.keys[i]), value=node.values[i];
            check(exact(value,['identity','ref']) && Array.isArray(value.identity) && B.refOK(value.ref) &&
                !paths.has(name) && paths.size<maxFiles,'Invalid Prolly entry');
            const data=await read(value.identity,value.ref);
            io.atomic(path.join(io.root,name),data);
            paths.set(name,{identity:value.identity,hash:hash(data)});
            entries.push({key:name,value});
        }
    };
    await walk(doc.tree,0);
    check(visited.size===Object.keys(doc.nodes).length && paths.has('catalog.json') &&
        paths.has('catalog-v2'),'Incomplete snapshot');
    const rebuilt = await Prolly.build(entries,{async put(id) { check(visited.has(id),'Invalid Prolly branch'); }});
    check(rebuilt===doc.tree,'Invalid Prolly root');
    const validate = db => {
        check(db.stats().checkpoint===head.commit && db._catalog._revision===head.revision,'Wrong snapshot checkpoint');
        enumerate(db,(name,identity,data) => {
            const entry=paths.get(name);
            check(entry && entry.hash===hash(data) && json(entry.identity).equals(json(identity)),
                'Snapshot entry does not match recovered catalog');
            paths.delete(name);
        });
        check(!paths.size,'Unexpected files in snapshot');
    };
    return {bytes,files,validate,tree:doc.tree};
}
module.exports={capture,build,restore,pageIdentity,enumerate,filename};
