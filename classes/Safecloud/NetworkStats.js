'use strict';
// Public, approximate operational telemetry. No file, account, Drop or client IDs
// are transmitted. A signature authenticates a reporter, not its claims.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const NETWORK = 'safecloud-public-v1';
const TOPIC = crypto.createHash('sha256').update('safecloud:jet:v1:public-stats:v1').digest();
const DAY = 86400000, FRESH = 15 * 60000, RETAIN = 30, MAX_JETS = 128;
const MAX_MIB = 1e9, MAX_COUNT = 1000000, MAX_FRAME = 65536, BATCH = 48;
const FIELDS = ['v','network','jet','at','drops','capacityMiB','usedMiB','clients'];
const HEX = /^[a-f0-9]{64}$/;
const prefix = Buffer.from('302e020100300506032b657004220420','hex');
const pubPrefix = Buffer.from('302a300506032b6570032100','hex');
const int = (v,max) => Number.isSafeInteger(v) && v >= 0 && v <= max;
const clamp = (v,max) => Number.isFinite(v) ? Math.max(0,Math.min(max,Math.floor(v))) : 0;
const day = t => Math.floor(t/DAY);
function signer(seed){
 const key=crypto.createPrivateKey({key:Buffer.concat([prefix,seed]),format:'der',type:'pkcs8'});
 return {jet:crypto.createPublicKey(key).export({format:'der',type:'spki'}).subarray(-32).toString('hex'),key};
}
function bytes(r){return Buffer.from(JSON.stringify(FIELDS.map(k=>r[k])))}
function valid(r,now){
 if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).length!==FIELDS.length+1||!FIELDS.every(k=>Object.hasOwn(r,k))||!Object.hasOwn(r,'sig')||r.v!==1||r.network!==NETWORK||typeof r.jet!=='string'||!HEX.test(r.jet)||!int(r.at,now+60000)||day(r.at)<day(now)-RETAIN+1||!int(r.drops,MAX_COUNT)||!int(r.capacityMiB,MAX_MIB)||!int(r.usedMiB,r.capacityMiB)||!(r.clients===null||int(r.clients,MAX_COUNT))||typeof r.sig!=='string'||!(/^[a-f0-9]{128}$/).test(r.sig))return false;
 try{return crypto.verify(null,bytes(r),crypto.createPublicKey({key:Buffer.concat([pubPrefix,Buffer.from(r.jet,'hex')]),format:'der',type:'spki'}),Buffer.from(r.sig,'hex'))}catch(_){return false}
}
function report(key,at,local){
 const capacityMiB=clamp(local.capacityBytes/1048576,MAX_MIB);
 const r={v:1,network:NETWORK,jet:key.jet,at,drops:clamp(local.drops,MAX_COUNT),capacityMiB,usedMiB:clamp(local.storedBytes/1048576,capacityMiB),clients:local.clients==null?null:clamp(local.clients,MAX_COUNT)};
 return {...r,sig:crypto.sign(null,bytes(r),key.key).toString('hex')};
}
function aggregate(rows){
 if(!rows.length)return null;
 let drops=0,capacityMiB=0,usedMiB=0,clientAccounts=0,clientReportingJets=0,asOf=0;
 for(const r of rows){drops+=r.drops;capacityMiB+=r.capacityMiB;usedMiB+=r.usedMiB;asOf=Math.max(asOf,r.at);if(r.clients!==null){clientAccounts+=r.clients;clientReportingJets++}}
 const complete=clientReportingJets===rows.length;
 return {asOf,jets:rows.length,drops,capacityMiB,usedMiB,availableMiB:capacityMiB-usedMiB,clientAccounts:clientReportingJets?clientAccounts:null,clientReportingJets,uniqueClients:null,averageAvailableMiBPerAccount:complete&&clientAccounts>0?(capacityMiB-usedMiB)/clientAccounts:null};
}
// Latest signed report per reporter per UTC day. Merge is idempotent and
// deterministic for the same admitted set. Equal-time conflicts use signature
// ordering, not a fraud verdict. Bounds are intentional pilot coverage limits.
class Ledger{
 constructor(){this.rows=new Map()}
 prune(now){for(const [id,days] of this.rows){for(const d of days.keys())if(d<day(now)-RETAIN+1)days.delete(d);if(!days.size)this.rows.delete(id)}}
 merge(r,now=Date.now()){
  if(!valid(r,now))return false;
  let days=this.rows.get(r.jet);if(!days){if(this.rows.size>=MAX_JETS)return false;this.rows.set(r.jet,days=new Map())}
  const d=day(r.at),old=days.get(d);
  if(old&&(old.at>r.at||old.at===r.at&&old.sig>=r.sig))return false;
  days.set(d,r);return true;
 }
 all(){return [...this.rows.values()].flatMap(d=>[...d.values()])}
 latest(){return [...this.rows.values()].map(d=>[...d.values()].reduce((a,b)=>a.at>b.at?a:b))}
 view(now=Date.now()){
  this.prune(now);const history=new Map();for(const r of this.all()){const d=day(r.at);if(!history.has(d))history.set(d,[]);history.get(d).push(r)}
  return {version:1,network:NETWORK,generatedAt:now,windowMs:FRESH,reporterLimit:MAX_JETS,scope:'public-opt-in-self-reported',current:aggregate(this.latest().filter(r=>r.at<=now&&now-r.at<=FRESH)),history:[...history].sort((a,b)=>a[0]-b[0]).map(([d,rs])=>({day:new Date(d*DAY).toISOString().slice(0,10),...aggregate(rs)}))};
 }
}
function enabled(cfg){return cfg?.networkStats?.enabled===true&&['public','hybrid'].includes(cfg.network?.mode)&&(!cfg.network.networkId||cfg.network.networkId===NETWORK)&&(!cfg.swarm?.networkId||cfg.swarm.networkId==='safecloud:jet:v1')&&cfg.ui?.mode!=='local'}
function loadSeed(dir){const p=path.join(dir,'seed');try{fs.writeFileSync(p,crypto.randomBytes(32),{flag:'wx',mode:0o600})}catch(e){if(e.code!=='EEXIST')throw e}const s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.size!==32||(process.platform!=='win32'&&(s.mode&0o077)))throw Error('Unsafe stats seed');return fs.readFileSync(p)}
function create(cfg,appDir,readLocal,readDirectory=()=>null){
 if(!enabled(cfg))return null;
 const options=cfg.networkStats,dir=path.join(appDir,'local','network-stats');fs.mkdirSync(dir,{recursive:true,mode:0o700});const st=fs.lstatSync(dir);if(!st.isDirectory()||st.isSymbolicLink())throw Error('Unsafe stats directory');
 const seed=loadSeed(dir),key=signer(seed),ledger=new Ledger(),file=path.join(dir,'reports.json');let swarm=null,timer=null,closed=false,dirty=false,offset=0;
 const peers=new Set();let localReport=null;
 try{const s=fs.lstatSync(file);if(s.isFile()&&!s.isSymbolicLink()&&s.size<=4*1024*1024){const saved=JSON.parse(fs.readFileSync(file,'utf8'));if(Array.isArray(saved))for(const r of saved)ledger.merge(r)}}catch(e){if(e.code!=='ENOENT')console.warn('[NetworkStats] history unavailable:',e.message)}
 function persist(){if(!dirty)return;const tmp=file+'.'+crypto.randomBytes(8).toString('hex');try{fs.writeFileSync(tmp,JSON.stringify(ledger.all()),{flag:'wx',mode:0o600});fs.renameSync(tmp,file);dirty=false}catch(e){console.warn('[NetworkStats] persist:',e.message);try{fs.unlinkSync(tmp)}catch(_){}}}
 function send(p,rows){if(p.destroyed||p.writableLength>MAX_FRAME)return;try{p.write(JSON.stringify(rows)+'\n')}catch(_){p.destroy()}}
 function tick(){if(closed)return;const now=Date.now();ledger.prune(now);try{localReport=report(key,now,readLocal());dirty=ledger.merge(localReport,now)||dirty}catch(e){console.warn('[NetworkStats] sample:',e.message)}
  const all=ledger.all().sort((a,b)=>a.jet.localeCompare(b.jet)||a.at-b.at);const latest=ledger.latest().filter(r=>now-r.at<=FRESH).sort((a,b)=>a.jet.localeCompare(b.jet));const batch=[];if(localReport)batch.push(localReport);for(let i=0;i<Math.min(23,latest.length);i++)batch.push(latest[(offset+i)%latest.length]);for(let i=0;i<Math.min(24,all.length);i++)batch.push(all[(offset+i)%all.length]);offset+=23;for(const p of peers)send(p,batch);persist();
 }
 function connect(p){if(closed||peers.size>=32){p.destroy();return}peers.add(p);let buf=Buffer.alloc(0),window=Date.now(),frames=0;
  p.on('error',()=>{});p.on('close',()=>peers.delete(p));p.on('data',chunk=>{if(closed)return;const now=Date.now();if(now-window>60000){window=now;frames=0}if(buf.length+chunk.length>MAX_FRAME){p.destroy();return}buf=Buffer.concat([buf,chunk]);let n;while((n=buf.indexOf(10))>=0){if(++frames>12){p.destroy();return}const line=buf.subarray(0,n);buf=buf.subarray(n+1);let rows;try{rows=JSON.parse(line.toString('utf8'))}catch(_){p.destroy();return}if(!Array.isArray(rows)||rows.length>BATCH){p.destroy();return}ledger.prune(now);for(const r of rows)dirty=ledger.merge(r,now)||dirty;}});
  if(localReport)send(p,[localReport]);
 }
 async function start(){if(closed||swarm)return;try{const Hyperswarm=require('hyperswarm');const bootstrap=options.bootstrap;if(bootstrap!==undefined&&(!Array.isArray(bootstrap)||!bootstrap.length||bootstrap.length>16||!bootstrap.every(x=>x&&typeof x.host==='string'&&x.host.length<=253&&int(x.port,65535)&&x.port>0)))throw Error('Invalid UDP bootstrap list');swarm=new Hyperswarm({seed,bootstrap,port:options.port||0,maxPeers:32,maxParallel:3});swarm.on('connection',connect);swarm.on('error',e=>console.warn('[NetworkStats] DHT:',e.message));tick();timer=setInterval(tick,30000);timer.unref();await swarm.join(TOPIC,{server:true,client:true}).flushed();}catch(e){console.warn('[NetworkStats] unavailable:',e.message);await close()}}
 async function close(){closed=true;clearInterval(timer);persist();for(const p of peers)p.destroy();peers.clear();if(swarm){const s=swarm;swarm=null;await s.destroy()}}
 function mount(app){app.get('/Safecloud/api/network-stats',(req,res)=>{res.setHeader('Access-Control-Allow-Origin','*');res.removeHeader('Access-Control-Allow-Credentials');res.setHeader('Cache-Control','public, max-age=30');res.setHeader('X-Content-Type-Options','nosniff');const view=ledger.view();const directory=readDirectory();res.json({...view,registeredPublicJets:directory?directory.entries.filter(e=>e.expires>Date.now()).length:null,state:closed?'unavailable':swarm?'running':'starting',current:closed||!swarm?null:view.current})})}
 return {start,close,mount};
}
module.exports={create,enabled,Ledger,signer,report,valid,NETWORK,FRESH};
