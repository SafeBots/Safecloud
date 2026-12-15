'use strict';

// Shared by full snapshots and delegated reads. A CID covers the complete
// sealed envelope, including the nonce. No deterministic AES-GCM nonces.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const {encrypt,decrypt,derive} = require('./ProtectedFiles');
const Durable = require('./DurableFile');
const {hex, digest} = require('./Signed');
const SIZES = [4096, 16384, 65536, 262144];
const PIECE = SIZES.at(-1) - 33 - 5;
const MAX = 64 * 1024 * 1024 + 256;
const MAX_PARTS = Math.ceil(MAX / PIECE);
const hash = bytes => digest(bytes).toString('hex');
const json = value => Buffer.from(JSON.stringify(value));
function check(value, msg='Invalid encrypted block') { if (!value) throw Error(msg); }
function refOK(ref) { return Array.isArray(ref) && ref.length > 0 && ref.length <= MAX_PARTS && ref.every(hex); }
function info(tenant, epoch, identity, part, count) {
    return ['SafeDB-block-v1',tenant,epoch,identity,part,count];
}
function domain(key, tenant, epoch) {
    check(hex(tenant) && Number.isSafeInteger(epoch) && epoch>0,'Invalid replication scope');
    return derive(key,['remote',tenant,epoch]);
}
function pageKey(root, identity) {
    return identity[0] === 'page' ? derive(root,['column',identity[1],identity[2]]) : derive(root,['private']);
}
function encodePiece(bytes) {
    const size = SIZES.find(n => n >= bytes.length + 38);
    check(size);
    const encoded = Buffer.alloc(size-33);
    encoded[0] = 1;
    encoded.writeUInt32BE(bytes.length,1);
    bytes.copy(encoded,5);
    return encoded;
}
function encode(bytes) {
    check(Buffer.isBuffer(bytes) && bytes.length <= MAX,'Block size limit exceeded');
    if (bytes.length < 512 || bytes.subarray(0,4).toString() === 'SDB3') return Buffer.concat([Buffer.from([0]),bytes]);
    const packed = zlib.deflateRawSync(bytes);
    return packed.length + 16 < bytes.length ? Buffer.concat([Buffer.from([1]),packed]) : Buffer.concat([Buffer.from([0]),bytes]);
}
function decode(bytes) {
    check(bytes.length <= MAX+1 && (bytes[0] === 0 || bytes[0] === 1));
    return bytes[0] === 0 ? bytes.subarray(1) : zlib.inflateRawSync(bytes.subarray(1),{maxOutputLength:MAX});
}
function seal({tenant,epoch,key,identity}, bytes) {
    const encoded = encode(bytes);
    const total = Math.ceil(encoded.length / PIECE), chunks = [];
    check(total <= MAX_PARTS);
    for (let n=0;n<total;n++) {
        const part = encodePiece(encoded.subarray(n*PIECE,(n+1)*PIECE));
        chunks.push(encrypt(key,info(tenant,epoch,identity,n,total),part));
    }
    return chunks;
}
async function fetchChunk(stores, cid) {
    check(hex(cid),'Invalid object CID');
    for (const store of stores) {
        try {
            const b = await store.get(cid);
            if (Buffer.isBuffer(b) && SIZES.includes(b.length) && hash(b) === cid) return b;
        } catch { /* Try another provider. All bytes are authenticated here. */ }
    }
    throw Error('Encrypted object unavailable or corrupt');
}
async function open({tenant,epoch,key,identity}, ref, get) {
    check(refOK(ref),'Invalid block reference');
    const parts = [];
    for (let n=0;n<ref.length;n++) {
        const b = await get(ref[n]);
        check(Buffer.isBuffer(b) && SIZES.includes(b.length) && hash(b) === ref[n]);
        const raw = decrypt(key,info(tenant,epoch,identity,n,ref.length),b);
        const length = raw.readUInt32BE(1);
        check(raw[0] === 1 && length>0 && length<=raw.length-5 && (n===ref.length-1 || length===PIECE));
        parts.push(raw.subarray(5,5+length));
    }
    return decode(Buffer.concat(parts));
}
function replicas(stores, required) {
    check(Array.isArray(stores) && stores.length > 0 && stores.length <= 16 &&
        new Set(stores.map(s=>s.id || (s._backend?._basePath && fs.realpathSync(s._backend._basePath)) || s._backend?._jets?.id || s)).size === stores.length &&
        Number.isSafeInteger(required) && required > 0 && required <= stores.length, 'Invalid or duplicate replica policy');
}
async function copy(stores, required, objects, load) {
    replicas(stores,required);
    // Count whole, readable replicas. Never add partial ACKs across providers.
    const results = await Promise.allSettled(stores.map(async store => {
        let uploaded = 0, bytes = 0, reused = 0;
        for (const cid of objects) {
            const prior = await fetchChunk([store],cid).catch(()=>null);
            if (prior) { reused++; continue; }
            const data = load(cid);
            check(Buffer.isBuffer(data) && hash(data) === cid, 'Invalid staged object');
            check(await store.put(data) === cid,'Replica returned an incorrect CID');
            uploaded++;
            bytes += data.length;
            await fetchChunk([store],cid);
        }
        return {uploaded,bytes,reused};
    }));
    const complete = results.filter(x => x.status === 'fulfilled').map(x => x.value);
    if (complete.length < required) throw new AggregateError(results.filter(x=>x.status==='rejected').map(x=>x.reason),
        'Insufficient complete, verified replicas');
    return complete;
}

// A bounded, encrypted retry cache on the Client, outside the snapshot.
// HMAC tags identify an unchanged object only in the same key domain.
class Staging {
    constructor({db,key,tenant,epoch,previous,maxBytes=512*1024*1024,maxFiles=65536}) {
        this.db=db;
        this.tenant=tenant;
        this.epoch=epoch;
        this.root=domain(key,tenant,epoch);
        this.dir=path.join(db._dbPath,'sealed');
        this.old=previous || {};
        this.refs=Object.create(null);
        this.objects=new Set();
        this.bytes=0;
        this.maxBytes=maxBytes;
        this.maxFiles=maxFiles;
    }
    read(cid) {
        check(hex(cid));
        const b = Durable.read(path.join(this.dir,cid),SIZES.at(-1));
        check(hash(b)===cid && SIZES.includes(b.length),'Invalid staged ciphertext');
        return b;
    }
    put(identity, data) {
        const key = pageKey(this.root,identity);
        const tag = crypto.createHmac('sha256',key).update(json(identity)).update(data).digest('hex');
        let ref = this.old[tag], chunks;
        if (refOK(ref)) {
            try { chunks = ref.map(cid => this.read(cid)); }
            catch { /* Regenerate a lost cached object under a fresh nonce. */ }
        }
        if (!chunks) {
            chunks = seal({tenant:this.tenant,epoch:this.epoch,key,identity},data);
            ref = chunks.map(hash);
        }
        for (let n=0;n<ref.length;n++) {
            if (this.objects.has(ref[n])) continue;
            this.bytes += chunks[n].length;
            check(this.bytes<=this.maxBytes && this.objects.size < this.maxFiles,'Snapshot staging limit');
            this.objects.add(ref[n]);
            if (this.old[tag] !== ref) Durable.atomic(path.join(this.dir,ref[n]),chunks[n]);
        }
        this.refs[tag]=ref;
        return ref;
    }
    compact(keep) {
        if (!fs.existsSync(this.dir)) return;
        const files = new Set(Object.values(keep).flat());
        for (const entry of fs.readdirSync(this.dir,{withFileTypes:true})) {
            if (entry.isFile() && hex(entry.name) && !files.has(entry.name)) fs.unlinkSync(path.join(this.dir,entry.name));
        }
        Durable.syncDir(this.dir);
    }
}

module.exports = {json,check,hash,refOK,domain,pageKey,seal,open,copy,Staging,fetchChunk,replicas,SIZES,MAX};
