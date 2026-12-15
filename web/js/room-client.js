/* Collaborative notes over Safecloud's signed Streams API and Yjs.
 * Only origin-local, unsubmitted updates are retained in encrypted IndexedDB.
 * The authorized server sees the admitted text and chat messages. */
(function(root){
'use strict';
const Y=root.Y,enc=new TextEncoder(),dec=new TextDecoder();
const type='Safecloud/yjs/v1',chat='Streams/chat/message';
const base64=v=>btoa(String.fromCharCode(...v));
const bytes=v=>Uint8Array.from(atob(v),c=>c.charCodeAt(0));
const digest=async b=>'sha256:'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),
    x=>x.toString(16).padStart(2,'0')).join('');
const check=(v,why)=>{if(!v)throw Error(why);};
async function storage(stream) {
    const id=await digest(enc.encode(JSON.stringify([stream.resource,stream.userId])));
    const label='Safecloud room '+id;
    const db=await new Promise((resolve,reject)=>{
        const req=indexedDB.open(label,1);
        req.onupgradeneeded=()=>req.result.createObjectStore('pending');
        req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    const op=(method,...args)=>new Promise((resolve,reject)=>{
        const tx=db.transaction('pending',method==='get'?'readonly':'readwrite');
        const request=tx.objectStore('pending')[method](...args);
        tx.oncomplete=()=>resolve(request.result);tx.onabort=()=>reject(tx.error||Error('Queue unavailable'));
    });
    const lock=fn=>navigator.locks.request(label,fn);
    const key=await lock(async()=>{
        let key=await op('get','key');
        if(!key) {
            key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
            await op('put',key,'key');
        }
        check(!key.extractable,'Unprotected queue');return key;
    });
    async function load() {
        const box=await op('get','drafts');
        if(!box)return [];
        const params={name:'AES-GCM',iv:box.iv,additionalData:enc.encode(id)};
        return JSON.parse(dec.decode(await crypto.subtle.decrypt(params,key,box.data)));
    }
    async function save(items) {
        const iv=crypto.getRandomValues(new Uint8Array(12));
        const params={name:'AES-GCM',iv,additionalData:enc.encode(id)};
        const data=await crypto.subtle.encrypt(params,key,enc.encode(JSON.stringify(items)));
        await op('put',{iv,data},'drafts');
    }
    return {load:()=>lock(load),add:item=>lock(async()=>{
        const q=await load();check(q.length<128,'Pending edit limit reached');
        q.push(item);await save(q);return q.length;
    }),remove:hash=>lock(async()=>{
        const q=(await load()).filter(x=>x.instructions!==hash);
        await save(q);return q.length;
    }),close:()=>db.close()};
}
function edit(text,value) {
    const prior=text.toString();
    if(prior===value)return;
    check(typeof value==='string'&&value.isWellFormed()&&value.length<=32768,'Notes must fit in 32K characters');
    let at=0,tail=0;
    while(at<prior.length&&at<value.length&&prior[at]===value[at])at++;
    if(at>0&&/[\uD800-\uDBFF]/.test(prior[at-1]))at--;
    while(tail<prior.length-at&&tail<value.length-at&&prior.at(-tail-1)===value.at(-tail-1))tail++;
    if(tail>0&&/[\uDC00-\uDFFF]/.test(prior.at(-tail)))tail--;
    const insert=value.slice(at,value.length-tail);
    if(prior.length-at-tail>0)text.delete(at,prior.length-at-tail);
    if(insert)text.insert(at,insert);
}
async function open(stream,{onText=()=>{},onMessage=()=>{},onStatus=()=>{},onError=()=>{},onPresence=()=>{}}={}) {
    check(Y?.Doc&&root.isSecureContext&&navigator.locks,'Yjs and a secure browser context are required');
    const info=await stream.read();
    check(info.type==='Safecloud/room','Expected a Safecloud room');
    const doc=new Y.Doc(),notes=doc.getText('notes');
    const seen=new Set(),store=await storage(stream);
    let closed=false,blocked=false,pending=0,write=info.writeLevel>=20,subscription;
    let saving=Promise.resolve(),sending=null,ready=false,online=navigator.onLine,timer=null;
    const notify=()=>{if(!closed)onStatus({online,pending,write:write&&!blocked,blocked});};
    const changed=()=>{if(ready&&!closed)onText(notes.toString());};
    const error=e=>{
        if(closed)return;
        if(e.status===401||e.status===403) {blocked=true;online=false;}
        else if(!navigator.onLine||e instanceof TypeError)online=false;
        if(online||blocked)onError(e);
        notify();
    };
    async function receive(rows) {
        for(const m of rows) {
            if(closed)return;
            if(m.type===chat) {onMessage(m);continue;}
            const update=bytes(m.content);
            check(m.type===type&&update.length<=6000&&await digest(update)===m.instructions,'Invalid signed update');
            if(!seen.has(m.instructions)) {
                Y.applyUpdate(doc,update,'server');
                seen.add(m.instructions);changed();
            }
        }
    }
    function kick() {
        if(!ready||closed||blocked||!navigator.onLine)return;
        clearTimeout(timer);
        timer=setTimeout(()=>flush().catch(error),80);
    }
    async function sync() {
        if(closed||blocked||!navigator.onLine)return;
        const latest=await stream.read();
        write=latest.writeLevel>=20;online=true;
        await subscription.sync();
        await saving;
        const q=await store.load();pending=q.length;
        for(const item of q) {
            if(closed||blocked||!navigator.onLine)break;
            if(!seen.has(item.instructions)) {
                if(!write)break;
                try {
                    await stream.post(item);
                    seen.add(item.instructions);
                    Y.applyUpdate(doc,bytes(item.content),'local');
                } catch(e) {
                    // An uncertain response may already have committed.
                    // Remove an edit only after seeing its signed digest.
                    if(e.status!==409)throw e;
                    await subscription.sync();
                    if(!seen.has(item.instructions))throw e;
                }
            }
            pending=await store.remove(item.instructions);
        }
        if(!closed) {
            await subscription.sync();
            pending=(await store.load()).length;notify();
        }
    }
    function flush() {
        if(!sending)sending=sync().finally(()=>{
            sending=null;
            if(pending&&online&&write&&!closed&&!blocked) {
                clearTimeout(timer);timer=setTimeout(()=>flush().catch(error),5000);
            }
        });
        return sending;
    }
    // Create the update on a transient copy. Install it locally only after
    // the encrypted queue transaction succeeds, before attempting any POST.
    function setText(value) {
        const save=saving.then(async()=>{
            check(!blocked&&!closed&&write,'This document is read-only');
            if(notes.toString()===value)return;
            const draft=new Y.Doc();let update;
            try {
                Y.applyUpdate(draft,Y.encodeStateAsUpdate(doc));
                draft.once('update',data=>{update=data;});
                draft.transact(()=>edit(draft.getText('notes'),value));
                check(update&&update.length<=6000,'Split this change into smaller edits');
            } finally {draft.destroy();}
            const item={type,content:base64(update),instructions:await digest(update)};
            pending=await store.add(item);
            if(!closed) {Y.applyUpdate(doc,update,'draft');changed();notify();kick();}
        });
        saving=save.catch(()=>{});return save;
    }
    const connect=()=>{online=true;kick();notify();};
    const disconnect=()=>{online=false;notify();};
    async function close() {
        if(closed)return;
        closed=true;clearTimeout(timer);subscription?.stop();
        root.removeEventListener('online',connect);root.removeEventListener('offline',disconnect);
        await Promise.allSettled([saving,sending]);
        store.close();doc.destroy();
    }
    try {
        subscription=await stream.watch(receive,{onEphemeral:onPresence,onError:error,
            onStatus:s=>s==='connected'?connect():disconnect()});
        const queue=await store.load();pending=queue.length;
        for(const item of queue)if(!seen.has(item.instructions))Y.applyUpdate(doc,bytes(item.content),'draft');
        ready=true;changed();notify();
        root.addEventListener('online',connect);root.addEventListener('offline',disconnect);
        if(pending)kick();
        return Object.freeze({setText,flush,close,getText:()=>notes.toString(),pending:()=>pending,
            connected:()=>subscription.connected()&&!blocked,send:content=>{
                check(write&&!blocked&&!closed,'This room is read-only');
                return stream.post({type:chat,content});
            },presence:payload=>subscription.ephemeral(payload)});
    } catch(e){await close();throw e;}
}
root.SafecloudRoom=Object.freeze({open});
})(globalThis);
