'use strict';
// Open the standalone site, navigate to a real Jet, create a browser Drop and stop it.
// Requires the unpacked site, full Chromium, OpenSSL and an ordinary test profile.
// DNS, certificates and credentials are disposable. The manager link stays private.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const {once} = require('node:events');
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const {cluster, until, native} = require('../../tests/support/cluster.cjs');
const {launch} = require('../../tests/browser-launcher.cjs');
const names = ['www.safecloud.test', 'foo-bar-jet.safecloud.test', 'alternate.example.test'];
const mime = {
    '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml',
    '.png':'image/png', '.woff2':'font/woff2', '.mp4':'video/mp4', '.json':'application/json'
};

function website(root, key, cert) {
    return https.createServer({key:fs.readFileSync(key), cert:fs.readFileSync(cert)}, (req, res) => {
        let file;
        try {
            const name = new URL(req.url,'https://'+names[0]).pathname;
            file = fs.realpathSync(path.join(root, name === '/' ? 'index.html' : decodeURIComponent(name)));
            const type = mime[path.extname(file)];
            if (!file.startsWith(root+path.sep) || !type || req.method !== 'GET') throw Error();
            const bytes = fs.readFileSync(file);
            res.writeHead(200, {'content-type':type, 'content-length':bytes.length});
            res.end(bytes);
        } catch {
            res.writeHead(404).end();
        }
    });
}

async function main() {
    assert(process.argv[2] && process.argv[2] !== '--native',
        'Pass the unpacked website folder, then optionally --native');
    const root = fs.realpathSync(process.argv[2]);
    for (const name of ['index.html','drop.html','drop.js']) assert(fs.statSync(path.join(root,name)).isFile());
    const lab = cluster('safecloud-site-drop-');
    const key = path.join(lab.dir,'fixture.key'), cert = path.join(lab.dir,'fixture.crt');
    let server, browser;
    const observed = [], reports = [];
    const capture = async (page, title) => {
        if (!process.env.SAFECLOUD_SCREENSHOT_DIR) return;
        const base = process.env.SAFECLOUD_SCREENSHOT_DIR;
        fs.mkdirSync(base, {recursive:true});
        await page.screenshot({path:path.join(base,title+'.png'), animations:'disabled'});
    };
    try {
        execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
            '-subj','/CN='+names[0],'-addext','subjectAltName='+names.map(h=>'DNS:'+h).join(','),
            '-keyout',key,'-out',cert], {stdio:'ignore'});
        server = website(root,key,cert);
        server.listen(0, '127.0.0.1');
        await once(server,'listening');
        const site = 'https://'+names[0]+':'+server.address().port;
        browser = await launch({channel:'chromium', args:[
            '--no-proxy-server', '--host-resolver-rules='+names.map(name=>'MAP '+name+' 127.0.0.1').join(', ')
        ]});
        for (const tls of [false,true]) {
            const node = await lab.create(tls?'Hosted Jet':'Local Jet');
            const config = {Safecloud:{
                node:{host:'127.0.0.1',port:node.port}, storage:{backend:'indexeddb'},
                requirePayment:false, apps:{enabled:false}, swarm:{enabled:false}
            }};
            if (tls) config.Q = {node:{https:{key,cert}}};
            fs.writeFileSync(path.join(node.cwd,'local','app.json'), JSON.stringify(config));
            const jet = lab.processFor('jet', ['--manage'], node.cwd);
            const link = await until(()=>jet.log.match(/Private local manager .+?: (http:\/\/127\.0\.0\.1:\d+\/#[a-z0-9_-]{43})/i)?.[1]);
            const owner = await browser.newPage();
            owner.on('dialog', dialog=>dialog.accept());
            await owner.goto(link);
            await owner.locator('#settings').waitFor({state:'visible'});
            assert.equal(new URL(owner.url()).hash,'');
            const origins = tls ? names.slice(1).map(n=>'https://'+n+':'+node.port) : ['http://localhost:'+node.port];
            const ctx = await browser.newContext({ignoreHTTPSErrors:true, viewport:{width:1440,height:940}});
            const approved = new Set([site,...origins]);
            await ctx.route(/^https?:/, request => {
                if (approved.has(new URL(request.request().url()).origin)) return request.continue();
                observed.push('Unexpected website request to '+new URL(request.request().url()).hostname);
                return request.abort();
            });
            const page = await ctx.newPage();
            page.on('pageerror', e=>observed.push(e.name));
            const auth = await ctx.newCDPSession(page);
            await auth.send('WebAuthn.enable');
            const {authenticatorId} = await auth.send('WebAuthn.addVirtualAuthenticator',{options:{
                protocol:'ctap2',ctap2Version:'ctap2_1',transport:'internal',hasResidentKey:true,
                hasUserVerification:true,hasPrf:true,isUserVerified:true,automaticPresenceSimulation:true
            }});
            const credentialCount = async () => (await auth.send('WebAuthn.getCredentials',{authenticatorId})).credentials.length;
            const home = await ctx.newPage();
            home.on('pageerror',e=>observed.push(e.name));
            for (const [index,origin] of origins.entries()) {
                const width = tls && index === 0 ? 390 : 1440;
                const id = !tls ? 'localhost' : index === 0 ? 'hosted' : 'alternate';
                const viewport = {width, height:width === 390 ? 844 : 940};
                await page.setViewportSize(viewport);
                await home.setViewportSize(viewport);
                await home.goto(origin+'/');
                await home.waitForSelector('#telemetry');
                assert.equal(await home.locator('#switch').count(),0);
                const status = () => home.evaluate(async()=> (await fetch('/Safecloud/api/status')).json());
                assert.equal((await status()).drops,0);
                let navigations = 0;
                const count = req => {
                    if (new URL(req.url()).origin === origin && req.isNavigationRequest()) navigations++;
                };
                page.on('request',count);
                await page.goto(site+'/');
                await page.locator('a.join[href="drop.html"]').click();
                await page.waitForURL(site+'/drop.html');
                await page.locator('#jet-address').fill(origin+'/Safecloud/');
                assert.equal(await page.locator('#drop-url').innerText(),origin+'/Drop');
                assert.equal(navigations,0);
                await capture(page,id+'-website');
                await page.locator('#drop-join button[type="submit"]').click();
                await page.waitForURL(origin+'/Drop');
                await page.waitForFunction(()=>!document.querySelector('#launch')?.disabled);
                assert.equal(navigations,1);
                page.off('request',count);
                assert.equal((await status()).drops,0);
                const before = await credentialCount();
                await page.locator('#storageUnit').selectOption('MiB');
                await page.locator('#quota').fill('2');
                assert.equal(await page.locator('#quotaValue').textContent(),'2 MiB');
                await page.locator('#quota').blur();
                assert.equal((await status()).drops,0);
                await page.bringToFront();
                await page.locator('#launch').click();
                await page.waitForFunction(()=>!document.getElementById('live').hidden ||
                    document.getElementById('message').textContent.includes('Reload to try again.'),null,{timeout:35000});
                if (!await page.locator('#live').isVisible()) {
                    await capture(page,id+'-reason');
                    throw Error('Drop setup status '+(await page.locator('#message').textContent()).slice(0,180));
                }
                await page.locator('#live').waitFor({state:'visible',timeout:35000});
                await until(async()=> (await status()).drops===1);
                const {capacityBytes} = await status();
                assert.equal(capacityBytes,2*1024*1024);
                assert.equal(await credentialCount(),before+1);
                await home.locator('#refresh').click();
                await home.waitForFunction(()=>document.getElementById('drops').textContent==='1');
                await capture(home,id+'-participation');
                await capture(page,id+'-drop');
                await page.locator('#stop').click();
                await page.locator('#setup').waitFor();
                await until(async()=> (await status()).drops===0);
                await owner.locator('#mode').selectOption('private');
                await owner.locator('#switch button').click();
                await owner.waitForFunction(()=>document.getElementById('visibility').textContent==='Private');
                await home.goto(origin+'/');
                await home.locator('#private').waitFor({state:'visible'});
                assert(!('drops' in await status()));
                await home.locator('main a[href="/Drop"]').click();
                await home.waitForURL(origin+'/Drop');
                await home.locator('#setup').waitFor();
                assert(!await home.locator('#live').isVisible());
                reports.push({entry:id,width,capacityBytes,started:1,stopped:0,privateVisitorCanJoin:true});
                console.log('PASS',id,'website, consent, registered capacity, stop and private visitor link');
                if (index+1 < origins.length) {
                    await owner.locator('#mode').selectOption('public');
                    await owner.locator('#switch button').click();
                    await owner.waitForFunction(()=>document.getElementById('visibility').textContent==='Public');
                }
            }
            await ctx.close();
            await owner.close();
            await lab.stop(jet);
        }
        assert.deepEqual(observed,[]);
        console.log(JSON.stringify({native, browser:browser.version(),reports}));
    } finally {
        if (browser) await browser.close();
        if (server) { server.close(); server.closeAllConnections(); }
        await lab.close();
    }
}
main().catch(e=>{
    console.error(String(e.stack).replace(/#[a-z0-9_-]{32,}/gi,'#[redacted]'));
    process.exitCode=1;
});
