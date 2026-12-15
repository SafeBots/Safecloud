'use strict';
// Local-only browser test. The original HTTPS listener is physically
// stopped while the other two names continue to reach the same Jet.
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {createHash,createPublicKey,randomBytes,createCipheriv}=require('node:crypto');
const {once}=require('node:events');
const net=require('node:net'),fs=require('node:fs'),path=require('node:path');
const {cluster,until,native}=require('../support/cluster.cjs');
const {chromium}=require('playwright');
// Playwright 1.58 explicitly disables partitioning by default. Preserve the
// browser's normal site boundaries here. Exercise the actual framed gesture.
function launch(options) {
    const lib=path.dirname(require.resolve('playwright-core/package.json'));
    const {chromiumSwitches}=require(path.join(lib,'lib/server/chromium/chromiumSwitches.js'));
    const flag=chromiumSwitches(false,'chromium',false)
        .find(s=>s.startsWith('--disable-features=')&&s.includes('ThirdPartyStoragePartitioning'));
    return chromium.launch({
        ...options, headless:true,
        ...(process.env.SAFECLOUD_CHROMIUM?{executablePath:process.env.SAFECLOUD_CHROMIUM}:{}),
        ignoreDefaultArgs:flag?[flag]:[],
        args:[...options.args,...(flag?[flag.replace(/,ThirdPartyStoragePartitioning\b/,'')]:[])]
    });
}
const cid=require('../../classes/Safecloud/RawCID');
const S=require('../../classes/Safecloud/DB/Signed');
const shots=process.env.SAFECLOUD_SCREENSHOT_DIR;
const hosts=['north.jet.test','south.jet.test','backup.example.test'];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function front(port) {
    const sockets=new Set();
    const server=net.createServer(browser=>{
        const jet=net.connect(port,'127.0.0.1');
        for(const s of [browser,jet]){
            sockets.add(s);
            s.on('error',()=>s.destroy());
            s.on('close',()=>{sockets.delete(s);browser.destroy();jet.destroy();});
        }
        browser.pipe(jet).pipe(browser);
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    return {port:server.address().port,close:async()=>{
        if (!server.listening) return;
        const closed=once(server,'close');
        server.close();
        for(const socket of sockets) socket.destroy();
        await closed;
    }};
}
async function capture(page,name,width=1440,height=980,selector=null) {
    await page.setViewportSize({width,height});
    await page.evaluate(()=>document.fonts.ready);
    if (selector) await page.locator(selector).evaluate(e=>e.scrollIntoView({block:'center'}));
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+' layout at '+width);
    if (!shots) return;
    fs.mkdirSync(shots,{recursive:true});
    await page.screenshot({path:path.join(shots,'continuity-'+name+'-'+width+'.png'),animations:'disabled'});
}
function encrypted(n) {
    const iv=randomBytes(12);
    const g=createCipheriv('aes-256-gcm',randomBytes(32),iv);
    const ct=Buffer.concat([g.update(randomBytes(n)),g.final()]);
    const tag=g.getAuthTag();
    return {cid:cid(S.digest(Buffer.concat([ct,tag]))),iv:iv.toString('base64'),
        tag:tag.toString('base64'),ciphertext:ct.toString('base64')};
}
async function main(){
    const lab=cluster('sc-continuity-'), pages=[], errors=[];
    let origin, browser;
    try {
        const node=await lab.create('jet');
        origin=await front(node.port);
        const key=path.join(lab.dir,'test.key'),cert=path.join(lab.dir,'test.crt');
        execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-days','1','-nodes',
            '-keyout',key,'-out',cert,'-subj','/CN='+hosts[0],
            '-addext','subjectAltName='+hosts.map(h=>'DNS:'+h).join(',')],{stdio:'ignore'});
        const pin=createHash('sha256').update(createPublicKey(fs.readFileSync(cert)).export({type:'spki',format:'der'})).digest('base64');
        const origins=hosts.map((h,i)=>'https://'+h+':'+(i?node.port:origin.port));
        const [old,replacement,other]=origins;
        const policy=(transfers,retired=false)=>{
            fs.writeFileSync(path.join(node.cwd,'local/drop-continuity.json'),JSON.stringify({
                origins:retired?origins.slice(1):origins,transfers:transfers.map(to=>({from:old,to})),
                ...(retired?{retiredSources:[old]}:{})
            }),{mode:0o600});
        };
        policy([]);
        fs.writeFileSync(path.join(node.cwd,'local/app.json'),JSON.stringify({Q:{node:{https:{key,cert}}},Safecloud:{
            node:{host:'127.0.0.1',port:node.port},storage:{backend:'indexeddb'},swarm:{enabled:false},
            apps:{enabled:false},requirePayment:false,cors:{allowedOrigins:origins},
            dropContinuity:{enabled:true,policyFile:true}
        }}));
        const jet=lab.processFor('jet',[],node.cwd);
        await until(()=>jet.log.includes('Jet server ready')||jet.child.exitCode!==null);
        assert(jet.child.exitCode===null,'Jet startup failed');
        browser=await launch({channel:'chromium',args:['--no-proxy-server','--ignore-certificate-errors-spki-list='+pin,
            '--host-resolver-rules='+hosts.map(h=>'MAP '+h+' 127.0.0.1').join(', ')]});
        const ctx=await browser.newContext({reducedMotion:'reduce'});
        ctx.on('page',page=>{
            pages.push(page);
            page.setDefaultTimeout(12000);
            page.on('pageerror',err=>errors.push(err.message.slice(0,140)));
            if (process.env.SC_DEBUG_DROP) page.on('console',msg=>{
                if (['warning','error'].includes(msg.type())) console.log('browser',msg.text().split('?')[0].slice(0,159));
            });
        });
        if (process.env.SC_DEBUG_DROP) {
            ctx.on('requestfailed',req=>console.log('Failed request',new URL(req.url()).pathname,req.failure()?.errorText));
            ctx.on('response',r=>{if (r.status()>=400)console.log('HTTP',r.status(),new URL(r.url()).pathname);});
            ctx.on('serviceworker',s=>s.on('console',m=>console.log('worker',m.text().slice(0,133))));
        }
        async function tab(base) {
            const p=await ctx.newPage();
            const auth=await ctx.newCDPSession(p);
            await auth.send('WebAuthn.enable');
            await auth.send('WebAuthn.addVirtualAuthenticator',{options:{
                protocol:'ctap2',ctap2Version:'ctap2_1',transport:'internal',hasResidentKey:true,
                hasUserVerification:true,hasPrf:true,isUserVerified:true,automaticPresenceSimulation:true
            }});
            await p.goto(base+'/drop');
            assert.equal(p.url(),base+'/Drop');
            return p;
        }
        const summary=p=>p.evaluate(()=>DropInventory.summary(indexedDB));
        async function enroll(p) {
            await p.bringToFront();
            await p.waitForFunction(()=>!document.getElementById('launch').disabled);
            await p.selectOption('#storageUnit','MiB');
            await p.fill('#quota','6');
            await p.click('#launch');
            await p.locator('#live').waitFor({timeout:35000});
            await p.locator('#handover').waitFor();
            if (await p.locator('#saveRecovery').isVisible()) {
                await p.click('#saveRecovery');
                await p.waitForFunction(()=>!document.getElementById('copyOptions').hidden ||
                    document.getElementById('linkStatus').hasAttribute('data-error'),null,{timeout:95000});
                assert(!await p.locator('#copyOptions').isHidden(),await p.locator('#linkStatus').textContent());
            }
            assert(await p.evaluate(()=>!!navigator.serviceWorker.controller));
        }
        const row=(p,origin)=>p.locator('#inboundCopies .address-row').filter({hasText:origin});
        const allow=(p,target)=>p.locator('#allowedTargets .address-row').filter({hasText:target}).locator('button').click();
        const a=await tab(old);
        assert.equal(await summary(a),null);
        await enroll(a);
        const cached=await a.evaluate(async()=>{
            const r=await navigator.serviceWorker.getRegistration('/Drop');
            const list=await Promise.all((await caches.keys()).map(async n=>(await (await caches.open(n)).keys()).map(r=>new URL(r.url).pathname)));
            return {scope:r.scope,urls:list.flat()};
        });
        assert.equal(cached.scope,old+'/Drop');
        assert(cached.urls.includes('/Drop/recover') && cached.urls.includes('/Drop/widget'));
        assert(cached.urls.every(uri=>uri.startsWith('/Safecloud/player/')||uri==='/Drop/recover'||uri==='/Drop/widget'));
        console.log('PASS saved and verified',cached.urls.length,'public application resources with a narrow worker scope');
        const data=Array.from({length:20},(_,i)=>encrypted(48700+i*61));
        const response=await a.evaluate(chunks=>Q.Safecloud.Drops.put(chunks),data);
        assert.equal(response.results.filter(x=>x.stored).length,20);
        const saved=await summary(a);
        const id=await a.evaluate(async()=>(await Q.Safecloud.Drops.getStats()).dropId);
        assert.equal(saved.chunks,20);
        await allow(a,replacement);
        // The second address will need explicit approval in the source window.
        await capture(a,'addresses',1440,1020,'#handover');
        await capture(a,'addresses',390,844,'#allowedTargets');
        console.log('PASS saved',saved.bytes,'encrypted bytes, approved a destination locally');
        await a.click('#stop');
        await a.locator('#setup').waitFor();
        const b=await tab(replacement);
        assert.equal(await summary(b),null);
        await enroll(b);
        assert.equal((await summary(b)).chunks,0);
        assert.notEqual(await b.evaluate(async()=>(await Q.Safecloud.Drops.getStats()).dropId),id);
        const incoming=row(b,old);
        await incoming.getByText('Copy when available',{exact:true}).click();
        await incoming.getByText(/Waiting for a signed/).waitFor();
        assert.equal(await b.locator('iframe').count(),0);
        console.log('PASS distinct new Drop, no automatic frame or transfer without signed notice');
        // Hold the next proof midway through a real transfer. Fail a page
        // restart if the transfer loses the committed cursor or skips replay.
        const proofs='**/Drop/continuity/proof?*';
        let hits=0, unblock;
        const paused=new Promise(resolve=>{unblock=resolve;});
        await ctx.route(proofs,async route=>{
            if (++hits===3) await Promise.race([paused,wait(18000)]);
            await route.continue().catch(()=>{});
        });
        policy([replacement]);
        await until(async()=>hits===3,30000);
        const progress=page=>page.evaluate(async o=>(await DropLink.settings()).progress[o]||null,old);
        const checkpoint=await progress(b);
        assert.equal(checkpoint.seen,8);
        assert.equal((await summary(b)).chunks,8);
        await incoming.getByText('Pause copies',{exact:true}).click();
        await incoming.getByText('Copy encrypted chunks',{exact:true}).waitFor();
        unblock();
        await ctx.unroute(proofs);
        await b.reload();
        await enroll(b);
        assert.deepEqual(await progress(b),checkpoint);
        assert.equal((await summary(b)).chunks,8);
        assert.equal(await b.locator('iframe').count(),0);
        console.log('PASS signed notice triggered background transfer, first eight acknowledged chunks survived a pause and reload');
        await incoming.getByText('Copy encrypted chunks',{exact:true}).click();
        const complete=async item=>until(async()=>(await item.getAttribute('data-result'))==='complete',32000);
        await complete(incoming);
        assert.deepEqual(await summary(b),saved);
        assert.equal(await progress(b),null);
        await capture(b,'copied',1440,1020,'#inboundCopies');
        await capture(b,'copied',390,844,'#inboundCopies');
        console.log('PASS same-site resume rechecked all 20 encrypted chunks and cleared the checkpoint');
        await b.click('#stop');
        await b.locator('#setup').waitFor();
        policy([replacement,other]);
        const d=await tab(other);
        await enroll(d);
        const cross=row(d,old);
        await cross.getByText('Copy encrypted chunks',{exact:true}).click();
        const fallback=cross.getByText('Open original address',{exact:true});
        await fallback.waitFor();
        assert(await cross.locator('iframe').isVisible(),'Expected the cross-site storage access gesture');
        {
            const prompt=cross.frameLocator('iframe').locator('#allowAccess');
            await prompt.waitFor();
            await capture(d,'activation',1440,1000,'#inboundCopies');
            await capture(d,'activation',390,844,'#inboundCopies iframe');
            await prompt.click();
            await cross.locator('iframe').waitFor({state:'detached',timeout:8000}).catch(()=>{});
            console.log('PASS a cross-site user gesture requested access, with an independent first-party fallback');
        }
        assert.equal((await summary(d)).chunks,0);
        const [pop]=await Promise.all([ctx.waitForEvent('page'),fallback.click()]);
        await pop.locator('#allowTarget').waitFor();
        assert.equal(await pop.locator('#peer').innerText(),'Verified destination · '+other);
        await capture(pop,'approval',590,754);
        await pop.click('#allowTarget');
        await complete(cross);
        assert.deepEqual(await summary(d),saved);
        await pop.close();
        console.log('PASS initial notice and explicit approval in the original window, cross-site copy verified');
        // Stop the original listener and repeat from a different site. The
        // embedded reader may no longer be reachable in its partition, but a
        // first-party window can still be served by the original worker.
        policy([replacement,other],true);
        await origin.close();
        const second=cross.getByText('Check copies again',{exact:true});
        await second.click();
        await fallback.waitFor({timeout:17000});
        const originalView=ctx.waitForEvent('page');
        await fallback.click();
        const offline=await originalView;
        await offline.waitForLoadState();
        assert.equal(new URL(offline.url()).origin,old);
        assert(await offline.evaluate(()=>!!navigator.serviceWorker.controller));
        await complete(cross);
        assert.deepEqual(await summary(d),saved);
        await offline.close();
        console.log('PASS a first-party window recovered the saved reader across sites with the original listener stopped');
        await d.click('#stop');
        await d.locator('#setup').waitFor();
        policy([replacement],true);
        await b.bringToFront();
        await enroll(b);
        await incoming.getByText('Copy encrypted chunks',{exact:true}).click();
        await complete(incoming);
        assert.deepEqual(await summary(b),saved);
        console.log('PASS service worker supplied the original framed reader after its HTTPS listener went away');
        await b.click('#stop');
        await b.locator('#setup').waitFor();
        const recoveryPage=await a.goto(old+'/Drop');
        assert(recoveryPage.fromServiceWorker());
        await a.locator('#resume').waitFor();
        assert((await a.goto(old+'/Drop/recover')).fromServiceWorker());
        await a.locator('#resume').waitFor();
        await a.bringToFront();
        await a.fill('#rejoinAddress',other);
        await a.click('#verifyJet');
        await a.locator('#rejoinResult').filter({hasText:'did not prove'}).waitFor();
        console.log('PASS cached page came up with old TLS listener shut, refused an unapproved destination');
        await capture(a,'recovery',1440,1020);
        await capture(a,'recovery',390,844);
        await a.fill('#rejoinAddress',replacement);
        await a.click('#verifyJet');
        await a.locator('#verifiedJet').waitFor();
        await a.selectOption('#storageUnit','MiB');
        await a.fill('#quota','6');
        await a.click('#launch');
        await a.locator('#live').waitFor({timeout:37000});
        assert.equal(await a.evaluate(async()=>(await Q.Safecloud.Drops.getStats()).dropId),id);
        assert.deepEqual(await summary(a),saved);
        console.log('PASS original passkey, inventory and provider identity recovered at the verified alias');
        await capture(a,'reconnected',1440,1020);
        await capture(a,'reconnected',390,844);
        policy([],true);
        await a.locator('#resume').waitFor({timeout:30000});
        assert.deepEqual(await summary(a),saved);
        console.log('PASS withdrawal of Jet approval ended the recovered connection and left original bytes intact');
        assert.deepEqual(errors,[]);
    } catch(e) {
        for(const p of pages) {
            if (p.isClosed()) continue;
            const info=await p.evaluate(()=>Array.from(document.querySelectorAll('#message,#linkStatus,#rejoinResult,#inboundCopies p,#readerStatus,#connection'))
                .map(x=>x.innerText).filter(Boolean).join(' | ').slice(0,440)).catch(()=>'');
            if (info) console.log('State',info);
        }
        if(errors.length) console.log('Errors',errors.slice(0,5));
        throw e;
    } finally {
        await browser?.close();
        await origin?.close();
        await lab.close();
    }
}
main().catch(err=>{console.error(err);process.exitCode=1;});
