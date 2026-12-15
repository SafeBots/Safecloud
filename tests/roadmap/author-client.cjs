'use strict';
// Real Client and its child Jet. Disposable media origin with an independent
// redemption connection to the same local author ledger.
const {launch}=require('../browser-launcher.cjs');
const {cluster,until,native}=require('../support/cluster.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {once}=require('node:events'),https=require('node:https'),cp=require('node:child_process');
const S=require('../../classes/Safecloud/DB/Signed');
const Licenses=require('../../classes/Safecloud/AuthorLicenses');
const shots=process.env.SAFECLOUD_SCREENSHOT_DIR;
const wav=()=>{
    const b=Buffer.alloc(44+60*8000);
    b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);
    b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(8000,28);
    b.writeUInt16LE(1,32);b.writeUInt16LE(8,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);
    for(let i=44;i<b.length;i++)b[i]=128+Math.round(12*Math.sin((i-44)*Math.PI/20));
    return b;
};
async function capture(page,name,width=1440,height=1020) {
    await page.setViewportSize({width,height});
    await page.evaluate(()=>document.fonts.ready);
    assert(await page.evaluate(()=>document.fonts.check('16px Inter')),'Client font must load');
    if(width<500)await page.locator(name==='issue'?'#license-form':name==='licenses'?'#authors':'#network').evaluate(e=>e.scrollIntoView({block:'start'}));
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+' '+width+' overflows');
    if(!shots)return;
    fs.mkdirSync(shots,{recursive:true});
    await page.screenshot({path:path.join(shots,name+'-'+width+'.png'),animations:'disabled'});
}
async function downloadJSON(page,name) {
    const download=page.waitForEvent('download');
    await page.getByRole('button',{name,exact:true}).first().click();
    return JSON.parse(fs.readFileSync(await (await download).path()));
}
async function main() {
    const c=cluster('sc-author-browser-');
    const n=await c.create('Client data'),content=wav(),rootCid=S.digest(content).toString('hex');
    const browser=await launch({channel:'chromium',args:['--host-resolver-rules=MAP watch.example.test 127.0.0.1','--no-proxy-server']});
    const errors=[];
    const context=await browser.newContext({ignoreHTTPSErrors:true,acceptDownloads:true});
    const page=await context.newPage();
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(16000);
    page.on('dialog',d=>d.accept());
    let app,provider,origin,ledger;
    const launchClient=async()=>{
        app=c.processFor('client',['--no-open','--port','0','--data-dir',n.cwd],n.cwd);
        const link=await until(()=>app.log.match(/Client\] Open (http:\/\/127.0.0.1:\d+\/#[a-f0-9]{64})/)?.[1]);
        await page.goto(link);
        await page.locator('#content').waitFor();
        assert(!page.url().includes('#'));
        const r=await fetch(new URL('/api/author/list',link),{method:'POST',headers:{Origin:new URL(link).origin}});
        assert.equal(r.status,401);
    };
    const quit=async()=>{
        await page.click('#quit');
        await until(()=>app.child.exitCode===0);
    };
    try {
        const key=path.join(c.dir,'media.key'),cert=path.join(c.dir,'media.crt');
        cp.execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
            '-subj','/CN=watch.example.test','-addext','subjectAltName=DNS:watch.example.test','-keyout',key,'-out',cert],{stdio:'ignore'});
        provider=https.createServer({key:fs.readFileSync(key),cert:fs.readFileSync(cert)},async(req,res)=>{
            if(req.url==='/')return res.writeHead(200,{'Content-Type':'text/html'}).end('<title>Playback test</title><audio controls></audio>');
            if(req.url!=='/play'||req.method!=='POST'||req.headers.origin!==origin)return res.writeHead(403).end();
            try {
                let raw='';for await(const chunk of req)raw+=chunk;
                ledger.redeem(JSON.parse(raw),{origin,rootCid,segment:'Episode 1',seconds:60,safebux:'0.25'});
                res.writeHead(200,{'Content-Type':'audio/wav','Cache-Control':'no-store'}).end(content);
            }catch(e){res.writeHead(e.status||500).end();}
        });
        provider.listen(0,'127.0.0.1');await once(provider,'listening');
        origin='https://watch.example.test:'+provider.address().port;
        // Avoid straddling the UTC boundary during the real browser test.
        await until(()=>86400-Math.floor(Date.now()/1000)%86400>100,105000);
        await launchClient();
        await capture(page,'client');
        await page.click('[data-tab="authors"]');
        await page.getByText('Create your first license').waitFor();
        await page.click('#license-new');
        await page.locator('#grant-file').setInputFiles({name:'Rain over the harbor.wav',mimeType:'audio/wav',buffer:content});
        await page.waitForFunction(expected=>document.querySelector('#grant-root').value===expected,rootCid);
        await page.fill('#grant-title','Rain over the harbor');
        await page.fill('#grant-origin',origin);
        await page.fill('#grant-minutes','3');
        await page.fill('#grant-money','1');
        // A full 60-second approval must not span a UTC day.

        await page.locator('#license-form').evaluate(e=>e.scrollIntoView({block:'start'}));
        await capture(page,'issue',1440,940);
        await capture(page,'issue',390,844);
        await capture(page,'issue',320,740);
        await page.click('#license-form [type="submit"]');
        await page.locator('article.license').waitFor();
        const grant=await downloadJSON(page,'Download certificate');
        const issuer=await page.textContent('#author-key');
        assert.equal(Licenses.verifyCertificate(grant,issuer).rootCid,rootCid);
        await page.getByRole('button',{name:'Authorize playback'}).click();
        await page.fill('[name="segment"]','Episode 1');
        await page.fill('[name="seconds"]','60');
        await page.fill('[name="safebux"]','1.000001');
        await page.getByRole('button',{name:'Sign playback permit'}).click();
        await page.getByText('Daily Safebux cap reached.').waitFor();
        await page.fill('[name="safebux"]','0.25');
        await page.getByRole('button',{name:'Sign playback permit'}).click();
        const permit=await downloadJSON(page,'Download permit');
        assert.equal(permit.stm.safebuxMicros,'250000');
        ledger=Licenses.open(path.join(n.cwd,'author'));
        const player=await context.newPage();
        await player.goto(origin);
        const play=async()=>player.evaluate(async proof=>{
            const r=await fetch('/play',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(proof)});
            if (!r.ok) return r.status;
            const audio=document.querySelector('audio');
            audio.src=URL.createObjectURL(await r.blob());
            audio.muted=true;
            await audio.play();
            return audio.duration;
        },permit);
        assert.equal(await play(),60);
        await player.waitForFunction(()=>document.querySelector('audio').currentTime>0.1);
        assert.equal(await play(),409);
        await player.close();ledger.close();ledger=null;
        console.log('PASS Issued and verified a domain license. Refused excess spend, played real WAV audio once and refused duplicate redemption.');
        await quit();
        await launchClient();
        await page.click('[data-tab="authors"]');
        await page.getByText('1 min of 3 min').waitFor();
        await page.getByText('0.25 of 1').waitFor();
        assert.equal(await page.textContent('#author-key'),issuer);
        await page.evaluate(()=>scrollTo(0,0));
        await capture(page,'licenses',1440,1150);
        await page.locator('nav').evaluate(e=>e.scrollIntoView({block:'start'}));
        await capture(page,'licenses',390,844);
        await capture(page,'licenses',320,820);
        await page.getByRole('button',{name:'Revoke',exact:true}).click();
        await page.locator('small.revoked').waitFor();
        assert.equal((await downloadJSON(page,'Download revocation')).stm.licenseId,grant.stm.id);
        assert.equal(await page.getByRole('button',{name:'Authorize playback'}).count(),0);
        console.log('PASS Author ledger and public key persisted, certificate revoked, desktop and phone layouts checked.');
        await page.click('[data-tab="network"]');
        await page.click('#jetStart');
        await page.locator('#jetManage').waitFor({state:'visible',timeout:30000});
        assert(!app.log.includes('Private local manager'));
        await page.locator('#network').evaluate(e=>e.scrollIntoView({block:'start'}));
        await capture(page,'network',390,844);
        await page.evaluate(()=>scrollTo(0,0));
        await capture(page,'network',1440,1180);
        const popup=page.waitForEvent('popup');
        await page.click('#jetManage');
        const control=await popup;
        await control.locator('#settings').waitFor();
        await control.locator('#sites > summary').waitFor();
        assert(!control.url().includes('#'));
        assert.notEqual(new URL(control.url()).origin,new URL(page.url()).origin);
        const before=await page.getAttribute('#jetLink','href');
        assert.equal(new URL(before).hostname,'localhost');
        await control.close();
        await page.click('#jetStop');
        await page.waitForFunction(()=>document.querySelector('#jetState').textContent==='disabled');
        await page.click('#jetStart');
        await page.locator('#jetManage').waitFor({state:'visible',timeout:30000});
        assert.equal(await page.getAttribute('#jetLink','href'),before);
        await page.click('#jetStop');
        await page.locator('#jetManage').waitFor({state:'hidden'});
        await quit();
        assert.deepEqual(errors,[]);
        console.log((native?'Native':'Source')+' Client PASS Managed local Jet opened separately through private IPC and stopped.');
    } finally {
        if(ledger)ledger.close();
        if(provider) {provider.close();provider.closeAllConnections();}
        await browser.close();await c.close();
    }
}
main().catch(e=>{console.error(String(e.stack||e).replace(/#[A-Za-z0-9_-]{43,64}/g,'#[private]'));process.exitCode=1;});
