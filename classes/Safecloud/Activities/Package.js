'use strict';
// Portable package format. No usernames, hosts, endpoints, executable grants,
// payment keys or deployment IDs are implicit in a package.
const {check,own,object,exact,name,cid,isCid,canonical,copy,freeze,phases}=require('./Values');
const format='safecloud.interactivities/1';
const maxPackage=1024*1024;
const mime=Object.freeze({html:'text/html',js:'text/javascript',css:'text/css',txt:'text/plain',json:'application/json'});
const assetOK=k=>typeof k==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}\.(html|css|js|txt|json)$/.test(k);
const media=k=>assetOK(k)?mime[k.split('.').at(-1)]:null;
function checked(v){check(v,'Invalid Activity package',400);}
function verify(pack,expected) {
    checked(exact(pack,['cid','manifest','objects']) && isCid(expected) && pack.cid===expected);
    const {manifest:m,objects}=pack;
    checked(object(objects) && Object.keys(objects).length<=256 && cid(canonical(m,65536))===expected);
    checked(exact(m,['format','name','version','previous','types','assets']) && m.format===format && name(m.name) &&
        Number.isSafeInteger(m.version) && m.version>0 && (m.version===1?m.previous===null:isCid(m.previous)) &&
        object(m.types) && Object.keys(m.types).length>=1 && Object.keys(m.types).length<=16 &&
        object(m.assets) && Object.keys(m.assets).length<=32);
    const used=new Set();
    let total=0;
    function requireObject(id,n) {
        checked(isCid(id) && own(objects,id));
        const text=objects[id];
        checked(typeof text==='string' && text.isWellFormed() && Buffer.byteLength(text)<=n && cid(text)===id);
        if (!used.has(id)) total+=Buffer.byteLength(text);
        used.add(id);checked(total<=maxPackage);
    }
    for (const [key,t] of Object.entries(m.types)) {
        checked(name(key) && exact(t,['initial','methods']) && object(t.initial) && object(t.methods));
        canonical(t.initial);
        checked(Object.keys(t.methods).length>0 && Object.keys(t.methods).length<=32);
        for (const [op,method] of Object.entries(t.methods)) {
            checked(name(op) && exact(method,phases));
            for (const phase of phases) requireObject(method[phase],16384);
        }
    }
    for (const [key,id] of Object.entries(m.assets)) { checked(assetOK(key));requireObject(id,262144); }
    checked(Object.keys(objects).length===used.size);
    return freeze(copy(pack,2*maxPackage));
}
function build({name:appName,version=1,previous=null,types,assets={}}) {
    const objects={};
    function put(source) {
        checked(typeof source==='string');
        const id=cid(source);objects[id]=source;return id;
    }
    const manifest={format,name:appName,version,previous,types:{},assets:{}};
    for (const [kind,t] of Object.entries(types)) {
        checked(name(kind));
        const methods={};
        for (const [op,method] of Object.entries(t.methods)) {
            checked(name(op) && exact(method,phases));
            methods[op]=Object.fromEntries(phases.map(p=>[p,put(method[p])]));
        }
        manifest.types[kind]={initial:t.initial,methods};
    }
    for (const [key,text] of Object.entries(assets)) {checked(assetOK(key));manifest.assets[key]=put(text);}
    const id=cid(canonical(manifest,65536));
    return verify({cid:id,manifest,objects},id);
}
function loadDirectory(dir) {
    const fs=require('node:fs'),path=require('node:path');
    function read(file,n=16384) {
        checked(typeof file==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}\.[a-z]{2,5}$/.test(file));
        const p=path.join(dir,file);
        const stat=fs.lstatSync(p);
        checked(stat.isFile() && stat.size<=n);
        return new TextDecoder('utf-8',{fatal:true}).decode(fs.readFileSync(p));
    }
    const spec=JSON.parse(read('package.json',65536));
    for(const t of Object.values(spec.types)) for(const method of Object.values(t.methods)) {
        for(const phase of phases) {
            checked(method[phase].endsWith('.safe'));
            method[phase]=read(method[phase]);
        }
    }
    for(const k of Object.keys(spec.assets||{})) spec.assets[k]=read(spec.assets[k],262144);
    return build(spec);
}
module.exports={format,build,loadDirectory,verify,media,assetOK};
