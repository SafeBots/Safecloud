'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const crypto=require('node:crypto'),{launch}=require('../browser-launcher.cjs');
const app=require('express')(),root=path.resolve(__dirname,'../..');
const express=require('express'),{once}=require('node:events');
for (const sub of ['site','web/developers']) app.use('/'+sub,express.static(path.join(root,sub)));
app.get('/',(req,res)=>res.sendFile(path.join(root,'index.html')));
for(const name of ['index.html','protocol.html','datasets.html','network-stats.js','network-stats.css',
    'examples/activities/stations/samples.json'])app.get('/'+name,(req,res)=>res.sendFile(path.join(root,name)));
const now=Date.now();
const point=(t,j,d,c,u,a)=>({asOf:t,jets:j,drops:d,capacityMiB:c,usedMiB:u,availableMiB:c-u,clientAccounts:a,
    clientReportingJets:j,uniqueClients:null,averageAvailableMiBPerAccount:a?(c-u)/a:null});
const current=point(now,3,12,40960,10240,8),fixture={
    version:1,network:'safecloud-public-v1',scope:'public-opt-in-self-reported',current,
    history:[{day:new Date(now-86400000).toISOString().slice(0,10),...point(now-86400000,2,5,20480,5120,4)},
        {day:new Date(now).toISOString().slice(0,10),...current}]
};
async function main() {
    const server=app.listen(0,'127.0.0.1');
    let browser;
    try {
        await once(server,'listening');
        const url='http://127.0.0.1:'+server.address().port+'/';
        browser=await launch();
        const page=await browser.newPage({viewport:{width:1440,height:900},acceptDownloads:true}),errors=[];
        const shots=process.env.SAFECLOUD_SCREENSHOT_DIR;
        page.on('pageerror',e=>errors.push(e.message));
        page.on('response',r=>{if(r.url().startsWith(url)&&r.status()>=400)errors.push(r.url());});
        let mode='none';
        await page.route('https://jet*.safecloud.network/**',r=>{
            const headers={'Access-Control-Allow-Origin':'*'};
            if(mode==='none')return r.fulfill({status:503,body:'',headers});
            if(mode==='stale')return r.fulfill({json:{...fixture,current:{...current,asOf:now-3600000}},headers});
            if(r.request().url().includes('jet1.'))return r.fulfill({json:{...fixture,current:point(now,1,1,1024,0,1)},headers});
            return r.fulfill({json:fixture,headers});
        });
        const shot=async name=>{
            if(!shots)return;
            fs.mkdirSync(shots,{recursive:true});
            await page.screenshot({path:path.join(shots,name+'.png'),fullPage:true,animations:'disabled'});
        };
        const layout=async name=>{
            const targets=await page.locator('a[href]').evaluateAll(links=>links.map(a=>a.href));
            for(const link of targets)if(link.startsWith(url)) {
                const {pathname,hash}=new URL(link);
                const content=fs.readFileSync(path.join(root,pathname==='/'?'index.html':pathname),'utf8');
                if(hash)assert.ok(content.includes('id="'+hash.slice(1)+'"'),link);
            }
            for(const width of [320,390,768,1024,1440]) {
                await page.setViewportSize({width,height:width<700?844:900});
                await page.evaluate(()=>document.fonts.ready);
                assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+' '+width);
                if([390,1440].includes(width))await shot(name+'-'+width);
            }
            assert.ok(await page.evaluate(async()=>{
                await Promise.all([...document.images].map(i=>i.decode()));
                return [...document.images].every(i=>i.naturalWidth>0);
            }));
            for(const selector of ['meta[property="og:image"]','meta[name="twitter:card"]','link[rel="canonical"]'])
                assert.equal(await page.locator(selector).count(),1);
        };
        const mark=async()=>page.evaluate(()=>{
            const p=document.createElement('p');p.textContent='TEST FIXTURE — NOT LIVE NETWORK DATA';
            p.style.cssText='font-weight:bold;color:#ffb86c';document.querySelector('#network-stats').prepend(p);
        });
        await page.goto(url);
        await page.waitForTimeout(500);
        assert.ok(await page.locator('#network-stats').isHidden());
        await layout('home');
        await page.locator('.intro .primary').click();
        assert.equal(new URL(page.url()).hash,'#downloads');
        assert.ok(await page.getByText('Explore planned public datasets').isVisible());
        await page.getByText('Explore planned public datasets').click();
        await page.waitForURL(url+'datasets.html');
        assert.ok(await page.getByRole('heading',{name:'Public datasets',exact:true}).isVisible());
        assert.ok(await page.locator('#network-stats').isHidden());
        await layout('datasets-no-data');
        const [download]=await Promise.all([page.waitForEvent('download'),page.locator('[download]').click()]);
        const bytes=fs.readFileSync(await download.path());
        assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),await page.locator('#checksum').textContent());
        assert.equal(JSON.parse(bytes).length,4);
        await page.setViewportSize({width:390,height:844});
        mode='stale';await page.reload();await page.waitForTimeout(500);
        assert.ok(await page.locator('#network-stats').isHidden());
        mode='data';await page.reload();await page.locator('#network-stats').waitFor({state:'visible'});
        assert.equal(await page.locator('[data-stat=jets]').textContent(),'3');
        assert.equal(await page.locator('[data-stat=drops]').textContent(),'12');
        assert.equal(await page.locator('.network-chart').count(),5);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await mark();await shot('datasets-fixture-390');
        await page.setViewportSize({width:1440,height:900});await shot('datasets-fixture-1440');
        await page.goto(url);await page.locator('#network-stats').waitFor({state:'visible'});
        assert.equal(await page.locator('[data-stat=jets]').textContent(),'3');
        await mark();
        if(shots)await page.locator('#network-stats').screenshot({path:path.join(shots,'front-page-stats-fixture.png')});
        await page.getByText('See how storage works').click();
        await page.waitForURL(url+'protocol.html');
        await layout('protocol');
        assert.deepEqual(errors,[]);
        console.log('Chromium passed 3 public pages at 5 widths, links, download digest, no-data and stale hiding, view selection and 5 charts');
    } finally {
        if(browser)await browser.close();
        server.close();
    }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
