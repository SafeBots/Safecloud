'use strict';
// 5.0: operator-approved public-state apps, no user key custody. No raw
// host objects cross the isolate. Worker+VM is defense in depth, not an OS sandbox.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {Worker}=require('node:worker_threads');
const Auth=require('./AppAuthorization'), Payments=require('./ComputePayments');
const PIN='d135ed18360f6ad2b6661e6d3565e3e2eacef4f6';
let runtime;try{runtime=require('../../../vendor/safescript/runtime-source.json')}catch(_){runtime=null}
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
const cid=b=>'sha256:'+digest(b);
function id(v){if(typeof v!=='string'||!/^sha256:[a-f0-9]{64}$/.test(v))throw Error('Expected sha256 CID');return v.slice(7)}
function canon(v,depth=0){
 if(depth>32)throw Error('JSON nesting limit');
 if(v===null||typeof v==='boolean'||typeof v==='string')return JSON.stringify(v);
 if(typeof v==='number'&&Number.isFinite(v))return JSON.stringify(v);
 if(Array.isArray(v))return '['+v.map(x=>canon(x,depth+1)).join(',')+']';
 if(v&&typeof v==='object'){
  if(Object.keys(v).length>4096)throw Error('Object key limit');
  return '{'+Object.keys(v).sort().map(k=>{if(['__proto__','prototype','constructor'].includes(k))throw Error('Unsafe JSON key');return JSON.stringify(k)+':'+canon(v[k],depth+1)}).join(',')+'}';
 }
 throw Error('Expected JSON data');
}
function bounded(v,n){const s=canon(v);if(Buffer.byteLength(s)>n)throw Error('JSON size limit');return JSON.parse(s)}
const WORKER=String.raw`
'use strict';
const {parentPort,workerData}=require('node:worker_threads');
const vm=require('node:vm');
try{
 // No host functions or objects are exposed inside the VM. SafeScript's
 // timer is redundant here: the outer isolate enforces an independent limit.
 const c=vm.createContext(Object.create(null),{codeGeneration:{strings:true,wasm:false},microtaskMode:'afterEvaluate'});
 const pre='var setTimeout=function(){return 0},clearTimeout=function(){};';
 vm.runInContext(pre+workerData.runtime,c,{timeout:1500});
 const bootstrap='const __job=JSON.parse('+JSON.stringify(workerData.job)+');\n'+
 'var __result=null;\n'+
 '(async()=>{const {source,input,state,writable,logicalTime}=__job;'+
 'const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);'+
 'const map=Object.assign(Object.create(null),state);'+
 'const key=k=>{if(typeof k!=="string"||!k.length||k.length>128||["__proto__","constructor","prototype"].includes(k))throw Error("Invalid key");return k};'+
 'const clone=v=>JSON.parse(JSON.stringify(v));'+
 'const caps=SafeScript.capabilities(source);if(caps.env&&caps.env.length&&!caps.env.includes("jet"))throw Error("Wrong environment");'+
 'const available={request:{body:()=>clone(input.body),params:()=>clone(input.params)},publicStore:{get:k=>own(map,key(k))?clone(map[k]):null,put:(k,v)=>{if(!writable)throw Error("Read-only state");map[key(k)]=clone(v);return true},delete:k=>{if(!writable)throw Error("Read-only state");delete map[key(k)];return true}},context:{now:()=>logicalTime}};'+
 'const types={request:"Request",publicStore:"PublicStore",context:"Context"},scope=Object.create(null);'+
 'for(const x of (caps.needs||[]).concat(caps.uses||[])){if(!own(available,x.name)||x.type!==types[x.name])throw Error("Unsupported capability");scope[x.name]=available[x.name]}'+
 'if((caps.types||[]).length)throw Error("Custom types disabled");'+
 'if(!SafeScript.checkScope(source,scope).ok)throw Error("Missing capability");'+
 'const result=await SafeScript.run(source,scope,{timeout:900,maxOps:100000,maxMemory:4194304});'+
 'if(result===undefined)throw Error("Handler must return JSON");'+
 '__result=JSON.stringify({ok:true,out:result,state:map});'+
 '})().catch(()=>{__result=JSON.stringify({ok:false})});';
 vm.runInContext(bootstrap,c,{timeout:1500});
 const result=vm.runInContext('__result',c,{timeout:1500});
 if(typeof result!=='string'||Buffer.byteLength(result)>512*1024)throw Error('Invalid worker result');
 parentPort.postMessage(result);
}catch(_){parentPort.postMessage('{"ok":false}')}
`;
function executeIsolated(runtimeSource,job){
 if(typeof runtimeSource!=='string'||!runtimeSource.length)throw Error('SafeScript runtime unavailable');
 return new Promise((resolve,reject)=>{
  const w=new Worker(WORKER,{eval:true,workerData:{runtime:runtimeSource,job:canon(job)},env:{},resourceLimits:{maxOldGenerationSizeMb:32,maxYoungGenerationSizeMb:8,stackSizeMb:2}});
  let done=false;const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);w.terminate().then(()=>error?reject(error):resolve(value),()=>reject(Error('Worker termination failed')))};
  const timer=setTimeout(()=>finish(Error('Handler deadline exceeded')),3000);
  w.once('message',s=>{try{if(typeof s!=='string'||Buffer.byteLength(s)>512*1024)throw Error();const x=JSON.parse(s);if(x.ok!==true)throw Error();finish(null,x)}catch(_){finish(Error('Handler rejected or failed'))}});
  w.once('error',()=>finish(Error('Handler isolate failed')));w.once('exit',()=>finish(Error('Handler exited without result')));
 });
}
let cfg,active=0;const locks=new Set();
function init(opts){cfg=opts||{};if(cfg.enabled&&(!runtime||runtime.revision!==PIN||!runtime.source))throw Error('Build the pinned SafeScript runtime before enabling Apps');}
function allowed(appCid){id(appCid);if(!cfg||!cfg.enabled||!cfg.allowedApps||!Object.prototype.hasOwnProperty.call(cfg.allowedApps,appCid))throw Error('App is not operator-approved');if(typeof cfg.signFn!=='function')throw Error('Jet receipt signing unavailable');return cfg.allowedApps[appCid]||{}}
function readObject(objectCid,limit){const file=path.join(cfg.directory,'objects',id(objectCid));const s=fs.statSync(file);if(!s.isFile()||s.size>limit)throw Error('Object size limit');const b=fs.readFileSync(file);if(cid(b)!==objectCid)throw Error('CID mismatch');return b.toString('utf8')}
async function loadManifest(appCid){allowed(appCid);const m=JSON.parse(readObject(appCid,65536));if(m.v!==2||m.engine!=='safescript'||!m.handlers||typeof m.handlers!=='object'||Array.isArray(m.handlers)||Object.keys(m.handlers).length>64)throw Error('Expected SafeScript manifest v2');for(const [k,v]of Object.entries(m.handlers)){if(!k||k.length>256)throw Error('Invalid handler name');id(v);readObject(v,65536)}return m}
function stateFile(appCid){return path.join(cfg.directory,'state',id(appCid)+'.json')}
function current(appCid){allowed(appCid);const file=stateFile(appCid);try{if(fs.statSync(file).size>1024*1024)throw Error('State file too large');return JSON.parse(fs.readFileSync(file,'utf8'))}catch(e){if(e.code==='ENOENT')return {state:{},revision:0,head:null,receipts:[]};throw e}}
function persist(appCid,v){const dest=stateFile(appCid),dir=path.dirname(dest);fs.mkdirSync(dir,{recursive:true,mode:0o700});const tmp=dest+'.'+crypto.randomBytes(8).toString('hex');try{const fd=fs.openSync(tmp,'wx',0o600);try{fs.writeFileSync(fd,canon(v));fs.fsyncSync(fd)}finally{fs.closeSync(fd)}fs.renameSync(tmp,dest);if(process.platform!=='win32'){const d=fs.openSync(dir,'r');try{fs.fsyncSync(d)}finally{fs.closeSync(d)}}}finally{try{fs.unlinkSync(tmp)}catch(_){}}}
function inputBody(body){if(Buffer.isBuffer(body))body=body.toString('utf8');if(typeof body==='string'){if(Buffer.byteLength(body)>65536)throw Error('Request size limit');try{return JSON.parse(body)}catch(_){return body}}return body===undefined?null:body}
async function executeByName(appCid,name,opts={}){
 const policy=allowed(appCid);if(active>=4||locks.has(appCid))throw Error('App busy; retry');locks.add(appCid);active++;
 try{
  const m=await loadManifest(appCid);if(!Object.prototype.hasOwnProperty.call(m.handlers,name))throw Error('No handler: '+name);
  const handlerCid=m.handlers[name],source=readObject(handlerCid,65536),input=bounded({body:inputBody(opts.body),params:opts.params||{}},65536);
  const before=current(appCid),revision=before.revision+1;
  // Pricing is discoverable, but actual settlement is not implemented. Never
  // let a priced handler silently execute via the existing free API.
  const price=Payments.fixedPrice(policy,name);
  if(price!=='0')throw Error('Paid compute is not enabled');
  const authPolicy=policy.authorizedHandlers;
  if(authPolicy!==undefined&&(!authPolicy||typeof authPolicy!=='object'||Array.isArray(authPolicy)))throw Error('Invalid invocation policy');
  const restricted=authPolicy&&Object.prototype.hasOwnProperty.call(authPolicy,name);
  let replay=Auth.liveClaims(before.invocations,Math.floor(Date.now()/1000)), authorization=null;
  if(restricted){
   const result=await Auth.authorize({claim:opts.claim,keys:authPolicy[name],scope:{appCid,handler:name,handlerCid,inputHash:cid(canon(input)),jetId:cfg.jetId},prior:before.invocations});
   replay=result.replay;authorization=result.commitment;
  }
  const writable=(policy.publicWrite===true||restricted===true)&&Array.isArray(policy.writeHandlers)&&policy.writeHandlers.includes(name);
  const r=await executeIsolated(runtime.source,{source,input,state:before.state,writable,logicalTime:revision});
  const state=bounded(r.state,256*1024),out=bounded(r.out,128*1024);
  if(!state||typeof state!=='object'||Array.isArray(state)||(!writable&&canon(state)!==canon(before.state)))throw Error('Invalid state change');
  const unsigned={v:2,appCid,handlerCid,engine:'safescript',runtime:PIN,revision,prevReceiptCid:before.head,inputHash:cid(canon(input)),outputHash:cid(canon(out)),stateRootBefore:cid(canon(before.state)),stateRootAfter:cid(canon(state)),jetId:cfg.jetId||null};
  if(authorization)unsigned.authorization=authorization;
  const receiptCid=cid(canon(unsigned)),signature=await cfg.signFn(canon(unsigned));if(typeof signature!=='string'||!signature)throw Error('Receipt signing failed');
  const receipt={...unsigned,signature};persist(appCid,{state,revision,head:receiptCid,invocations:replay,receipts:before.receipts.concat([{cid:receiptCid,receipt}]).slice(-128)});
  return {receiptCid,receipt,envelope:{v:2,type:'application/json',payload:out,proof:{receiptCid,receipt}}};
 }finally{active--;locks.delete(appCid)}
}
async function quoteByName(appCid,name,opts={}){
 const policy=allowed(appCid),m=await loadManifest(appCid);
 if(!Object.prototype.hasOwnProperty.call(m.handlers,name))throw Error('No handler: '+name);
 const price=Payments.fixedPrice(policy,name),input=bounded({body:inputBody(opts.body),params:opts.params||{}},65536);
 const quote={v:1,type:'safecloud:compute:quote',appCid,handler:name,handlerCid:m.handlers[name],runtime:PIN,jetId:cfg.jetId,inputHash:cid(canon(input)),priceWei:price,settlement:price==='0'?'free':'unavailable',expiresAt:Math.floor(Date.now()/1000)+60,nonce:crypto.randomBytes(16).toString('hex'),limits:{maxOps:100000,maxMemory:4194304,wallMs:3000}};
 const signature=await cfg.signFn(canon(quote));if(typeof signature!=='string'||!signature)throw Error('Quote signing failed');
 return {quote,quoteCid:cid(canon(quote)),signature};
}
function executeByRoute(appCid,method,route,opts){return executeByName(appCid,String(method).toUpperCase()+' '+route,opts)}
function getChainHead(appCid){return current(appCid).head}
function getReceipt(appCid,r){const x=current(appCid).receipts.find(x=>x.cid===r);return x?x.receipt:null}
function walkChain(appCid,limit=100){return current(appCid).receipts.slice(-Math.max(1,Math.min(128,limit))).reverse().map(x=>({...x.receipt,receiptCid:x.cid}))}
module.exports={init,loadManifest,quoteByName,executeByName,executeByRoute,getChainHead,getReceipt,walkChain,_executeIsolated:executeIsolated,_canon:canon,_cid:cid};
