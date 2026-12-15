'use strict';

// A reservation gives priority to actual encrypted bytes on named Drops.
// It does not confer general write access or guarantee availability.
const crypto=require('node:crypto'),path=require('node:path'),fs=require('node:fs');
const {save}=require('./OperatorFile');
const S=require('./DB/Signed');
const rawCID=require('./RawCID');
const {allocateFair}=require('./PriorityContract');
const requestType='safecloud:storage-request:v1',putType='safecloud:reserved-put:v1';
const fields=['jetId','requestId','role','bytes'];
const putFields=['jetId','requestId','rootCid','link','batch','shareWithPeers'];
const YEAR=365*86400,MAX=64;
const digest=x=>S.digest(JSON.stringify(x)).toString('hex');
function fail(message,status=400) {throw Object.assign(Error(message),{status});}
const sum=items=>items.reduce((a,b)=>{
    if(!Number.isSafeInteger(a+b))fail('Storage calculation out of range.');
    return a+b;
},0);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const byId=(a,b)=>a.id<b.id?-1:a.id>b.id?1:0;
const holderOf=claim=>claim?.iss?.slice?.(-64);
function request(key,{jetId,bytes,role,days},now=S.seconds()) {
    if(!S.hex(jetId)||!positive(bytes)||bytes>2**50||!['author','publisher'].includes(role)||!positive(days)||days>365)
        fail('Check the Jet ID, role, capacity and term of 1 to 365 days.');
    return S.sign(key,requestType,{jetId,requestId:S.randomId(),role,bytes},{nbf:now,exp:now+days*86400});
}
function verifyRequest(claim,jetId,now) {
    const holder=holderOf(claim);
    let m;
    try {m=S.verify(claim,{issuer:holder,sub:requestType,fields,now,maxAge:YEAR});}
    catch(_){fail('Expected a valid, current signed reservation request.');}
    if(m.jetId!==jetId||!S.hex(m.requestId)||!positive(m.bytes)||m.bytes>2**50||!['author','publisher'].includes(m.role))
        fail('Check the requested Jet, role and capacity.');
    return {holder,id:m.requestId,role:m.role,requested:m.bytes,expires:claim.exp};
}
function batch(chunks) {
    if(!Array.isArray(chunks)||chunks.length<1||chunks.length>512)fail('Invalid reserved upload.');
    return digest(chunks.map(c=>{
        if(!c||![c.iv,c.tag,c.ciphertext].every(v=>typeof v==='string' && v.length && v.length<=2**22))
            fail('Invalid encrypted chunk.');
        const iv=Buffer.from(c.iv,'base64'),tag=Buffer.from(c.tag,'base64'),ct=Buffer.from(c.ciphertext,'base64');
        if(iv.length!==12||tag.length!==16||!ct.length||[iv,tag,ct].some((v,i)=>v.toString('base64')!==[c.iv,c.tag,c.ciphertext][i])
            ||rawCID(crypto.createHash('sha256').update(ct).update(tag).digest())!==c.cid)
            fail('Expected a verified ciphertext CID, IV and authentication tag.');
        return [c.cid,c.iv];
    }));
}
function signBatch(key,claim,{rootCid,link=['track','data'],chunks,shareWithPeers=false},now=S.seconds()) {
    const {jetId,requestId}=claim.stm;
    if(verifyRequest(claim,jetId,now).holder!==S.publicKey(key))fail('Use the same key that requested storage.');
    if(!require('./AuthorLicenses').validRoot(rootCid)||!Array.isArray(link)||!link.length||
        link.length>32||!link.every(x=>typeof x==='string' && x.length && x.length<=128))fail('Invalid root or link.');
    return S.sign(key,putType,{jetId,requestId,rootCid,link,batch:batch(chunks),shareWithPeers:shareWithPeers===true},
        {nbf:now,exp:Math.min(now+300,claim.exp)});
}
function active(grant,t){return !grant.revoked && grant.claim.nbf<=t && grant.expires>t;}
function create(configPath,manage=false,settings={},now=S.seconds) {
    if (!configPath || settings.enabled===false) return null;
    const file=path.join(path.dirname(configPath),'jet-reservations.json');
    const fraction=settings.poolBps??8000;
    if (!Number.isInteger(fraction)||fraction<0||fraction>10000)fail('Reservation poolBps must be between 0 and 10000.');
    let state;
    if(fs.existsSync(file)) {
        const st=fs.lstatSync(file);
        if(!st.isFile() || st.size>4*1024*1024 || process.platform!=='win32' && st.mode&0o022)
            throw Error('Invalid private storage allocation file.');
        state=JSON.parse(fs.readFileSync(file,'utf8'));
        if(!S.exact(state,['version','jetId','grants'])||state.version!==1||!S.hex(state.jetId)||!Array.isArray(state.grants)||
            state.grants.length>256)throw Error('Invalid reservation ledger.');
        for(const g of state.grants) {
            if(!S.exact(g,['holder','id','role','requested','expires','slices','claim','revoked'])||
                typeof g.revoked!=='boolean'||!Array.isArray(g.slices)||g.slices.length>256||
                !g.slices.every(x=>S.exact(x,['store','bytes']) && S.hex(x.store) && positive(x.bytes)) ||
                new Set(g.slices.map(x=>x.store)).size!==g.slices.length ||
                !g.slices.length||sum(g.slices.map(x=>x.bytes))>g.requested)fail('Invalid reservation allocation.');
            const stored=verifyRequest(g.claim,state.jetId,g.claim?.nbf);
            if(Object.entries(stored).some(([k,v])=>g[k]!==v))fail('Inconsistent reservation grant.');
        }
    } else if(manage||settings.enabled===true) {
        state={version:1,jetId:S.randomId(),grants:[]};save(file,state);
    } else return null;
    let connections=()=>[];
    const attach=read=>{connections=read;};
    function online() {
        const stores=new Map();
        for(const drop of connections()) {
            if (!drop || !S.hex(drop.reserveStore)||!drop.socket||drop.offlineSince||drop.socket.connected===false)continue;
            const limit=Math.floor(Math.min(65536,Number(drop.storage?.GB))*1073741824);
            if(!positive(limit))continue;
            const id=drop.reserveStore;
            // Concurrent sockets claiming one store cannot multiply its capacity.
            stores.set(id,stores.has(id)?null:{id,drop,limit,pool:Number(BigInt(limit)*BigInt(fraction)/10000n)});
        }
        return [...stores.values()].filter(Boolean).sort(byId).slice(0,256);
    }
    function allocations(store,grants) {
        const items=[];
        for(const g of grants) {
            const slice=g.slices.find(s=>s.store===store.id);
            if(slice)items.push({id:g.id,bytes:slice.bytes});
        }
        return allocateFair(items,store.pool);
    }
    function snapshot() {
        const t=now(),stores=online(),grants=state.grants.filter(g=>active(g,t));
        const assigned=new Map(grants.map(g=>[g.id,0]));
        for (const s of stores) {
            const amounts=allocations(s,grants);
            for(const [id,bytes] of amounts)assigned.set(id,assigned.get(id)+bytes);
            s.free=s.pool-sum([...amounts.values()]);
        }
        const revision=digest([state,stores.map(s=>[s.id,s.limit,s.free]),fraction,grants.map(g=>g.id)]);
        const info={jetId:state.jetId,revision,poolBps:fraction,drops:stores.length,
            capacity:sum(stores.map(s=>s.pool)),free:sum(stores.map(s=>s.free)),
            grants:grants.map(g=>({id:g.id,holder:g.holder,requested:g.requested,role:g.role,
                bytes:sum(g.slices.map(x=>x.bytes)),online:assigned.get(g.id),expires:g.expires}))};
        return {stores,grants,t,info};
    }
    // Archive transport pages cannot straddle two physical Drops. Use the
    // same packing calculation for a quote and for the reviewed allocation.
    function pack(stores,amount,unit=1){
        if(!positive(unit)||unit>1024*1024)fail('Invalid storage unit.');
        const slices=[];
        let left=amount;
        for(const store of [...stores].sort((a,b)=>b.free-a.free||byId(a,b))){
            const bytes=left<=store.free?left:Math.floor(store.free/unit)*unit;
            if(bytes){slices.push({store:store.id,bytes});left-=bytes;}
            if(!left)return slices;
        }
        return null;
    }
    function canStore(amount,unit){
        const {stores,grants,t}=snapshot();
        return grants.length<MAX&&state.grants.filter(g=>g.expires>t).length<256&&
            positive(amount)&&!!pack(stores,amount,unit);
    }
    function change(body) {
        const {stores,grants,t,info}=snapshot();
        if(body?.revision!==info.revision)fail('Available capacity changed. Refresh and review again.',409);
        if(state.grants.some(g=>g.claim.nbf>t))
            fail('The clock precedes a saved request. Check Jet time before changing allocations.',409);
        const keep=state.grants.filter(g=>g.expires>t);
        if(body.action==='revoke') {
            const g=grants.find(g=>g.id===body.id);
            if(!g)fail('That grant has already ended.',409);
            const next={...state,grants:keep.map(x=>x===g?{...x,revoked:true}:x)};
            save(file,next);state=next;
            return snapshot().info;
        }
        if(!['review','allocate'].includes(body.action)||!Array.isArray(body.requests)||
            !body.requests.length||grants.length+body.requests.length>MAX||keep.length+body.requests.length>256)
            fail('Supply signed requests for up to 64 active holders.');
        if (!info.free)fail('Connect a reservation-capable browser Drop with free capacity first.',409);
        const holders=new Set(grants.map(g=>g.holder)),ids=new Set(keep.map(g=>g.id));
        const pending=body.requests.map(claim=>{
            const g=verifyRequest(claim,state.jetId,t);
            if(holders.has(g.holder)||ids.has(g.id))fail('A request or holder is already represented.');
            holders.add(g.holder);ids.add(g.id);
            return {...g,slices:[],claim,revoked:false};
        }).sort((a,b)=>a.holder<b.holder?-1:1);
        const amounts=allocateFair(pending.map(g=>({id:g.holder,bytes:g.requested})),info.free);
        // Pack the largest awards first to minimize fragmentation. Keep each
        // slice fixed across restarts and temporary disconnections.
        pending.sort((a,b)=>amounts.get(b.holder)-amounts.get(a.holder)||(a.holder<b.holder?-1:1));
        for(const g of pending) {
            const amount=amounts.get(g.holder);
            if(!amount)fail('Not enough free storage for this batch.',409);
            const slices=pack(stores,amount,body.unit);
            if(!slices)fail('Unable to place this reservation.',409);
            g.slices=slices;
            for(const slice of slices)stores.find(s=>s.id===slice.store).free-=slice.bytes;
        }
        const proof=digest([info.revision,pending]);
        if(body.action==='review')return {proof,awards:pending.map(g=>({
            holder:g.holder,role:g.role,expires:g.expires,bytes:amounts.get(g.holder),requested:g.requested,drops:g.slices.length
        }))};
        if(body.proof!==proof)fail('Review these exact requests first.',409);
        const next={...state,grants:[...keep,...pending]};
        save(file,next);state=next;
        return snapshot().info;
    }
    function authorize(payload) {
        const proof=payload.reservation,at=now();
        const grant=state.grants.find(g=>active(g,at)&&g.id===proof?.stm?.requestId);
        if(!grant)fail('No active reservation.',403);
        const m=S.verify(proof,{sub:putType,issuer:grant.holder,now:at,fields:putFields,maxAge:300});
        if(m.shareWithPeers!==(payload.shareWithPeers===true)||proof.exp>grant.expires || m.jetId!==state.jetId || m.rootCid!==payload.rootCid ||
            JSON.stringify(m.link)!==JSON.stringify(payload.link||['track','data'])||m.batch!==batch(payload.chunks))
            fail('The upload does not match this reservation.',403);
        return grant;
    }
    function plan(drop,grant) {
        const store=online().find(x=>x.drop===drop);
        if(!store)return null;
        const t=now(),grants=state.grants.filter(g=>active(g,t));
        const shares=allocations(store,grants);
        if(grant && (!grants.includes(grant)||!shares.get(grant.id)))return null;
        return {v:1,jet:state.jetId,store:store.id,claim:grant?.id||null,
            entries:grants.filter(g=>shares.get(g.id)>0).map(g=>({id:g.id,until:g.expires,bytes:shares.get(g.id)}))};
    }
    async function write(grant,chunks,call) {
        const targets=online().filter(store=>grant.slices.some(x=>x.store===store.id));
        const results=chunks.map(c=>({cid:c.cid,stored:false,reserved:false}));
        for(const {drop} of targets) {
            const ids=results.map((r,i)=>r.stored?-1:i).filter(i=>i>=0);
            if(!ids.length)break;
            if(!plan(drop,grant))continue;
            let reply;
            try {reply=await call(drop,ids.map(i=>chunks[i]),grant);}
            catch(_){continue;}
            for(const [i,item] of ids.entries()) {
                const row=reply?.results?.[i];
                if(row?.cid===results[item].cid && row.stored===true && row.reserved===true)
                    results[item]={cid:row.cid,stored:true,reserved:true};
            }
        }
        return {results};
    }
    return {attach,info:()=>snapshot().info,canStore,change,authorize,plan,write};
}
module.exports={create,request,signBatch,verifyRequest};
