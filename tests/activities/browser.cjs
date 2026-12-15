'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{once}=require('node:events');
const {cluster,native,until}=require('../support/cluster.cjs');
const {launch}=require('../browser-launcher.cjs');
const c=cluster('sc-browser-app-');
const file=name=>path.join(c.dir,name),errors=[];
let browser,server;
const exe=process.argv.includes('--jet')?'jet':'client';
async function command(kind,args) {
    const proc=c.processFor(kind,['app',...args],c.dir);
    const [code]=await once(proc.child,'close');
    if(code!==0)throw Error(proc.log.slice(-600));
    return JSON.parse(proc.log.trim().split('\n').find(x=>x.startsWith('{')));
}
async function main() {
    const jet=await c.create('repository');await c.start(jet,{packageStore:{enabled:true}});
    const publisher=await command('client',['publish','--peer',jet.url,'--source',path.resolve('examples/activities/counter'),
        '--key-file',file('publisher')]);
    const acquired=await command(exe,['fetch','--peers',jet.url,'--publisher',publisher.publisher,'--cid',publisher.cid,'--out',file('codes')]);
    assert.equal(acquired.cid,publisher.cid);
    await c.stop(jet.process);
    const args=['--dir',file('private app'),'--key-file',file('owner')];
    const cli=(op,...opts)=>command(exe,[op,...args,...opts]);
    const config=await cli('init','--source',file('codes'),'--publisher',publisher.publisher,'--cid',publisher.cid,
        '--type','counter','--activity','kitchen','--actor','alice','--methods','add',...exe==='client'?['--collections','notes','--objects','yes']:[]);
    assert.notEqual(config.site,config.api);
    const invite=async name=>{
        await cli('invite','--actor','alice','--invite-file',file(name),
            ...exe==='client'?['--vault',name==='first'?'write':'read']:[]);
        assert.equal(fs.statSync(file(name)).mode&0o777,0o600);
        return fs.readFileSync(file(name),'utf8').trim();
    };
    const first=await invite('first'),second=await invite('second');
    const start=async()=>{
        server=c.processFor(exe,['app','serve',...args],c.dir);
        await until(async()=>{
            if(server.child.exitCode!==null)throw Error(server.log.slice(-300));
            const res=await fetch(config.site+'/_safe/bootstrap.json');
            return res.ok && (await res.json()).package===config.cid;
        },15000);
        assert.ok(!server.log.includes('#pair='));
    };
    await start();
    browser=await launch();
    const page=async (url,viewport)=>{
        const context=await browser.newContext({viewport});
        const p=await context.newPage();
        p.on('pageerror',e=>errors.push(e.message));
        await p.goto(url);
        await p.waitForFunction(()=>document.querySelector('#live').textContent!=='Connecting');
        if(await p.textContent('#live')!=='Connected')throw Error('App failed to start: '+await p.textContent('#status'));
        assert.equal(p.url(),config.site+'/');
        await p.evaluate(async()=>{window.client=await SafecloudSDK.connectApp();});
        return p;
    };
    const wait=(p,n)=>p.waitForFunction(n=>document.querySelector('#count').value===String(n),n,{timeout:15000});
    const a=await page(first,{width:1240,height:820}),b=await page(second,{width:390,height:844});
    const bDevice=await b.evaluate(()=>client.device);
    assert.equal(await a.evaluate(()=>client.actor),'alice');
    assert.equal(await a.evaluate(()=>client.privateKey),undefined);
    assert.equal(await b.evaluate(()=>document.body.scrollWidth<=innerWidth),true);
    assert.equal(await b.evaluate(()=>client.access),exe==='client'?'read':'none');
    let blob;
    if(exe==='client') {
        const result=await a.evaluate(async()=>{
            const col=client.db.collection('notes');
            const docs=await client.db.commit([
                {collection:'notes',id:'today',expected:0,value:{title:'private-vault-title-437'}},
                {collection:'notes',id:'later',expected:0,value:{title:'Buy tea'}}
            ]);
            const failed=await client.db.commit([
                {collection:'notes',id:'rollback',expected:0,value:{title:'missing'}},
                {collection:'notes',id:'today',expected:0,value:{title:'wrong'}}
            ]).then(()=>0,e=>e.status);
            const writes=await Promise.allSettled([col.set('later',{title:'A'},1),col.set('later',{title:'B'},1)]);
            const f=await client.storage.put(new TextEncoder().encode('sensitive-blob-498'));
            const sample=crypto.getRandomValues(new Uint8Array(32768));
            const info=await client.storage.put(sample);
            const read=await client.storage.get(info.cid);
            const match=read.length===sample.length&&read.every((b,i)=>b===sample[i]);
            await client.storage.remove(info.cid);
            const missing=await client.storage.get(info.cid).then(()=>0,e=>e.status);
            const denied=await client.db.collection('unapproved').get('later').then(()=>0,e=>e.status);
            return {failed,docs,denied,match,missing,blob:f.cid,rollback:await col.get('rollback'),
                names:(await col.list()).map(x=>x.id),race:writes.filter(r=>r.status==='fulfilled').length};
        });
        blob=result.blob;
        assert.equal(result.failed,409);assert.equal(result.denied,403);
        assert.equal(result.match,true);assert.equal(result.missing,404);
        assert.deepEqual(result.names,['later','today']);assert.equal(result.race,1);
        assert.equal(result.rollback.revision,0);
        assert.equal(result.docs[1].revision,1);
        assert.deepEqual(await b.evaluate(async blob=>{
            const col=client.db.collection('notes');
            const title=(await col.get('today')).value.title;
            const text=new TextDecoder().decode(await client.storage.get(blob));
            const status=await col.remove('today',1).then(()=>0,e=>e.status);
            return {text,title,status};
        },blob),{title:'private-vault-title-437',text:'sensitive-blob-498',status:403});
        assert.equal(await a.evaluate(async()=>{
            const col=client.db.collection('notes');
            await col.remove('later',2);return (await col.get('later')).revision;
        }),3);
    } else await assert.rejects(a.evaluate(()=>client.db.collection('notes').get('today')),/not granted/);
    const bad=await browser.newPage();
    await bad.goto(first); // code consumed, independent storage partition
    await bad.waitForFunction(()=>document.querySelector('#live').textContent==='Offline');
    assert.equal(await bad.isDisabled('#up'),true);
    const denied=await fetch(config.api+'/v1/invoke',{method:'POST',headers:{Origin:'https://foreign.invalid',
        'Content-Type':'application/json'},body:'{}'});
    assert.equal(denied.status,403);
    const html=await fetch(config.site);
    assert.match(html.headers.get('content-security-policy'),/frame-ancestors 'none'/);
    assert.equal((await fetch(config.site+'/internal/instance')).status,404);
    assert.equal((await fetch(config.site+'/package.json')).status,404);
    await a.click('#up');await wait(b,1);
    await b.click('#up');await wait(a,2);
    await a.context().setOffline(true);
    await a.waitForFunction(()=>!navigator.onLine);
    await a.click('#up');await a.waitForFunction(()=>document.querySelector('#status').textContent.includes('pending'));
    assert.equal(await a.evaluate(async()=> (await client.pending()).length),1);
    assert.equal(await a.evaluate(async()=> (await client.cached()).state.count),2);
    await a.context().setOffline(false);await wait(a,3);await wait(b,3);
    await a.context().setOffline(true);
    await a.evaluate(async()=>client.queue('add',{delta:2}));
    await b.click('#up');await wait(b,4);
    await a.context().setOffline(false);
    assert.equal(await a.evaluate(async()=>client.flush().then(()=>0,e=>e.status)),409);
    assert.equal(await a.evaluate(async()=> (await client.pending()).length),1);
    await a.evaluate(()=>client.discard());
    await a.click('#sync');await wait(a,4);
    const shot=process.env.SAFECLOUD_SCREENSHOT_DIR;
    if(shot) {
        fs.mkdirSync(shot,{recursive:true});
        for(const [p,label] of [[a,'desktop'],[b,'mobile']]) {
            await p.screenshot({path:path.join(shot,'activity-'+label+'.png'),fullPage:true});
        }
    }
    await c.stop(server,'SIGKILL');
    const before=await cli('inspect');
    assert.equal(before.version,4);
    await cli('revoke','--grant',bDevice);
    await start();await a.reload();
    await wait(a,4);
    if(exe==='client') {
        assert.deepEqual(await a.evaluate(async blob=>{
            const app=await SafecloudSDK.connectApp();
            try {
                const col=app.db.collection('notes');
                return [(await col.list()).map(x=>x.id),new TextDecoder().decode(await app.storage.get(blob))];
            } finally{app.close();}
        },blob),[['today'],'sensitive-blob-498']);
        assert.equal(await b.evaluate(async()=>client.storage.get('sha256:'+'0'.repeat(64)).then(()=>0,e=>e.status)),403);
    }
    await b.reload();await b.waitForFunction(()=>document.querySelector('#live').textContent==='Offline');
    await a.click('#up');await wait(a,5);
    assert.equal(await b.isDisabled('#up'),true);
    assert.deepEqual(errors,[]);
    await browser.close();browser=null;
    await c.stop(server);
    for(const e of fs.readdirSync(file('private app'),{recursive:true,withFileTypes:true}))if(e.isFile()) {
        const buf=fs.readFileSync(path.join(e.parentPath,e.name));
        for(const field of ['private-vault-title-437','sensitive-blob-498'])assert.ok(!buf.includes(field));
    }
    const final=await cli('inspect');assert.equal(final.version,5);
    assert.equal(final.grants.length,1);
    assert.equal(final.role,exe);
    console.log(JSON.stringify({native,role:exe,version:final.version,originSeparated:true,
        passed:'signed pairing, HTTP reads and updates, WebSocket delivery, offline queue, reconnect, stale conflict, restart and revocation'}));
}
main().catch(e=>{console.error(server?.log.slice(-500),e);process.exitCode=1;}).finally(async()=>{
    await browser?.close();await c.close();
});
