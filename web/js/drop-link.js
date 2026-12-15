'use strict';
// A Jet is pinned once, on the original site, with the user's permission.
// The page and the embedded reader never share a signing or WebAuthn key.
(() => {
    const id = 'Safecloud.DropLinks.v1';
    const hex = bytes => Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
    const nonce = () => hex(crypto.getRandomValues(new Uint8Array(32)));
    const material = (value, size) => {
        if (typeof value!=='string' || value.length!==size*2 || !/^[a-f0-9]+$/.test(value)) throw Error('Invalid proof.');
        return Uint8Array.from(value.match(/../g),s=>parseInt(s,16));
    };
    function origin(value) {
        if (typeof value!=='string' || value.length>270) return false;
        try {
            const u = new URL(value);
            return u.protocol==='https:' && value===u.origin && u.hostname.includes('.') &&
                u.hostname.split('.').every(s=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s));
        } catch (_) { return false; }
    }
    function origins(list) {
        return Array.isArray(list) && list.length<=32 && list.every(origin) && new Set(list).size===list.length;
    }
    function open(factory,create) {
        return new Promise((resolve,reject)=>{
            const req=factory.open(id,1);
            let missing=false;
            req.onupgradeneeded=()=>{
                if (!create) { missing=true; req.transaction.abort(); return; }
                req.result.createObjectStore('local');
            };
            req.onsuccess=()=>resolve(req.result);
            req.onerror=()=>missing?resolve(null):reject(Error('Saved Drop storage unavailable.'));
            req.onblocked=()=>reject(Error('Close other recovery views and try again.'));
        });
    }
    async function settings(factory=window.indexedDB) {
        const db=await open(factory,false);
        if (!db) return null;
        try {
            return await new Promise((resolve,reject)=>{
                const r=db.transaction('local','readonly').objectStore('local').get('policy');
                r.onsuccess=()=>resolve(r.result||null);
                r.onerror=()=>reject(Error('Could not read saved preferences.'));
            });
        } finally {db.close();}
    }
    // Apply changes to the current stored record so a concurrent pause or
    // revocation in another tab is not undone by a delayed transfer.
    async function change(apply, factory=window.indexedDB) {
        const db=await open(factory,true);
        try {
            return await new Promise((resolve,reject)=>{
                const tx=db.transaction('local','readwrite');
                let record, failure;
                const store=tx.objectStore('local');
                const r=store.get('policy');
                r.onsuccess=()=>{
                    try {
                        record=apply(r.result||null);
                        if (record===null) store.delete('policy');
                        else {
                            if (!record || !/^[a-f0-9]{64}$/.test(record.key) || !origins(record.allowed) ||
                               !origins(record.copies)) throw Error('Invalid recovery preferences.');
                            store.put(record,'policy');
                        }
                    } catch(e) {failure=e;tx.abort();}
                };
                tx.oncomplete=()=>resolve(record);
                tx.onabort=()=>reject(failure||Error('Could not save recovery preferences.'));
            });
        } finally {db.close();}
    }
    async function verified(envelope, expected) {
        if (!envelope || typeof envelope.payload!=='string' || envelope.payload.length>32768 ||
            (expected.key && envelope.publicKey!==expected.key)) throw Error('Jet identity changed.');
        const key=await crypto.subtle.importKey('raw',material(envelope.publicKey,32),'Ed25519',false,['verify']);
        const ok=await crypto.subtle.verify('Ed25519',key,material(envelope.signature,64),
            new TextEncoder().encode(envelope.payload));
        if (!ok) throw Error('Jet signature could not be verified.');
        const p=JSON.parse(envelope.payload), now=Date.now();
        if (p.v!==1 || p.kind!=='safecloud.drop.'+expected.kind || p.origin!==expected.origin ||
            !origin(p.origin) || !expected.nonce || p.nonce!==expected.nonce ||
            !Number.isSafeInteger(p.issuedAt) || !Number.isSafeInteger(p.expiresAt) ||
            p.issuedAt>now+10000 || p.expiresAt<=now || p.expiresAt<=p.issuedAt ||
            p.expiresAt-p.issuedAt>60000) throw Error('Jet proof is invalid or expired.');
        if (expected.kind==='proof') {
            if (!expected.key || p.scope!=='drop-recovery' || !origin(p.from) ||
                p.from!==expected.from || p.from===p.origin) throw Error('Wrong Drop authorization.');
        } else if (expected.kind!=='notice' || !origins(p.origins) || !origins(p.sources) ||
            !origins(p.targets) || !p.origins.includes(p.origin) ||
            p.sources.includes(p.origin) || p.targets.includes(p.origin) ||
            p.targets.some(t=>!p.origins.includes(t))) throw Error('Unexpected recovery addresses.');
        return {...p,key:envelope.publicKey};
    }
    async function get(url) {
        const response=await fetch(url,{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',
            redirect:'error',signal:AbortSignal.timeout(7500)});
        if (!response.ok) throw Error('This link is not currently authorized.');
        const text=await response.text();
        if (text.length>65536) throw Error('Unexpected proof size.');
        return JSON.parse(text);
    }
    async function notice(key) {
        const seed=nonce();
        const envelope=await get('/Drop/continuity/notice?nonce='+seed);
        return verified(envelope,{kind:'notice',key,nonce:seed,origin:location.origin});
    }
    const proof=(from,to,seed)=>{
        if (!origin(from) || !origin(to) || from===to || !/^[a-f0-9]{64}$/.test(seed)) throw Error('Invalid Jet address.');
        return get(to+'/Drop/continuity/proof?from='+encodeURIComponent(from)+'&nonce='+seed);
    };
    async function verifyDestination(target,key) {
        const seed=nonce(), from=location.origin;
        const signed=await proof(from,target,seed);
        return verified(signed,{kind:'proof',origin:target,from,key,nonce:seed});
    }
    window.DropLink=Object.freeze({settings,change,nonce,origin,notice,proof,verified,verifyDestination});
})();
