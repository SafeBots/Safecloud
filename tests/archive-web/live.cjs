'use strict';
// Exercise the actual Files surface, browser APIs and Jet endpoints. No remote
// Jet, user credentials or money are involved. --native launches the built Jet.
const http=require('node:http'),express=require('express');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const assert=require('node:assert/strict'),{once}=require('node:events');
const {cluster,until,native}=require('../support/cluster.cjs');
const {launch}=require('../browser-launcher.cjs');
const S=require('../../classes/Safecloud/DB/Signed');
const Demo=require('../../classes/Safecloud/ArchiveDemo');
const A=require('../../web/archive/codec');
const N=require('../../web/archive/network');
const root=path.join(__dirname,'../..'),shots=process.env.SAFECLOUD_SCREENSHOT_DIR;
const password='mist copper summer lemon',MiB=1024**2;
async function website(){
    const app=express(),assets=path.join(root,'web/archive');
    if(process.env.SAFECLOUD_SITE_ROOT)app.use(express.static(process.env.SAFECLOUD_SITE_ROOT));
    else{
        const home=fs.readFileSync(path.join(assets,'index.html'),'utf8')
            .replace('data-jet="current"','data-jet="https://jet1.safecloud.network"');
        app.get('/files.html',(req,res)=>res.send(home));
        app.use('/Safecloud/archive',express.static(assets));
    }
    const server=http.createServer(app);server.listen(0,'127.0.0.1');await once(server,'listening');
    return {server,url:'http://localhost:'+server.address().port+'/files.html'};
}
async function authenticator(p){
    const cdp=await p.context().newCDPSession(p);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{
        protocol:'ctap2',ctap2Version:'ctap2_1',transport:'internal',hasResidentKey:true,hasUserVerification:true,
        hasPrf:true,isUserVerified:true,automaticPresenceSimulation:true
    }});
}
async function shot(p,label){
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'Overflow at '+label);
    if(!shots)return;
    fs.mkdirSync(shots,{recursive:true});
    await p.evaluate(()=>document.fonts.ready);
    await p.screenshot({path:path.join(shots,label+'.png'),fullPage:true});
}
function surface(p){
    const item=name=>p.locator('.sc-item').filter({hasText:name});
    const $=id=>p.locator('[data-id="'+id+'"]');
    const cmd=id=>p.locator('[data-cmd="'+id+'"]:visible').first();
    async function receipt(){
        const [d]=await Promise.all([p.waitForEvent('download',{timeout:90000}),cmd('save').click()]);
        await $('success').waitFor();
        return {link:JSON.parse(fs.readFileSync(await d.path(),'utf8')),path:await d.path()};
    }
    async function restore(name){
        await item(name).click();
        const [d]=await Promise.all([p.waitForEvent('download',{timeout:90000}),p.getByRole('button',{name:'Restore file'}).click()]);
        assert.equal(d.suggestedFilename(),name);
        return fs.readFileSync(await d.path());
    }
    return {$,item,cmd,receipt,restore};
}
function clip(){
    const dir=path.join(root,'examples/video/fixture/clip');
    return Buffer.concat(['header','part0','part1','part2'].map(n=>fs.readFileSync(path.join(dir,n+'.webm'))));
}
async function main(){
    const c=cluster('sc-web-'),site=await website(),errors=[],rows=[];
    let browser,jet;
    try{
        browser=await launch();
        async function page(){
            const p=await browser.newPage({viewport:{width:1380,height:950},acceptDownloads:true});
            p.setDefaultTimeout(18000);
            p.on('pageerror',e=>errors.push(e.message));
            p.on('dialog',d=>d.accept());
            rows.push(p);
            return p;
        }
        jet=await c.create('Jet');
        const signer=crypto.generateKeyPairSync('ed25519').privateKey;
        const base=jet.url.replace('127.0.0.1','localhost');
        await c.start(jet,{reservations:{enabled:true},archiveDemo:{freeBytes:36*MiB,
            checkout:{enabled:true,url:'https://checkout.example.org/reserve',signer:S.publicKey(signer),
                days:7,weiPerGiBDay:'1200000000000000000'}}});
        const fixture=await c.create('Files'),web=await page();
        const recording=process.env.SAFECLOUD_TEST_VIDEO;
        const video=recording?fs.readFileSync(recording):clip(),name=recording?path.basename(recording):'Channel.webm';
        const media=path.join(fixture.cwd,name);
        fs.writeFileSync(media,video);
        const extra=path.join(fixture.cwd,'Measurements.bin');
        const length=34*MiB+183-video.length;
        assert(length>=0);
        fs.writeFileSync(extra,crypto.randomBytes(length));
        const {cmd,$,receipt}=surface(web);
        await web.goto(site.url);
        await web.locator('.sc-files').waitFor();
        await shot(web,'files-site-desktop');
        await web.setViewportSize({width:390,height:844});
        await shot(web,'files-site-mobile');
        await $('video').setInputFiles(media);
        await $('files').setInputFiles(extra);
        await $('jet').fill(base);
        await $('password').fill(password);
        await cmd('check').click();
        await web.getByText(/This backup fits/).waitFor();
        assert(!(await $('offer').isVisible()));
        let posted=0,max=0,open=0;
        web.on('request',r=>{
            if(!r.url().endsWith('/archives/part')||r.method()!=='POST')return;
            posted++;max=Math.max(max,++open);
            assert(!r.postData().includes(password)&&!r.postData().includes(name));
        });
        web.on('response',r=>{if(r.url().endsWith('/archives/part')&&r.request().method()==='POST')open--;});
        const {link}=await receipt();
        assert.equal(link.backend,'jet');assert.equal(link.pages.length,posted);
        assert(posted>128&&max>1);
        assert(!JSON.stringify(link).includes(name));
        await shot(web,'files-upload-mobile');
        const dir=await c.create('Client');
        const client=c.processFor('client',['--port','0','--data-dir',dir.cwd,'--no-open'],dir.cwd);
        const url=await until(()=>client.log.match(/Open (http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]{64})/)?.[1]);
        const desktop=await page(),d=surface(desktop);
        // Test a browser that downloads restored files instead of using the
        // optional system file picker. Other coverage exercises disk handles.
        await desktop.addInitScript(()=>{delete window.showSaveFilePicker;});
        await desktop.goto(url);
        await d.cmd('open').click();
        await d.$('link').setInputFiles({name:'archive-link.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(link))});
        await d.$('read-jet').fill(base);
        await d.$('unlock-password').fill(password);
        await d.cmd('unlock').click();
        await d.item(name).waitFor();
        assert((await d.restore(name)).equals(video));
        assert((await d.restore('Measurements.bin')).equals(fs.readFileSync(extra)));
        console.log('PASS Website to Jet to desktop, over 32 MiB, parallel uploads and byte-exact file and video restore.');
        const personal=await page(),j=surface(personal);
        await authenticator(personal);
        await personal.goto(base+'/Backup');
        await j.$('video').setInputFiles({name:'Short.webm',mimeType:'video/webm',buffer:clip()});
        await j.$('method').selectOption('passkey');
        await j.$('extra').check();
        await j.$('password').fill(password);
        const personalLink=(await j.receipt()).link;
        const original=N.connection(base);
        await assert.rejects(A.open(await N.source(original,personalLink),password),/unlock method/);
        await j.cmd('browse').click();
        assert.equal(await j.$('unlock-method').inputValue(),'passkey');
        assert(await j.$('unlock-extra').isChecked());
        await j.$('unlock-password').fill('different volume password');
        await j.cmd('unlock').click();
        await personal.getByText('Incorrect password or damaged volume.').waitFor();
        await j.$('unlock-password').fill(password);
        await j.cmd('unlock').click();await j.item('Short.webm').waitFor();
        console.log('PASS Matching site passkey and separate password both required.');
        const drop=await page();await authenticator(drop);
        await drop.goto(base+'/Drop');
        await drop.waitForFunction(()=>!document.querySelector('#launch').disabled);
        await drop.selectOption('#storageUnit','MiB');await drop.fill('#quota','32');
        await drop.click('#launch');await drop.locator('#live').waitFor({timeout:35000});
        await until(async()=> (await (await fetch(base+'/Safecloud/api/status')).json()).capacityBytes===32*MiB);
        const borrower=await page(),b=surface(borrower);
        await borrower.addInitScript(()=>{delete window.showSaveFilePicker;});
        await borrower.goto(base+'/Backup');
        const note='Summer film notes';
        await b.$('files').setInputFiles({name:'Production.txt',mimeType:'text/plain',buffer:Buffer.from(note)});
        await b.$('password').fill(password);
        const dropLink=(await b.receipt()).link;
        assert.equal(dropLink.backend,'drops');
        await b.cmd('browse').click();
        await b.$('unlock-password').fill(password);await b.cmd('unlock').click();
        assert.equal((await b.restore('Production.txt')).toString(),note);
        console.log('PASS Browser Drop stored and returned an ordinary archive.');
        await borrower.reload();
        const reserved=Buffer.alloc(3*MiB+106,37);
        await b.$('files').setInputFiles({name:'Footage.bin',mimeType:'application/octet-stream',buffer:reserved});
        await b.$('password').fill(password);
        await b.cmd('check').click();await b.$('offer').waitFor();
        assert(await b.cmd('save').isDisabled());
        await b.cmd('quote').click();await b.$('checkout').waitFor();
        const pay=new URL(await b.$('pay').getAttribute('href'));
        assert.equal(pay.origin,'https://checkout.example.org');
        const terms=Object.fromEntries(Demo.TERMS.map(k=>[k,['bytes','days'].includes(k)?Number(pay.searchParams.get(k)):pay.searchParams.get(k)]));
        const payment=S.sign(signer,Demo.PAY,terms);
        await b.$('payment').setInputFiles({name:'payment.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(payment))});
        await borrower.getByText(/Receipt selected/).waitFor();
        const reservedLink=(await b.receipt()).link;
        assert.equal(reservedLink.backend,'reserved');
        await b.cmd('browse').click();await b.$('unlock-password').fill(password);
        await b.cmd('unlock').click();
        assert((await b.restore('Footage.bin')).equals(reserved));
        const leases=await drop.evaluate(async()=>{
            const db=await new Promise((resolve,reject)=>{
                const r=indexedDB.open('Q.Safecloud.Drops');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
            });
            const all=await new Promise((resolve,reject)=>{
                const r=db.transaction('lru','readonly').objectStore('lru').getAll();
                r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
            });
            db.close();return all.filter(r=>r.leases?.length).map(r=>r.cid);
        });
        assert(reservedLink.pages.every(cid=>leases.includes(cid)));
        await drop.click('#stop');await drop.locator('#setup').waitFor();
        assert.deepEqual(errors,[]);
        console.log('PASS '+(native?'native':'source')+' Jet verified a test receipt and reserved every page on a browser Drop.');
    }catch(e){
        for(const p of rows)if(!p.isClosed()){
            const message=await p.evaluate(()=>['message','saved-title','allowance','archive-details'].map(k=>
                document.querySelector('[data-id="'+k+'"]')?.textContent?.slice(0,165)).filter(Boolean)).catch(()=>[]);
            if(message.length)console.error(new URL(p.url()).pathname,...message);
        }
        if(errors.length)console.error(errors);
        throw e;
    }finally{
        site.server.close();site.server.closeAllConnections();await browser?.close();await c.close();
    }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
