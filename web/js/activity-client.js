/* Signed browser client for isolated Safecloud application origins. */
(function(root){
'use strict';
const utf8=new TextEncoder(),decode=new TextDecoder();
const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
const random=n=>crypto.getRandomValues(new Uint8Array(n));
const unhex=s=>Uint8Array.from(s.match(/../g),h=>Number.parseInt(h,16));
const sha=text=>crypto.subtle.digest('SHA-256',utf8.encode(text));
const cid=async text=>'sha256:'+hex(await sha(text));
const now=()=>Math.floor(Date.now()/1000);
const ensure=(ok,why)=>{if(!ok)throw Error(why);};
function canonical(value,limit=32768) {
    let nodes=0;
    function walk(v,d) {
        ensure(++nodes<=16384 && d<=24,'Activity complexity');
        if(v===null || typeof v==='boolean' || Number.isSafeInteger(v)&&!Object.is(v,-0))return JSON.stringify(v);
        if(typeof v==='string'){ensure(v.isWellFormed(),'Invalid Unicode');return JSON.stringify(v);}
        if(Array.isArray(v)) {
            ensure(v.length<=4096 && v.length===Object.keys(v).length,'Invalid array');
            return '['+Array.from(v,x=>walk(x,d+1)).join(',')+']';
        }
        ensure(v && typeof v==='object' && [Object.prototype,null].includes(Object.getPrototypeOf(v)),'Portable JSON expected');
        return '{'+Object.keys(v).sort().map(k=>{
            ensure(k.isWellFormed() && !k.startsWith('__') && !['constructor','prototype'].includes(k),'Invalid property');
            return JSON.stringify(k)+':'+walk(v[k],d+1);
        }).join(',')+'}';
    }
    const text=walk(value,0);ensure(utf8.encode(text).length<=limit,'Activity size');return text;
}
const digest=(domain,data,n)=>cid('safecloud.'+domain+'.v1\n'+canonical(data,n));
const signedText=claim=>JSON.stringify(Object.fromEntries(Object.keys(claim).filter(k=>k!=='sig').sort().map(k=>[k,claim[k]])));
async function sign(keys,sub,stm,nbf,exp) {
    const claim={ocp:1,iss:'data:key/ed25519;hex,'+keys.publicKey,sub,nbf,exp,stm};
    const sig=await crypto.subtle.sign('Ed25519',keys.privateKey,await sha(signedText(claim)));
    return {...claim,sig:hex(sig)};
}
async function verify(claim,issuer,subject,at=now()) {
    ensure(claim?.ocp===1 && claim.iss==='data:key/ed25519;hex,'+issuer && claim.sub===subject &&
        Number.isSafeInteger(claim.nbf) && Number.isSafeInteger(claim.exp) && claim.nbf<=at && at<claim.exp &&
        /^[0-9a-f]{128}$/.test(claim.sig),'Invalid Activity statement');
    const key=await crypto.subtle.importKey('raw',unhex(issuer),'Ed25519',false,['verify']);
    ensure(await crypto.subtle.verify('Ed25519',key,unhex(claim.sig),await sha(signedText(claim))),'Unverified Activity signature');
    return claim.stm;
}
async function localStore(name) {
    const database=await new Promise((resolve,reject)=>{
        const req=indexedDB.open(name,1);
        req.onupgradeneeded=()=>req.result.createObjectStore('vault');
        req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    const tx=(method,...args)=>new Promise((resolve,reject)=>{
        const transaction=database.transaction('vault',method==='get'?'readonly':'readwrite');
        const result=transaction.objectStore('vault')[method](...args);
        transaction.oncomplete=()=>resolve(result.result);
        transaction.onabort=()=>reject(transaction.error||Error('Local transaction aborted'));
    });
    return {get:k=>tx('get',k),put:(k,value)=>tx('put',value,k),delete:k=>tx('delete',k),close:()=>database.close()};
}
// A fresh Ed25519 pair occasionally fails with OperationError on WebKit.
// Only key creation is safe to retry. Never repeat signing, consent or a request.
async function newSigningPair() {
    for (let attempt = 1; ; attempt++) {
        try {
            return await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
        } catch (error) {
            if (error?.name !== 'OperationError' || attempt >= 4) throw error;
        }
    }
}

async function connect() {
    ensure(root.isSecureContext,'A secure browser context is required');
    const params=new URLSearchParams(location.hash.slice(1)),token=params.get('pair');
    if(token)history.replaceState(null,'',location.pathname+location.search);
    const cfg=await (await fetch('/_safe/bootstrap.json',{cache:'no-store',credentials:'omit',redirect:'error'})).json();
    ensure(cfg.site===location.origin && cfg.api!==location.origin && /^[a-f0-9]{64}$/.test(cfg.issuer),'Invalid application origin');
    const store=await localStore('Safecloud App '+cfg.audience);
    let closed=false;
    async function post(route,body) {
        ensure(!closed,'Closed Activity');
        const r=await fetch(cfg.api+'/v1/'+route,{method:'POST',headers:{'content-type':'application/json'},
            credentials:'omit',cache:'no-store',redirect:'error',body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
        if(!r.ok)throw Object.assign(Error('Activity '+route+' returned '+r.status),{status:r.status});
        return r.json();
    }
    let keys,grant;
    try {
        keys=await store.get('device');
        if(token) {
            ensure(/^[a-f0-9]{64}$/.test(token),'Invalid pairing invitation');
            const pair=await newSigningPair();
            const fresh={privateKey:pair.privateKey,publicKey:hex(await crypto.subtle.exportKey('raw',pair.publicKey)),
                cacheKey:await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])};
            const nbf=now();
            const proof=await sign(fresh,'safecloud:activity:pair:v1',{audience:cfg.audience,package:cfg.package,
                codeHash:await cid(token),nonce:hex(random(32))},nbf,nbf+60);
            fresh.grant=await post('pair',{token,proof});
            const g=await verify(fresh.grant,cfg.issuer,'safecloud:activity:device:v1');
            ensure(g.key===fresh.publicKey && g.audience===cfg.audience && g.package===cfg.package,'Unbound device');
            await store.put('device',fresh);keys=fresh;
        }
        ensure(keys,'Open a pairing invitation from the owner.');
        grant=await verify(keys.grant,cfg.issuer,'safecloud:activity:device:v1');
        ensure(grant.key===keys.publicKey && grant.audience===cfg.audience && grant.package===cfg.package &&
            !keys.privateKey.extractable && !keys.cacheKey.extractable,'Wrong local device');
    } catch (error) {
        store.close();
        throw error;
    }
    const slot=name=>grant.id+'/'+name;
    async function save(name,value) {
        const iv=random(12),additionalData=utf8.encode(cfg.audience+'/'+slot(name));
        const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},keys.cacheKey,utf8.encode(JSON.stringify(value)));
        await store.put(slot(name),{iv,data});
    }
    async function load(name) {
        const item=await store.get(slot(name));
        if(!item)return null;
        const additionalData=utf8.encode(cfg.audience+'/'+slot(name));
        const text=await crypto.subtle.decrypt({name:'AES-GCM',iv:item.iv,additionalData},keys.cacheKey,item.data);
        return JSON.parse(decode.decode(text));
    }
    async function request(operation,method,input={},expectedVersion=null) {
        const nbf=now(),exp=Math.min(nbf+300,keys.grant.exp);
        ensure(!closed && nbf<exp,'Session expired');
        const stm={audience:cfg.audience,activity:cfg.activity,package:cfg.package,actor:grant.actor,
            method,operation,expectedVersion,inputRoot:await digest('activity.args',input,16384),nonce:hex(random(32))};
        return {claim:await sign(keys,'safecloud:activity:request:v1',stm,nbf,exp),input,device:keys.grant};
    }
    const lock=(name,fn)=>navigator.locks.request(slot(name),fn);
    async function read() {
        const req=await request('read','read');
        const {current,receipt}=await post('read',req);
        const m=await verify(receipt,cfg.issuer,'safecloud:activity:read:v1');
        ensure(m.audience===cfg.audience && m.nonce===req.claim.stm.nonce && m.root===current.root &&
            current.version===m.version && current.package===cfg.package && current.stateRoot===m.stateRoot &&
            await digest('activity.state',current.state)===m.stateRoot,'Activity read mismatch');
        await lock('snap',async()=>{
            const prev=await load('snapshot');
            ensure(!prev || current.version>prev.version || current.version===prev.version && current.root===prev.root,
                'Stale or divergent Activity state');
            await save('snapshot',current);
        });
        return current;
    }
    async function send(req) {
        const response=await post('invoke',req);
        const m=await verify(response.binding,cfg.issuer,'safecloud:activity:reply:v1');
        const r=await verify(response.receipt,cfg.issuer,'safecloud:activity:commit:v1',response.receipt.nbf);
        ensure(m.nonce===req.claim.stm.nonce && m.audience===cfg.audience && m.version===response.version &&
            m.version===req.claim.stm.expectedVersion+1 && m.root===response.root && r.version===response.version &&
            r.authority===cfg.audience && r.activity===cfg.activity &&
            await cid('safecloud.activity.record.v1\n'+JSON.stringify(response.receipt))===response.root &&
            await digest('activity.result',response.result,16384)===m.result,'Unbound Activity reply');
        return response;
    }
    const invoke=async(method,input,version)=>send(await request('call',method,structuredClone(input),version));
    const queue=(method,input,version)=>lock('queue',async()=>{
        const backlog=await load('pending')||[];
        ensure(backlog.length<32,'Offline queue is full');
        const last=backlog.at(-1)?.claim.stm.expectedVersion;
        const expectedVersion=version??(last!==undefined?last+1:(await load('snapshot'))?.version);
        ensure(Number.isSafeInteger(expectedVersion) && expectedVersion>=0 &&
            (last===undefined || expectedVersion===last+1),'Read state before queuing an action');
        const entry=await request('call',method,structuredClone(input),expectedVersion);
        await save('pending',[...backlog,entry]);return entry.claim.stm.nonce;
    });
    const flush=()=>lock('queue',async()=>{
        const backlog=await load('pending')||[],receipts=[];
        while(backlog.length) {
            const head=backlog[0];
            ensure(head.claim.exp>now(),'Pending authorization expired. Review before resubmitting.');
            receipts.push(await send(head));
            backlog.shift();await save('pending',backlog);
        }
        if(receipts.length)await read();
        return receipts;
    });
    const cancel=new Set();
    async function subscribe(onChange,onError=()=>{}) {
        ensure(typeof root.io==='function','Load the Safecloud socket client');
        let socket,timer,stopped=false;
        async function open() {
            const auth=await request('subscribe','subscribe');
            if(stopped)return;
            socket?.disconnect();
            socket=root.io(cfg.api,{auth,transports:['websocket'],path:'/v1/events',forceNew:true,reconnection:true});
            socket.on('head',m=>{if(m.activity===cfg.activity)onChange(m);});
            socket.on('connect_error',onError);
            socket.on('disconnect',reason=>{if(reason==='io server disconnect')onError(Error('Subscription ended'));});
            timer=setTimeout(()=>open().catch(onError),Math.max(1000,(auth.claim.exp-now()-10)*1000));
        }
        const stop=()=>{stopped=true;clearTimeout(timer);socket?.disconnect();cancel.delete(stop);};
        cancel.add(stop);await open();return stop;
    }
    async function vault(operation,value) {
        ensure(grant.vault==='write'||grant.vault==='read','Private data access was not granted.');
        const input=structuredClone(value);
        const nbf=now(),exp=Math.min(nbf+60,keys.grant.exp);
        ensure(!closed && nbf<exp,'Session expired');
        const stm={activity:cfg.activity,audience:cfg.audience,package:cfg.package,actor:grant.actor,
            device:grant.id,operation,inputRoot:await digest('vault.args',input,49152),nonce:hex(random(32))};
        const claim=await sign(keys,'safecloud:vault:request:v1',stm,nbf,exp);
        const result=await post('vault',{input,device:keys.grant,claim});
        const m=await verify(result.receipt,cfg.issuer,'safecloud:vault:reply:v1');
        ensure(m.audience===cfg.audience && m.actor===grant.actor && m.operation===operation &&
            m.nonce===stm.nonce && await digest('vault.result',result.value,98304)===m.resultRoot,
            'Private data reply mismatch');
        return result.value;
    }
    const commit=writes=>vault('commit',{writes});
    const db=Object.freeze({commit,collection:collection=>Object.freeze({
        get:id=>vault('get',{collection,id}),
        list:({after='',limit=8}={})=>vault('list',{collection,after,limit}),
        set:(id,value,expected)=>commit([{collection,id,value,expected}]).then(([result])=>result),
        remove:(id,expected)=>commit([{collection,id,value:null,expected}]).then(([result])=>result)
    })});
    const bytesCid=async bytes=>'sha256:'+hex(await crypto.subtle.digest('SHA-256',bytes));
    const storage=Object.freeze({
        async put(bytes) {
            ensure(bytes instanceof Uint8Array && bytes.length<=32768,'Expected up to 32 KiB');
            const copy=bytes.slice(),result=await vault('put',{data:btoa(String.fromCharCode(...copy))});
            ensure(result.cid===await bytesCid(copy)&&result.bytes===copy.length,'Incorrect object receipt');
            return result;
        },
        async get(cid) {
            const {data}=await vault('fetch',{cid});
            const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
            ensure(cid===await bytesCid(bytes),'Object digest mismatch');return bytes;
        },
        remove:cid=>vault('delete',{cid})
    });
    const close=()=>{closed=true;for(const stop of cancel)stop();store.close();};
    return Object.freeze({activity:cfg.activity,actor:grant.actor,device:grant.id,expires:keys.grant.exp,
        read,invoke,subscribe,queue,flush,db,storage,access:grant.vault||'none',cached:()=>load('snapshot'),pending:async()=> (await load('pending')||[]).map(x=>x.claim.stm),
        discard:()=>lock('queue',()=>store.delete(slot('pending'))),close,package:cfg.package});
}
// Browsing a Jet's signed directory never executes the package or grants
// access. Pin publishers independently before using a downloaded package.
async function listPackages({peer=location.origin,publisher}={}) {
    const u=new URL(peer);
    ensure(u.origin===peer && (u.protocol==='https:'||u.protocol==='http:'&&
        ['127.0.0.1','localhost','[::1]'].includes(u.hostname)),'Use a secure package peer');
    ensure(!publisher||/^[a-f0-9]{64}$/.test(publisher),'Invalid publisher key');
    const prefix=peer+'/Safecloud/packages/v1';
    async function json(path,limit) {
        const r=await fetch(prefix+path,{cache:'no-store',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(10000)});
        ensure(r.ok && r.headers.get('content-type')?.startsWith('application/json') && r.body,'Package directory unavailable');
        const reader=r.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
        let bytes=0,s='';
        try {
            for(;;) {
                const {done,value}=await reader.read();
                if(done)break;
                ensure((bytes+=value.length)<=limit,'Package response too large');
                s+=decoder.decode(value,{stream:true});
            }
            return JSON.parse(s+decoder.decode());
        } finally {await reader.cancel();}
    }
    const items=await json('',1048576),byId=new Map(),rows=[];
    ensure(Array.isArray(items)&&items.length<=256,'Invalid package listing');
    const valid=x=>typeof x==='string' && /^sha256:[a-f0-9]{64}$/.test(x);
    const record=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
    const exact=(x,keys)=>record(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
    const name=x=>typeof x==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(x)&&!['constructor','prototype'].includes(x);
    const checked=v=>ensure(v,'Package integrity check failed');
    async function retrieve(announcement,m) {
        const pack=await json('/'+m.cid.slice(7),2*1048576+4096);
        checked(exact(pack,['manifest','cid','objects'])&&pack.cid===m.cid);
        const {manifest:p,objects}=pack;
        checked(exact(p,['format','name','version','previous','types','assets']) && p.format==='safecloud.interactivities/1'&&
            ['name','version','previous'].every(k=>p[k]===m[k])&&await cid(canonical(p,65536))===m.cid&&
            record(p.types)&&record(p.assets)&&Object.keys(p.types).length>0&&Object.keys(p.types).length<=16&&
            Object.keys(p.assets).length<=32&&record(objects)&&Object.keys(objects).length<=256);
        const refs=new Set();
        function ref(id,size) {
            checked(valid(id)&&Object.hasOwn(objects,id)&&typeof objects[id]==='string'&&objects[id].isWellFormed()&&
                utf8.encode(objects[id]).length<=size);
            refs.add(id);
        }
        const phases=['WHEN','VALIDATE','PROPOSE','REQUIRE','EMIT'];
        for(const [type,t] of Object.entries(p.types)) {
            checked(name(type)&&exact(t,['initial','methods'])&&record(t.initial)&&record(t.methods)&&
                Object.keys(t.methods).length>0&&Object.keys(t.methods).length<=32);
            canonical(t.initial);
            for(const [op,steps] of Object.entries(t.methods)) {
                checked(name(op)&&exact(steps,phases));
                for(const phase of phases)ref(steps[phase],16384);
            }
        }
        for(const [asset,id] of Object.entries(p.assets)) {
            checked(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}\.(html|css|js|txt|json)$/.test(asset));ref(id,262144);
        }
        checked(refs.size===Object.keys(objects).length);
        let size=0;
        for(const id of refs)checked((size+=utf8.encode(objects[id]).length)<=1048576&&await cid(objects[id])===id);
        return {pack,announcement:structuredClone(announcement)};
    }
    for(const entry of items) {
        checked(exact(entry,['iss','ocp','nbf','exp','sub','sig','stm'])&&typeof entry.iss==='string'&&
            /^data:key\/ed25519;hex,[0-9a-f]{64}$/.test(entry.iss)&&entry.nbf>0&&entry.nbf<=now()+30&&entry.exp===entry.nbf+1);
        const issuer=entry.iss.slice(-64);
        const m=await verify(entry,issuer,'safecloud:activities:publish:v1',entry.nbf);
        checked(exact(m,['name','cid','version','previous'])&&valid(m.cid)&&name(m.name)&&Number.isInteger(m.version)&&
            m.version>=1&&m.version<=256&&(m.version===1?m.previous===null:valid(m.previous)));
        const id=issuer+'/'+m.name+'/'+m.version;
        ensure(!byId.has(id),'Conflicting publisher versions');
        byId.set(id,m.cid);
        rows.push(Object.freeze({...m,publisher:issuer,published:entry.nbf,download:()=>retrieve(entry,m)}));
    }
    for(const m of rows)if(m.version>1)checked(byId.get(m.publisher+'/'+m.name+'/'+(m.version-1))===m.previous);
    return rows.filter(row=>!publisher||row.publisher===publisher);
}
root.SafecloudActivity=Object.freeze({connect,listPackages});
})(globalThis);
