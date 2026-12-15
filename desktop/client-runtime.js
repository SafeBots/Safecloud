'use strict';
// Consumer-only loopback service. No Jet routes, sockets, keys or agent privileges.
const fs=require('node:fs'), fsp=fs.promises, path=require('node:path'), os=require('node:os');
const http=require('node:http'), crypto=require('node:crypto'), cp=require('node:child_process'), sea=require('node:sea');
const version=require('../package.json').version;
const Bootstrap=require('../classes/Safecloud/NetworkBootstrap');
const MAX=32*1024*1024, HOST='127.0.0.1';
const rand=()=>crypto.randomBytes(32).toString('hex');
function defaultDir(){return process.platform==='darwin'?path.join(os.homedir(),'Library','Application Support','Safecloud'):process.platform==='win32'?path.join(process.env.LOCALAPPDATA||os.homedir(),'Safecloud'):path.join(process.env.XDG_DATA_HOME||path.join(os.homedir(),'.local','share'),'safecloud')}
function safeDir(d){fs.mkdirSync(d,{recursive:true,mode:0o700});const s=fs.lstatSync(d);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Unsafe data directory');if(process.platform!=='win32')fs.chmodSync(d,0o700)}
function equal(a,b){return typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b))}
function launchBrowser(url) {
 const win = process.platform === 'win32';
 const cmd = process.platform === 'darwin' ? '/usr/bin/open' : win
   ? path.join(process.env.SystemRoot || 'C:\\Windows','System32','rundll32.exe') : 'xdg-open';
 const child = cp.spawn(cmd, win ? ['url.dll,FileProtocolHandler',url] : [url],
   {stdio:'ignore',windowsHide:true,detached:true});
 // Never put a login URL in a launcher log. An explicit terminal re-launch
 // with --no-open can retrieve it from a verified instance.
 const failed = () => console.error('[Safecloud Client] Cannot open the browser. Re-run safecloud-client --no-open in a terminal for your private link.');
 child.once('error',failed);
 child.once('exit',code => { if (code !== 0) failed(); });
 child.unref();
}
function asset(name){if(sea.isSea())return Buffer.from(sea.getAsset('web/desktop/'+name));return fs.readFileSync(path.join(__dirname,'../web/desktop',name))}
function readBody(req,max){return new Promise((resolve,reject)=>{let n=0,parts=[];req.on('data',b=>{n+=b.length;if(n>max){reject(Object.assign(Error('Request too large'),{status:413}));req.destroy()}else parts.push(b)});req.on('end',()=>resolve(Buffer.concat(parts)));req.on('error',reject)})}
function json(res,code,value){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value))}
function send(res,code,body,type='text/plain; charset=utf-8'){res.writeHead(code,{'Content-Type':type});res.end(body)}
function childSpec(){const exe=process.platform==='win32'?'safecloud-jet.exe':'safecloud-jet';if(sea.isSea())return {command:path.join(path.dirname(process.execPath),exe),args:[]};return {command:process.execPath,args:[path.resolve(__dirname,'../bin/jet.js')]}}
async function start(options={}){
 const dir=path.resolve(options.dir||defaultDir());safeDir(dir);const vault=path.join(dir,'backups');safeDir(vault);
 const archiveVolumes=new (require('./ArchiveVolumes').ArchiveVolumes)(vault,options);
 // Fixed loopback port makes browser storage stable; if occupied, fail closed unless a verified instance exists.
 const port=options.port===undefined?17643:options.port;const token=rand(),session=rand(),instance=rand();
 let backupBusy=false;let origin,jet=null,jetURL=null,jetManager=null,jetError=null,jetPending=false,jetClosing=null,stopping=false,network={state:'idle',url:null,checkedAt:null};
 const shutdown=new AbortController();
 const privatePath=path.join(dir,'private-network.json');
 const privateOnly=fs.existsSync(privatePath);
 if(privateOnly){
     const profile=JSON.parse(require('../classes/Safecloud/DB/DurableFile').read(privatePath,16384));
     if(!require('../classes/Safecloud/DB/Signed').exact(profile,['networkId','jets'])||
         typeof profile.networkId!=='string'||!/^private:[a-z0-9][a-z0-9._-]{2,79}$/.test(profile.networkId)||
         !Array.isArray(profile.jets)||!profile.jets.length)
         throw Error('Expected a private group name and an ordered list of Jet origins in private-network.json.');
     Bootstrap.init({mode:'private',networkId:profile.networkId,privateJetUrls:profile.jets});
 }else Bootstrap.init({mode:'public'});
 const profile={privateOnly,networkId:Bootstrap.networkId()};
 const directory=new (require('./PeerDirectory'))(dir,privateOnly);
 let author;
 const applications=new (require('./Applications').Applications)(dir);
 const drop=new (require('./LocalDrop').LocalDrop)(dir,childSpec());
 const configFile=path.join(dir,'intercloud-peers.json');let icConfig={};
 if(!privateOnly&&fs.existsSync(configFile))icConfig=JSON.parse(fs.readFileSync(configFile,'utf8'));
 const intercloud=require('../classes/Safecloud/Intercloud/lifecycle').createLifecycle(icConfig,dir,'client');
 const stateFile=path.join(dir,'desktop-instance.json');const bootstrap=Bootstrap.getJetList().map(x=>x.url);
 let networkBusy=false;const doFetch=options.fetch||fetch;
 async function discover(){if(networkBusy||stopping)return;networkBusy=true;network={state:'checking',url:null,checkedAt:null};try{for(const url of bootstrap){if(stopping)break;try{let r=await doFetch(url+'/Safecloud/api/status',{redirect:'error',signal:AbortSignal.any([shutdown.signal,AbortSignal.timeout(2500)])});if(r.status===404)r=await doFetch(url+'/Safecloud/health',{redirect:'error',signal:AbortSignal.any([shutdown.signal,AbortSignal.timeout(2500)])});if(!r.ok||Number(r.headers.get('content-length')||0)>65536)continue;const reader=r.body.getReader();let n=0,parts=[];while(true){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>65536){await reader.cancel();throw Error('Health response too large')}parts.push(Buffer.from(value))}const data=JSON.parse(Buffer.concat(parts).toString());if(data.ok===true||data.online===true){network={state:'reachable',url,checkedAt:Date.now()};return}}catch(_){}}network={state:'offline',url:null,checkedAt:Date.now()}}finally{networkBusy=false}}
 function state(){return {version,network,profile,bootstrap,directory:directory.status(),apps:applications.summary(),drop:drop.status(),jet:{state:jetClosing?'stopping':jetPending?'starting':jetURL?'running':jetError?'error':'disabled',url:jetURL,error:jetError,canManage:!!jetManager && !!jetURL},intercloud:intercloud.status(),backupLimit:MAX-1024}}
 function auth(req){return equal(req.headers['x-safecloud-session'],session)}
 function sameOrigin(req){return req.headers.origin===origin&&(!req.headers['sec-fetch-site']||req.headers['sec-fetch-site']==='same-origin')}
 function local(req){return req.socket.remoteAddress===HOST&&req.headers.host===new URL(origin).host&&!Object.keys(req.headers).some(k=>/^(forwarded$|x-forwarded-|x-real-ip$|cf-|via$)/i.test(k))}
 function stopJet(){
   if(jetClosing)return jetClosing;
   const p=jet;
   jetManager=null;jetURL=null;jetPending=false;jet=null;
   jetClosing=(async()=>{
     await drop.stop();
     if(!p||p.pid===undefined||p.exitCode!==null||p.signalCode!==null)return;
     const done=new Promise(r=>p.once('exit',r));
     p.kill();
     const timer=setTimeout(()=>{try{p.kill('SIGKILL')}catch(_){}},3000);
     try{await done}finally{clearTimeout(timer)}
   })().finally(()=>{jetClosing=null});
   return jetClosing;
 }
 async function startJet(){if(jet||jetPending||jetClosing||stopping)return;jetPending=true;jetError=null;try{
   const jd=path.join(dir,'optional-jet');safeDir(jd);safeDir(path.join(jd,'local'));
   // A new HTTP port would create a new browser origin and leave this
   // profile's IndexedDB inventory and reservations behind.
   const saved=path.join(jd,'browser-origin.json');
   let browserPort=0;
   if(fs.existsSync(saved)){
       browserPort=JSON.parse(fs.readFileSync(saved,'utf8')).port;
       if(!Number.isInteger(browserPort)||browserPort<1024||browserPort>65535)
           throw Error('Invalid saved Jet browser port.');
   }
   const cfg=path.join(jd,'desktop-jet.json');fs.writeFileSync(cfg,JSON.stringify({Safecloud:{ui:{mode:'jet'},node:{host:HOST,port:browserPort},requirePayment:false,dbTrack:{enabled:true},swarm:{enabled:false},rights:{enabled:false},apps:{enabled:false},cors:{allowedOrigins:[]},storage:{backend:'indexeddb'}}}),{mode:0o600});
   const spec=options.jetSpec||childSpec();const env={};
   for(const k of ['PATH','SystemRoot','WINDIR','TMPDIR','TMP','TEMP','HOME','USERPROFILE','LANG'])
       if(process.env[k])env[k]=process.env[k];
   env.SAFECLOUD_DESKTOP_CHILD='1';env.HOME=env.USERPROFILE=jd;
   env.SAFECLOUD_DIR=jd;env.SAFECLOUD_CONFIG=cfg;
   const p=cp.spawn(spec.command,[...spec.args,'--port',String(browserPort),'--manage'],{cwd:jd,env,stdio:['ignore','pipe','pipe','ipc'],windowsHide:true});jet=p;
   p.on('message',m=>{
       if(jet===p && m?.type==='jetManager' && typeof m.url==='string'
          && /^http:\/\/127\.0\.0\.1:\d+\/#[A-Za-z0-9_-]{43}$/.test(m.url)) jetManager=m.url;
   });
   let output='',found=null;const absorb=b=>{output=(output+b.toString()).slice(-8192);const m=/Jet listening on 127\.0\.0\.1:(\d+)/.exec(output);if(m)found='http://127.0.0.1:'+m[1]};p.stdout.on('data',absorb);p.stderr.on('data',absorb);
   p.once('error',e=>{if(jet===p){jet=null;jetPending=false;jetError=e.message}});p.once('exit',(code)=>{if(jet===p){jet=null;jetManager=null;jetURL=null;jetPending=false;jetError='Jet exited ('+code+').'+(browserPort?' Check that local port '+browserPort+' is available.':'');void drop.stop()}});
   for(let i=0;i<100&&jet===p&&!stopping;i++){
       if(found){
           let online=false;
           try{
               const r=await fetch(found+'/Safecloud/api/status',{signal:AbortSignal.timeout(800),redirect:'error'});
               online=r.ok&&(await r.json()).online===true;
           }catch(_){}
           if(online&&jet===p&&!stopping){
               const port=Number(new URL(found).port);
               if(browserPort!==0&&browserPort!==port){await stopJet();throw Error('The Jet changed its saved port.');}
               if(!browserPort){
                   try{require('../classes/Safecloud/OperatorFile').save(saved,{port});}
                   catch(_){await stopJet();throw Error('Could not save the Jet browser address.');}
               }
               jetURL=found;jetPending=false;return;
           }
       }
       await new Promise(r=>setTimeout(r,150));
   }
   if(jet===p){await stopJet();jetError='Jet did not become healthy. See the headless Jet installation guide.'}
 }catch(e){jetPending=false;jetError=e.message}}
 const server=http.createServer(async(req,res)=>{try{
   res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
   if(stopping)return send(res,503,'Closing');
   if(!local(req))return send(res,403,'Invalid local host');const u=new URL(req.url,origin),p=u.pathname,m=req.method;
   if(p==='/'&&m==='GET')return send(res,200,asset('index.html'),'text/html; charset=utf-8');
   if(['/client.js','/snapshot.js','/authors.js','/reserved.js'].includes(p)&&m==='GET')return send(res,200,asset(p.slice(1)),'application/javascript; charset=utf-8');
   if(['/archive/codec.js','/archive/keys.js','/archive/sync.js','/archive/network.js','/archive/storage.js','/archive/ui.js','/archive/archive.css'].includes(p)&&m==='GET'){
       const body=sea.isSea()?Buffer.from(sea.getAsset('web'+p)):fs.readFileSync(path.join(__dirname,'../web',p));
       return send(res,200,body,p.endsWith('.css')?'text/css; charset=utf-8':'application/javascript; charset=utf-8');
   }
   if(p==='/inter.woff2'&&m==='GET')return send(res,200,sea.isSea()?Buffer.from(sea.getAsset('web/developers/fonts/inter.woff2')):fs.readFileSync(path.join(__dirname,'../web/developers/fonts/inter.woff2')),'font/woff2');
   if(p==='/client.css'&&m==='GET')return send(res,200,asset('client.css'),'text/css; charset=utf-8');
   if(p==='/api/session'&&m==='POST'){if(!sameOrigin(req))return json(res,403,{error:'Origin denied'});const b=JSON.parse((await readBody(req,2048)).toString());if(!equal(b.token,token))return json(res,401,{error:'Open Safecloud from the desktop launcher'});return json(res,200,{session})}
   if(p==='/internal/instance'&&m==='POST'){const challenge=req.headers['x-safecloud-challenge'];if(typeof challenge!=='string'||!/^[a-f0-9]{64}$/.test(challenge))return json(res,403,{error:'Denied'});const proof=req.headers['x-safecloud-proof'];if(!equal(proof,crypto.createHmac('sha256',instance).update('request:'+challenge).digest('hex')))return json(res,403,{error:'Denied'});const url=origin+'/#'+token;return json(res,200,{url,proof:crypto.createHmac('sha256',instance).update('response:'+challenge+':'+url).digest('hex')})}
   if(!auth(req))return json(res,401,{error:'Launch Safecloud to authorize this browser'});
   if(m!=='GET'&&!sameOrigin(req))return json(res,403,{error:'Origin denied'});
   if(p.startsWith('/api/archive-jet/')&&m==='POST'){
       if(req.headers['content-type']!=='application/json')return json(res,415,{error:'JSON required'});
       const op=p.slice('/api/archive-jet/'.length);
       const b=JSON.parse((await readBody(req,op==='part'?384*1024:16384)).toString());
       return json(res,200,await require('./ArchiveJet').request(op,b,shutdown.signal));
   }
   if(p==='/api/archives'||p.startsWith('/api/archives/')){
       return await archiveVolumes.request(req,res,u,{readBody,json,send});
   }
   if(p==='/api/status'&&m==='GET')return json(res,200,state());
   if(p==='/api/directory'&&m==='POST'){await directory.refresh();return json(res,200,state())}
   if(p==='/api/network/check'&&m==='POST'){void discover();return json(res,202,state())}
   if(p==='/api/jet/manage'&&m==='POST'){
       if(!jetURL||!jetManager)return json(res,409,{error:'Start the local Jet first.'});
       return json(res,200,{url:jetManager});
   }
   if(p==='/api/jet/start'&&m==='POST'){void startJet();return json(res,202,state())}
   if(p==='/api/jet/stop'&&m==='POST'){await stopJet();jetError=null;return json(res,200,state())}
   if(p==='/api/drop/start'&&m==='POST'){await drop.start(jetURL);return json(res,200,state())}
   if(p==='/api/drop/stop'&&m==='POST'){await drop.stop();return json(res,200,state())}
   if(p.startsWith('/api/author/') && m==='POST'){
       if(req.headers['content-type']!=='application/json')return json(res,415,{error:'JSON required'});
       const op=p.slice('/api/author/'.length);
       const b=JSON.parse((await readBody(req,op==='store'?400*1024:16384)).toString());
       if(!['list','issue','history','revoke','authorize','redeem','reservation','store','retrieve'].includes(op))return json(res,404,{error:'Unknown author operation.'});
       author ||= require('../classes/Safecloud/AuthorLicenses').open(path.join(dir,'author'));
       if(op==='store'||op==='retrieve'){
           const transfer=require('./ReservedStorage').transfer;
           return json(res,200,await transfer(op,b,author,shutdown.signal));
       }
       if(op==='list')return json(res,200,author.list());
       if(op==='reservation')return json(res,201,{request:author.reservation(b)});
       if(op==='issue')return json(res,201,author.issue(b));
       if(op==='history')return json(res,200,{permits:author.history(b.id)});
       if(op==='revoke')return json(res,200,author.revoke(b.id));
       if(op==='authorize')return json(res,201,{permit:author.authorize(b)});
       return json(res,200,author.redeem(b.permit,b.resource));
   }
   const action=/^\/api\/apps\/(tally|pocket)\/(open|stop|revoke|verify)$/.exec(p);
   if(action&&m==='POST'){
       if(req.headers['content-type']!=='application/json')return json(res,415,{error:'JSON required'});
       const input=JSON.parse((await readBody(req,2048)).toString());
       const result=await applications.command(action[1],action[2],input);
       return json(res,200,result);
   }
   if(p==='/api/quit'&&m==='POST'){json(res,200,{ok:true});setImmediate(()=>void close());return}
   if(p==='/api/backups'&&m==='GET'){const entries=(await fsp.readdir(vault,{withFileTypes:true})).filter(x=>x.isFile()&&/^[a-f0-9]{32}\.scbackup$/.test(x.name));const list=await Promise.all(entries.map(async e=>{const s=await fsp.stat(path.join(vault,e.name));return{id:e.name.slice(0,32),bytes:s.size,created:s.mtimeMs}}));return json(res,200,{backups:list.sort((a,b)=>b.created-a.created)})}
   if(p==='/api/backups'&&m==='POST'){if(req.headers['content-type']!=='application/octet-stream')return json(res,415,{error:'Encrypted backup required'});if(backupBusy)return json(res,429,{error:'A snapshot is already being saved'});backupBusy=true;try{const b=await readBody(req,MAX);if(b.length<56||b.subarray(0,8).toString()!=='SCBACK01')return json(res,400,{error:'Invalid encrypted backup'});const id=crypto.randomBytes(16).toString('hex');const file=path.join(vault,id+'.scbackup');const temp=file+'.tmp';const handle=await fsp.open(temp,'wx',0o600);try{await handle.writeFile(b);await handle.sync();await handle.close();await fsp.rename(temp,file)}catch(e){await handle.close().catch(()=>{});await fsp.unlink(temp).catch(()=>{});throw e}return json(res,201,{id,bytes:b.length})}finally{backupBusy=false}}
   const match=/^\/api\/backups\/([a-f0-9]{32})$/.exec(p);if(match&&m==='GET'){const file=path.join(vault,match[1]+'.scbackup');const s=await fsp.lstat(file);if(!s.isFile()||s.isSymbolicLink()||s.size>MAX)return json(res,404,{error:'Backup unavailable'});return send(res,200,await fsp.readFile(file),'application/octet-stream')}
   return json(res,404,{error:'Not found'});
 }catch(e){if(!res.headersSent&&!res.destroyed)json(res,e.status|| (e.code==='ENOENT'?404:400),{error:e.code==='ENOENT'?'Not found':e.message})}});
 server.requestTimeout=30000;server.headersTimeout=10000;server.maxHeadersCount=60;
 async function close(){if(stopping)return;stopping=true;author?.close();shutdown.abort();intercloud.close();clearInterval(poll);
 await Promise.allSettled([stopJet(),applications.close(),archiveVolumes.close()]);await new Promise(r=>{server.close(r);server.closeAllConnections()});try{const x=JSON.parse(fs.readFileSync(stateFile,'utf8'));if(x.instance===instance)fs.unlinkSync(stateFile)}catch(_){}if(options.onClose)options.onClose()}
 // The OS listening socket is the single-instance lock. Never trust a stale state file without a secret challenge.
 try{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,HOST,resolve)})}catch(e){if(e.code==='EADDRINUSE'){try{const s=JSON.parse(fs.readFileSync(stateFile,'utf8'));if(s.port!==port||!/^[a-f0-9]{64}$/.test(s.instance))throw Error();const challenge=rand(),proof=crypto.createHmac('sha256',s.instance).update('request:'+challenge).digest('hex');const r=await fetch('http://'+HOST+':'+port+'/internal/instance',{method:'POST',headers:{'X-Safecloud-Challenge':challenge,'X-Safecloud-Proof':proof},redirect:'error',signal:AbortSignal.timeout(1500)});const x=await r.json();if(!r.ok||!new RegExp('^http://127\\.0\\.0\\.1:'+port+'/#'+ '[a-f0-9]{64}$').test(x.url)||!equal(x.proof,crypto.createHmac('sha256',s.instance).update('response:'+challenge+':'+x.url).digest('hex')))throw Error();if(!options.noOpen)(options.open||launchBrowser)(x.url);return {existing:true,url:x.url}}catch(_){throw Error('Safecloud port '+port+' is occupied by an unverified process; no browser was opened.')}}throw e}
 origin='http://'+HOST+':'+server.address().port;const temp=stateFile+'.'+instance+'.tmp';try{fs.writeFileSync(temp,JSON.stringify({port:server.address().port,instance}),{mode:0o600,flag:'wx'});fs.renameSync(temp,stateFile)}catch(e){server.close();throw e}
 // A fresh desktop opening is local. Only an explicit check or --discover
 // sends a reachability request to the selected profile's bootstrap hosts.
 let poll;
 if(options.discover===true){poll=setInterval(()=>void discover(),60000);poll.unref();void discover();}
 void intercloud.start();
 const url=origin+'/#'+token;console.log('[Safecloud Client] Ready on '+origin);if(!options.noOpen)(options.open||launchBrowser)(url);
 return {url,origin,close,server};
}
module.exports={start,defaultDir,launchBrowser};
