'use strict';
// A separate fixture for the read-only browser widget. It uses the unmodified
// production service worker, encrypted IndexedDB reader and public Jet proof
// routes. The test page receives synthetic ciphertext. It never enrolls an
// account or connects to a Drop storage socket. Use drop-continuity.cjs
// for the authenticated, end-to-end Chromium transfer.
const fs=require('node:fs'),net=require('node:net'),http=require('node:http'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {randomBytes,createCipheriv}=require('node:crypto');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const pw=require('playwright');
const {cluster,until,native}=require('../support/cluster.cjs');
const cid=require('../../classes/Safecloud/RawCID'),S=require('../../classes/Safecloud/DB/Signed');
const engine=process.argv[2],hosts=['north.jet.test','backup.example.test'];
assert(['firefox','webkit'].includes(engine),'Pass firefox or webkit, then optionally --native');
const out=process.env.SAFECLOUD_SCREENSHOT_DIR;
if (out) fs.mkdirSync(out,{recursive:true});
const result={engine,native,account:false};
function encrypted(n){
  const iv=randomBytes(12),g=createCipheriv('aes-256-gcm',randomBytes(32),iv);
  const value=randomBytes(n),ct=Buffer.concat([g.update(value),g.final()]),tag=g.getAuthTag();
  return {cid:cid(S.digest(Buffer.concat([ct,tag]))),iv:iv.toString('base64'),tag:tag.toString('base64'),ciphertext:ct.toString('base64')};
}
const rows=Array.from({length:11},(_,i)=>encrypted(5010+i)).sort((a,b)=>a.cid<b.cid?-1:1);
const size=rows.reduce((n,r)=>n+Buffer.from(r.ciphertext,'base64').length+28,0);
async function ensureSettings(page){
  // The shell is public. Exercise its actual save handler on the user's page
  // without claiming to test a WebAuthn sign-in in these two engines.
  await page.evaluate(()=>DropRecovery.attach());
  await page.waitForFunction(()=>!document.getElementById('handover').hidden &&
    document.getElementById('linkStatus').textContent.includes('supports recovery'),null,{timeout:25000});
  await page.evaluate(()=>document.getElementById('saveRecovery').click());
  await page.waitForFunction(()=>document.getElementById('linkStatus').hasAttribute('data-error')||
    document.getElementById('linkStatus').textContent.includes('Saved.'),null,{timeout:106000});
  const text=await page.locator('#linkStatus').textContent();
  console.log('Save handler',text);
  assert(text.startsWith('Saved.'),text);
  const state=await page.evaluate(async()=>{
    const r=await navigator.serviceWorker.getRegistration('/Drop');
    const names=(await caches.keys()).filter(k=>k.startsWith('safecloud/drop/app/'));
    const all=(await Promise.all(names.map(async k=>(await (await caches.open(k)).keys()).map(o=>new URL(o.url).pathname)))).flat();
    const list=[];
    const dbs=await indexedDB.databases();
    if(dbs.some(db=>db.name==='Safecloud.DropApp.v1')){
      const db=await new Promise((yes,no)=>{
        const req=indexedDB.open('Safecloud.DropApp.v1');
        req.onsuccess=()=>yes(req.result);req.onerror=()=>no(req.error);
      });
      try{
        list.push(...await new Promise((yes,no)=>{
          const req=db.transaction('public').objectStore('public').getAllKeys();
          req.onsuccess=()=>yes(req.result.map(k=>k[1]));req.onerror=()=>no(req.error);
        }));
      }finally{db.close();}
    }
    const merged=[...all,...list];
    const link=await DropLink.settings();
    return {worker:r?.active?.state,controls:!!navigator.serviceWorker.controller,scope:r?.scope===location.origin+'/Drop',
      cacheFiles:all.length,idbFiles:list.length,assets:new Set(merged).size,
      publicOnly:merged.every(k=>k.startsWith('/Safecloud/player/')||['/Drop/recover','/Drop/widget'].includes(k)),
      widget:merged.includes('/Drop/widget'),recovery:merged.includes('/Drop/recover'),permitted:link.allowed.length};
  });
  console.log('Storage',JSON.stringify(state));
  assert(state.assets>20&&state.assets===(state.cacheFiles+state.idbFiles)&&state.widget&&state.recovery&&state.publicOnly&&state.scope&&state.controls);
  assert.equal(state.permitted,0);
  return state;
}
async function seed(a,records){
  // Same field types as tests/roadmap/drop-copy.cjs --reader.
  await a.evaluate(async items=>{
    if(await DropInventory.summary()!==null)throw Error('New inventory expected');
    const db=await new Promise((resolve,reject)=>{
      const r=indexedDB.open('Q.Safecloud.Drops',1);
      r.onupgradeneeded=()=>{
        for(const s of ['chunks','lru','meta'])r.result.createObjectStore(s,{keyPath:s==='meta'?'key':'cid'});
      };
      r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
    });
    try{await new Promise((resolve,reject)=>{
      const tx=db.transaction(['chunks','lru','meta'],'readwrite');
      tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
      tx.objectStore('meta').put({key:'reservationStore',value:'temporary-marker'});
      for(const item of items) {
        const size=28+atob(item.ciphertext).length;
        tx.objectStore('chunks').put({...item,size,storedAt:123,local:'private fixture field'});
        tx.objectStore('lru').put({cid:item.cid,size,leases:[],lastAccessed:123});
      }
    });}finally{db.close();}
  },records);
}
// Standalone test receiver for the public widget. Use challenge-bound proof
// responses from our real local Jet. No access to a secret or user account.
async function receiver(page,source,popup){
  await page.bringToFront();
  await page.evaluate(async({source,popup})=>{
    const L=DropLink,here=location.origin,protocol='safecloud.drop.copy.1';
    const notice=await L.notice();
    if(!notice.sources.includes(source))throw Error('No Jet approval for this source');
    const session=L.nonce();
    const url=source+'/Drop/widget#'+new URLSearchParams({to:here,session});
    const view={events:[],summary:null,records:[],batches:[],finished:false,error:null};
    window.reader=view;
    let peer;
    const consume=async e=>{
      const m=e.data;
      if(e.origin!==source||e.source!==peer||m?.protocol!==protocol||m.session!==session)return;
      view.events.push(m.kind);
      if(m.kind==='challenge'){
        const envelope=await L.proof(source,here,m.nonce);
        await L.verified(envelope,{kind:'proof',key:notice.key,origin:here,from:source,nonce:m.nonce});
        peer.postMessage({protocol,session,kind:'request',envelope,nonce:m.nonce,after:view.records.at(-1)?.cid??null},source);
      }else if(m.kind==='summary')view.summary=m.summary;
      else if(m.kind==='batch'){
        view.records.push(...m.batch.items);
        view.batches.push(m.batch.items.length);
        if(m.batch.done)view.finished=true;
      }
    };
    addEventListener('message',e=>{consume(e).catch(err=>{view.error=err.message;});});
    if(popup){
      const button=document.createElement('button');
      button.textContent='Open saved public reader';
      button.id='fixtureOpen';
      button.onclick=()=>{peer=window.open(url,'_blank','popup,width=620,height=650');};
      document.body.replaceChildren(button);
    }else{
      const frame=document.createElement('iframe');
      frame.id='fixtureFrame';
      frame.title='Saved reader';
      frame.width='620';frame.height='650';
      frame.referrerPolicy='no-referrer';
      frame.setAttribute('allow','storage-access');
      frame.src=url;
      document.body.replaceChildren(frame);
      peer=frame.contentWindow;
    }
  },{source,popup});
}
async function permissions(page,source){
  await receiver(page,source,false);
  const log=()=>page.evaluate(()=>({seen:reader.events.length,kinds:reader.events,error:reader.error,summary:reader.summary,items:reader.records.length}));
  await page.waitForFunction(()=>reader.error||reader.events.includes('gesture')||reader.events.includes('blocked'),null,{timeout:29000});
  const initial=await log();
  assert.equal(initial.error,null);
  if(initial.kinds.includes('gesture')){
    const allow=page.frameLocator('#fixtureFrame').locator('#allowAccess');
    await allow.waitFor({state:'visible'});
    console.log('PASS the original frame offered an explicit storage gesture.');
    await allow.click({timeout:9000});
    await page.waitForFunction(()=>reader.error||reader.events.includes('blocked'),null,{timeout:12500}).catch(()=>{});
  }
  const final=await log();
  assert.equal(final.error,null);
  assert.equal(final.items,0);
  assert.equal(final.summary,null);
  assert(!final.kinds.includes('approval'));
  await page.locator('#fixtureFrame').evaluate(frame=>frame.remove());
  return {gesture:initial.kinds.includes('gesture'),messages:final.kinds,disclosed:final.items};
}
async function transfer(page,source,initial){
  await receiver(page,source,true);
  const spawned=page.waitForEvent('popup',{timeout:19000});
  await page.locator('#fixtureOpen').click({timeout:15000});
  const pane=await spawned;
  try{
    await pane.bringToFront();
    await pane.locator('#allowTarget').waitFor({state:'visible',timeout:30000});
    assert((await pane.locator('#peer').textContent()).includes(new URL(page.url()).origin));
    const pending=await page.evaluate(()=>({records:reader.records.length,summary:reader.summary,approval:reader.events.includes('approval')}));
    assert.deepEqual(pending,{records:0,summary:null,approval:true});
    console.log('PASS offline window waited for confirmation and showed the Jet-approved destination.');
    await pane.setViewportSize({width:620,height:650});
    if (out) await pane.screenshot({path:path.join(out,'consent-'+engine+'.png'),caret:'initial'});
    await pane.locator('#allowTarget').click();
    await page.waitForFunction(()=>reader.error||reader.finished||reader.events.includes('blocked'),null,{timeout:31000});
    const copy=await page.evaluate(()=>reader);
    assert.equal(copy.error,null);
    assert(copy.finished,JSON.stringify(copy.events));
    assert.deepEqual(copy.summary,initial);
    assert.deepEqual(copy.batches,[8,3]);
    assert.deepEqual(copy.records,rows);
    assert.equal(await page.evaluate(()=>DropInventory.summary()),null);
    const original=await pane.evaluate(()=>DropInventory.summary());
    assert.deepEqual(original,initial);
    return {approval:true,summary:copy.summary,batches:copy.batches,exact:true,originalPreserved:true,events:copy.events};
  }catch(e){
    console.log('Pane state',await pane.locator('#readerStatus').textContent({timeout:1700}).catch(()=>'?'));
    console.log('Receiver',await page.evaluate(()=>reader.events));
    throw e;
  }finally{await pane.close().catch(()=>{});}
}
async function restore(ctx,old,target,initial){
  const before=await ctx.newPage();
  await before.goto(old+'/Drop',{waitUntil:'domcontentloaded'});
  const removed=await before.evaluate(async()=>{
    const r=await navigator.serviceWorker.getRegistration('/Drop');
    return !!r && r.scope===location.origin+'/Drop' && await r.unregister();
  });
  assert.equal(removed,true);
  await before.close();
  const a=await ctx.newPage();
  await a.goto(old+'/Drop',{waitUntil:'domcontentloaded'});
  await a.evaluate(()=>DropRecovery.attach());
  await a.waitForFunction(()=>document.getElementById('linkStatus').textContent.includes('Save the recovery page again'));
  const summary=await a.evaluate(async()=>({inventory:await DropInventory.summary(),
    allowed:(await DropLink.settings()).allowed,resave:!document.getElementById('saveRecovery').hidden}));
  assert.deepEqual(summary,{inventory:initial,allowed:[target],resave:true});
  await a.evaluate(()=>document.getElementById('saveRecovery').click());
  await a.waitForFunction(()=>document.getElementById('linkStatus').textContent.startsWith('Saved.'),null,{timeout:105000});
  assert((await a.locator('#linkStatus').textContent()).includes('permissions are unchanged'));
  assert(await a.evaluate(()=>!!navigator.serviceWorker.controller));
  assert.deepEqual(await a.evaluate(async()=>(await DropLink.settings()).allowed),[target]);
  await a.close();
  return {detected:true,resaved:true,approvalPreserved:true};
}
async function clear(page,old,initial){
  await page.goto(old+'/Drop',{waitUntil:'domcontentloaded'});
  await page.evaluate(()=>DropRecovery.attach());
  await page.waitForFunction(()=>!document.getElementById('forgetRecovery').hidden,null,{timeout:20000});
  page.once('dialog',d=>d.accept());
  await page.evaluate(()=>document.getElementById('forgetRecovery').click());
  await page.waitForFunction(()=>document.getElementById('linkStatus').textContent.includes('settings removed'),null,{timeout:19000});
  const remaining=await page.evaluate(async()=>({
    settings:await DropLink.settings(),inventory:await DropInventory.summary(),
    worker:(await navigator.serviceWorker.getRegistrations()).some(r=>r.scope===location.origin+'/Drop'),
    cache:(await caches.keys()).some(k=>k.startsWith('safecloud/drop/app/v1/')),
    files:(await indexedDB.databases()).some(db=>db.name==='Safecloud.DropApp.v1')
  }));
  assert.deepEqual(remaining,{settings:null,inventory:initial,worker:false,cache:false,files:false});
  return {workerRemoved:true,savedPagesRemoved:true,inventoryRetained:true};
}

async function serve(){
  // Local DNS fixture for Playwright. Only two synthetic hostnames and
  // ports, no remote network. Connections always go to the test Jet.
  const c=cluster('sc-local-reader-');
  const clients=new Set(),listeners=new Set();
  let ctx,stopped=false,proxy;
  try {
    const node=await c.create('public');
    const key=path.join(c.dir,'tls.key'),cert=path.join(c.dir,'tls.crt');
    const ca=path.join(c.dir,'ca.pem'),root=path.join(c.dir,'ca-local.key');
    const ext=path.join(c.dir,'ext'),csr=path.join(c.dir,'local.csr');
    const openssl=args=>execFileSync('openssl',args,{cwd:c.dir,stdio:'ignore'});
    openssl(['req','-x509','-nodes','-newkey','rsa:2048','-days','1','-keyout',root,'-out',ca,'-subj','/CN=Temporary Local Safecloud Regression CA','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign']);
    openssl(['req','-new','-nodes','-newkey','rsa:2048','-keyout',key,'-out',csr,'-subj','/CN='+hosts[0]]);
    fs.writeFileSync(ext,'subjectAltName='+hosts.map(h=>'DNS:'+h).join(',')+'\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n');
    openssl(['x509','-req','-days','1','-in',csr,'-CA',ca,'-CAkey',root,'-CAcreateserial','-out',cert,'-extfile',ext]);
    const [old,replacement]=hosts.map(h=>'https://'+h+':'+node.port);
    {
      fs.writeFileSync(path.join(node.cwd,'local/drop-continuity.json'),JSON.stringify({
        origins:[old,replacement],transfers:[{from:old,to:replacement}]
      }),{mode:0o600});
    }
    fs.writeFileSync(path.join(node.cwd,'local/app.json'),JSON.stringify({Q:{node:{https:{key,cert}}},Safecloud:{
      node:{host:'127.0.0.1',port:node.port},storage:{backend:'indexeddb'},swarm:{enabled:false},
      apps:{enabled:false},requirePayment:false,cors:{allowedOrigins:[old,replacement]},
      dropContinuity:{enabled:true,policyFile:true}
    }}));
    const jet=c.processFor('jet',[],node.cwd);
    await until(()=>jet.log.includes('Jet server ready')||jet.child.exitCode!==null,50000);
    assert(jet.child.exitCode===null,'Jet startup failed');
    const names=new Set(hosts.map(h=>h+':'+node.port)),first=hosts[0]+':'+node.port;
    proxy=http.createServer((req,res)=>res.writeHead(404).end());
    proxy.on('connect',(req,client,head)=>{
      if(!names.has(req.url)||(req.url===first&&stopped))return client.destroy();
      const dest=net.connect(node.port,'127.0.0.1');
      const group=req.url===first?listeners:clients;
      const stop=()=>{group.delete(client);group.delete(dest);client.destroy();dest.destroy();};
      for (const s of [client,dest]){s.on('close',stop);s.on('error',stop);group.add(s);}
      dest.once('connect',()=>{
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if(head.length)dest.write(head);
        client.pipe(dest).pipe(client);
      });
    });
    proxy.listen(0,'127.0.0.1'); await once(proxy,'listening');
    const server='http://127.0.0.1:'+proxy.address().port;
    const profile=path.join(c.dir,'profile');
    fs.mkdirSync(profile,{mode:0o700});
    if(engine==='firefox'){
      const sql='sql:'+profile;
      execFileSync('certutil',['-N','-d',sql,'--empty-password']);
      execFileSync('certutil',['-A','-d',sql,'-t','C,,','-n','Temporary local recovery check','-i',ca]);
    }
    const opts={headless:true,serviceWorkers:'allow',proxy:{server},
      ignoreHTTPSErrors:engine==='webkit',viewport:{width:1170,height:800},
      env:{...process.env,SSL_CERT_FILE:ca},
      timeout:65000};
    const errors=[];
    async function launch(){
      const current=await pw[engine].launchPersistentContext(profile,opts);
      result.version=current.browser()?.version()||null;
      current.setDefaultTimeout(45000);
      current.on('page',p=>{
        p.on('pageerror',e=>errors.push(e.message.slice(0,104)));
      });
      return current;
    }
    ctx=await launch();
    const a=await ctx.newPage();
    await a.goto(old+'/Drop',{waitUntil:'domcontentloaded',timeout:37000});
    const capabilities=await a.evaluate(()=>({secure:window.isSecureContext,link:!!window.DropLink,db:!!window.DropInventory,
      worker:!!navigator.serviceWorker,storage:typeof document.requestStorageAccess==='function'}));
    result.capabilities=capabilities;
    console.log('Observed',engine,result.version,JSON.stringify(capabilities));
    assert(capabilities.link&&capabilities.db&&capabilities.worker&&capabilities.secure);
    result.cache=await ensureSettings(a);
    console.log('Saved notice, visible resources',result.cache.assets);
    await seed(a,rows);
    const initial=await a.evaluate(()=>DropInventory.summary());
    assert.deepEqual(initial,{chunks:11,protectedBytes:0,bytes:size});
    let dest=await ctx.newPage();
    await dest.goto(replacement+'/Drop',{waitUntil:'domcontentloaded'});
    const facts=await dest.evaluate(async src=>{
      const v=await DropLink.notice();
      return {hasSource:v.sources.includes(src),inventory:await DropInventory.summary()};
    },old);
    assert.deepEqual(facts,{hasSource:true,inventory:null});
    console.log('PASS distinct actual IndexedDB across two approved HTTPS Jet names.');
    await a.bringToFront();
    await a.locator('h1').first().click({timeout:15000});
    result.framed=await permissions(dest,old);
    console.log('PASS frame disclosed no encrypted inventory before owner approval',JSON.stringify(result.framed));
    await a.close();
    stopped=true;
    for(const client of [...listeners])client.destroy();
    await ctx.close();
    ctx=await launch();
    dest=await ctx.newPage();
    await dest.goto(replacement+'/Drop',{waitUntil:'domcontentloaded'});
    result.reopenedProfile=true;
    console.log('Reopened the persistent test profile in a second browser process.');
    const recovery=await ctx.newPage();
    await recovery.goto(old+'/Drop/recover',{waitUntil:'domcontentloaded'});
    assert(await recovery.evaluate(()=>!!navigator.serviceWorker.controller));
    assert.equal(await recovery.title(),'Browser Drop · Safecloud');
    assert.deepEqual(await recovery.evaluate(()=>DropInventory.summary()),initial);
    console.log('PASS reopened the saved recovery surface with old origin disconnected');
    result.recoveredWhileOffline=true;
    await recovery.close();
    result.peer=await transfer(dest,old,initial);
    console.log('PASS received exactly the allowed ciphertext in two batches from the offline first-party window.');
    stopped=false;
    result.restore=await restore(ctx,old,replacement,initial);
    console.log('PASS offered to restore the removed worker and kept the original copy approval.');
    result.reset=await clear(await ctx.newPage(),old,initial);
    console.log('PASS removed saved pages, worker and approvals without deleting original chunks.');
    assert.deepEqual(errors,[]);
    assert(result.cache.recovery);
    result.ok=true;
    console.log(JSON.stringify(result));
  }finally{
    if(ctx)await ctx.close().catch(()=>{});
    for(const client of [...clients,...listeners])client.destroy();
    if(proxy?.listening){proxy.closeAllConnections();proxy.close();}
    await c.close();
  }
}
serve().catch(e=>{console.error(e);process.exitCode=1;});
