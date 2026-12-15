// The Jet prepends a SHA-256 manifest of static, public files to this worker.
// No API response, user credential, socket traffic or private URL is cached.
const base = self.location.origin;
const family = 'safecloud/drop/app/v1/';
const cacheName = family + VERSION;
const urlFor = p => base+p;
const exact = ['/Drop','/Drop/'];
const hex = buf => Array.from(new Uint8Array(buf), v=>v.toString(16).padStart(2,'0')).join('');
const matches = async (p,bytes) => hex(await crypto.subtle.digest('SHA-256',bytes))===CONTENT[p];

// Some browser profiles resolve Cache.put without retaining the entry. Use a
// separate database only for the missing, verified public files. An explicit
// write error (permissions, quota, etc.) still aborts the whole installation.
function files(mode, action, create=false) {
    return new Promise((resolve,reject)=>{
        const request=indexedDB.open('Safecloud.DropApp.v1',1);
        let missing=false;
        request.onupgradeneeded=()=>{
            if (create) request.result.createObjectStore('public');
            else {missing=true;request.transaction.abort();}
        };
        request.onerror=event=>{
            event.preventDefault();
            if (missing) resolve(null);
            else reject(request.error);
        };
        request.onblocked=()=>reject(Error('Saved page storage is busy.'));
        request.onsuccess=()=>{
            const db=request.result;
            try {
                const tx=db.transaction('public',mode);
                const read=action(tx.objectStore('public'));
                tx.oncomplete=()=>resolve(read?.result);
                tx.onabort=()=>reject(tx.error||Error('Saved page storage unavailable.'));
            } catch(e) {reject(e);}
            finally {db.close();}
        };
    });
}
function prune(older) {
    return files('readwrite',store=>{
        const cursor=store.openKeyCursor();
        cursor.onsuccess=()=>{
            const item=cursor.result;
            if (!item) return;
            if ((item.key[0]!==VERSION)===older) store.delete(item.key);
            item.continue();
        };
    });
}
async function loadFile(p) {
    const row=await files('readonly',store=>store.get([VERSION,p]));
    if (!row || !await matches(p,row.bytes)) return null;
    return new Response(row.bytes,{headers:row.headers});
}
async function install() {
    if (self.registration.scope!==base+'/Drop') throw Error('Wrong recovery scope');
    const cache=await caches.open(cacheName);
    const queue=Object.keys(CONTENT), missing=new Map();
    async function copy() {
        while (queue.length) {
            const p=queue.pop(), url=urlFor(p);
            const get=()=>fetch(url,{credentials:'omit',cache:'no-store',redirect:'error',
                signal:AbortSignal.timeout(12000)});
            const response=await get().catch(get);
            const bytes=await response.clone().arrayBuffer();
            if (response.status!==200 || !await matches(p,bytes)) throw Error('Could not save '+p);
            await cache.put(url,response);
            const stored=await cache.match(url);
            if (stored) {
                if (stored.status!==200 || !await matches(p,await stored.arrayBuffer())) throw Error('Damaged copy of '+p);
            } else {
                const headers={};
                for (const name of ['content-type','content-security-policy','x-frame-options','x-content-type-options',
                    'cross-origin-resource-policy','permissions-policy','referrer-policy']) {
                    if (response.headers.has(name)) headers[name]=response.headers.get(name);
                }
                headers['cache-control']='no-store';
                missing.set(p,{bytes,headers});
            }
        }
    }
    try {
        const tasks=await Promise.allSettled(Array.from({length:5},()=>copy()));
        const failed=tasks.find(t=>t.status==='rejected');
        if (failed) throw failed.reason;
        if (missing.size) {
            await files('readwrite',store=>{
                for (const [p,row] of missing) store.put(row,[VERSION,p]);
            },true);
            for (const p of missing.keys()) {
                if (!await loadFile(p)) throw Error('Could not read back '+p);
            }
        }
    } catch(e) {
        await Promise.allSettled([caches.delete(cacheName),prune(false)]);
        throw e;
    }
    // Claim the page only once the complete public bundle is available.
    await self.skipWaiting();
}
self.addEventListener('install',event=>event.waitUntil(install()));
self.addEventListener('activate',event=>{
    event.waitUntil((async()=>{
        for (const key of await caches.keys()) {
            if(key.startsWith(family) && key!==cacheName) await caches.delete(key);
        }
        await prune(true).catch(()=>{});
        await self.clients.claim();
    })());
});
async function saved(p) {
    const response=await caches.match(urlFor(p),{cacheName});
    return response || await loadFile(p).catch(()=>null) ||
        new Response('Saved page missing. Reopen the original Jet when it is available.', {
            status:503,headers:{'Content-Type':'text/plain; charset=utf-8'}
        });
}
self.addEventListener('message',event=>{
    const port=event.ports[0];
    if (event.data!=='safecloud.drop.ready.v1' || !port) return;
    event.waitUntil(Promise.all(['/Drop/recover','/Drop/widget'].map(saved))
        .then(pages=>port.postMessage(pages.every(r=>r.ok)),()=>port.postMessage(false)));
});
self.addEventListener('fetch',event=>{
    const r=event.request;
    if (r.method!=='GET') return;
    const url=new URL(r.url);
    if (url.origin!==base) return;
    const p=url.pathname;
    if (r.mode==='navigate' && exact.includes(p) && !url.search) {
        event.respondWith((async()=>{
            try {
                const response=await fetch(r,{signal:AbortSignal.timeout(6500)});
                if (response.status<500) return response;
            } catch (_) {}
            return saved('/Drop/recover');
        })());
    } else if (Object.hasOwn(CONTENT,p) && (!url.search || p.startsWith('/Safecloud/player/'))) {
        // The pinned bundle never falls back to mixed-version dependencies.
        event.respondWith(saved(p));
    }
});
