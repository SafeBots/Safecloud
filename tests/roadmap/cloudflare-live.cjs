'use strict';
// Real independent Jet processes and TLS connections; public IP/DNS mapping is
// injected only in this test harness. No public DNS or CA issuance is simulated as live.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),net=require('node:net'),http=require('node:http'),https=require('node:https'),express=require('express');
const P=require('../../classes/Safecloud/Registration/Protocol'),R=require('../../classes/Safecloud/Registration/Registrar'),H=require('../../classes/Safecloud/Registration/Http'),D=require('../../classes/Safecloud/Registration/Cloudflare');
const root=path.resolve(__dirname,'../..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-registration-live-')),children=new Set(),servers=[];
const IP='93.184.216.34',IP2='8.8.4.4',sleep=ms=>new Promise(r=>setTimeout(r,ms));let source=IP,jetPort,reg,proxyPort,browser;
async function wait(fn,ms=25000){const end=Date.now()+ms;while(Date.now()<end){try{const v=await fn();if(v)return v}catch(_){}await sleep(100)}throw Error('Timed out')}
async function listen(s){servers.push(s);await new Promise(r=>s.listen(0,'127.0.0.1',r));return s.address().port}
async function stop(p){if(p.exitCode===null&&p.signalCode===null){const exit=new Promise(r=>p.once('exit',r));p.kill();await Promise.race([exit,sleep(6000).then(()=>p.kill('SIGKILL'))])}children.delete(p)}
function state(d){return JSON.parse(fs.readFileSync(path.join(d,'local/jet-registration/state.json'),'utf8'))}
async function spawnJet(name,mode,registration,base,pin,ca){const d=path.join(dir,name);fs.mkdirSync(path.join(d,'local'),{recursive:true});fs.writeFileSync(path.join(d,'local/app.json'),JSON.stringify({Safecloud:{node:{host:'127.0.0.1',port:0},ui:{mode:'jet'},network:{mode},swarm:{enabled:false},requirePayment:false,storage:{backend:'indexeddb'},jetRegistration:{enabled:mode==='public'&&registration?undefined:registration,registrarUrl:base,registrarKey:pin},jetDirectory:{enabled:true,registrarUrl:base,registrarKey:pin}}}));const fixed=registration&&mode==='public'?await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>r(port))})}):0;if(fixed)jetPort=fixed;const {native}=require('../support/cluster.cjs'),p=cp.spawn(native?path.join(root,'dist/native/safecloud-jet'+(process.platform==='win32'?'.exe':'')):process.execPath,native?['--port',String(fixed)]:[path.join(root,'bin/jet.js'),'--port',String(fixed)],{cwd:d,env:{...process.env,SAFECLOUD_DIR:d,NODE_EXTRA_CA_CERTS:ca},stdio:['ignore','pipe','pipe']});p.output='';children.add(p);p.stdout.on('data',b=>p.output+=b);p.stderr.on('data',b=>p.output+=b);const port=Number(await wait(()=>p.output.match(/Jet listening on 127\.0\.0\.1:(\d+)/)?.[1]));await wait(async()=>{const r=await fetch('http://127.0.0.1:'+port+'/Safecloud/api/status');return r.ok});return {p,d,port,url:'http://127.0.0.1:'+port}}
(async()=>{try{
 const cert=path.join(dir,'cert.pem'),key=path.join(dir,'key.pem');cp.execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,DNS:*.safecloud.network,IP:127.0.0.1'],{stdio:'ignore'});const tls={key:fs.readFileSync(key),cert:fs.readFileSync(cert)};
 const records=new Map(),zone='1'.repeat(32),recordId='2'.repeat(32);let originReady=false,edgeReady=false;
 const backend=D.create({zoneId:zone,token:'local-fixture',request:async(o,body)=>{assert.equal(o.hostname,'api.cloudflare.com');assert.equal(o.headers.Authorization,'Bearer local-fixture');const p=o.path.slice(('/client/v4/zones/'+zone).length);let result;if(!p)result={id:zone,name:P.MANAGED_ZONE};else if(p==='/settings/ssl')result={value:'strict'};else if(o.method==='GET')result=[...records.values()];else if(o.method==='DELETE'){records.clear();result={id:recordId}}else{result={...body,id:recordId};records.set(body.name,result)}return {success:true,result}}});
 const proxy=(req,res)=>{if(req.url==='/fixture-cookie'){res.setHeader('Set-Cookie','__Host-safecloud_operator=fixture; Domain=safecloud.network; Path=/; Secure; HttpOnly; SameSite=Strict');return res.end('fixture')}const upstream=http.request({hostname:'127.0.0.1',port:jetPort,path:req.url,method:req.method,headers:req.headers},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res)});upstream.on('error',()=>{res.statusCode=503;res.end()});req.pipe(upstream)};
 function tlsProxy(){const server=https.createServer(tls,proxy);server.on('upgrade',(req,socket,head)=>{const upstream=http.request({hostname:'127.0.0.1',port:jetPort,path:req.url,method:req.method,headers:req.headers});upstream.on('upgrade',(r,peer,initial)=>{socket.write('HTTP/1.1 '+r.statusCode+' '+r.statusMessage+'\r\n'+Object.entries(r.headers).map(([k,v])=>k+': '+v).join('\r\n')+'\r\n\r\n');if(initial.length)socket.write(initial);if(head.length)peer.write(head);socket.pipe(peer).pipe(socket);socket.on('error',()=>peer.destroy());peer.on('error',()=>socket.destroy());socket.on('close',()=>peer.destroy());peer.on('close',()=>socket.destroy())});upstream.on('error',()=>socket.destroy());upstream.end()});return server}
 proxyPort=await listen(tlsProxy());const edgePort=await listen(tlsProxy());const edgeIP='1.1.1.1';
 reg=R.create({dir:path.join(dir,'registrar'),dnsBackend:backend,sourceAddress:()=>source,probeEndpoint:async(c,h,options={})=>{
  if(h&&options.mode==='origin'&&!originReady)return false;
  if(h&&options.mode==='edge'&&!edgeReady)return false;
  return R.probe(c,h,{...options,resolve:async host=>{const r=records.get(host);return r?[r.proxied?edgeIP:r.content]:[]},request:(o,b,l)=>{assert.equal(o.hostname,options.mode==='edge'?edgeIP:c.ip);assert.equal(o.port,h?443:80);assert([P.PROOF,'/Safecloud/api/status'].includes(o.path));return H.json({...o,hostname:'127.0.0.1',port:h?(options.mode==='edge'?edgePort:proxyPort):jetPort,ca:tls.cert},b,l)}})
 }});const app=express();reg.mount(app,express);const port=await listen(https.createServer(tls,app)),base='https://localhost:'+port;
 let j=await spawnJet('jet','public',true,base,reg.id,cert);
 let p=await wait(()=>{const s=state(j.d);return s.state==='pending'&&s},75000);assert.equal(reg.directory().entries.length,0);assert.equal(records.get(p.hostname).content,IP);assert(P.managedHost(p.hostname));assert.equal(records.get(p.hostname).proxied,false);assert(fs.readFileSync(path.join(j.d,'local/jet-registration/Caddyfile'),'utf8').includes('disable_tlsalpn_challenge'));
 const seed=fs.readFileSync(path.join(j.d,'local/jet-registration/seed'));console.log('HTTP signed proof -> durable DNS reservation; pending not advertised');
 originReady=true;await stop(j.p);j=await spawnJet('jet','public',true,base,reg.id,cert);jetPort=j.port;
 await wait(()=>records.get(p.hostname)?.proxied,75000);assert.equal(reg.directory().entries.length,0);assert.equal(state(j.d).state,'pending');console.log('Origin TLS verified, proxy promoted; still pending without edge proof');edgeReady=true;await stop(j.p);j=await spawnJet('jet','public',true,base,reg.id,cert);jetPort=j.port;const a=await wait(()=>{const s=state(j.d);return s.state==='active'&&s},75000);await assert.rejects(H.json({protocol:'https:',hostname:'127.0.0.1',port:proxyPort,servername:'wrong.example',path:'/Safecloud/api/status',ca:tls.cert}),/Hostname|altnames|certificate/i);assert.equal(a.hostname,p.hostname);assert.deepEqual(fs.readFileSync(path.join(j.d,'local/jet-registration/seed')),seed);assert.equal(reg.directory().entries.length,1);
 const observer=await spawnJet('observer','hybrid',false,base,reg.id,cert);const snap=await wait(async()=>{const r=await fetch(observer.url+'/Safecloud/api/jet-directory');if(r.ok)return r.json()});assert(P.validSnapshot(snap,reg.id));assert.equal(snap.entries[0].hostname,p.hostname);console.log('Actual origin and edge TLS proof/status -> active signed directory cached by independent Jet');
 // Browser TLS is a local SPKI-pinned fixture; no public DNS request is made.
 const {launch}=require('../browser-launcher.cjs'),crypto=require('node:crypto');
 const spki=crypto.createHash('sha256').update(new crypto.X509Certificate(tls.cert).publicKey.export({type:'spki',format:'der'})).digest('base64');
 // Playwright's default headless shell can ignore the host mapping. Use
 // its full Chromium build and verify both local connections explicitly.
 browser=await launch({channel:'chromium',args:[
  '--host-resolver-rules=MAP *.safecloud.network 127.0.0.1',
  '--no-proxy-server','--ignore-certificate-errors-spki-list='+spki
 ]});
 const context=await browser.newContext(),page=await context.newPage();
 async function visitEdge(hostname,route){
  const url='https://'+hostname+':'+edgePort+route;
  const response=await page.goto(url);
  assert.equal(response?.status(),200,'Expected the local HTTPS fixture for '+route);
  assert.equal(response.url(),url);
  const peer=await response.serverAddr();
  assert.equal(peer?.ipAddress,'127.0.0.1');
  assert.equal(peer.port,edgePort);
  return response;
 }
 const sibling=await visitEdge('sibling-fixture.safecloud.network','/fixture-cookie');
 assert.equal(await sibling.text(),'fixture');
 assert(!(await context.cookies()).some(c=>c.name==='__Host-safecloud_operator'));
 await visitEdge(p.hostname,'/Drop');
 assert.equal(await page.evaluate(()=>isSecureContext),true);
 await page.locator('#setup #launch').waitFor({state:'visible'});
 const cdp=await context.newCDPSession(page);
 await cdp.send('WebAuthn.enable');
 await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',ctap2Version:'ctap2_1',
  transport:'internal',hasResidentKey:true,hasUserVerification:true,hasPrf:true,isUserVerified:true,
  automaticPresenceSimulation:true}});
 await page.waitForFunction(()=>!document.querySelector('#launch').disabled);
 await page.locator('#launch').click();
 await page.waitForFunction(()=>document.querySelector('#connection').textContent.includes('Connected'),null,{timeout:90000});
 await wait(async()=>{const x=await (await fetch(j.url+'/Safecloud/api/status')).json();return x.drops>0},30000);
 await context.close();await browser.close();browser=null;
 console.log('Real Chromium HTTPS Drop through fixture edge and WebSocket proxy; sibling Domain cookie rejected');
 console.log('Both browser requests reached the local TLS fixture on its exact port');


 const priv=await spawnJet('private','private',true,base,reg.id,cert);assert.equal((await fetch(priv.url+'/Safecloud/api/jet-directory')).status,404);assert(!fs.existsSync(path.join(priv.d,'local/jet-registration')));assert(!fs.existsSync(path.join(priv.d,'local/jet-directory')));
 const c=reg.challenge(a.jet,'claim',IP);assert.equal((await fetch(j.url+P.PROOF,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(c)})).status,403);console.log('Private network excluded; unsolicited signed challenge rejected');
 await reg.adminRetire(a.jet);assert.equal(reg.directory().entries.length,0);assert.equal(records.size,0);console.log('Administrative retirement removes DNS and directory; no name reuse');
 }finally{if(browser)await browser.close();for(const p of [...children]){if(p.exitCode!==null&&p.exitCode!==0)console.error(p.output);await stop(p)}for(const s of servers){s.closeAllConnections?.();await new Promise(r=>s.close(r))}if(reg)await reg.close();fs.rmSync(dir,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
