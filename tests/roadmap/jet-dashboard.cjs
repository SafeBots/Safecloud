'use strict';
// Independent visitor and operator browsers on two distinct loopback origins.
// Only disposable data is created, and the private link never enters test logs.
const {launch}=require('../browser-launcher.cjs');
const {cluster,until,native}=require('../support/cluster.cjs');
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const {once}=require('node:events');
const {io}=require('socket.io-client');
const {randomBytes,createCipheriv,createHash}=require('node:crypto');
const shots=process.env.SAFECLOUD_SCREENSHOT_DIR;
const CID=hash=>{
    let acc=0,bits=0,out='b';
    for (const b of Buffer.concat([Buffer.from([1,0x55,0x12,0x20]),hash])) {
        acc=acc<<8|b; bits+=8;
        while (bits>=5) { bits-=5; out+='abcdefghijklmnopqrstuvwxyz234567'[(acc>>>bits)&31]; }
    }
    if (bits) out+='abcdefghijklmnopqrstuvwxyz234567'[(acc<<(5-bits))&31];
    return out;
};
async function capture(page,name,width,height=940) {
    await page.setViewportSize({width,height});
    await page.evaluate(()=>document.fonts.ready);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+' at '+width);
    if (!shots) return;
    fs.mkdirSync(shots,{recursive:true});
    await page.screenshot({animations:'disabled',path:path.join(shots,name+'-'+width+'.png')});
}
async function checkDrop(page,bytes,origin) {
    // All six events come from the encrypted writes and reads below.
    // The historical per-MiB figure must not appear as a volunteer payout.
    await page.waitForFunction(()=>document.querySelectorAll('#transfers li').length===6);
    const measured=await page.evaluate(async()=>{
        const s=await Q.Safecloud.Drops.getStats();
        return {served:s.servedBytes,written:s.writtenBytes,stored:s.storedBytes,
            estimate:s.estimatedSafebux,storedChunks:s.storedChunks};
    });
    assert.deepEqual(measured,{served:bytes,written:bytes+3*28,stored:bytes+3*28,estimate:0,storedChunks:3});
    assert.equal(await page.locator('#transfers .put').count(),3);
    assert.equal(await page.locator('#transfers .get').count(),3);
    assert.equal(await page.locator('#earned').innerText(),'0.000000');
    assert.match(await page.locator('#rewardRate').innerText(),/Volunteer.*No payout/);
    assert.match(await page.locator('#reward').innerText(),/does not pay/);
    assert(await page.locator('#claim').isHidden());
    assert.equal(await page.locator('#returnLink').innerText(),origin+'/Drop');
    assert.equal(await page.locator('#plot').getAttribute('data-metric'),'rate');
    assert.equal(await page.locator('#plot .line').count(),2);
    const scrub=page.getByRole('slider',{name:'Measurement time'});
    await scrub.press('Home');
    assert.equal(await scrub.getAttribute('aria-valuenow'),'0');
    await scrub.press('ArrowRight');
    assert.equal(await scrub.getAttribute('aria-valuenow'),'1');
    assert.match(await scrub.getAttribute('aria-valuetext'),/Written .+, Served .+/);
    await scrub.press('Escape');
    assert.match(await page.locator('#graphUnit').innerText(),/Latest/);
    for (const [range,caption] of [['5m','Last 5 minutes'],['1m','Last minute']]) {
        const button=page.locator('[data-window="'+range+'"]');
        await button.click();
        assert.equal(await button.getAttribute('aria-pressed'),'true');
        assert((await page.locator('#graphHint').innerText()).includes(caption));
    }
    const table=page.locator('.measurements');
    await table.locator('summary').click();
    await table.locator('tbody tr').first().waitFor();
    assert.deepEqual(await table.locator('th').allTextContents(),['Local time','Written','Served']);
    const metric=key=>page.locator('[data-metric="'+key+'"][aria-pressed]');
    await metric('drop').click();
    assert.equal(await metric('drop').getAttribute('aria-pressed'),'true');
    const exact=await table.locator('tr').nth(1).locator('td').allTextContents();
    assert.deepEqual(exact.slice(1).map(x=>Number(x.replace(/\D/g,''))),[measured.stored,bytes]);
    await metric('earnings').click();
    assert.equal(await page.locator('#plot .line').count(),1);
    assert.equal(await table.locator('th').last().innerText(),'Estimated SBUX/min');
    assert.match(await page.locator('#plot .hint').innerText(),/Volunteer/);
    assert.match(await page.locator('#metricHelp').innerText(),/unpaid/);
    await table.locator('summary').click();
    await metric('rate').click();
    // Only this explicit click may request persistence in the test profile.
    await page.locator('.keep-drop summary').click();
    const persist=page.locator('#persist');
    const result=page.locator('#persistence');
    assert(await result.innerText());
    if (await persist.isVisible()) {
        await persist.click();
        await page.waitForFunction(()=>!document.getElementById('persist').disabled);
        const enabled=await page.evaluate(()=>navigator.storage.persisted());
        assert.equal(await persist.isHidden(),enabled);
        assert.match(await result.innerText(),enabled?/enabled/:/did not grant|could not confirm/);
    }
    await page.locator('.keep-drop summary').click();
    console.log('PASS rolling Drop rates, both windows, exact totals, six transfer rows, volunteer zero and storage persistence control');
}
async function main() {
    const c=cluster('safecloud-dashboard-'), browser=await launch(), errors=[], sockets=[];
    const start=async(n,args=[])=>{
        const p=c.processFor('jet',['--port',String(n.port),...args],n.cwd);
        await until(()=>p.log.includes('Jet server ready'));
        return p;
    };
    try {
        const n=await c.create('Jet folder');
        fs.writeFileSync(path.join(n.cwd,'local/app.json'),JSON.stringify({Safecloud:{requirePayment:false,swarm:{enabled:false},storage:{backend:'indexeddb'}}}));
        const p=await start(n,['--manage']);
        const link=await until(()=>p.log.match(/Private local manager .+?: (http:\/\/127\.0\.0\.1:\d+\/#[a-z0-9_-]{43})/i)?.[1]);
        const base=n.url.replace('127.0.0.1','localhost');
        const adminBase=new URL(link).origin;
        assert.notEqual(adminBase,n.url);
        assert.equal((await fetch(adminBase+'/snapshot')).status,401);
        const visitor=await browser.newContext({reducedMotion:'reduce'}), manager=await browser.newContext({reducedMotion:'reduce'});
        const home=await visitor.newPage(), control=await manager.newPage();
        const drop=await visitor.newPage();
        for (const page of [home,control,drop]) {
            page.on('pageerror',e=>errors.push(e.message));
            page.setDefaultTimeout(14000);
        }
        control.on('dialog',d=>d.accept());
        await home.goto(base+'/');
        assert.equal(home.url(),base+'/Safecloud/');
        await home.waitForSelector('#telemetry');
        await home.waitForFunction(()=>document.querySelector('#health').textContent.includes('online'));
        assert.equal(await home.locator('#clients').textContent(),'0');
        assert.equal(await home.locator('#accounts').textContent(),'Unavailable');
        assert.equal(await home.locator('#switch').count(),0);
        assert.equal(await home.locator('a[href="/Drop"]').count(),2);
        const status=async()=> (await fetch(base+'/Safecloud/api/status')).json();
        const cold=await status();
        assert.equal(cold.dashboard,'public');
        assert.equal(cold.activeAccounts,null);
        assert.equal((await fetch(base+'/Safecloud/api/usage?range=unknown')).status,400);
        await control.goto(link);
        await control.locator('#settings').waitFor({state:'visible'});
        assert.equal(control.url(),adminBase+'/');
        assert.equal(await control.locator('#mode').inputValue(),'public');
        const cdp=await visitor.newCDPSession(drop);
        await cdp.send('WebAuthn.enable');
        await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{
            protocol:'ctap2',ctap2Version:'ctap2_1',transport:'internal',hasResidentKey:true,hasUserVerification:true,
            hasPrf:true,isUserVerified:true,automaticPresenceSimulation:true
        }});
        // Exercise the low-space states independently of the real profile's
        // quota. The actual Drop runs without a quota override.
        const MiB=2**20, GiB=2**30;
        await cdp.send('Storage.overrideQuotaForOrigin',{origin:base,quotaSize:MiB/2});
        await drop.goto(base+'/Drop');
        await drop.getByText('Setup paused until browser storage is available.').waitFor();
        assert(await drop.locator('#launch').isDisabled());
        assert(await drop.locator('#quota').isDisabled());
        await cdp.send('Storage.overrideQuotaForOrigin',{origin:base,quotaSize:8*MiB});
        await drop.reload();
        await drop.waitForFunction(()=>!document.getElementById('launch').disabled);
        assert.equal(await drop.locator('#storageUnit').inputValue(),'MiB');
        assert(await drop.locator('#storageUnit option[value="GiB"]').isDisabled());
        assert.equal(await drop.locator('#maxLimit').textContent(),'8 MiB');
        await cdp.send('Storage.overrideQuotaForOrigin',{origin:base});
        await drop.reload();
        await drop.waitForFunction(()=>!document.getElementById('launch').disabled);
        const unit=await drop.locator('#storageUnit').inputValue();
        const limit=Number(await drop.locator('#quota').getAttribute('max'));
        assert.ok(['GiB','MiB'].includes(unit) && Number.isInteger(limit) && limit>=1);
        const quota=Math.min(3,limit);
        await drop.locator('#quota').fill(String(quota));
        assert.equal(await drop.locator('#quotaValue').textContent(),quota+' '+unit);
        assert.equal(await drop.locator('#maxLimit').textContent(),limit+' '+unit);
        console.log('PASS Drop paused below 1 MiB, limited the 8 MiB profile and accepted '+quota+' '+unit+' in the original browser.');
        await drop.locator('#quota').blur();
        await capture(drop,'setup',1440,950);
        await capture(drop,'setup',390,844);
        await drop.bringToFront();
        await drop.locator('#launch').click();
        await drop.locator('#live').waitFor({state:'visible',timeout:35000});
        await until(async()=> (await status()).drops===1);
        assert.equal((await status()).capacityBytes,quota*(unit==='GiB'?GiB:MiB));
        assert.equal((await status()).clients,0);
        for (let i=0;i<2;i++) {
            const socket=io(base+'/Safecloud/cloud',{transports:['websocket'],forceNew:true,reconnection:false});
            sockets.push(socket); await once(socket,'connect');
        }
        assert.equal((await status()).clients,2);
        const history=async()=> (await (await fetch(base+'/Safecloud/api/usage')).json()).points;
        await until(async()=> (await history()).some(x=>x.clients===2));
        const call=(s,k,v)=>new Promise((resolve,reject)=>s.timeout(10000).emit(k,v,
            (timeout,error,result)=>timeout||error?reject(timeout||error):resolve(result)));
        let bytes=0,writes=0;
        for(const size of [8093,12722,34914]) {
            const key=randomBytes(32),iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv);
            const ct=Buffer.concat([cipher.update(randomBytes(size)),cipher.final()]),tag=cipher.getAuthTag();
            const cid=CID(createHash('sha256').update(ct).update(tag).digest());
            const rootCid=randomBytes(32).toString('hex'), loc={rootCid,link:['track','data']};
            const chunk={cid,iv:iv.toString('base64'),tag:tag.toString('base64'),ciphertext:ct.toString('base64')};
            const reply=await call(sockets[0],'Safecloud/subtree/put',{...loc,chunks:[chunk]});
            assert.equal(reply.results[0].stored,true);
            // Let the live graph sample the committed write before retrieving it.
            await drop.waitForFunction(n=>document.getElementById('storedCount').textContent.startsWith(n+' '),++writes);
            const retrieved=await call(sockets[1],'Safecloud/subtree/get',{...loc,cids:[cid]});
            assert.equal(retrieved.chunks[0].ciphertext,chunk.ciphertext);
            bytes+=size;
            await until(async()=> (await history()).some(x=>x.bytesPushed===bytes));
        }
        await until(async()=> (await status()).storedBytes>=bytes);
        await until(async()=> (await history()).some(x=>x.bytesServed===bytes));
        const populated=await status();
        assert.equal(populated.bytesServed,bytes);
        assert.equal(populated.bytesPushed,bytes);
        await home.locator('#refresh').click();
        await home.waitForFunction(()=>document.querySelector('#clients').textContent==='2');
        await home.waitForFunction(()=>document.querySelectorAll('#plot .line').length===2);
        assert.equal(await home.locator('#drops').textContent(),'1');
        assert.equal(await home.locator('#capacityBytes').textContent(),quota.toFixed(1)+' '+unit);
        await capture(home,'jet',1440,1150);
        await capture(home,'jet',390,844);
        await capture(home,'jet',320);
        await capture(home,'jet',768);
        await capture(home,'jet',1100);
        await drop.waitForFunction(()=>document.querySelector('#chunks').textContent==='3');
        await capture(drop,'live',1440,1040);
        await capture(drop,'live',390,844);
        assert(await drop.evaluate(()=>document.getElementById('plot').getBoundingClientRect().bottom<=innerHeight),
            'The chart should fit on the first phone screen');
        for (const width of [320,360,650,768,910,1040]) {
            await drop.setViewportSize({width,height:850});
            assert(await drop.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Drop at '+width);
        }
        await drop.setViewportSize({width:390,height:844});
        await checkDrop(drop,bytes,base);
        await require('./drop-dashboard-ui.cjs')(browser,base);
        for(const range of ['24h','1h','5m']) {
            await home.locator('[data-range="'+range+'"]').click();
            await home.waitForFunction(word=>document.getElementById('graphHint').textContent.includes(word),({'24h':'24 hours','1h':'hour','5m':'5 minutes'})[range]);
        }
        for(const mode of ['storage','people','traffic']) {
            await home.locator('[data-chart="'+mode+'"]').click();
            assert.equal(await home.locator('[data-chart="'+mode+'"]').getAttribute('aria-pressed'),'true');
        }
        await home.locator('.scrub').press('Home');
        assert.equal(await home.locator('.scrub').getAttribute('aria-valuenow'),'0');
        await home.locator('#pause').click();
        assert.match(await home.locator('#pause').textContent(),/Resume/);
        await control.locator('#mode').selectOption('private');
        await control.locator('#switch button').click();
        await control.waitForFunction(()=>document.getElementById('visibility').textContent==='Private');
        assert.deepEqual(Object.keys(await status()).sort(),['dashboard','online','paymentsConfigured','requiresPayment','signing','version']);
        assert.equal((await fetch(base+'/Safecloud/api/usage')).status,404);
        assert.equal('drops' in await (await fetch(base+'/Safecloud/health')).json(),false);
        assert.doesNotMatch(await (await fetch(base+'/Safecloud/dashboard')).text(),/id="telemetry"/);
        await home.locator('#private').waitFor({state:'visible'});
        assert(!await home.locator('#telemetry').isVisible());
        assert.equal(await home.locator('#tableBody tr').count(),0);
        await home.goto(base+'/');
        await capture(home,'private',1440,910);
        await capture(home,'private',390,844);
        await home.locator('main a[href="/Drop"]').click();
        await home.waitForURL(base+'/Drop');
        await home.waitForFunction(()=>!document.querySelector('#launch').disabled);
        await drop.locator('#stop').click();
        await drop.locator('#setup').waitFor({state:'visible'});
        sockets.forEach(s=>s.close());
        await capture(control,'local-manager',1440,1030);
        await capture(control,'local-manager',390,844);
        await c.stop(p);
        const again=await start(n);
        assert.equal((await status()).dashboard,'private');
        await c.stop(again);
        const forced=await start(n,['--dashboard','public']);
        assert.equal((await status()).dashboard,'public');
        await c.stop(forced);
        await start(n,['--private']);
        assert.equal((await status()).dashboard,'private');
        assert.deepEqual(errors,[]);
        console.log((native?'Packaged':'Source')+' dashboard passed · real Drop, 2 clients, '+bytes+' bytes each way, 3 ranges, operator change, hidden public usage, saved preference and CLI');
    } finally {
        sockets.forEach(s=>s.close());
        await browser.close(); await c.close();
    }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
