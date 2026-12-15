'use strict';
// Signed immutable packages can be mirrored by any peer. A directory is a
// discovery aid, never an installation grant or a trust anchor.
const path=require('node:path'),fs=require('node:fs');
const D=require('../DB/DurableFile'),S=require('../DB/Signed'),Package=require('./Package');
const {check,isCid,hex,name,canonical,own,exact}=require('./Values');
const prefix='/Safecloud/packages/v1';
const subject='safecloud:activities:publish:v1';
const fields=['name','version','previous','cid'];
const limit=2*1024*1024+4096,maximum=256;
function announce(key,pack) {
    const {name,version,previous}=Package.verify(pack,pack.cid).manifest;
    const nbf=S.seconds();
    return S.sign(key,subject,{name,version,previous,cid:pack.cid},{nbf,exp:nbf+1});
}
function verify(announcement,issuer) {
    const m=S.verify(announcement,{issuer,sub:subject,fields,now:announcement.nbf,maxAge:1});
    check(announcement.nbf>0 && announcement.nbf<=S.seconds()+30 && name(m.name) && isCid(m.cid) &&
        Number.isSafeInteger(m.version) && m.version>=1 && m.version<=maximum &&
        (m.version===1?m.previous===null:isCid(m.previous)),'Invalid package statement',400);
    return m;
}
function validate(announcement,pack,issuer) {
    const m=verify(announcement,issuer);
    const p=Package.verify(pack,m.cid);
    check(['name','version','previous'].every(k=>m[k]===p.manifest[k]),'Package statement mismatch',400);
    return p;
}
const owner=claim=>claim.iss.slice(-64);
const slot=(issuer,m)=>issuer+'/'+m.name+'/'+m.version;
function index(records) {
    check(Array.isArray(records) && records.length<=maximum,'Registry capacity',413);
    const entries=new Map();
    for(const claim of records) {
        const issuer=owner(claim),m=verify(claim,issuer),id=slot(issuer,m);
        check(!entries.has(id),'Repeated publisher version',409);
        entries.set(id,claim);
    }
    for(const claim of entries.values()) {
        const m=claim.stm;
        if(m.version>1)check(entries.get(slot(owner(claim),{...m,version:m.version-1}))?.stm.cid===m.previous,
            'Missing or conflicting predecessor',409);
    }
    return entries;
}

class Repository {
    constructor(dir,{maxBytes=32*1024*1024}={}) {
        check(Number.isSafeInteger(maxBytes)&&maxBytes>0&&maxBytes<=512*1024*1024,'Invalid package store capacity');
        this.dir=path.resolve(dir);D.mkdir(this.dir);
        this.maxBytes=maxBytes;
        this.indexFile=path.join(this.dir,'publications.json');
        this.records=fs.existsSync(this.indexFile)?JSON.parse(D.read(this.indexFile,1024*1024)):[];
        this.byVersion=index(this.records);
        this.used=0;
        for(const file of fs.readdirSync(this.dir))if(hex(file))this.used+=fs.lstatSync(path.join(this.dir,file)).size;
        for (const claim of this.records)validate(claim,this.get(claim.stm.cid),owner(claim));
    }
    get(id) {
        check(isCid(id) && this.records.some(x=>x.stm.cid===id),'Package unavailable',404);
        return Package.verify(JSON.parse(D.read(path.join(this.dir,id.slice(7)),limit)),id);
    }
    list(){return structuredClone(this.records);}
    publish({announcement,pack}) {
        const issuer=owner(announcement);
        const p=validate(announcement,pack,issuer);
        const previous=this.byVersion.get(slot(issuer,announcement.stm));
        if(previous) {
            check(previous.stm.cid===p.cid,'Immutable publisher version',409);
            return {cid:p.cid,stored:false};
        }
        const records=[...this.records,structuredClone(announcement)];
        const byVersion=index(records);
        const file=path.join(this.dir,p.cid.slice(7));
        if(!fs.existsSync(file)) {
            const text=canonical(p,limit);
            check(this.used+Buffer.byteLength(text)<=this.maxBytes,'Package store capacity',507);
            D.atomic(file,text);this.used+=Buffer.byteLength(text);
        } else Package.verify(JSON.parse(D.read(file,limit)),p.cid);
        D.atomic(this.indexFile,JSON.stringify(records));
        this.records=records;this.byVersion=byVersion;
        return {cid:p.cid,stored:true};
    }
}
function origin(url) {
    const u=new URL(url);
    check(!u.username && !u.password && !u.search && !u.hash && u.pathname==='/' && (u.protocol==='https:' ||
        u.protocol==='http:' && ['127.0.0.1','[::1]','localhost'].includes(u.hostname) && !!u.port),
        'Expected an HTTPS or local package peer');
    return u.origin;
}
async function fetchJSON(url,opts={},n=limit) {
    const res=await fetch(url,{...opts,redirect:'error',credentials:'omit',signal:AbortSignal.timeout(10000)});
    if(!res.ok || !res.headers.get('content-type')?.startsWith('application/json')) {
        await res.body?.cancel();throw Object.assign(Error('Package peer request failed'),{status:res.status});
    }
    const chunks=[];let total=0;
    for await(const b of res.body) {
        total+=b.length;check(total<=n,'Peer response too large');chunks.push(b);
    }
    return JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));
}
async function publish(url,announcement,pack) {
    validate(announcement,pack,owner(announcement));
    const result=await fetchJSON(origin(url)+prefix,{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({announcement,pack})},4096);
    check(result.cid===pack.cid,'Bad package receipt');
    // Read back and reverify. A POST acknowledgment is not evidence that
    // all files are present or that anyone has executed the app.
    await retrieve(url,announcement,owner(announcement));
    return result;
}
async function retrieve(url,announcement,issuer) {
    const {cid}=verify(announcement,issuer);
    const pack=await fetchJSON(origin(url)+prefix+'/'+cid.slice(7));
    return validate(announcement,pack,issuer);
}
async function discover(peers,{publisher,app,version,minimum=1}={}) {
    check(Array.isArray(peers)&&peers.length>0&&peers.length<=16 && (!publisher || hex(publisher)) &&
        (!app||name(app)) && Number.isSafeInteger(minimum) && minimum>0,'Invalid discovery request');
    const results=await Promise.allSettled([...new Set(peers.map(origin))].map(async url=>{
        const entries=index(await fetchJSON(url+prefix,{},1024*1024));
        return {entries,url};
    }));
    const grouped=new Map();
    let sources=0;
    for (const response of results) {
        if(response.status!=='fulfilled')continue;
        sources++;
        const {entries,url}=response.value;
        for(const [id,announcement] of entries) {
            const m=announcement.stm;
            if(publisher && owner(announcement)!==publisher||app && app!==m.name)continue;
            const previous=grouped.get(id);
            if(previous) {
                check(previous.announcement.stm.cid===m.cid,'Conflicting signed versions across peers',409);
                previous.peers.push(url);
            } else grouped.set(id,{announcement,peers:[url]});
        }
    }
    check(sources>0,'No verified discovery peers',503);
    return [...grouped.values()].filter(x=>x.announcement.stm.version>=minimum &&
        (version===undefined||version===x.announcement.stm.version));
}
async function mirror(src,dest) {
    const items=await discover([src]);
    const results=[];
    for(const {announcement:a} of items.sort((x,y)=>x.announcement.stm.version-y.announcement.stm.version))
        results.push(await publish(dest,a,await retrieve(src,a,owner(a))));
    return results;
}
async function directory(url,pin,previous=0) {
    const P=require('../Registration/Protocol');
    const view=await fetchJSON(origin(url)+'/Safecloud/api/jet-directory',{},P.MAX_BODY);
    check(P.validSnapshot(view,pin)&&view.generatedAt>=previous,'Stale or unverified Jet directory');
    return {generatedAt:view.generatedAt,expires:view.expires,entries:view.entries.filter(e=>e.expires>Date.now())
        .map(e=>({key:e.jet,url:'https://'+e.hostname,expires:e.expires}))};
}
function mount(app,express,cfg,dir) {
    if (cfg?.enabled!==true)return;
    const repo=new Repository(path.join(dir,'local','activity-packages'),cfg);
    const router=express.Router({caseSensitive:true,strict:true});
    let start=0,count=0;
    router.use((req,res,next)=>{
        res.set('X-Content-Type-Options','nosniff');
        res.set('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");
        res.set('Cache-Control','no-store');
        if(Date.now()-start>=60000){count=0;start=Date.now();}
        if(++count>240)return res.status(429).json({error:'Rate limit'});
        if(req.method==='GET')res.set('Access-Control-Allow-Origin','*');
        if(req.method==='POST' && (!req.is('application/json')||req.headers.origin))
            return res.status(403).json({error:'Use a signed publisher client'});
        next();
    });
    router.get('/',(_req,res)=>res.json(repo.list()));
    router.get('/:id',(req,res)=>res.json(repo.get('sha256:'+req.params.id)));
    router.post('/',express.json({limit,inflate:false}),(req,res)=>{
        check(exact(req.body,['announcement','pack']),'Invalid package upload',400);
        res.json(repo.publish(req.body));
    });
    router.use((_req,res)=>res.status(404).json({error:'Not found'}));
    router.use((err,req,res,_next)=>res.status(err.status||400).json({error:'Package unavailable or rejected'}));
    app.use(prefix,router);
    return repo;
}
module.exports={prefix,announce,verify,validate,Repository,mount,publish,retrieve,discover,mirror,directory,origin,fetchJSON};
