'use strict';
// A public archive transport carries independently sealed pages of ordinary
// SFCL files. File names, passwords, receipt keys and plaintext stay in the
// browser. Reserved writes go through the existing Jet reservation mechanism.
const crypto=require('node:crypto'),path=require('node:path'),fs=require('node:fs');
const S=require('./DB/Signed');
const Reservations=require('./Reservations');
const {piece,MAX}=require('./ArchivePiece');
const MiB=1024**2, GiB=1024**3;
const PAY='safecloud:storage-payment:v1';
const TERMS=['jetId','quoteId','bytes','days','currency','amountWei'];
const CID=/^bafkrei[a-z2-7]{52}$/;
function check(ok,message,status=400){
    if(!ok)throw Object.assign(Error(message),{status});
}
function bounded(n,min,max,name){
    check(Number.isSafeInteger(n)&&n>=min&&n<=max,'Invalid storage setting for '+name+'.');
    return n;
}
function checkoutConfig(spec){
    if(!spec||spec.enabled!==true)return null;
    const url=new URL(spec.url);
    check(url.protocol==='https:'&&!url.username&&!url.password&&!url.hash&&S.hex(spec.signer)&&
        typeof spec.weiPerGiBDay==='string'&&/^[1-9]\d{0,43}$/.test(spec.weiPerGiBDay),
        'Configure an HTTPS checkout, an Ed25519 settlement signer and an integer Safebux rate.');
    return {url:url.href,signer:spec.signer,days:bounded(spec.days,1,365,'days'),
        weiPerGiBDay:BigInt(spec.weiPerGiBDay),limit:bounded(spec.maxBytes??32*GiB,1024,128*GiB,'maxBytes')};
}
const pageCost=n=>n+28*Math.ceil(n/MAX);
const sid=S.randomId;
function create(opts={}){
    const conf=opts.settings||{},now=opts.now||S.seconds;
    const enabled=conf.enabled!==false && !opts.restricted && (!opts.privateNetwork||conf.enabled===true);
    const allowance=bounded(conf.freeBytes??128*MiB,0,GiB,'freeBytes');
    const capacity=bounded(conf.cacheBytes??256*MiB,0,4*GiB,'cacheBytes');
    const ttl=bounded(conf.freeSeconds??3600,60,86400,'freeSeconds');
    const window=bounded(conf.windowSeconds??86400,60,7*86400,'windowSeconds');
    const backend=conf.freeBackend??'auto';
    check(['auto','jet','drops'].includes(backend),'Choose auto, jet or drops for freeBackend.');
    const pool=opts.pool;
    const pay=enabled&&pool&&opts.put&&opts.get?checkoutConfig(conf.checkout):null;
    const cache=new Map(),users=new Map(),tickets=new Map(),quotes=new Map();
    const epoch=sid();
    let held=0;
    function evict(key){
        const item=cache.get(key);
        if(item){cache.delete(key);held-=item.body.length;}
    }
    function sweep(){
        const t=now();
        for(const [id,ticket] of tickets)if(ticket.expires<=t&&!ticket.pending.size)discard(ticket);
        for(const [k,b] of users)if(b.until<=t)users.delete(k);
        for(const [k,q] of quotes)if(q.expires<=t)quotes.delete(k);
        for(const [k,v] of cache)if(v.until<=t)evict(k);
    }
    function discard(ticket){
        if(tickets.delete(ticket.id)){
            if(ticket.owner)ticket.owner.used-=ticket.held-ticket.written;
            if(ticket.backend==='jet')for(const row of ticket.pages.values())evict(row.cid);
        }
    }
    function cachePage(c,until){
        const body=Buffer.concat([c.iv,c.ciphertext,c.tag].map(x=>Buffer.from(x,'base64')));
        evict(c.cid);
        while(held+body.length>capacity&&cache.size)evict(cache.keys().next().value);
        check(held+body.length<=capacity,'The temporary Jet cache is full.',507);
        cache.set(c.cid,{body,until});held+=body.length;
    }
    function freeStore(size){
        if(backend!=='jet'&&opts.put&&opts.get&&opts.hasDrops?.()&&
            (backend==='drops'||!opts.dropBytes||pageCost(size)<=opts.dropBytes()))return 'drops';
        return backend==='drops'||!capacity?null:'jet';
    }
    function balance(client,store){
        const owner=users.get(client);
        const total=store?Math.min(allowance,store==='jet'?capacity:(opts.dropBytes?.()??allowance)):0;
        return {limit:total,left:Math.max(0,Math.min(total,allowance-(owner?.used||0))),
            resets:owner?.until||null,seconds:ttl,backend:store};
    }
    function offer(size){
        if(!pay)return null;
        const info=pool.info(),bytes=pageCost(size);
        if(!size||info.free<bytes||bytes>pay.limit||!info.drops||!pool.canStore(bytes,MAX+28))return null;
        const days=pay.days;
        const amountWei=String((BigInt(bytes)*pay.weiPerGiBDay*BigInt(days)+BigInt(GiB)-1n)/BigInt(GiB));
        return {jetId:info.jetId,bytes,days,currency:'Safebux',amountWei};
    }
    function authorizePayment(client,body){
        const quote=quotes.get(body.quoteId);
        check(pay&&quote&&quote.client===client&&quote.size===body.estimate&&quote.expires>now(),
            'Request a current reservation quote from this Jet.',409);
        let m;
        try {
            m=S.verify(body.payment,{sub:PAY,issuer:pay.signer,fields:TERMS,now:now(),maxAge:1800});
        }catch(_){throw Object.assign(Error('The checkout did not confirm this payment.'),{status:402});}
        check(TERMS.every(field=>quote.terms[field]===m[field])&&body.payment.nbf>=quote.created,
            'This payment belongs to another quote.',402);
        const active=offer(body.estimate);
        check(active&&Object.keys(active).every(k=>active[k]===m[k]),
            'The Jet can no longer reserve this space. Keep your receipt and contact the checkout operator.',409);
        const key=crypto.generateKeyPairSync('ed25519').privateKey;
        const claim=Reservations.request(key,{...m,role:'publisher'},now());
        const args={revision:pool.info().revision,requests:[claim],unit:MAX+28};
        const review=pool.change({...args,action:'review'});
        check(review.awards[0]?.bytes===m.bytes,'The full reservation is unavailable.',409);
        pool.change({...args,action:'allocate',proof:review.proof});
        // Quotes are random, single-use and only valid in the issuing process.
        // A restart forgets outstanding challenges and cannot revive a receipt.
        quotes.delete(body.quoteId);
        return {key,claim,until:claim.exp};
    }
    function begin(client,body){
        check(tickets.size<512,'The Jet is busy. Try again shortly.',429);
        const size=bounded(body.estimate,1,128*GiB,'estimate');
        const id=sid(),t=now();
        const ticket={id,limit:size,pages:new Map(),written:0,pending:new Set(),pendingBytes:0,expires:t+3600};
        if(body.quoteId||body.payment){
            const {key,claim,until}=authorizePayment(client,body);
            Object.assign(ticket,{backend:'reserved',key,claim,until});
        }else{
            const store=freeStore(size),free=balance(client,store);
            check(store&&pageCost(size)<=free.left,'The free allowance is too small for this archive.',402);
            check(users.has(client)||users.size<8192,'Temporary storage is busy.',429);
            if(!users.has(client))users.set(client,{used:0,until:t+window});
            const owner=users.get(client),cost=pageCost(size);
            owner.used+=cost;
            Object.assign(ticket,{owner,held:cost,backend:store,until:t+ttl,expires:t+Math.min(ttl,3600)});
        }
        tickets.set(id,ticket);
        return {ticket:id,backend:ticket.backend,until:ticket.until,reservation:ticket.claim?.stm.requestId};
    }
    async function add(t,b){
        const index=bounded(b.index,0,Math.ceil(t.limit/MAX)-1,'page number');
        check(t.pending.size<8&&!t.pending.has(index),'Wait for the current parts to finish.',429);
        const c=piece(b.chunk);
        check(index*MAX+c.size-28<=t.limit,'This page exceeds the agreed storage.',413);
        const previous=t.pages.get(index);
        if(previous){
            check(previous.cid===c.cid&&previous.iv===c.iv,'This page is already stored.',409);
            return {cid:c.cid};
        }
        check(t.written+t.pendingBytes+c.size<=pageCost(t.limit),'Storage allowance exceeded.',413);
        t.pending.add(index);t.pendingBytes+=c.size;
        try{
            if(t.backend==='jet')cachePage(c,t.until);
            else{
                const payload={rootCid:c.cid,link:['track','data'],chunks:[c]};
                if(t.claim)payload.reservation=Reservations.signBatch(t.key,t.claim,payload,now());
                const row=(await opts.put(payload))?.results?.[0];
                check(row?.cid===c.cid&&row.stored===true&&(!t.claim||row.reserved===true),
                    'A Drop could not store this part. Check capacity and try again.',503);
            }
            check(tickets.has(t.id)&&t.expires>now(),'The upload expired. Start again.',410);
            t.written+=c.size;
            t.pages.set(index,{cid:c.cid,iv:c.iv,size:c.size});
            return {cid:c.cid};
        }finally{t.pending.delete(index);t.pendingBytes-=c.size;}
    }
    function finish(t,body){
        const size=bounded(body.bytes,1,t.limit,'archive length');
        const count=Math.ceil(size/MAX);
        check(!t.pending.size&&t.pages.size===count&&t.written===pageCost(size),'Incomplete archive.',409);
        for(let i=0;i<count;i++){
            const p=t.pages.get(i);
            check(p&&p.size===Math.min(MAX,size-i*MAX)+28,'Incomplete archive.',409);
            check(t.backend!=='jet'||cache.has(p.cid),'This temporary backup was evicted. Choose another destination.',410);
        }
        tickets.delete(t.id);
        if(t.owner)t.owner.used-=t.held-t.written;
        return {bytes:size,until:t.until,backend:t.backend,reservation:t.claim?.stm.requestId};
    }
    async function read(cid,store){
        check(typeof cid==='string'&&CID.test(cid),'Invalid page address.');
        const cached=cache.get(cid);
        if(cached){
            const b=cached.body;
            return {chunk:{cid,iv:b.subarray(0,12).toString('base64'),
                ciphertext:b.subarray(12,-16).toString('base64'),tag:b.subarray(-16).toString('base64')}};
        }
        if(store!=='jet'&&opts.get){
            try{
                const result=await opts.get({rootCid:cid,link:['track','data'],cids:[cid]});
                const c=result?.chunks?.find(x=>x?.cid===cid);
                if(c)return {chunk:piece(c,cid)};
            }catch(_){}
        }
        throw Object.assign(Error('This archive part is unavailable. A temporary copy may have been evicted or a Drop may be offline.'),{status:410});
    }
    async function handle(op,b,remote){
        sweep();
        check(enabled,'This Jet does not offer browser storage. You can still save to a file.',403);
        check(b&&typeof b==='object'&&!Array.isArray(b),'Choose an archive operation.');
        const client=S.digest(epoch+remote).toString('hex');
        if(op==='info'){
            const size=bounded(b.estimate??0,0,128*GiB,'estimate');
            const free=balance(client,freeStore(size));
            const cost=pageCost(size);
            return {version:1,pageSize:MAX,free,cost,canSave:!!size&&cost<=free.left,
                reservation:offer(size)};
        }
        if(op==='read')return read(b.cid,b.backend);
        if(op==='quote'){
            const size=bounded(b.estimate,1,128*GiB,'estimate');
            const terms=offer(size);
            check(terms,'This Jet has no available Safebux reservation for that size.',409);
            check(quotes.size<1024,'Please try again after outstanding quotes expire.',429);
            const quoteId=sid(),created=now(),expires=created+900;
            terms.quoteId=quoteId;
            quotes.set(quoteId,{terms,created,expires,client,size});
            const url=new URL(pay.url);
            for(const k of TERMS)url.searchParams.set(k,String(terms[k]));
            url.searchParams.set('expires',String(expires));
            return {terms,expires,checkout:url.href};
        }
        if(op==='begin')return begin(client,b);
        const t=tickets.get(b.ticket);
        check(t&&t.expires>now(),'The upload expired. Start again.',410);
        if(op==='part')return add(t,b);
        if(op==='finish')return finish(t,b);
        if(op==='abort'){discard(t);return {cancelled:true};}
        throw Object.assign(Error('Unknown operation.'),{status:404});
    }
    return {handle,sweep,enabled};
}
const API='/Safecloud/api/archives';
function mount(app,opts){
    const demo=create(opts);
    const sea=require('node:sea');
    const asset=(name)=>sea.isSea()?Buffer.from(sea.getAsset('web/archive/'+name)):
        fs.readFileSync(path.join(__dirname,'../../web/archive',name));
    app.get(['/Backup','/Safecloud/backup'],(req,res)=>{
        res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY',
            'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' blob: data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'"});
        const account=!!opts.accountPageAllowed?.(req);
        const scripts=account?['ocp','identity-protocol','identity-client'].map(name=>
            '<script defer src="/js/'+name+'.js"></script>').join(''):'';
        res.type('html').send(asset('index.html').toString('utf8').replace('<!--account-scripts-->',scripts));
    });
    for(const name of ['archive.css','codec.js','keys.js','sync.js','network.js','storage.js','ui.js','standalone.js']){
        app.get('/Safecloud/archive/'+name,(req,res)=>{
            res.set('Cache-Control','no-cache').type(name.endsWith('.css')?'css':'js').send(asset(name));
        });
    }
    // Public, cookie-free transfer surface. An operator can limit browser
    // origins. Jet management and desktop session routes never use this policy.
    app.use(API,(req,res,next)=>{
        const origin=req.headers.origin;
        const allow=opts.settings?.origins;
        if(origin&&origin!==req.protocol+'://'+req.get('host')&&
            (opts.originAllowed?.(origin)===false||Array.isArray(allow)&&!allow.includes(origin))){
            return res.status(403).json({error:'This Jet does not accept browser uploads from this site.'});
        }
        res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
            'Access-Control-Allow-Origin':origin||'*','Access-Control-Allow-Headers':'Content-Type','Access-Control-Allow-Methods':'POST, OPTIONS'});
        if(req.method==='OPTIONS')return res.sendStatus(204);
        next();
    });
    app.post(API+'/:op',require('express').json({limit:'384kb'}),async(req,res)=>{
        try{
            check(req.is('application/json'),'Expected a JSON archive request.',415);
            const op=req.params.op;
            const max=op==='part'?384*1024:16384;
            check(Buffer.byteLength(JSON.stringify(req.body||{}))<=max,'This request is too large.',413);
            const result=await demo.handle(op,req.body,req.socket.remoteAddress);
            res.json(result);
        }catch(e){
            res.status(e.status||400).json({error:e.status?e.message:'The Jet could not process this archive request.'});
        }
    });
    const timer=setInterval(demo.sweep,60000);timer.unref();
    return ()=>clearInterval(timer);
}
module.exports={create,mount,API,PAY,TERMS,pageCost};
