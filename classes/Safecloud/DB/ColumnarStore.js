'use strict';
// SafeDB v3 local paged column store. Immutable page objects + a durable
// manifest switch prevent a crash from exposing a partially flushed table.
// The engine WAL remains the cross-table commit point.
const fs = require('node:fs');
const path = require('node:path');
const C = require('./PageCodec');
const Durable = require('./DurableFile');
const BufferPool = require('./BufferPool');
const N = C.PAGE_SIZE;
const hashPattern = /^[a-f0-9]{64}$/;
const clone = v => Buffer.isBuffer(v) ? Buffer.from(v) : v;
const Pages = require('./IndexPages');
const {bytes} = require('./Budget');
const json = (file,io) => JSON.parse(io.read(file,C.MAX_BYTES).toString('utf8'));
function bisect(arr, key) {
    var lo = 0, hi = arr.length;
    while (lo < hi) {
        var mid = (lo + hi) >>> 1;
        if (arr[mid] < key) lo = mid + 1; else hi = mid;
    }
    if (lo < arr.length && arr[lo] === key) return lo;
    return -(lo + 1);
}

function lowerBound(arr, key) {
    var lo = 0, hi = arr.length;
    while (lo < hi) {
        var mid = (lo + hi) >>> 1;
        if (arr[mid] < key) lo = mid + 1; else hi = mid;
    }
    return lo;
}

function upperBound(arr, key) {
    var lo = 0, hi = arr.length;
    while (lo < hi) {
        var mid = (lo + hi) >>> 1;
        if (arr[mid] <= key) lo = mid + 1; else hi = mid;
    }
    return lo;
}


function ColumnarStore(dir, schema, options={}) {
    this._dir=dir;
    this._io=options.io || Durable;
    this._keyDir=path.join(dir,'keys');
    this._keyPages=[]; this._changedKeys=new Set(); this._indexBytes=0;
    this._encodings=options.encodings || Object.create(null);
    this._keys=[]; this._keyToPos=Object.create(null); this._posToKey=[]; this._holes=[]; this._nextPos=0;
    this._schema=schema||{slots:[]}; this._pool=new BufferPool(options,options.budget);
    this._pages=new Map(); this._indexDirty=false; this._manifest=false;
    this._legacy=false; this._writes=0;
}
ColumnarStore.prototype._activeSlots=function(){return this._schema.slots.filter(s=>s.active!==false);};
ColumnarStore.prototype.updateSchema=function(schema){this._schema=schema;};
ColumnarStore.prototype._key=function(slot,num){if(!Number.isSafeInteger(slot)||slot<1||!Number.isSafeInteger(num)||num<0)throw Error('Invalid page address');return slot+':'+num;};
ColumnarStore.prototype._file=function(key,hash){const [slot,num]=key.split(':');return path.join(this._dir,'col_'+slot,'page_'+num+'-'+hash+'.cbor');};
ColumnarStore.prototype._restoreIndex=function(keys){
    if(!Array.isArray(keys))throw Error('Invalid table index');
    this._posToKey=keys;this._nextPos=keys.length;this._keys=[];this._holes=[];this._keyToPos=Object.create(null);
    keys.forEach((k,i)=>{if(k===null){this._holes.push(i);return;}if(typeof k!=='string'||Object.hasOwn(this._keyToPos,k))throw Error('Invalid table key');this._keyToPos[k]=i;this._keys.push(k);});
    this._keys.sort();
    const size = keys.reduce((n,k) => n + (k === null ? 16 : 80 + bytes(k)), 0);
    this._pool.budget.allocate('indexes', size - this._indexBytes);
    this._indexBytes = size;
};
ColumnarStore.prototype.load=function(){
    const index=path.join(this._dir,'index.cbor'), legacy=path.join(this._dir,'index.json');
    if(fs.existsSync(index)) {
        const b=this._io.read(index,C.MAX_BYTES+32);
        if(b.length<32||C.digest(b.subarray(32))!==b.subarray(0,32).toString('hex'))throw Error('Table manifest checksum mismatch');
        const a=C.decode(b.subarray(32));
        if(!Array.isArray(a)||a[1]!==N||!Array.isArray(a[3]))throw Error('Invalid table manifest');
        if (a[0] === 4 && a.length === 5) {
            this._restoreIndex(Pages.load(this._io,this._keyDir,a[2],a[4]));
            this._keyPages=a[4];
        } else if (a[0] === 3 && a.length === 4) {
            this._restoreIndex(a[2]);
            this._indexDirty=true;
        } else throw Error('Invalid table manifest');
        for(const entry of a[3]) {
            if(!Array.isArray(entry)||entry.length!==4)throw Error('Invalid page reference');
            const [slot,num,hash,zone]=entry,k=this._key(slot,num);
            if(typeof hash!=='string'||!hashPattern.test(hash)||this._pages.has(k)||num>=Math.ceil(this._nextPos/N)||!(zone===null||(Array.isArray(zone)&&zone.length===2&&zone.every(Number.isFinite)&&zone[0]<=zone[1])))throw Error('Invalid page reference');
            if(!fs.lstatSync(this._file(k,hash)).isFile())throw Error('Missing column page');
            this._pages.set(k,{hash,zone});
        }
        // Every active slot must have a page for every occupied page range.
        for(const s of this._activeSlots())for(let n=0;n<Math.ceil(this._nextPos/N);n++)if(!this._pages.has(this._key(s.id,n)))throw Error('Missing column page reference');
        this._manifest=true;return;
    }
    if(fs.existsSync(path.join(this._dir,'format-v3')))throw Error('Missing v3 table manifest');
    if(!fs.existsSync(legacy))return;
    const raw=json(legacy,this._io);if(raw.v!==2)throw Error('Unknown legacy column format');
    this._restoreIndex(raw.posToKey);
    // Migration writes new immutable objects, then publishes a single manifest.
    // Keep the original JSON as an offline backup; never fall back after v3 activation.
    for(const s of this._activeSlots()) {
        const file=path.join(this._dir,'col_'+s.id+'.json');
        if(!this._nextPos)continue;
        const c=json(file,this._io);if(c.v!==2||c.slot!==s.id||!Array.isArray(c.values)||c.values.length>this._nextPos)throw Error('Invalid legacy column');
        for(let n=0;n<Math.ceil(this._nextPos/N);n++) {
            const vals=Array.from({length:N},(_,i)=>{
                const v=c.values[n*N+i]??null;
                return v&&v.type==='Buffer'&&Array.isArray(v.data)?Buffer.from(v.data):v;
            });
            this._pool.dirty(this._key(s.id,n),()=>vals);
        }
    }
    this._legacy=true;this._indexDirty=true;this.flush();
};
ColumnarStore.prototype._read=function(key){
    const ref=this._pages.get(key);
    if(!ref)return new Array(N).fill(null);
    const b=this._io.read(this._file(key,ref.hash),C.MAX_BYTES+C.HEADER);
    if(Pages.digest(this._io,b)!==ref.hash)throw Error('Column page content hash mismatch');
    const vals=C.unpack(b);while(vals.length<N)vals.push(null);return vals;
};
ColumnarStore.prototype._value=function(slot,pos){const k=this._key(slot,Math.floor(pos/N));return this._pool.get(k,()=>this._read(k)).values[pos%N];};
ColumnarStore.prototype._write=function(slot,pos,v){
    const k=this._key(slot,Math.floor(pos/N)),p=this._pool.get(k,()=>this._read(k));
    if(C.equal(p.values[pos%N],v)&&this._pages.has(k))return;
    this._pool.write(p,pos%N,clone(v));
};
ColumnarStore.prototype._rowFromPos=function(pos){const row=Object.create(null);for(const s of this._activeSlots())row[s.name]=clone(this._value(s.id,pos));return row;};
ColumnarStore.prototype.get=function(key){const p=this._keyToPos[key];return p===undefined?undefined:this._rowFromPos(p);};
ColumnarStore.prototype.validateRow = function (row) {
    for (const slot of this._activeSlots()) {
        const value = row?.[slot.name] ?? null;
        if (!C.scalar(value) || (typeof value === 'string' && Buffer.from(value).toString('utf8') !== value)) {
            throw Error('Invalid SQL column value');
        }
    }
};
ColumnarStore.prototype.set=function(key,row){
    if(typeof key!=='string')throw Error('Invalid row key');
    this.validateRow(row);
    let pos=this._keyToPos[key];
    if(pos===undefined){
        const size=80+bytes(key)-(this._holes.length?16:0);
        this._pool.budget.allocate('indexes',size);
        this._indexBytes+=size;
        pos=this._holes.length?this._holes.pop():this._nextPos++;
        this._changedKeys.add(Math.floor(pos/N));this._keyToPos[key]=pos;this._posToKey[pos]=key;const idx=bisect(this._keys,key);if(idx<0)this._keys.splice(-idx-1,0,key);this._indexDirty=true;}
    for(const s of this._activeSlots())this._write(s.id,pos,row?.[s.name]??null);
};
ColumnarStore.prototype.delete=function(key){
    const pos=this._keyToPos[key];if(pos===undefined)return false;
    const idx=bisect(this._keys,key);if(idx>=0)this._keys.splice(idx,1);delete this._keyToPos[key];this._posToKey[pos]=null;this._holes.push(pos);
    this._changedKeys.add(Math.floor(pos/N));
    this._pool.budget.allocate('indexes',-64-bytes(key));
    this._indexBytes-=64+bytes(key);this._indexDirty=true;
    for(const s of this._activeSlots())this._write(s.id,pos,null);return true;
};
ColumnarStore.prototype.scan = function (startKey, endKey, opts) {
    opts = opts || {};
    var results = [];
    var limit   = (opts.limit > 0) ? opts.limit : Infinity;
    var i, lo, hi;

    if (!opts.reverse) {
        lo = (startKey != null) ? lowerBound(this._keys, startKey) : 0;
        for (i = lo; i < this._keys.length && results.length < limit; i++) {
            if (endKey != null && this._keys[i] > endKey) break;
            results.push({ key: this._keys[i], value: this.get(this._keys[i]) });
        }
    } else {
        hi = (endKey != null)   ? upperBound(this._keys, endKey) - 1 : this._keys.length - 1;
        lo = (startKey != null) ? lowerBound(this._keys, startKey)   : 0;
        for (i = hi; i >= lo && results.length < limit; i--) {
            results.push({ key: this._keys[i], value: this.get(this._keys[i]) });
        }
    }
    return results;
};

/** Return all {key, value} pairs in sorted key order. */
ColumnarStore.prototype.all = function () {
    var self = this;
    return this._keys.map(function (k) {
        return { key: k, value: self.get(k) };
    });
};

/** Number of live rows. */
ColumnarStore.prototype.count = function () {
    return this._keys.length;
};


// Streaming storage iterator in physical page order. SQL planning integration
// is a separate gate; the existing Engine.all() still materializes result rows.
ColumnarStore.prototype.iterate=function*(){for(let p=0;p<this._nextPos;p++)if(this._posToKey[p]!==null)yield {key:this._posToKey[p],value:this._rowFromPos(p)};};
ColumnarStore.prototype.addColumn=function(slot,val){for(let p=0;p<this._nextPos;p++)this._write(slot,p,this._posToKey[p]===null?null:val);this._indexDirty=true;};
ColumnarStore.prototype.clear=function(){this._restoreIndex([]);this._keyPages=[];this._changedKeys.clear();this._pool.clear();this._pages.clear();this._indexDirty=true;};
ColumnarStore.prototype.flush=function(){
    const dirty=this._pool.dirtyPages();if(!this._indexDirty&&!dirty.length)return;
    Durable.mkdir(this._dir);
    const next=new Map(this._pages);
    for(const [k,p] of dirty) {
        let len=p.values.length;while(len&&p.values[len-1]===null)len--;
        let b;
        const encoding=this._encodings[k.split(':')[0]]||'auto';
        try { b=C.pack(p.values.slice(0,len),{encoding}); }
        catch (error) {
            // An explicit dictionary is a preference. High cardinality must
            // not make a WAL-committed page impossible to materialize.
            if (encoding!=='dict' || error.message!=='Dictionary capacity') throw error;
            b=C.pack(p.values.slice(0,len),{encoding:'plain'});
        }
        const hash=Pages.digest(this._io,b),file=this._file(k,hash);
        if(!fs.existsSync(file)){this._io.atomic(file,b);this._writes++;}
        else if(Pages.digest(this._io,this._io.read(file,C.MAX_BYTES+C.HEADER))!==hash)throw Error('Corrupt existing page object');
        if (this._migrating || this._legacy) {
            const check=C.unpack(this._io.read(file,C.MAX_BYTES+C.HEADER));
            if (check.length!==len || check.some((v,i)=>!C.equal(v,p.values[i]))) throw Error('Migrated column mismatch');
        }
        next.set(k,{hash,zone:C.zoneMap(p.values)});
    }
    const refs=[...next].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[...k.split(':').map(Number),v.hash,v.zone]);
    const keyPages=Pages.save(this._io,this._keyDir,this._posToKey,this._keyPages,this._changedKeys);
    if (this._migrating || this._legacy) {
        const positions=Pages.load(this._io,this._keyDir,this._nextPos,keyPages);
        if (positions.some((k,i)=>k!==this._posToKey[i])) throw Error('Migrated primary key mismatch');
    }
    const body=C.encode([4,N,this._nextPos,refs,keyPages]);
    this._io.atomic(path.join(this._dir,'index.cbor'),Buffer.concat([Buffer.from(C.digest(body),'hex'),body]));
    if(!this._manifest)this._io.atomic(path.join(this._dir,'format-v3'),'3\n');
    this._keyPages=keyPages;this._changedKeys.clear();this._manifest=true;this._pages=next;this._indexDirty=false;this._pool.committed();
    this._migrating=false;
    this._legacy=false;
    // Retain previous immutable objects until explicit compaction.
};
ColumnarStore.prototype.reencode=function(slot,encoding){
    if (!['auto','plain','dict','rle'].includes(encoding)) throw Error('Unknown page encoding');
    if (!this._activeSlots().some(s=>s.id===slot)) throw Error('Unknown column slot');
    this._encodings={...this._encodings,[slot]:encoding};
    // Encoding is self-describing per page. Flushing each bounded group is
    // safe across interruption and never changes the logical contents.
    for (let n=0;n<Math.ceil(this._nextPos/N);n++) {
        const key=this._key(slot,n);
        this._pool.dirty(key,()=>this._read(key));
        if ((n+1)%Math.min(16,this._pool.budget.limits.maxDirtyPages)===0) this.flush();
    }
    this.flush();
};
ColumnarStore.prototype.compact=function(){
    if(this._indexDirty||this._pool.dirtyPages().length)throw Error('Cannot compact dirty store');
    if(!this._manifest)return 0;
    // Publish the removal of references to dropped slots before unlinking
    // their immutable pages. Legacy JSON remains an offline backup.
    const liveSlots = new Set(this._activeSlots().map(slot => slot.id));
    const oldPages = this._pages;
    this._pages = new Map([...oldPages].filter(([key]) => liveSlots.has(Number(key.split(':')[0]))));
    if (this._pages.size !== oldPages.size) {
        this._indexDirty = true;
        try { this.flush(); }
        catch (error) { this._pages = oldPages; this._indexDirty = true; throw error; }
    }
    const keep=new Set([...this._pages].map(([k,r])=>this._file(k,r.hash)));let removed=0;
    for(const d of fs.readdirSync(this._dir,{withFileTypes:true})) {
        if(!d.isDirectory()||!/^col_[1-9][0-9]*$/.test(d.name))continue;
        const dir=path.join(this._dir,d.name);let changed=false;
        for(const e of fs.readdirSync(dir,{withFileTypes:true})) {
            if(!e.isFile()||!/^page_[0-9]+-[a-f0-9]{64}\.cbor$/.test(e.name))continue;
            const file=path.join(dir,e.name);if(!keep.has(file)){fs.unlinkSync(file);removed++;changed=true;}
        }
        if(changed)Durable.syncDir(dir);
    }
    return removed + Pages.compact(this._keyDir, this._keyPages);
};
ColumnarStore.prototype.release=function(){
    this._pool.clear();
    this._pool.budget.allocate('indexes',-this._indexBytes);
    this._indexBytes=0;
};
ColumnarStore.prototype.entries=function*(lo,hi,columns,skip,plan){
    const ignored = new Map();
    const slots = columns ? this._activeSlots().filter(s => columns.has(s.name)) : this._activeSlots();
    for (let i=lo==null?0:lowerBound(this._keys,lo); i<this._keys.length; i++) {
        const key=this._keys[i];
        if (hi!=null&&key>=hi) break;
        const pos=this._keyToPos[key], value=Object.create(null);
        if (skip) {
            const page = Math.floor(pos/N);
            if (!ignored.has(page)) {
                ignored.set(page, skip(page));
                if (ignored.get(page)) plan.prunedPages++;
            }
            if (ignored.get(page)) continue;
        }
        for (const s of slots) value[s.name]=clone(this._value(s.id,pos));
        yield {key,value};
    }
};
ColumnarStore.prototype.stats=function(){return {...this._pool.stats(),pageWrites:this._writes,referencedPages:this._pages.size,rows:this.count()};};
ColumnarStore.prototype.zone=function(slot,num){const k=this._key(slot,num),p=this._pool.pages.get(k);return p?.dirty?C.zoneMap(p.values):this._pages.get(k)?.zone??null;};
module.exports=ColumnarStore;
