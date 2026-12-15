'use strict';
// Bounded CBOR subset for SQL scalar values and arrays. No maps, tags,
// indefinite lengths, non-finite floats, or implicit type coercions.
// This is deliberately independent of the Nitro attestation CBOR decoder.
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const {TextDecoder} = require('node:util');
const MAX_BYTES = 64 * 1024 * 1024;
const PAGE_SIZE = 4096;
const MAX_ITEMS = 4 * 1024 * 1024;
const HEADER = 41;
const MAGIC = Buffer.from('SDB3');
const utf8 = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const digest = b => crypto.createHash('sha256').update(b).digest('hex');
function head(mt, n) {
    if (!Number.isSafeInteger(n) || n < 0) throw Error('Invalid CBOR length');
    if (n < 24) return Buffer.from([mt * 32 + n]);
    const width = n <= 255 ? 1 : n <= 65535 ? 2 : n <= 0xffffffff ? 4 : 8;
    const b = Buffer.alloc(1 + width);
    b[0] = mt * 32 + ({1:24,2:25,4:26,8:27}[width]);
    if (width === 8) b.writeBigUInt64BE(BigInt(n), 1); else b.writeUIntBE(n, 1, width);
    return b;
}
function encode(value) {
    const parts = []; let bytes = 0, items = 0;
    function push(b) { bytes += b.length; if (bytes > MAX_BYTES) throw Error('CBOR size limit'); parts.push(b); }
    function put(v, depth) {
        if (++items > MAX_ITEMS || depth > 12) throw Error('CBOR complexity limit');
        if (v === null) return push(Buffer.from([0xf6]));
        if (v === true || v === false) return push(Buffer.from([v ? 0xf5 : 0xf4]));
        if (typeof v === 'number' && Number.isFinite(v)) {
            if (Number.isSafeInteger(v) && !Object.is(v, -0)) return push(head(v < 0 ? 1 : 0, v < 0 ? -1-v : v));
            const b = Buffer.alloc(9); b[0] = 0xfb; b.writeDoubleBE(v,1); return push(b);
        }
        if (typeof v === 'string') {
            const b = Buffer.from(v, 'utf8');
            if (utf8.decode(b) !== v) throw Error('Invalid Unicode string');
            push(head(3,b.length)); return push(b);
        }
        if (Buffer.isBuffer(v)) { push(head(2,v.length)); return push(v); }
        if (Array.isArray(v)) { push(head(4,v.length)); for (const x of v) put(x,depth+1); return; }
        throw Error('Unsupported CBOR value');
    }
    put(value,0); return Buffer.concat(parts,bytes);
}
function decode(buf) {
    if (!Buffer.isBuffer(buf) || buf.length > MAX_BYTES) throw Error('Invalid CBOR input');
    let p=0, items=0;
    function take(n) { if (!Number.isSafeInteger(n) || n<0 || n>buf.length-p) throw Error('Truncated CBOR'); const b=buf.subarray(p,p+n); p+=n; return b; }
    function get(depth) {
        if (++items>MAX_ITEMS || depth>12) throw Error('CBOR complexity limit');
        const h=take(1)[0], mt=h>>5, ai=h&31;
        if (mt===7) {
            if (ai===20) return false; if (ai===21) return true; if (ai===22) return null;
            if (ai===27) { const v=take(8).readDoubleBE(); if (!Number.isFinite(v)) throw Error('Invalid CBOR float'); return v; }
            throw Error('Unsupported CBOR simple value');
        }
        if (mt>4 || ai>27) throw Error('Unsupported CBOR type');
        let n=ai;
        if (ai>=24) { const w=2**(ai-24), b=take(w); n=w===8?Number(b.readBigUInt64BE()):b.readUIntBE(0,w); if (!Number.isSafeInteger(n) || n<[24,256,65536,4294967296][ai-24]) throw Error('Invalid CBOR integer'); }
        if (mt===0) return n;
        if (mt===1) { if (!Number.isSafeInteger(-1-n)) throw Error('Invalid CBOR integer'); return -1-n; }
        if (mt===2) return Buffer.from(take(n));
        if (mt===3) return utf8.decode(take(n));
        if (n>MAX_ITEMS-items || n>buf.length-p) throw Error('Invalid CBOR array length');
        const a=[]; for(let i=0;i<n;i++) a.push(get(depth+1)); return a;
    }
    const result=get(0); if(p!==buf.length) throw Error('Trailing CBOR bytes'); return result;
}
function scalar(v) { return v===null || typeof v==='boolean' || typeof v==='string' || (typeof v==='number' && Number.isFinite(v)) || Buffer.isBuffer(v); }
function equal(a,b) { return Buffer.isBuffer(a) ? Buffer.isBuffer(b)&&a.equals(b) : Object.is(a,b); }
function valuesCheck(a) { if(!Array.isArray(a)||a.length>PAGE_SIZE||!a.every(scalar)) throw Error('Invalid column page'); }
function pack(values, {encoding='auto', compress=true}={}) {
    valuesCheck(values);
    if(!['auto','plain','dict','rle'].includes(encoding)) throw Error('Unknown page encoding');
    const choices=[];
    if(encoding==='auto'||encoding==='plain') choices.push(encode([0,values]));
    if(encoding==='auto'||encoding==='dict') {
        const dict=[], ids=new Map(), indexes=[]; let possible=true;
        for(const v of values) {
            const k=Buffer.isBuffer(v)?'b:'+v.toString('base64'):v===null?'null':typeof v+':'+(Object.is(v,-0)?'-0':String(v)); let i=ids.get(k);
            if(i===undefined) { if(dict.length===256){possible=false;break;} i=dict.length;ids.set(k,i);dict.push(v); }
            indexes.push(i);
        }
        if(possible) choices.push(encode([1,dict,Buffer.from(indexes)]));
        else if(encoding==='dict') throw Error('Dictionary capacity');
    }
    if(encoding==='auto'||encoding==='rle') {
        const runs=[]; for(const v of values) { const last=runs.at(-1); if(last&&equal(last[0],v)) last[1]++; else runs.push([v,1]); }
        choices.push(encode([2,runs]));
    }
    choices.sort((a,b)=>a.length-b.length);
    const raw=choices[0]; let payload=raw, flag=0;
    if(compress && raw.length>1024 && typeof zlib.zstdCompressSync==='function') {
        const z=zlib.zstdCompressSync(raw); if(z.length<raw.length){payload=z;flag=1;}
    }
    const header=Buffer.alloc(HEADER); MAGIC.copy(header); header[4]=flag; header.writeUInt32BE(raw.length,5); crypto.createHash('sha256').update(raw).digest().copy(header,9);
    return Buffer.concat([header,payload]);
}
function unpack(b) {
    if(!Buffer.isBuffer(b)||b.length<HEADER||b.length>MAX_BYTES+HEADER||!b.subarray(0,4).equals(MAGIC)||b[4]>1) throw Error('Invalid page header');
    const len=b.readUInt32BE(5); if(len>MAX_BYTES) throw Error('Page size limit');
    const raw=b[4]===1?zlib.zstdDecompressSync(b.subarray(HEADER),{maxOutputLength:len||1}):b.subarray(HEADER);
    if(raw.length!==len||digest(raw)!==b.subarray(9,41).toString('hex')) throw Error('Page checksum mismatch');
    const a=decode(raw); let out;
    if(!Array.isArray(a)) throw Error('Invalid page payload');
    if(a[0]===0&&a.length===2) out=a[1];
    else if(a[0]===1&&a.length===3&&Array.isArray(a[1])&&a[1].length<=256&&a[1].every(scalar)&&Buffer.isBuffer(a[2])&&a[2].length<=PAGE_SIZE) {
        out=Array.from(a[2],i=>{if(i>=a[1].length)throw Error('Invalid dictionary index');return a[1][i];});
    } else if(a[0]===2&&a.length===2&&Array.isArray(a[1])) {
        out=[]; for(const r of a[1]) { if(!Array.isArray(r)||r.length!==2||!scalar(r[0])||!Number.isSafeInteger(r[1])||r[1]<1||r[1]>PAGE_SIZE-out.length)throw Error('Invalid run length'); for(let i=0;i<r[1];i++)out.push(r[0]); }
    } else throw Error('Unknown page encoding');
    valuesCheck(out); return out;
}
// Conservative numeric zone maps only. Mixed types and NaN never prune.
function zoneMap(values) {
    let min=null,max=null; for(const v of values) { if(v===null)continue; if(typeof v!=='number'||!Number.isFinite(v))return null; min=min===null?v:Math.min(min,v);max=max===null?v:Math.max(max,v); }
    return min===null?null:[min,max];
}
module.exports={encode,decode,pack,unpack,zoneMap,equal,scalar,digest,PAGE_SIZE,MAX_BYTES,HEADER};
