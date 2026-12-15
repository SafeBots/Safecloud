'use strict';
// Real independent Jet and desktop Client processes, plus Chromium Drop.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),net=require('node:net');
const root=path.resolve(__dirname,'../..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-pilot-e2e-')),children=new Set();
const {launch}=require('../browser-launcher.cjs');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(fn,ms=45000){const end=Date.now()+ms;while(Date.now()<end){try{const v=await fn();if(v)return v}catch(_){}await sleep(200)}throw Error('Timed out waiting for lifecycle condition')}
async function port(){return new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})})}
const json=async(url,opts)=>{const r=await fetch(url,{...opts,signal:AbortSignal.timeout(4000)});if(!r.ok)throw Error('HTTP '+r.status);return r.json()};
const status=url=>json(url+'/intercloud');
function spawn(name,args,cwd){const bin=process.env.SAFECLOUD_NATIVE==='1'?path.join(root,'dist/native/safecloud-'+name):process.execPath;const cmd=process.env.SAFECLOUD_NATIVE==='1'?args:[path.join(root,'bin',name+'.js'),...args];const p=cp.spawn(bin,cmd,{cwd,env:{...process.env,SAFECLOUD_DIR:cwd},stdio:['ignore','pipe','pipe']});children.add(p);p.output='';p.stdout.on('data',b=>p.output+=b);p.stderr.on('data',b=>p.output+=b);return p}
async function stop(p){if(p.exitCode===null&&p.signalCode===null){p.kill();await Promise.race([new Promise(r=>p.once('exit',r)),sleep(7000).then(()=>p.kill('SIGKILL'))])}children.delete(p)}
function cfg(d,p,peers){fs.mkdirSync(path.join(d,'local'),{recursive:true});fs.writeFileSync(path.join(d,'local/app.json'),JSON.stringify({Safecloud:{ui:{mode:'jet'},node:{host:'127.0.0.1',port:p},requirePayment:false,swarm:{enabled:false},storage:{backend:'indexeddb'},apps:{enabled:false},intercloud:{enabled:true,intervalMs:1700,peers}}}))}
async function jet(d,p,peers){cfg(d,p,peers);const child=spawn('jet',[],d);const url='http://localhost:'+p;try{const s=await wait(async()=>{const x=await status(url);return x.state==='running'?x:null});return {child,url,s}}catch(e){console.error(child.output);throw e}}
async function shot(page,name){if(!process.env.SAFECLOUD_SCREENSHOT_DIR)return;const d=process.env.SAFECLOUD_SCREENSHOT_DIR;fs.mkdirSync(d,{recursive:true});await page.evaluate(()=>document.fonts.ready);await page.screenshot({path:path.join(d,name),fullPage:true,animations:'disabled'})}
(async()=>{let browser;try{
 const P=(await require('../../classes/Safecloud/Intercloud').load()).Pilot,ad=path.join(dir,'a'),bd=path.join(dir,'b'),cd=path.join(dir,'client'),ap=await port(),bp=await port();
 let a=await jet(ad,ap,[]),b=await jet(bd,bp,[]);const ak=a.s.publicKey,bk=b.s.publicKey;
 await stop(a.child);await stop(b.child);
 a=await jet(ad,ap,[{url:'http://localhost:'+bp,publicKey:bk}]);b=await jet(bd,bp,[{url:a.url,publicKey:ak}]);
 assert.equal(a.s.publicKey,ak);assert.equal(b.s.publicKey,bk);
 await wait(async()=>{const [x,y]=await Promise.all([status(a.url),status(b.url)]);return x.verified>0&&y.verified>0&&x.accepted>0&&y.accepted>0});
 console.log('Independent Jets exchanged authenticated canonical observations');
 const extra=await P.createPilot();await stop(a.child);a=await jet(ad,ap,[{url:b.url,publicKey:bk},{publicKey:extra.publicKey}]);
 const challenge=P.nonce(),o=await extra.observe(challenge,a.s.identity,a.s.boot);
 const post=body=>fetch(a.url+'/intercloud/observation',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 let r=await post(o);if(r.status===429||r.status===503){await sleep(400);r=await post(o)}assert.equal(r.status,200);assert.equal(await P.verifyObservation(await r.json(),ak,challenge,extra.id,a.s.boot),true);
 r=await post(o);assert.equal(r.status,409);
 const unknown=await P.createPilot(),bad=await unknown.observe(P.nonce(),a.s.identity,a.s.boot);assert.equal((await post(bad)).status,403);unknown.close();
 const before=(await status(b.url)).verified;await stop(a.child);await wait(async()=>!(await status(b.url)).peers[0].online);
 a=await jet(ad,ap,[{url:b.url,publicKey:bk},{publicKey:extra.publicKey}]);assert.notEqual(a.s.boot,o.boot);assert.equal((await post(o)).status,403);extra.close();
 await wait(async()=>{const x=await status(b.url);return x.peers[0].online&&x.verified>before});console.log('Pinned peer rejection, replay rejection, offline detection and reconnect passed');
 fs.mkdirSync(cd);fs.writeFileSync(path.join(cd,'intercloud-peers.json'),JSON.stringify({enabled:true,intervalMs:1500,peers:[{url:a.url,publicKey:ak}]}));
 const client=spawn('client',['--no-open','--port','0','--data-dir',cd],cd);
 const u=await wait(()=>client.output.match(/Open (http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]{64})/)?.[1]);const origin=new URL(u).origin;
 assert.equal((await fetch(origin+'/api/status')).status,401);
 const auth=await json(origin+'/api/session',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({token:u.split('#')[1]})});
 await wait(async()=>{const x=await json(origin+'/api/status',{headers:{'X-Safecloud-Session':auth.session}});return x.intercloud.verified>0&&x.intercloud.peers[0].online});
 console.log('Desktop Client independently verified a pinned Jet');
 browser=await launch();const context=await browser.newContext(),page=await context.newPage({viewport:{width:1440,height:900}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(u);await page.getByText('Local Client ready.',{exact:false}).waitFor();await page.getByRole('button',{name:'Network',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#intercloudState').textContent.includes('1 verified peers'));await shot(page,'client-network-1440.png');await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await shot(page,'client-network-390.png');
 const [drop]=await Promise.all([context.waitForEvent('page'),page.locator('#pilotDrop').click()]);await drop.setViewportSize({width:1440,height:900});drop.on('pageerror',e=>errors.push(e.message));const cdp=await context.newCDPSession(drop);await cdp.send('WebAuthn.enable');await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',ctap2Version:'ctap2_1',transport:'internal',hasResidentKey:true,hasUserVerification:true,hasPrf:true,isUserVerified:true,automaticPresenceSimulation:true}});
 await drop.waitForURL(a.url+'/Drop');await drop.waitForFunction(()=>!document.querySelector('#launch').disabled);await drop.locator('#launch').click();await drop.locator('#intercloudPilot').waitFor({state:'visible',timeout:100000});await drop.locator('#pilotPrepare').click();await drop.locator('#pilotSetup').waitFor({state:'visible',timeout:30000});const browserKey=await drop.locator('#pilotKey').inputValue();assert.equal(browserKey.length,3904);
 await drop.locator('#pilotPin').fill(ak);await drop.locator('#pilotStart').click();await drop.waitForFunction(()=>document.querySelector('#pilotStatus').textContent.includes('Not verified'));
 await stop(a.child);a=await jet(ad,ap,[{url:b.url,publicKey:bk},{publicKey:browserKey}]);
 await drop.waitForFunction(()=>document.querySelector('#pilotStatus').textContent.includes('Verified exchange'),null,{timeout:60000});const browserId=P.pin(browserKey).id;await wait(async()=>(await status(a.url)).peers.some(p=>p.id===browserId&&p.online));
 await shot(drop,'drop-pilot-1440.png');await drop.setViewportSize({width:390,height:844});assert.ok(await drop.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await shot(drop,'drop-pilot-390.png');
 await drop.locator('#pilotStop').click();assert.equal(await drop.locator('#pilotStatus').textContent(),'Not participating');assert.deepEqual(errors,[]);
 console.log('Real Chromium Drop: PRF registration, explicit watcher enrollment, pinned exchange, reconnect, stop and responsive UI passed');
 }finally{if(browser)await browser.close();for(const p of [...children]){if(p.exitCode!==null&&p.exitCode!==0)console.error(p.output);await stop(p)}fs.rmSync(dir,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
