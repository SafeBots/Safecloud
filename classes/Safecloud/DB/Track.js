'use strict';
// The existing subtree protocol carries one immutable DB object per root.
// Persist a routing entry only after a Drop has acknowledged that exact CID.
const fs=require('node:fs'),path=require('node:path');
const crypto=require('node:crypto');
const raw=require('../RawCID');
const Durable=require('./DurableFile');
const sizes=new Set([4096,16384,65536,262144]);
const valid=id=>typeof id==='string' && /^[a-f0-9]{64}$/.test(id);
const address=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function cid(id) {
    if (!valid(id)) throw Error('Invalid object address');
    return raw(Buffer.from(id,'hex'));
}
function chunk(bytes) {
    if (!Buffer.isBuffer(bytes) || !sizes.has(bytes.length) || bytes.subarray(0,5).toString()!=='SDBE1')
        throw Error('Expected encrypted, padded DB object');
    return {cid:cid(address(bytes)),iv:bytes.subarray(5,17).toString('base64'),
        ciphertext:bytes.subarray(0,-16).toString('base64'),tag:bytes.subarray(-16).toString('base64')};
}
function decode(c,expected) {
    if (!c || typeof c.ciphertext!=='string' || c.ciphertext.length>350000 ||
        typeof c.tag!=='string' || c.tag.length!==24 || typeof c.iv!=='string' || c.iv.length!==16)
        throw Error('Invalid DB chunk');
    const bytes=Buffer.concat([Buffer.from(c.ciphertext,'base64'),Buffer.from(c.tag,'base64')]);
    const check=chunk(bytes);
    if (expected!==undefined && address(bytes)!==expected || Object.keys(check).some(k=>check[k]!==c[k]))
        throw Error('Invalid encrypted object CID');
    return bytes;
}
function admit(Q,client,payload,write) {
    if (Q.Config.get(['Safecloud','dbTrack','enabled'],false)!==true ||
        Q.Config.get(['Safecloud','node','host'],null)!=='127.0.0.1' ||
        client?.handshake?.address!=='127.0.0.1' ||
        client.handshake.headers?.origin || payload.link.length!==2 || !valid(payload.rootCid)) return false;
    if (!write) return true;
    try {
        if (payload.totalChunks || payload.chunkOffset || !Array.isArray(payload.chunks) || payload.chunks.length!==1) return false;
        decode(payload.chunks[0],payload.rootCid);
        return true;
    } catch { return false; }
}
function file(Q,id) {
    if (!valid(id)) throw Error('Invalid DB CID');
    return path.join(Q.app.DIR,'local','db-track',id.slice(0,2),id+'.ref');
}
function record(Q,id) {
    const ref=cid(id), dest=file(Q,id);
    if (!fs.existsSync(dest) || Durable.read(dest,128).toString()!==ref) Durable.atomic(dest,ref);
}
function lookup(Q,id) {
    try {
        const value=Durable.read(file(Q,id),128).toString();
        return value===cid(id) ? [value] : [];
    } catch { return []; }
}
module.exports={admit,record,lookup,address,cid,chunk,decode};
