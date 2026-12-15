/**
 * Store opaque chunks under the Drop owner's actual byte limit. Only the Jet
 * connection supplies a plan. Chunk fields can never declare their priority.
 */
Q.exports(function (Q, _) {
    var GiB=1073741824;
    // A local caller can ask for stricter, insertion-only semantics. A
    // serialized socket message cannot supply a symbol-keyed option.
    const copyFlag=Symbol.for('Safecloud.DropInventory.copyOnly.v1');
    function ensureSize(n) {
        if (!Number.isSafeInteger(n)||n<1) throw Error('Invalid stored chunk accounting; repair or reset this Drop');
        return n;
    }
    function hex(s) {return typeof s==='string' && /^[0-9a-f]{64}$/.test(s);}
    function budget(plan,max,now) {
        var shares=new Map();
        if (!plan) return shares;
        if (plan.v!==1 || !hex(plan.jet) || !hex(plan.store) || plan.store!==_._state.reserveStore ||
            !Array.isArray(plan.entries) || plan.entries.length>64) throw Error('Invalid reservation plan');
        var total=0;
        for (var entry of plan.entries) {
            if (!entry || !hex(entry.id) || shares.has(entry.id) || !Number.isSafeInteger(entry.until) ||
                (total+=ensureSize(entry.bytes))>max) throw Error('Invalid reservation capacity');
            if(entry.until>now)shares.set(entry.id,{until:entry.until,limit:entry.bytes,used:0});
        }
        if(plan.claim!==null&&!shares.has(plan.claim))throw Error('Reservation unavailable');
        return shares;
    }
    function rows(db) {
        return new Promise(function(resolve,reject){
            var req=db.transaction(_.STORES.lru,'readonly').objectStore(_.STORES.lru).getAll();
            req.onsuccess=()=>resolve(req.result);
            req.onerror=()=>reject(req.error);
        });
    }
    // A 25 GiB migration can span tens of thousands of pages. Scan the
    // receiving LRU once, then read only matching rows until a normal PUT,
    // another writer, a reset, or lease expiry invalidates the byte totals.
    // Only the version is persisted. Always remeasure after a reload.
    const versionKey='inventoryRevision';
    let lastCopy;
    function copyRows(db,chunks,now) {
        return new Promise((resolve,reject)=>{
            const tx=db.transaction([_.STORES.chunks,_.STORES.lru,_.STORES.meta],'readonly');
            const lru=tx.objectStore(_.STORES.lru);
            const revision=tx.objectStore(_.STORES.meta).get(versionKey);
            const count=tx.objectStore(_.STORES.chunks).count();
            const size=lru.count();
            const snapshot={rows:[]};
            tx.onabort=()=>reject(Error('Inconsistent Drop inventory'));
            tx.oncomplete=()=>resolve(snapshot);
            size.onsuccess=()=>{
                if(size.result!==count.result){tx.abort();return;}
                snapshot.revision=revision.result?.value ?? 0;
                snapshot.count=count.result;
                if(lastCopy && lastCopy.db===db && lastCopy.revision===snapshot.revision &&
                    lastCopy.count===snapshot.count && lastCopy.expires>now) {
                    snapshot.totals=lastCopy;
                    for(const {cid} of chunks) {
                        const read=lru.get(_.lruKey(cid));
                        read.onsuccess=()=>{if(read.result)snapshot.rows.push(read.result);};
                    }
                } else {
                    const read=lru.getAll();
                    read.onsuccess=()=>{snapshot.rows=read.result;};
                }
            };
        });
    }
    function existing(db,cid) {
        return new Promise(function(resolve,reject){
            var req=db.transaction(_.STORES.chunks,'readonly').objectStore(_.STORES.chunks).get(_.chunkKey(cid));
            req.onsuccess=()=>resolve(req.result);
            req.onerror=()=>reject(req.error);
        });
    }
    async function announce(diff,reason,retryable=false) {
        var before=_._state.prollyRoot;
        var after=await _.applyDiff(before,diff);
        _._state.prevRoot=before;
        _._state.prollyRoot=after;
        _._state.pendingDiff=diff;
        try {await Q.Safecloud.Drops.announce(reason);}
        catch (_) {
            if(retryable)throw Error('Saved locally. Reconnect to the Jet and retry.');
            console.warn('Safecloud Drop inventory could not be announced. Resync when the Jet reconnects.');
        }
    }
    function commit(db,evicted,writes,dirty,snapshot) {
        return new Promise(function(resolve,reject){
            const names=[_.STORES.chunks,_.STORES.lru];
            if(_.STORES.meta)names.push(_.STORES.meta);
            var tx=db.transaction(names,'readwrite');
            tx.oncomplete=()=>resolve();
            tx.onerror=tx.onabort=e=>reject(e.target.error||Error('Drop transaction aborted'));
            try {
                var chunks=tx.objectStore(_.STORES.chunks), lru=tx.objectStore(_.STORES.lru);
                if(_.STORES.meta) {
                    const meta=tx.objectStore(_.STORES.meta);
                    const read=meta.get(versionKey);
                    const count=snapshot && lru.count();
                    const advance=()=>{
                        const value=read.result?.value ?? 0;
                        if(!Number.isSafeInteger(value+1) ||
                            snapshot && (value!==snapshot.revision || count.result!==snapshot.count)) {
                            tx.abort();
                            return;
                        }
                        meta.put({key:versionKey,value:value+1});
                    };
                    (count||read).onsuccess=advance;
                }
                for (var r of evicted) {chunks.delete(_.chunkKey(r.cid));lru.delete(_.lruKey(r.cid));}
                const method=snapshot?'add':'put';
                for (var row of writes.values()) chunks[method](row);
                for (var item of dirty.values()) lru[method](item);
            } catch(e) {tx.abort();reject(e);}
        });
    }
    function matches(row,chunk,size) {
        return row && row.cid===chunk.cid && row.size===size && row.iv===chunk.iv
            && row.ciphertext===chunk.ciphertext && row.tag===chunk.tag;
    }
    // This check uses a new transaction after commit. Avoid Drops.get(): a
    // local integrity check is not a paid read or a change in LRU order.
    function confirm(db,chunks,index) {
        return new Promise((resolve,reject)=>{
            const tx=db.transaction([_.STORES.chunks,_.STORES.lru],'readonly');
            const pending=new Map();
            tx.oncomplete=()=>resolve(pending);
            tx.onabort=()=>reject(Error('Drop copy read-back failed'));
            for(const item of chunks) {
                const size=index.get(item.cid).size;
                const record=tx.objectStore(_.STORES.chunks).get(_.chunkKey(item.cid));
                record.onsuccess=()=>{if(!matches(record.result,item,size))tx.abort();};
                const meta=tx.objectStore(_.STORES.lru).get(_.lruKey(item.cid));
                meta.onsuccess=()=>{
                    if(meta.result?.size!==size)tx.abort();
                    else if(meta.result.pendingCopy)pending.set(item.cid,meta.result.pendingCopy);
                };
            }
        });
    }
    // A crash can leave the bytes on disk before the Jet learns their CIDs.
    // The new LRU row and its local marker commit together. Clear the marker
    // only on acknowledgement, preserving any intervening GETs and leases.
    // A late reply must never recreate a row or clear a newer import.
    function acknowledge(db,pending) {
        return new Promise((resolve,reject)=>{
            const tx=db.transaction(_.STORES.lru,'readwrite');
            tx.oncomplete=resolve;
            tx.onabort=()=>reject(Error('Drop copy acknowledgement failed'));
            const lru=tx.objectStore(_.STORES.lru);
            for(const [cid,revision] of pending) {
                const read=lru.get(_.lruKey(cid));
                read.onsuccess=()=>{
                    if(read.result?.pendingCopy!==revision)return;
                    const row=read.result;
                    delete row.pendingCopy;
                    lru.put(row);
                };
            }
        });
    }
    async function run(chunks,options) {
        const copyOnly=options[copyFlag]===true;
        if(copyOnly && (!_._state.dropId || options.trim || options.reservations))throw Error('Receiving Drop is offline.');
        var max=Math.floor(Number(Q.Config.get(['Safecloud','drop','storageGB'],10))*GiB);
        if(!Number.isSafeInteger(max)||max<1)throw Error('Invalid Drop storage limit');
        var plan=options.reservations,now=_.nowSec(),shares=budget(plan,max,now);
        var claim=plan?.claim, share=shares.get(claim);
        const db=await _.openDB();
        const snapshot=copyOnly ? await copyRows(db,chunks,now) : null;
        const all=snapshot ? snapshot.rows : await rows(db);
        const totals=snapshot?.totals;
        var results=[],seen=new Set(),index=new Map(),dirty=new Map(),writes=new Map(),evicted=[];
        var used=totals?.bytes || 0;
        let expires=totals?.expires || Infinity;
        // Retain the newest covered items if the owner lowered a quota.
        if(!copyOnly)all.sort((a,b)=>a.lastAccessed-b.lastAccessed || (a.cid<b.cid?-1:1));
        for(var i=all.length-1;i>=0;i--) {
            var row=all[i];
            if(!totals){used+=ensureSize(row.size);ensureSize(used);}
            index.set(row.cid,row);
            var old=row.leases||[];
            if(!Array.isArray(old)||old.length>64)throw Error('Invalid stored reservation');
            var keep=[];
            for(var item of old) {
                if(!hex(item.jet)||!hex(item.id)||!Number.isSafeInteger(item.until))throw Error('Invalid stored reservation');
                if(item.until<=now)continue;
                if(item.jet===plan?.jet) {
                    var award=shares.get(item.id);
                    if(!award || award.used+row.size>award.limit)continue;
                    award.used+=row.size;
                }
                keep.push(item);
                if(copyOnly)expires=Math.min(expires,item.until);
            }
            if(keep.length!==old.length){row.leases=keep;if(!copyOnly)dirty.set(row.cid,row);}
        }
        var protectedRow=row=>!!row.leases?.length;
        // An unsuccessful write cannot force out useful data. Decide first,
        // then atomically replace the selected rows with the successful batch.
        function makeRoom(need,trim) {
            if(used+need<=max)return true;
            if(copyOnly)throw Error('Not enough free Drop space.');
            var out=[],free=0;
            for(const row of all) {
                if(!index.has(row.cid)||seen.has(row.cid)||protectedRow(row))continue;
                out.push(row);free+=row.size;
                if(used+need-free<=max)break;
            }
            if(used+need-free>max && trim) {
                // The owner can always shrink the physical ceiling. This path
                // only runs during explicit setup with a reduced local quota.
                for(const row of all) {
                    if(!index.has(row.cid)||seen.has(row.cid)||!protectedRow(row))continue;
                    out.push(row);free+=row.size;
                    if(used+need-free<=max)break;
                }
            }
            if(used+need-free>max)return false;
            for(const victim of out) {index.delete(victim.cid);dirty.delete(victim.cid);evicted.push(victim);}
            used-=free;
            return true;
        }
        if(options.trim===true && !chunks.length)makeRoom(0,true);
        for(const chunk of chunks) {
            const ct=Q.Data.fromBase64(chunk.ciphertext),tg=Q.Data.fromBase64(chunk.tag),iv=Q.Data.fromBase64(chunk.iv);
            const size=ct.length+tg.length+iv.length;
            const reject=()=>results.push({cid:chunk.cid||null,stored:false});
            if(copyOnly && size>max)throw Error('Not enough free Drop space.');
            if(!Number.isSafeInteger(size)||size<1||size>max){reject();continue;}
            const buf=new Uint8Array(ct.length+tg.length);
            buf.set(ct,0);buf.set(tg,ct.length);
            const cid=await _.cidFromData(buf.buffer);
            if(copyOnly && cid!==chunk.cid)throw Error('Invalid encrypted Drop chunk.');
            if(chunk.cid && chunk.cid!==cid){reject();continue;}
            let row=index.get(cid), record;
            if(row) {
                record=writes.get(cid)||await existing(db,cid);
                if(!record||record.size!==row.size)throw Error('Inconsistent stored chunk accounting');
                if(copyOnly) {
                    if(!matches(record,chunk,size))throw Error('Conflicting Drop chunk.');
                    // A retry never renews a lease, refreshes LRU or writes
                    // ciphertext. Only a pending announcement may be retried.
                    results.push({cid,stored:true,iv:record.iv,size});
                    continue;
                }
                if(share && (record.iv!==chunk.iv||record.size!==size)){reject();continue;}
            }
            const covered=share && row?.leases?.some(x=>x.jet===plan.jet&&x.id===claim);
            if(share && (share.until<=_.nowSec() || !covered && (share.used+size>share.limit||(row?.leases?.length||0)>=64))) {
                reject();continue;
            }
            if(!row) {
                if(!makeRoom(size,false)){reject();continue;}
                record={cid,iv:chunk.iv,ciphertext:chunk.ciphertext,tag:chunk.tag,size,storedAt:now};
                row={cid,size,lastAccessed:now};
                if(copyOnly)row.pendingCopy=snapshot.revision+1;
                writes.set(cid,record);
                index.set(cid,row);
                used+=size;
            }
            if(share && !covered) {
                row.leases=[...(row.leases||[]),{jet:plan.jet,id:claim,until:share.until}];
                share.used+=size;
            }
            row.lastAccessed=now;
            seen.add(cid);
            dirty.set(cid,row);
            results.push({cid,stored:true,iv:record.iv,size:row.size,...(share?{reserved:true}:{})});
        }
        const diff=evicted.map(r=>({cid:r.cid,added:false}));
        if(diff.length) {
            _._state.bloomFilter=null;
            await announce(diff,'eviction');
        }
        let pending;
        try {
            if(evicted.length || dirty.size)await commit(db,evicted,writes,dirty,snapshot);
            if(copyOnly)pending=await confirm(db,chunks,index);
        } catch(e) {
            if(diff.length)await announce(diff.map(r=>({cid:r.cid,added:true})),'stored');
            throw e;
        }
        _._state.usedBytes=used;
        _._state.storedChunks=copyOnly ? snapshot.count+writes.size : index.size;
        _._state.protectedBytes=totals?.protectedBytes ??
            Array.from(index.values()).reduce((sum,r)=>sum+(protectedRow(r)?r.size:0),0);
        lastCopy=copyOnly ? {db, revision:snapshot.revision+(writes.size?1:0),
            count:_._state.storedChunks, bytes:used, protectedBytes:_._state.protectedBytes, expires} : null;
        _._state.evictedChunks=(_._state.evictedChunks||0)+evicted.length;
        for (const record of writes.values()) {
            _._state.writtenBytes = (_._state.writtenBytes || 0) + record.size;
            _.logActivity('put',{bytes:record.size});
            if(_._state.bloomFilter && Q.Data?.Bloom && typeof _._state.bloomFilter.add==='function')_._state.bloomFilter.add(record.cid);
            else _._state.bloomFilter=null;
        }
        const additions=copyOnly ? pending : writes;
        if(additions.size||diff.length)await announce([...additions.keys()].map(cid=>({cid,added:true})),'stored',copyOnly);
        if(pending?.size)await acknowledge(db,pending);
        return {results,protectedBytes:_._state.protectedBytes,...(copyOnly?{added:writes.size}:{})};
    }
    return function Q_Safecloud_Drops_put(chunks,options,callback) {
        if(typeof options==='function'){callback=options;options={};}
        const operation=(_.putQueue||Promise.resolve()).then(()=>run(chunks,options||{}));
        _.putQueue=operation.catch(()=>{});
        if(!callback)return operation;
        operation.then(result=>callback(null,result),err=>callback(err));
    };
});
