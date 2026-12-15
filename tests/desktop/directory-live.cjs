'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const cp=require('node:child_process');
const {cluster,native,until,command}=require('../support/cluster.cjs'),{launch}=require('../browser-launcher.cjs');
const P=require('../../classes/Safecloud/Registration/Protocol');
const {Package,Distribution}=require('../../classes/Safecloud/Activities');
const c=cluster('sc-directory-');
async function run() {
    const browser=await launch();
    try {
        const a=await c.create('source'),dir=path.join(a.cwd,'local','jet-directory');
        fs.mkdirSync(dir,{mode:0o700});
        const registrar=P.material(crypto.randomBytes(32)),owner=P.material(crypto.randomBytes(32));
        const name='silver-otter-123456789a-jet.safecloud.network',now=Date.now();
        function snapshot(n) {
            const s=P.snapshot(registrar,[{jet:owner.id,hostname:name,verifiedAt:n,expires:n+1800000}],n);
            fs.writeFileSync(path.join(dir,'snapshot.json'),JSON.stringify(s),{mode:0o600});
        }
        snapshot(now);
        await c.start(a,{network:{mode:'public'},jetDirectory:{enabled:true,
            registrarKey:registrar.id,registrarUrl:'https://127.0.0.1:14443'},packageStore:{enabled:true}});
        const pack=Package.loadDirectory(path.resolve('examples/activities/counter'));
        await Distribution.publish(a.url,Distribution.announce(owner.privateKey,pack),pack);
        const [exe,args]=command('client',['app','directory','--peer',a.url,'--registrar-key',registrar.id]);
        const verified=JSON.parse(cp.execFileSync(exe,args,{cwd:c.dir,encoding:'utf8'}));
        assert.equal(verified.entries[0].key,owner.id);
        const remote=await browser.newPage();
        await remote.goto(a.url+'/registry/index.html');
        await remote.addScriptTag({url:'/js/jet-directory.js'});
        await remote.getByText('1 package',{exact:true}).waitFor();
        const result=await remote.evaluate(async registrarKey=>SafecloudSDK.directory({peer:location.origin,registrarKey}),registrar.id);
        assert.deepEqual(result,verified);
        assert.equal(await remote.evaluate(registrarKey=>SafecloudSDK.directory({peer:location.origin,registrarKey}).then(()=>false,()=>true),
            owner.id),true);
        const desktop=path.join(c.dir,'client');
        fs.mkdirSync(desktop,{mode:0o700});
        fs.writeFileSync(path.join(desktop,'public-directory.json'),JSON.stringify({peer:a.url,registrarKey:registrar.id}));
        let requests=0;
        const local=await browser.newPage();
        local.on('request',q=>{if(new URL(q.url()).hostname===name)requests++;});
        async function open() {
            const app=c.processFor('client',['--data-dir',desktop,'--no-open','--port','0'],c.dir);
            const url=await until(()=>app.log.match(/Open (http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]{64})/)?.[1]);
            await local.goto(url);await local.click('[data-tab=network]');
            await local.getByText('No listed host is contacted automatically.',{exact:false}).waitFor();
            await local.click('#directoryCheck');
            return app;
        }
        const first=await open();
        await local.getByText('1 registered',{exact:false}).waitFor();
        assert.equal(await local.getAttribute('#registryLink','href'),a.url+'/registry/index.html');
        await local.click('#directoryDetails summary');
        assert.equal(await local.getByText(name,{exact:true}).getAttribute('href'),'https://'+name+'/Safecloud/');
        assert.equal(requests,0);
        await c.stop(first);await c.stop(a.process);
        snapshot(now-3000);
        await c.start(a);
        await open();
        await local.getByText('No current directory verified.',{exact:false}).waitFor();
        assert.ok(await local.locator('#registryLink').isHidden());
        assert.equal(await local.locator('#registered li').count(),0);
        console.log(JSON.stringify({native,verified:['cli','sdk','desktop'],packages:1,rollbackDenied:true,noAutoContact:true}));
    } finally {await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(c.close);
