'use strict';
// A UI fixture for numbers that the volunteer Jet cannot produce. The
// separate jet-dashboard test uses the real local Jet, Drop and byte counters.
// No wallet, chain, signing, authorizations or paid claims are used here.
const assert=require('node:assert/strict');

async function checkEstimate(page) {
    // Exercise the production GET counter with a small IndexedDB fixture.
    // Only the terms, token metadata and balance provider are synthetic.
    const result=await page.evaluate(async()=>{
        const {Drops,Jets}=Q.Safecloud;
        await Drops.getPaymentStats(); // Create production object stores.
        const open=indexedDB.open('Q.Safecloud.Drops');
        const db=await new Promise((resolve,reject)=>{
            open.onsuccess=()=>resolve(open.result);
            open.onerror=()=>reject(open.error);
        });
        try {
            const chunk={cid:'display-sample',iv:'',ciphertext:btoa('a'.repeat(4096)),tag:''};
            const tx=db.transaction('chunks','readwrite');
            tx.objectStore('chunks').put(chunk);
            await new Promise((resolve,reject)=>{
                tx.oncomplete=()=>resolve();
                tx.onabort=()=>reject(tx.error);
            });
        } finally {db.close();}
        const currency='display-only',network='eip155:31337';
        Jets.info={requirePayment:true,drop:{sbuxPerMB:0.125,claimThresholdSafebux:'90000'},
            safebux:{address:currency,chainId:network,perChunkWei:'1000'}};
        // Never contact a payment provider in this test.
        let checked=0;
        Q.Safecloud.ensureEthers=async()=>{};
        window.ethers={JsonRpcProvider:class {},Contract:class {
            async availableToday() {checked++;return 1000000n;}
        }};
        const token={sig:['display-only'],stm:{payer:'fixture',line:'1',chainId:network,
            token:currency.toUpperCase(),max:'50000'}};
        const estimates=[];
        for (const paymentToken of [null, {...token,sig:[],stm:{...token.stm,max:'99000'}},
            {...token,stm:{...token.stm,chainId:'eip155:31338',max:'98000'}},
            {...token,stm:{...token.stm,token:'different',max:'97000'}},token]) {
            await Drops.get(['display-sample'],{paymentToken});
            estimates.push((await Drops.getStats()).estimatedSafebux);
        }
        const totals=async()=>{
            const {tokens,totalWei,claimable}=await Drops.getPaymentStats();
            return {tokens,totalWei,claimable};
        };
        const paid=await totals();
        // Legacy tokens without chain information are accepted by claimPayments.
        const legacy={...token.stm,line:'2',max:'40000'};
        delete legacy.chainId;
        await Drops.get(['display-sample'],{paymentToken:{...token,stm:legacy}});
        const combined=await totals();
        Jets.info.requirePayment=false;
        await Drops.get(['display-sample'],{paymentToken:{...token,stm:{...token.stm,line:'3'}}});
        const stats=await Drops.getStats();
        estimates.push(stats.estimatedSafebux);
        return {estimates,served:stats.servedBytes,checked,paid,combined};
    });
    const estimate=0.125/256; // 4 KiB at the illustrative rate.
    assert.equal(result.served,7*4096);
    assert(result.checked>0);
    assert.deepEqual(result.estimates,[0,0,0,0,estimate,2*estimate]);
    assert.deepEqual(result.paid,{tokens:1,totalWei:'50000',claimable:false});
    assert.deepEqual(result.combined,{tokens:2,totalWei:'90000',claimable:true});
}

module.exports=async function checkDisplayFixture(browser,base) {
    const ctx=await browser.newContext({reducedMotion:'reduce',locale:'de-DE'});
    const page=await ctx.newPage();
    try {
        const errors=[];
        page.on('pageerror',e=>errors.push(e.message));
        page.setDefaultTimeout(10000);
        await ctx.route('**/*',route=>{
            const u=new URL(route.request().url());
            if (u.origin!==base) return route.abort();
            if (u.pathname==='/Safecloud/api/status') return route.fulfill({
                json:{requiresPayment:true,paymentsConfigured:true,signing:true}
            });
            return route.continue();
        });
        await page.goto(base+'/Drop');
        await page.locator('#launch:enabled').waitFor();
        assert.equal(await page.evaluate(()=>Q.Text.languageLocaleString),'en');
        await checkEstimate(page);
        await page.clock.install({time:new Date('2026-01-01T02:00:00Z')});
        await page.clock.pauseAt(new Date('2026-01-01T02:01:00Z'));
        await page.evaluate(()=>{
            const stats={
                evmAddress:'UI fixture',dropId:'UI fixture',storedBytes:0,
                servedBytes:0,writtenBytes:0,storedChunks:0,servedChunks:0,
                uptime:0,activity:[],estimatedSafebux:0,challenges:0
            };
            const payment={
                tokens:1,totalWei:'500001',thresholdWei:'1000001',claimable:false
            };
            const f=window.fixture={stats,payment,requests:0};
            Q.Safecloud.Jets.info={
                requirePayment:true,drop:{sbuxPerMB:0.125},
                openclaiming:{address:'UI fixture'},safebux:{address:'UI fixture'}
            };
            // Only this disposable page sees the simulated values.
            Q.Safecloud.Drops.init=async()=>{};
            Q.Safecloud.Drops.getStats=async()=>f.stats;
            Q.Safecloud.Drops.getPaymentStats=async()=>{
                if (f.error) throw Error('Offline');
                return f.payment;
            };
            Q.Safecloud.Drops.claimPayments=async()=>{
                f.requests++;
                return {claimed:0,txHashes:[]};
            };
        });
        const txt=id=>page.locator('#'+id).textContent();
        await page.locator('#launch').click();
        await page.locator('#pending').waitFor();
        assert.equal(await txt('earnedLabel'),'Safebux estimate');
        assert.match(await txt('rewardRate'),/Estimate/);
        assert.equal(await txt('ceiling'),'Up to 0.500001 SBUX');
        assert.equal(await txt('claimThreshold'),'Claim threshold · 1.000001 SBUX');
        assert.equal(await page.locator('#claimProgress').evaluate(e=>e.value),50);
        assert(await page.locator('#claim').isDisabled());
        await page.evaluate(()=>{
            Object.assign(fixture.stats,{uptime:1000,servedBytes:1048576,writtenBytes:512,
                servedChunks:1,storedChunks:1,storedBytes:512,estimatedSafebux:0.125});
        });
        await page.clock.runFor(1000);
        assert.deepEqual(await page.locator('#series strong').allTextContents(),['512 B/s','1.0 MiB/s']);
        assert.equal(await txt('earned'),'0.125000');
        await page.locator('button[data-metric="earnings"]').click();
        assert.equal(await page.locator('#series strong').innerText(),'7.500000');
        const current=()=>page.locator('#plot .line').getAttribute('d');
        const first=await current();
        assert(first.startsWith('M'));
        await page.clock.runFor(1000);
        assert.equal(await page.locator('#series strong').innerText(),'0.000000');
        const next=await current();
        assert(next.includes('L') && parseFloat(next.slice(1))<parseFloat(first.slice(1)),
            'The same peak moves toward the left as time advances');
        await page.clock.fastForward(8000);
        assert.equal(await page.locator('#series strong').innerText(),'—');
        await page.clock.runFor(1000);
        assert.equal((await current()).split('M').length,3,'Leave a gap across a suspended tab');
        await page.evaluate(()=>{
            Object.assign(fixture.payment,{tokens:2,totalWei:'9007199254740993',claimable:true});
        });
        await page.clock.runFor(5000);
        await page.locator('#claim:enabled').waitFor();
        assert.equal(await txt('ceiling'),'Up to 9007199254.740993 SBUX');
        assert.equal(await page.locator('#claimProgress').evaluate(e=>e.value),100);
        for (const width of [1440,1024,768,650,390,320]) {
            await page.setViewportSize({width,height:900});
            assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),
                'Safebux display fits at '+width);
        }
        await page.locator('#claim').click();
        assert.match(await txt('claimMessage'),/unconfirmed/);
        assert.equal(await page.evaluate(()=>fixture.requests),1);
        await page.evaluate(()=>{fixture.error=true;});
        await page.clock.runFor(5000);
        await page.locator('#pending').waitFor({state:'hidden'});
        assert(await page.locator('#claim').isHidden());
        assert.match(await txt('reward'),/unavailable/);
        assert.deepEqual(errors,[]);
        console.log('PASS Drop display fixture · metered reads, six decimals, exact ceilings, rolling rates, suspension gap, unconfirmed claim and unavailable service. No funds.');
    } finally {await ctx.close();}
};
