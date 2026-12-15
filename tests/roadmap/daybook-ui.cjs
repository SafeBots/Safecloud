'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {once}=require('node:events');
const {launch}=require('../browser-launcher.cjs');
const {cluster,port,until,native}=require('../support/cluster.cjs');
async function main() {
    const c=cluster('daybook-'),browser=await launch(),errors=[];
    const file=n=>path.join(c.dir,n),workspace=file('New Room');
    const p=await port(),shots=process.env.SAFECLOUD_SCREENSHOT_DIR;
    let child,output;
    async function start(files=[]) {
        output='';
        child=cp.spawn(process.execPath,['examples/room/start.cjs',workspace,String(p),...files],
            {env:{...process.env,SAFECLOUD_NATIVE:native?'1':'0'},stdio:['ignore','pipe','pipe']});
        for(const s of [child.stdout,child.stderr])s.on('data',b=>{output+=b;});
        return until(()=>{
            if(child.exitCode!==null)throw Error('Room exited');
            const value=output.split('\n').find(v=>v.startsWith('{"url":'));
            if(value)return JSON.parse(value);
        },15000);
    }
    async function stop() {
        if(child&&child.exitCode===null){const done=once(child,'exit');child.kill();await done;}
    }
    async function screen(page,label) {
        if(!shots)return;
        fs.mkdirSync(shots,{recursive:true});
        await page.screenshot({path:path.join(shots,'daybook-'+label+'.png'),fullPage:true});
    }
    try {
        const {url}=await start();
        async function register(name,viewport) {
            const ctx=await browser.newContext({viewport}),page=await ctx.newPage();
            page.setDefaultTimeout(12000);
            const session=await ctx.newCDPSession(page);
            await session.send('WebAuthn.enable');
            await session.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',
                hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
            page.on('pageerror',e=>errors.push(e.message));
            page.on('console',m=>{if(m.type()==='error'&&m.text().includes('Content Security Policy'))errors.push(m.text());});
            await page.goto(url);
            await page.selectOption('#user',name);
            const download=page.waitForEvent('download');
            await page.click('#register');
            const credential=await download;
            assert.equal(credential.suggestedFilename(),name+'.json');
            await credential.saveAs(file(name+'.json'));
            assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file(name+'.json'))).credential),['id','publicKeySpki']);
            return page;
        }
        const [a,b]=await Promise.all([
            register('alice',{width:1340,height:900}),register('bob',{width:390,height:844})]);
        await stop();
        const cfg=await start([file('alice.json'),file('bob.json')]);
        assert.deepEqual(cfg.enrolled,['alice','bob']);assert.equal(cfg.url,url);
        await Promise.all([a.reload(),b.reload()]);
        await screen(a,'signin');
        await a.click('#login');await a.waitForSelector('#work');
        await a.click('#access');await a.selectOption('#level','20');await a.click('#apply');
        await a.waitForSelector('#permissions',{state:'hidden'});
        await b.click('#login');await b.waitForSelector('#work');
        const notes='Thursday · Open studio\n\nMeet at the print shop at 10. Bring the blue proofs and a few samples of the heavier paper.\n\nNext steps\n— Compare paper weights\n— Pick a cover colour\n— Send the final layout to the bindery';
        await a.fill('#notes',notes);
        await b.waitForFunction(value=>document.querySelector('#notes').value===value,notes);
        const send=async(page,value,index)=>{
            await page.fill('#message',value);await page.press('#message','Enter');
            for(const x of [a,b])await x.waitForFunction(n=>document.querySelectorAll('article').length===n,index);
        };
        await send(a,'I added the plan for Thursday. Can you bring the latest samples?',1);
        await send(b,'Yes, I’ll bring both paper weights. The recycled one looks good in daylight.',2);
        await send(a,'Great. Let’s compare them by the window.',3);
        await a.waitForFunction(()=>document.getElementById('state').textContent==='Live');
        for(const page of [a,b]) {
            assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
            assert.equal(await page.locator('#notice').isVisible(),false);
        }
        for(const page of [a,b])await page.locator('header').click({position:{x:5,y:5}});
        await screen(a,'desktop');await screen(b,'mobile');
        await a.click('#access');await a.selectOption('#level','0');await a.click('#apply');
        await b.waitForFunction(()=>document.getElementById('state').textContent==='Access ended');
        assert.equal(await b.locator('#message').isDisabled(),true);
        await a.click('#leave');await a.waitForSelector('#signin');
        assert.deepEqual(errors,[]);
        console.log(JSON.stringify({native,passed:'Daybook passkey enrollment, two signed users, live notes, chat, revoke and logout'}));
    } catch(e) {
        console.error(errors,output?.split('\n').filter(x=>x.includes('Error')).slice(-4));
        for(const ctx of browser.contexts())for(const page of ctx.pages())
            console.error(await page.locator('body').innerText({timeout:500}).catch(()=>''));throw e;
    } finally {await browser.close();await stop();await c.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
