'use strict';
// This module runs in the browser, including when served by the desktop Client.
// The carrier is the existing SFCL v2 pack. A top-level folder is an independently
// password-protected volume. Repacking a volume changes offsets, never its keys.
(function (global, factory) {
    const codec = factory();
    if (typeof module !== 'undefined' && module.exports) module.exports = codec;
    else global.SafecloudArchive = codec;
})(globalThis, () => {
    const MiB = 1024 * 1024, CHUNK = MiB, FOOTER = 32;
    const MAX_TREE = 64 * MiB, MAX_NODES = 100000, MAX_DEPTH = 80;
    const TYPE = 'safecloud:volume:1', encoder = new TextEncoder();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const encode = value => encoder.encode(value);
    const json = value => encode(JSON.stringify(value));
    const PREAMBLE = encode('This is an encrypted Safecloud archive.\nInstall Safecloud from https://github.com/Safebots/Safecloud to open it.\n' + '─'.repeat(41) + '\n');
    const idPattern = /^[0-9a-f]{32}$/, cidPattern = /^[0-9a-f]{64}$/;
    const random = size => crypto.getRandomValues(new Uint8Array(size));
    const hex = bytes => Array.from(bytes, x => x.toString(16).padStart(2, '0')).join('');
    const hash = async bytes => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
    const count = n => Number.isSafeInteger(n) && n >= 0;
    function check(ok, message = 'Invalid or incomplete Safecloud archive.') {
        if (!ok) throw Error(message);
    }
    function cancelled(signal) {
        if (signal?.aborted) throw new DOMException('Cancelled.', 'AbortError');
    }
    function base64(bytes) {
        if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
        const parts = [];
        for (let i = 0; i < bytes.length; i += 8192) {
            parts.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
        }
        return btoa(parts.join(''));
    }
    function binary(value, max) {
        check(typeof value === 'string' && value.length <= 4 * Math.ceil(max / 3));
        let data;
        if (typeof Uint8Array.fromBase64 === 'function') data = Uint8Array.fromBase64(value);
        else {
            const raw = atob(value);
            data = new Uint8Array(raw.length);
            for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
        }
        check(data.length <= max);
        return data;
    }
    function join(parts, size = parts.reduce((n, b) => n + b.length, 0)) {
        const result = new Uint8Array(size);
        let offset = 0;
        for (const part of parts) { result.set(part, offset); offset += part.length; }
        check(size === offset);
        return result;
    }
    async function transform(bytes, zip) {
        const Codec = zip ? globalThis.CompressionStream : globalThis.DecompressionStream;
        check(Codec, 'Use a browser with support for compression streams.');
        const reader = new Blob([bytes]).stream().pipeThrough(new Codec('deflate')).getReader();
        let size = 0;
        const parts = [];
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_TREE) {
                await reader.cancel();
                throw Error('The folder index is too large. Split the selection into smaller folders.');
            }
            parts.push(value);
        }
        return join(parts, size);
    }
    async function passwordKey(pass, salt, extra) {
        check(crypto.subtle, 'Open the site over HTTPS or on localhost.');
        check(typeof pass === 'string' && pass.length >= 12 && pass.length <= 256,
            'Use a password with 12 to 256 characters.');
        const bytes = extra?join([extra,encode(pass)]):encode(pass);
        try {
            const raw = await crypto.subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveKey']);
            return await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256',
                iterations: 600000, salt }, raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
        } finally { bytes.fill(0); }
    }
    // A protected volume requires a random second factor sealed by a device,
    // a browser passkey or an authenticated Jet vault. Only the short random
    // factor enters that wrapper. The potentially large directory stays local.
    async function keyFor(proof,salt,volume,existing) {
        if(typeof proof==='string'){
            check(!existing,'Incorrect password or damaged volume.');
            return {key:await passwordKey(proof,salt)};
        }
        const kind=proof?.kind;
        check(['account','device','passkey'].includes(kind),'Select an unlock method.');
        const needsPassword=!!proof.password;
        if(existing)check(existing.kind===kind&&existing.password===needsPassword,
            'Incorrect password or damaged volume.');
        let factor;
        const label=TYPE+':'+kind+':'+volume;
        try{
            factor=existing?await proof.unseal(label,existing.box):random(32);
            check(factor instanceof Uint8Array&&factor.length===32,'Unable to unlock this volume.');
            const protection=existing||{kind,password:needsPassword,box:await proof.seal(label,factor)};
            const key=needsPassword?await passwordKey(proof.password,salt,factor):
                await fileKey(await seedKey(factor),hex(salt),label);
            return {key,protection};
        }finally{factor?.fill(0);}
    }
    async function seedKey(seed) {
        return crypto.subtle.importKey('raw', seed, 'HKDF', false, ['deriveKey']);
    }
    async function fileKey(seed, volume, file) {
        return crypto.subtle.deriveKey({name: 'HKDF', hash: 'SHA-256',
            salt: encode(volume), info: json([TYPE, 'file', file])}, seed,
            {name:'AES-GCM', length:256}, false, ['encrypt','decrypt']);
    }
    async function seal(key, bytes, info) {
        const iv = random(12);
        const body = await crypto.subtle.encrypt({name:'AES-GCM', iv, additionalData:json(info)}, key, bytes);
        return join([iv, new Uint8Array(body)]);
    }
    async function unseal(key, bytes, info) {
        check(bytes.length >= 28);
        return new Uint8Array(await crypto.subtle.decrypt({
            name:'AES-GCM', iv:bytes.subarray(0,12), additionalData:json(info)
        }, key, bytes.subarray(12)));
    }
    // Keep at most "width" operations (and their results) in memory. Consumer
    // order is stable even when a later Web Crypto job completes first.
    async function ordered(iterable, width, worker, consume, signal) {
        check(Number.isInteger(width) && width >= 1 && width <= 16, 'Invalid concurrency.');
        const queue = [];
        async function drain() {
            const result = await queue.shift();
            if ('error' in result) throw result.error;
            cancelled(signal);
            await consume(result.value);
        }
        try {
            for (const item of iterable) {
                cancelled(signal);
                queue.push(Promise.resolve().then(() => worker(item))
                    .then(value => ({value}), error => ({error})));
                if (queue.length === width) await drain();
            }
            while (queue.length) await drain();
        } finally {
            await Promise.allSettled(queue);
        }
    }
    const width = () => Math.max(2, Math.min(6, Number(globalThis.navigator?.hardwareConcurrency) || 4));
    function safeName(text) {
        check(typeof text === 'string' && text.length && text.length <= 255 &&
              !/[/\\\u0000-\u001F\u007F]/.test(text) && text !== '.' && text !== '..' &&
              !/^[A-Za-z]:/.test(text), 'Use a file or folder name without slashes, drive letters or control characters.');
        return text.normalize('NFC');
    }
    function normalize(path) {
        check(typeof path === 'string' && path.length <= 4096, 'The file path is too long.');
        const parts = path.split('/');
        check(parts.length <= MAX_DEPTH, 'The folder tree is too deep.');
        return parts.map(safeName).join('/');
    }
    function fromFile(file, path = file.webkitRelativePath || file.name) {
        return {
            path: normalize(path), size: file.size, modified: file.lastModified || 0, kind: 'file',
            async read(start, length) {
                const bytes = new Uint8Array(await file.slice(start, start + length).arrayBuffer());
                check(bytes.length === length, 'A selected file changed while it was being read.');
                return bytes;
            }
        };
    }
    function directory(path) { return {kind:'directory', size:0, path:normalize(path), modified:0}; }
    function prepare(items) {
        const all = new Map(), names = new Set();
        let size = 0, pieces = 0, nameBytes = 0;
        function insert(entry, explicit) {
            const path = entry.path;
            const previous = all.get(path);
            check(!previous || (previous.kind === 'directory' && entry.kind === 'directory' &&
                !(explicit && names.has(path))), 'Two selections use the same path. Rename one before saving.');
            if (explicit) names.add(path);
            if (!previous) nameBytes += encode(path.split('/').pop()).length;
            all.set(path,entry);
            check(all.size <= MAX_NODES, 'Split this selection into archives with at most 100,000 entries.');
        }
        for (const item of items) {
            const path = normalize(item.path);
            const parts = path.split('/');
            for (let i = 1; i < parts.length; i++) insert(directory(parts.slice(0,i).join('/')),false);
            if (item.kind === 'directory') insert(directory(path),true);
            else {
                check(typeof item.read === 'function' && count(item.size), 'Select a readable file.');
                size += item.size;
                pieces += Math.ceil(item.size / CHUNK);
                insert({...item, kind:'file',path,modified:count(item.modified)?item.modified:0},true);
            }
        }
        check(all.size > 0, 'Choose a file or folder first.');
        const sorted = [...all.values()].sort((a,b) => {
            const x = a.path.split('/'), y = b.path.split('/');
            for (let i=0;i<Math.min(x.length,y.length);i++) {
                if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
            }
            return x.length-y.length;
        });
        // Conservative allowance for the clear structural tree, encrypted names,
        // framing and DEFLATE overhead. Actual saved bytes are reported at commit.
        const indexBytes = pieces * 144 + all.size * 472 + nameBytes * 3 + 8192;
        check(count(size) && indexBytes < MAX_TREE, 'The folder index is too large. Split the selection into more than one volume.');
        return {entries:sorted, size, pieces, estimate:size + 28 * pieces + indexBytes};
    }
    function footer(offset, length, pieces) {
        check(count(offset) && offset < 2 ** 48 && count(length) && length <= MAX_TREE &&
              count(pieces) && pieces < 2 ** 32);
        const data = new Uint8Array(FOOTER), view = new DataView(data.buffer);
        const put = (at,n) => {view.setUint16(at, Math.floor(n / 4294967296));view.setUint32(at+2,n%4294967296);};
        put(0, offset); put(6, length); view.setUint32(12,pieces); view.setUint16(16,2);
        data.set(encode('SFCL'),28);
        return data;
    }
    function folder(name) {return {name,children:[],offset:0,size:0,length:0,chunkCount:0};}
    function leaf(name) {return {name,chunks:[],offset:0,size:0,length:0,chunkCount:0};}
    function measure(node, offset) {
        let cursor = offset;
        node.offset=offset;
        node.chunkCount=0;
        if (node.chunks) {
            for (const c of node.chunks) {
                c.offset=cursor;cursor+=c.size;node.chunkCount++;
            }
        } else {
            for (const child of node.children) {
                cursor=measure(child,cursor);
                node.chunkCount+=child.chunkCount;
            }
        }
        node.length=node.size=cursor-offset;
        return cursor;
    }
    // Offsets can change during an archive merge or a subtree extraction. The
    // ordered identities, ciphertext lengths and hashes are authenticated instead.
    async function digestTree(node, verify=false) {
        const parts=[];
        if (node.children) {
            for (const child of node.children) parts.push(await digestTree(child,verify));
        } else for (const c of node.chunks) parts.push([c.cid,c.size]);
        const cid=await hash(json([TYPE,node.children?'directory':'file',node.name,parts]));
        if (verify) check(cid===node.cid,'The volume index has changed.');
        else node.cid=cid;
        return cid;
    }
    async function finish(target,root,offset) {
        check(measure(root, PREAMBLE.length) === offset);
        root.cid=await hash(json([TYPE,'container',root.children.map(x=>x.cid)]));
        const raw=json(root);
        check(raw.length<=MAX_TREE,'The folder index is too large.');
        const bytes=await transform(raw,true);
        for (let i=0;i<bytes.length;i+=CHUNK) await target.write(bytes.subarray(i,i+CHUNK));
        await target.write(footer(offset,bytes.length,root.chunkCount));
        return {bytes:offset+bytes.length+FOOTER,cid:root.cid,pieces:root.chunkCount};
    }
    // The bytes of unopened siblings are copied verbatim. Offset rewrites
    // affect a clone of the structural tree, never an open reader.
    async function copySealed(volumes,target,options,advance){
        const nodes=[],seen=new Set();
        function* chunks(n){
            if(n.chunks)yield* n.chunks;
            else for(const child of n.children)yield* chunks(child);
        }
        for(const v of volumes){
            cancelled(options.signal);
            check(!seen.has(v.id),'Select each volume once.');
            seen.add(v.id);
            await digestTree(v.node,true);
            nodes.push(JSON.parse(JSON.stringify(v.node)));
            await ordered(chunks(v.node),options.concurrency||width(),c=>readPiece(v,c),async bytes=>{
                await target.write(bytes);advance(bytes.length);
            },options.signal);
        }
        return nodes;
    }
    async function create(items, password, title, target, options={}) {
        try {
            const plan=prepare(items);
            const siblings=options.preserve||[];
            check(siblings.length<128,'Choose up to 128 volumes.');
            check(new Set(siblings.map(v=>v.id)).size===siblings.length,'Select each volume once.');
            const position=options.position??0;
            check(count(position)&&position<=siblings.length,'Choose a valid volume to update.');
            const total=plan.size+siblings.reduce((sum,v)=>sum+v.node.length,0);
            const label=safeName(title);
            const salt=random(16), secret=random(32);
            const root=folder('/'),volume=folder(hex(random(16)));
            root.children.push(volume);
            const byPath=new Map([['',volume]]);
            const metadata=[],tasks=[];
            const {key:pass,protection}=await keyFor(password,salt,volume.name);
            const seed=await seedKey(secret);
            try {
                for (const entry of plan.entries) {
                    const cut=entry.path.lastIndexOf('/'),name=entry.path.slice(cut+1);
                    const parent=byPath.get(cut<0?'':entry.path.slice(0,cut));
                    const id=hex(random(16));
                    const node=entry.kind==='directory'?folder(id):leaf(id);
                    parent.children.push(node);byPath.set(entry.path,node);
                    metadata.push([id,name,entry.modified]);
                    if (node.chunks && entry.size) tasks.push({entry,node});
                }
                function* pieces(){
                    for (const {entry,node} of tasks) {
                        const key=fileKey(seed,volume.name,node.name);
                        for(let at=0; at<entry.size; at+=CHUNK)
                            yield {entry,node,key,at,amount:Math.min(CHUNK,entry.size-at)};
                    }
                }
                let offset=PREAMBLE.length,complete=0;
                cancelled(options.signal);
                await target.write(PREAMBLE);
                const carry=group=>copySealed(group,target,options,n=>{
                    offset+=n;complete+=n;options.progress?.(complete,total);
                });
                if(position)root.children.unshift(...await carry(siblings.slice(0,position)));
                await ordered(pieces(),options.concurrency||width(),async ({entry,node,key,at,amount})=>{
                    const [bytes,k]=await Promise.all([entry.read(at,amount),key]);
                    check(bytes.length===amount,'A file changed while being read.');
                    try {
                        const sealed=await seal(k,bytes,[TYPE,volume.name,node.name,at/CHUNK,entry.size]);
                        return {node,sealed,cid:await hash(sealed)};
                    } finally {bytes.fill(0);}
                },async ({node,sealed,cid})=>{
                    await target.write(sealed);
                    node.chunks.push({cid,offset,size:sealed.length});
                    offset+=sealed.length;complete+=sealed.length-28;
                    options.progress?.(complete,total);
                },options.signal);
                cancelled(options.signal);
                const rootHash=await digestTree(volume);
                const manifest=json({label,created:Date.now(),key:base64(secret),metadata});
                try {
                    const header=await seal(pass,manifest,[TYPE,volume.name,rootHash]);
                    volume.meta={format:TYPE,salt:base64(salt),header:base64(header)};
                    if(protection)volume.meta.protection=protection;
                } finally {manifest.fill(0);}
                if(position<siblings.length)root.children.push(...await carry(siblings.slice(position)));
                const result=await finish(target,root,offset);
                cancelled(options.signal);
                const saved=await target.close(result);
                return {...result,saved,volume:volume.name};
            } finally {secret.fill(0);}
        } catch(error) {
            await Promise.resolve().then(()=>target.abort?.()).catch(()=>{});
            throw error;
        }
    }
    async function read(source, start, length) {
        check(count(start) && count(length) && start+length<=source.size);
        const b=await source.read(start,length);
        check(b instanceof Uint8Array && b.length===length,'A requested part of the archive is unavailable.');
        return b;
    }
    function asSource(file) {
        return {size:file.size,read:async(start,length)=>new Uint8Array(await file.slice(start,start+length).arrayBuffer())};
    }
    function verifyLayout(volume,end) {
        const seen=new Set();
        let nodeCount=0,before=0;
        function walk(node,depth) {
            check(depth<=MAX_DEPTH && ++nodeCount<=MAX_NODES+1);
            check(node && idPattern.test(node.name) && !seen.has(node.name) && cidPattern.test(node.cid));
            seen.add(node.name);
            const file=Array.isArray(node.chunks);
            check(file!==Array.isArray(node.children));
            if(file){
                for(const [i,c] of node.chunks.entries()){
                    check(c && cidPattern.test(c.cid) && count(c.offset) && c.offset>=before &&
                        count(c.size) && c.size>28 && c.size<=CHUNK+28 && c.offset+c.size<=end &&
                        (i===node.chunks.length-1 || c.size===CHUNK+28));
                    before=c.offset+c.size;
                }
            } else for(const child of node.children)walk(child,depth+1);
        }
        check(Array.isArray(volume.children));
        walk(volume,0);
        return nodeCount;
    }
    async function inspect(source) {
        check(count(source.size) && source.size>=FOOTER);
        const last=await read(source,source.size-FOOTER,FOOTER);
        const view=new DataView(last.buffer,last.byteOffset,last.byteLength);
        const get=i=>view.getUint16(i)*4294967296+view.getUint32(i+2);
        const offset=get(0),size=get(6);
        check(decoder.decode(last.subarray(28))==='SFCL' && view.getUint16(16)===2 &&
            size>0&&size<=MAX_TREE&&offset+size===source.size-FOOTER,'Choose a complete .safecloud v2 archive.');
        const raw=await transform(await read(source,offset,size),false);
        const root=JSON.parse(decoder.decode(raw));
        const list=root?.meta?.format===TYPE?[root]:root?.children;
        check(Array.isArray(list)&&list.length>0&&list.length<=128,'No supported encrypted volume found.');
        const volumes=[];
        for(const item of list){
            if(item?.meta?.format!==TYPE)continue;
            verifyLayout(item,offset);
            volumes.push({id:item.name,node:item,source});
        }
        check(volumes.length,'This file does not contain an encrypted desktop volume.');
        if(volumes.length!==list.length||new Set(volumes.map(v=>v.id)).size!==volumes.length)
            for(const v of volumes)v.partial=true;
        return volumes;
    }
    async function readPiece(volume,chunk) {
        const bytes=await read(volume.source,chunk.offset,chunk.size);
        check(await hash(bytes)===chunk.cid,'An encrypted file part is damaged or unavailable.');
        return bytes;
    }
    async function unlock(volume, password) {
        const {node}=volume;
        const fullHash=await digestTree(node,true);
        const salt=binary(node.meta.salt,16);
        check(salt.length===16);
        let manifest;
        if(!node.meta.protection&&typeof password!=='string')throw Error('Incorrect password or damaged volume.');
        const {key}=await keyFor(password,salt,node.name,node.meta.protection);
        try {
            const header=await unseal(key,binary(node.meta.header,MAX_TREE),
                [TYPE,node.name,fullHash]);
            try {manifest=JSON.parse(decoder.decode(header));} finally {header.fill(0);}
        } catch (_) {throw Error('Incorrect password or damaged volume.');}
        const secret=binary(manifest.key,32);
        check(secret.length===32);
        const seed=await seedKey(secret);secret.fill(0);
        const entries=[],names=new Map(),paths=new Set();
        check(Array.isArray(manifest.metadata)&&manifest.metadata.length<=MAX_NODES);
        for(const [id,name,modified] of manifest.metadata){
            check(idPattern.test(id) && !names.has(id) && count(modified));
            names.set(id,{name:safeName(name),modified});
        }
        let locked=false;
        function walk(parent,prefix) {
            for(const child of parent.children) {
                const meta=names.get(child.name);
                check(meta);
                const path=normalize(prefix+meta.name);
                check(!paths.has(path));paths.add(path);
                if(child.children) {
                    entries.push(directory(path));walk(child,path+'/');continue;
                }
                const size=child.chunks.reduce((n,c)=>n+c.size-28,0);
                let key;
                entries.push({kind:'file',path,size,modified:meta.modified,
                    async read(start,length) {
                        check(!locked,'Unlock this volume again.');
                        check(count(start)&&count(length)&&start+length<=size&&length<=CHUNK);
                        key ||= fileKey(seed,node.name,child.name);
                        const output=new Uint8Array(length);
                        let at=0;
                        while(at<length){
                            const pos=start+at,index=Math.floor(pos/CHUNK);
                            const encrypted=await readPiece(volume,child.chunks[index]);
                            const bytes=await unseal(await key,encrypted,[TYPE,node.name,child.name,index,size]);
                            const skip=pos%CHUNK,take=Math.min(length-at,bytes.length-skip);
                            check(take>0);
                            output.set(bytes.subarray(skip,skip+take),at);
                            bytes.fill(0);
                            at+=take;
                        }
                        check(!locked,'Unlock this volume again.');
                        return output;
                    }
                });
            }
        }
        walk(node,'');
        check(entries.length===names.size);
        return {volume,label:safeName(manifest.label),created:manifest.created,entries,
            lock(){locked=true;entries.length=0;}};
    }
    async function open(source,password) {
        const volumes=await inspect(source),opened=[];
        let matched,detail;
        for(const volume of volumes) {
            const p=volume.node.meta.protection;
            if(p?(p.kind!==password?.kind||p.password!==!!password?.password):typeof password!=='string')continue;
            matched=true;
            try {opened.push(await unlock(volume,password));}
            catch (e) {if(e.name==='AbortError'||e.name==='NotAllowedError')throw e;detail=e;}
        }
        if(!opened.length&&detail)throw detail;
        check(matched&&opened.length,'Choose the unlock method used when this volume was saved.');
        return {opened,locked:volumes.length-opened.length,volumes};
    }
    async function restore(entry,target,options={}) {
        check(entry.kind==='file','Select a file to restore.');
        function* steps(){for(let at=0;at<entry.size;at+=CHUNK)yield at;}
        let progress=0;
        try {
            await ordered(steps(),options.concurrency||width(),at=>entry.read(at,Math.min(CHUNK,entry.size-at)),
                async bytes=>{
                    try{await target.write(bytes);progress+=bytes.length;options.progress?.(progress,entry.size);}
                    finally{bytes.fill(0);}
                },options.signal);
            cancelled(options.signal);
            return await target.close({bytes:entry.size});
        } catch (e) {await Promise.resolve().then(()=>target.abort?.()).catch(()=>{});throw e;}
    }
    // Compose independent password domains without decrypting or re-encrypting their data.
    async function compose(volumes,target,options={}) {
        try {
            check(volumes.length>0&&volumes.length<=128,'Choose up to 128 volumes.');
            const root=folder('/');
            let offset=PREAMBLE.length,complete=0;
            const total=volumes.reduce((n,v)=>n+v.node.length,0);
            await target.write(PREAMBLE);
            root.children=await copySealed(volumes,target,options,n=>{
                offset+=n;complete+=n;options.progress?.(complete,total);
            });
            const result=await finish(target,root,offset);
            cancelled(options.signal);
            const saved=await target.close(result);
            return {...result,saved};
        } catch (e) {await Promise.resolve().then(()=>target.abort?.()).catch(()=>{});throw e;}
    }
    return Object.freeze({TYPE,CHUNK,MAX_TREE,fromFile,asSource,directory,prepare,normalize,safeName,create,open,
        inspect,unlock,compose,restore,ordered,width,base64,binary,seal,unseal,random,hash,hex,check,cancelled,join});
});

