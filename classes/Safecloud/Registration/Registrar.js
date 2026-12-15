'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),dns=require('node:dns').promises;
const {DatabaseSync}=require('node:sqlite'),P=require('./Protocol'),{json}=require('./Http');
const LEASE=3600000, PENDING=900000;
const ADJ=['amber','azure','bright','calm','cedar','clear','coral','dawn','golden','green','lunar','misty','quiet','silver','solar','swift'];
const NOUN=['badger','bay','brook','cloud','dove','falcon','fern','finch','harbor','heron','island','otter','pine','river','sparrow','willow'];
function name(managed){return ADJ[crypto.randomInt(ADJ.length)]+'-'+NOUN[crypto.randomInt(NOUN.length)]+'-'+crypto.randomBytes(5).toString('hex')+(managed?'-jet.'+P.MANAGED_ZONE:'.'+P.ZONE)}
function fail(status,message){const e=Error(message);e.status=status;throw e}
// Fixed port/path and observed public source IP only; no arbitrary URL, DNS redirect or forwarded address.
async function probe(c,hostname,{resolve=async h=>new dns.Resolver({timeout:2000,tries:1}).resolve4(h),request=json,mode='legacy'}={}){
 if(!P.publicIPv4(c.ip))throw Error('Nonpublic address');
 let address=c.ip;
 if(hostname){if(!P.host(hostname))throw Error('Invalid hostname');if(mode!=='origin'){const ips=await resolve(hostname);if(!Array.isArray(ips)||!ips.length||ips.some(ip=>!P.publicIPv4(ip)))throw Error('DNS not ready');if(mode==='edge'){if(ips.includes(c.ip))throw Error('Edge DNS not ready');address=ips[0]}else if(ips.length!==1||ips[0]!==c.ip)throw Error('DNS not ready');}}
 const p=await request({protocol:hostname?'https:':'http:',hostname:address,port:hostname?443:80,servername:hostname||undefined,method:'POST',path:P.PROOF,headers:hostname?{Host:hostname}:{}},c,4096);
 if(!P.validProof(c,p))return false;
 if(hostname){const status=await request({protocol:'https:',hostname:address,port:443,servername:hostname,method:'GET',path:'/Safecloud/api/status',headers:{Host:hostname}},undefined,8192);if(!status||status.online!==true||typeof status.version!=='string'||!/^5\./.test(status.version)||!Number.isSafeInteger(status.drops)||status.drops<0||!Number.isFinite(status.capacityBytes)||status.capacityBytes<0)return false;}
 return true;
}
function create({dir,dnsBackend,probeEndpoint=probe,allowedJetKeys=null,clock=Date.now,sourceAddress=req=>P.observed(req.socket.remoteAddress)}){
 const managed=dnsBackend.managed===true;if(managed&&typeof dnsBackend.promote!=='function')throw Error('Missing DNS promotion');if(allowedJetKeys!==null&&(!Array.isArray(allowedJetKeys)||!allowedJetKeys.every(P.key)))throw Error('Invalid allowlist');const allowed=jet=>allowedJetKeys===null||allowedJetKeys.includes(jet);
 const k=P.identity(dir),lock=path.join(dir,'writer.lock');fs.writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600});
 let db;try{db=new DatabaseSync(path.join(dir,'registry.sqlite'));db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS jets(jet TEXT PRIMARY KEY, hostname TEXT UNIQUE NOT NULL, ip TEXT NOT NULL, state TEXT NOT NULL, verifiedAt INTEGER NOT NULL, expires INTEGER NOT NULL, dirty INTEGER NOT NULL DEFAULT 1);
 CREATE TABLE IF NOT EXISTS nonces(nonce TEXT PRIMARY KEY, expires INTEGER NOT NULL);`);if(db.prepare('SELECT hostname FROM jets').all().some(r=>managed?!P.managedHost(r.hostname):!P.legacyHost(r.hostname)))throw Error('Use a separate registry for this namespace')}catch(e){db?.close();fs.unlinkSync(lock);throw e}
 const row=id=>db.prepare('SELECT * FROM jets WHERE jet=?').get(id);
 const update=(id,ip,state,at,expires,dirty)=>db.prepare('UPDATE jets SET ip=?,state=?,verifiedAt=?,expires=?,dirty=? WHERE jet=?').run(ip,state,at,expires,dirty,id);
 const result=r=>({jet:r.jet,hostname:r.hostname,state:r.state,expires:r.expires});
 const rates=new Map();let globalWindow=0,globalCount=0,busy=false,closed=false;
 function rate(ip){const now=clock(),minute=Math.floor(now/60000);if(globalWindow!==minute){globalWindow=minute;globalCount=0;rates.clear()}if(++globalCount>240)fail(429,'Registrar busy');const n=(rates.get(ip)||0)+1;rates.set(ip,n);if(n>20)fail(429,'Rate limit')}
 function challenge(jet,action,ip){if(!P.key(jet)||!P.actions.has(action)||!P.publicIPv4(ip))fail(400,'Invalid registration request');if(action!=='retire'&&!allowed(jet))fail(403,'Jet not enrolled');return P.challenge(k,jet,action,ip,clock())}
 async function commit(c,sig,ip){const now=clock();if(!P.validChallenge(c,k.id,now)||c.ip!==ip||!P.validIntent(c,sig))fail(403,'Invalid signed request');if(c.action!=='retire'&&!allowed(c.jet))fail(403,'Jet not enrolled');if(busy)fail(503,'Retry shortly');busy=true;
  try{
   db.prepare('DELETE FROM nonces WHERE expires<=?').run(now);
   if(db.prepare('SELECT 1 FROM nonces WHERE nonce=?').get(c.nonce))fail(409,'Challenge already used');
   db.prepare('INSERT INTO nonces VALUES(?,?)').run(c.nonce,c.expires);
   let r=row(c.jet);
   if(r?.state==='retired'&&c.action!=='retire')fail(410,'Name retired');
   if(c.action==='retire'){
    if(!r)fail(404,'Unknown Jet');update(c.jet,r.ip,'retired',now,now,1);await dnsBackend.remove(r.hostname,r.jet);db.prepare('UPDATE jets SET dirty=0 WHERE jet=?').run(c.jet);return result(row(c.jet));
   }
   if(c.action==='claim'){
    if(!r&&db.prepare('SELECT count(*) AS n FROM jets').get().n>=P.MAX_JETS)fail(503,'Pilot registry full');
    if(r?.state==='active'&&r.expires>now&&r.ip===ip) return result(r); // no lease extension
    if(!await probeEndpoint(c,null))fail(403,'Protocol proof failed');
    if(!r){let h;do{h=name(managed)}while(db.prepare('SELECT 1 FROM jets WHERE hostname=?').get(h));db.prepare('INSERT INTO jets VALUES(?,?,?,?,?,?,1)').run(c.jet,h,ip,'pending',0,now+PENDING);r=row(c.jet)}
    else update(c.jet,ip,'pending',0,now+PENDING,1);
    // Persist reservation before external DNS effect. Pending never appears in directory.
    await dnsBackend.set(r.hostname,ip,c.jet);db.prepare('UPDATE jets SET dirty=0 WHERE jet=?').run(c.jet);return result(row(c.jet));
   }
   if(!r||r.ip!==ip||r.expires<=now||r.dirty||!['pending','active'].includes(r.state))fail(409,'Claim required');
   if(c.action==='renew'&&r.state!=='active')fail(409,'Activation required');
   if(managed){if(!await probeEndpoint(c,r.hostname,{mode:'origin'}))fail(403,'Origin HTTPS proof failed');await dnsBackend.promote(r.hostname,r.ip,r.jet);if(!await probeEndpoint(c,r.hostname,{mode:'edge'}))fail(403,'Edge HTTPS proof failed');}else if(!await probeEndpoint(c,r.hostname))fail(403,'HTTPS protocol proof failed');
   const at=clock();update(c.jet,ip,'active',at,at+LEASE,0);return result(row(c.jet));
  }finally{busy=false}
 }
 async function sweep(){if(busy||closed)return;busy=true;try{const now=clock();for(const r of db.prepare('SELECT * FROM jets WHERE expires<=? AND (state IN (\'active\',\'pending\') OR dirty=1) LIMIT 4').all(now)){
  const state=r.state==='retired'?'retired':'offline';update(r.jet,r.ip,state,r.verifiedAt,r.expires,1);try{await dnsBackend.remove(r.hostname,r.jet);db.prepare('UPDATE jets SET dirty=0 WHERE jet=?').run(r.jet)}catch(e){console.warn('[Registrar] DNS withdrawal pending:',e.message)}
 }}finally{busy=false}}
 async function adminRetire(id){if(!P.key(id)||busy)fail(400,'Invalid or busy');const r=row(id);if(!r)fail(404,'Unknown Jet');busy=true;try{const now=clock();update(id,r.ip,'retired',now,now,1);await dnsBackend.remove(r.hostname,id);db.prepare('UPDATE jets SET dirty=0 WHERE jet=?').run(id);return result(row(id))}finally{busy=false}}
 function directory(){const now=clock();const entries=db.prepare("SELECT jet,hostname,verifiedAt,expires FROM jets WHERE state='active' AND dirty=0 AND expires>? ORDER BY jet").all(now);return P.snapshot(k,entries,now)}
 function mount(app,express){app.disable('x-powered-by');app.use((req,res,next)=>{res.set('Cache-Control','no-store');res.set('X-Content-Type-Options','nosniff');next()});
  app.get('/v1/directory',(req,res)=>res.json(directory()));
  const route=fn=>[express.json({limit:'4kb',strict:true}),async(req,res)=>{try{const ip=sourceAddress(req);if(!P.publicIPv4(ip))fail(403,'Public IPv4 required');rate(ip);res.json(await fn(req.body,ip))}catch(e){res.status(e.status||503).json({error:e.status?e.message:'Verification or DNS unavailable'})}}];
  app.post('/v1/challenge',...route((b,ip)=>{if(!P.exact(b,['jet','action']))fail(400,'Invalid fields');return challenge(b.jet,b.action,ip)}));
  app.post('/v1/commit',...route((b,ip)=>{if(!P.exact(b,['challenge','sig']))fail(400,'Invalid fields');return commit(b.challenge,b.sig,ip).then(r=>P.receipt(k,b.challenge,r))}));
  app.use((err,req,res,next)=>res.status(400).json({error:'Invalid request'}));
 }
 const timer=setInterval(()=>void sweep().catch(e=>console.warn('[Registrar] sweep:',e.message)),30000);timer.unref();
 async function close(){closed=true;clearInterval(timer);while(busy)await new Promise(r=>setTimeout(r,20));db.close();fs.unlinkSync(lock)}
 return {id:k.id,mount,challenge,commit,directory,sweep,adminRetire,close};
}
module.exports={create,probe,LEASE,PENDING};
