'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {once}=require('node:events');
const net=require('node:net');

// A browser may establish an extra connection before using it. Both the
// frontend and API must shut down even if that browser tab remains open.
async function withPreconnections(origin, action) {
    const {api}=await (await fetch(origin+'/_safe/bootstrap.json')).json();
    const sockets=[];
    try {
        for(const site of [origin,api]) {
            const u=new URL(site);
            assert.equal(u.hostname,'127.0.0.1');
            const socket=net.connect(Number(u.port),u.hostname);
            sockets.push(socket);
            socket.on('error',()=>{}); // a forced close may reset an unused connection
            await once(socket,'connect');
            socket.resume();
        }
        await action();
        await until(()=>sockets.every(s=>s.destroyed),5000);
    } finally {for(const socket of sockets)socket.destroy();}
}

const {cluster,native,until}=require('../support/cluster.cjs'),{launch}=require('../browser-launcher.cjs');
async function main() {
    const c=cluster('sc-desktop-apps-'),browser=await launch(),errors=[];
    const shots=process.env.SAFECLOUD_SCREENSHOT_DIR;
    const desktop=path.join(c.dir,'Private data');
    const context=await browser.newContext({viewport:{width:1350,height:910},acceptDownloads:true});
    const watch=p=>{p.setDefaultTimeout(20000);p.on('pageerror',e=>errors.push(e.message));};
    context.on('page',watch);
    let app,page,privateOrigins;
    const capture=async(p,name)=>{
        if(!shots)return;
        fs.mkdirSync(shots,{recursive:true});
        await p.screenshot({path:path.join(shots,name+'.png'),fullPage:true});
    };
    const open=async()=>{
        app=c.processFor('client',['--data-dir',desktop,'--no-open','--port','0'],c.dir);
        const url=await until(()=>app.log.match(/Open (http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]{64})/)?.[1]);
        page=await context.newPage();
        await page.goto(url);
        await page.getByText('Local Client ready.',{exact:false}).waitFor();
        assert.equal(new URL(page.url()).hash,'');
        assert.equal((await fetch(new URL('/api/apps/tally/open',url),{method:'POST'})).status,401);
        await capture(page,'client-home');await page.click('[data-tab=apps]');
    };
    async function launchApp(id) {
        const [child]=await Promise.all([context.waitForEvent('page',{timeout:10000}),page.click('#'+id+' [data-action=open]')]);
        await child.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/.*/);
        if(id==='tally')await child.waitForFunction(()=>document.getElementById('live')?.textContent==='Connected');
        else await child.waitForFunction(()=>document.getElementById('save')?.disabled===false);
        const origin=new URL(child.url()).origin;
        assert.notEqual(origin,new URL(page.url()).origin);
        assert.equal(await child.evaluate(()=>sessionStorage.getItem('safecloud-desktop-session')),null);
        assert.equal((await fetch(origin+'/api/status')).status,404);
        assert.equal(new URL(child.url()).hash,'');return child;
    }
    const startRole=async id=>{
        await page.click('#'+id+'Start');
        await page.waitForFunction(id=>document.getElementById(id+'State').textContent==='running',id,{timeout:35000});
    };
    async function quit() {
        const done=once(app.child,'exit');
        await page.click('#quit');
        await Promise.race([done,new Promise((_,reject)=>setTimeout(()=>reject(Error('Quit timeout')),10000).unref())]);
        for(const p of context.pages())await p.close();
    }
    try {
        await open();
        const tally=await launchApp('tally'),pocket=await launchApp('pocket');
        privateOrigins=[tally,pocket].map(p=>new URL(p.url()).origin);
        assert.notEqual(...privateOrigins);
        await tally.click('#up');await tally.waitForFunction(()=>document.querySelector('#count').value==='1');
        await pocket.fill('#title','Travel notebook');await pocket.click('#rename button');
        await pocket.getByText('Notebook renamed').waitFor();
        await pocket.fill('#label','Packing list');
        await pocket.fill('#text','Two books, a sketchpad and a travel adapter.\n\nRemember to pick up the train tickets on Friday.');
        await pocket.setInputFiles('#attach',{name:'saturday.txt',mimeType:'text/plain',buffer:Buffer.from('only-private-pocket-7742')});
        await pocket.click('#save');
        await pocket.getByText('Saved · revision 1').waitFor();
        await capture(pocket,'pocket-desktop');
        await pocket.setViewportSize({width:390,height:844});
        assert.ok(await pocket.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await capture(pocket,'pocket-mobile');
        for(const id of ['tally','pocket']) {
            await page.click('#'+id+' [data-action=verify]');
            await page.locator('#'+id).getByText('Replay verified',{exact:false}).waitFor();
        }
        await capture(page,'client-apps');
        await page.setViewportSize({width:390,height:844});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await capture(page,'client-apps-mobile');
        await page.click('#tally [data-action=revoke]');
        await page.getByText('Access revoked.').waitFor();
        await tally.waitForFunction(()=>document.querySelector('#live').textContent!=='Connected');
        await withPreconnections(privateOrigins[0],async()=>{
            const route='**/api/apps/tally/stop';
            const pending=Promise.withResolvers();
            await page.route(route,request=>pending.resolve(request),{times:1});
            await page.click('#tally [data-action=stop]');
            const request=await Promise.race([pending.promise,new Promise((_,reject)=>
                setTimeout(()=>reject(Error('Stop request timeout')),10000).unref())]);
            try {
                assert.equal(await page.getAttribute('#catalog','aria-busy'),'true');
                assert.equal(await page.locator('#catalog button:enabled').count(),0);
            } finally {await request.continue();}
            await page.getByText('App stopped.',{exact:false}).waitFor();
            await page.locator('#tally [data-action=open]:enabled').waitFor();
        });
        await assert.rejects(fetch(privateOrigins[0]));
        await page.setViewportSize({width:1350,height:950});
        await page.click('[data-tab=network]');
        await startRole('jet');
        const jet=new URL(await page.getAttribute('#jetLink','href')).origin;
        assert.ok(!privateOrigins.includes(jet));
        const forbidden=await fetch(jet+'/api/status');
        assert.ok(forbidden.status!==200 || !(await forbidden.text()).includes('backupLimit'));
        await startRole('drop');
        assert.match(await page.textContent('#dropStats'),/Verified round trip/);
        await capture(page,'client-network');
        await page.click('#jetStop');
        await page.waitForFunction(()=>['jet','drop'].every(id=>document.getElementById(id+'State').textContent==='disabled'));
        await assert.rejects(fetch(jet));
        await withPreconnections(privateOrigins[1],quit);await assert.rejects(fetch(privateOrigins[1]));
        await open();
        const restored=await launchApp('pocket');
        assert.equal(new URL(restored.url()).origin,privateOrigins[1]);
        assert.equal(await restored.inputValue('#title'),'Travel notebook');
        assert.equal(await restored.inputValue('#label'),'Packing list');
        const [download]=await Promise.all([restored.waitForEvent('download'),restored.click('#file')]);
        assert.equal(fs.readFileSync(await download.path(),'utf8'),'only-private-pocket-7742');
        const second=await launchApp('tally');
        assert.equal(await second.locator('#count').evaluate(el=>el.value),'1');
        await page.click('[data-tab=network]');
        await startRole('jet');await startRole('drop');
        const restarted=new URL(await page.getAttribute('#jetLink','href')).origin;
        assert.equal(new URL(jet).hostname,'localhost');
        assert.equal(restarted,jet);
        assert.match(await page.textContent('#dropStats'),/2 objects/);
        await c.stop(app,'SIGKILL');
        await until(()=>fetch(restarted,{signal:AbortSignal.timeout(500)}).then(()=>false,()=>true));
        await assert.rejects(fetch(privateOrigins[0]));
        for(const folder of ['optional-jet','optional-drop','private-apps']) {
            const dir=path.join(desktop,folder);
            for(const f of fs.readdirSync(dir,{recursive:true,withFileTypes:true}))if(f.isFile()) {
                const buf=fs.readFileSync(path.join(f.parentPath,f.name));
                for(const text of ['only-private-pocket-7742','Travel notebook','Packing list'])assert.ok(!buf.includes(text));
            }
        }
        assert.deepEqual(errors,[]);
        console.log(JSON.stringify({native,apps:2,verifiedJournals:2,revocation:true,restoredAttachment:true,
            separateLocalJet:true,dropRoundTrip:true,preconnectionsClosed:true,completeShutdown:true,forcedShutdown:true}));
    } catch(e) {
        console.error('Browser errors',errors);
        for(const p of context.pages())console.error((await p.locator('body').innerText({timeout:800}).catch(()=>''))?.slice(-650));
        throw e;
    } finally {await browser.close();await c.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
