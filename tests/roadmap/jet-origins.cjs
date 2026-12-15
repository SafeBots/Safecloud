'use strict';
// Two actual browser relying parties, one Jet and a private launcher.
// All DNS mappings, keys, accounts, HTTPS certificates and records are fixtures.
const {launch}=require('../browser-launcher.cjs');
const {cluster,until,native}=require('../support/cluster.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const cp=require('node:child_process');
const shots=process.env.SAFECLOUD_SCREENSHOT_DIR;
const names=['launch.example.test','fallback.example.org.test','other.example.test'];
async function main() {
    const c=cluster('safecloud-jet-origins-');
    const browser=await launch({channel:'chromium',args:['--no-proxy-server','--host-resolver-rules='+names.map(h=>'MAP '+h+' 127.0.0.1').join(', ')]});
    const errors=[];
    async function tab() {
        const ctx=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1440,height:950}});
        const p=await ctx.newPage();
        p.setDefaultTimeout(12000);
        p.on('pageerror',e=>errors.push(e.message));
        p.on('dialog',d=>d.accept());
        const cdp=await ctx.newCDPSession(p);
        await cdp.send('WebAuthn.enable');
        await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{
            protocol:'ctap2',ctap2Version:'ctap2_1',transport:'internal',hasResidentKey:true,hasUserVerification:true,
            hasPrf:true,isUserVerified:true,automaticPresenceSimulation:true
        }});
        return p;
    }
    try {
        const n=await c.create('Origin Jet'), cfg=path.join(n.cwd,'local','app.json');
        const [A,B,C]=names.map(h=>'https://'+h+':'+n.port);
        const key=path.join(c.dir,'fixture.key'),cert=path.join(c.dir,'fixture.crt');
        cp.execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
            '-subj','/CN='+names[0],'-addext','subjectAltName='+names.map(h=>'DNS:'+h).join(','),
            '-keyout',key,'-out',cert],{stdio:'ignore'});
        const settings={Q:{node:{https:{key,cert}}},Safecloud:{node:{host:'127.0.0.1',port:n.port},
            requirePayment:false,admin:{allowDashboardChanges:true,allowDomainChanges:true},swarm:{enabled:false},
            storage:{backend:'indexeddb'},apps:{enabled:false}}};
        const start=async(manage=false)=>{
            fs.writeFileSync(cfg,JSON.stringify(settings),{mode:0o600});
            const p=c.processFor('jet',manage?['--manage']:[],n.cwd);
            await until(()=>p.log.includes('Jet server ready')||p.child.exitCode!==null);
            if (p.child.exitCode!==null) throw Error('Jet startup failed');
            return p;
        };
        const p=await start(true);
        const link=await until(()=>p.log.match(/Private local manager .+?: (http:\/\/127\.0\.0\.1:\d+\/#[a-z0-9_-]{43})/i)?.[1]);
        const owner=await tab(), a=await tab(), b=await tab(), guest=await tab();
        await owner.goto(link);
        await owner.locator('#sites > summary').click();
        const row=(page,origin)=>page.locator('#sites article').filter({hasText:origin});
        async function add(page,origin) {
            await page.fill('#site-origin',origin);
            await page.getByRole('button',{name:'Add domain'}).click();
            await row(page,origin).waitFor();
            return row(page,origin).getByRole('link',{name:/Create passkey/}).getAttribute('href');
        }
        async function enroll(page,url) {
            await page.goto(url);
            await page.click('#create-key');
            await page.locator('#record').waitFor();
            return page.locator('#record-data').inputValue();
        }
        async function approve(page,origin,data) {
            const current=row(page,origin);
            await current.locator('textarea').fill(data);
            await current.getByRole('button',{name:'Review passkey'}).click();
            await current.getByText('Revoke passkey').waitFor();
            await current.getByRole('link',{name:/Sign in/}).waitFor();
        }
        async function signIn(page,url) {
            await page.goto(url);
            await page.locator('#signin').click();
            await page.locator('#settings').waitFor();
            await page.locator('#sites > summary').waitFor();
        }
        const setupA=await add(owner,A);
        const loginA=setupA.slice(0,-6);
        const first=await enroll(guest,setupA);
        assert.equal(JSON.parse(first).origin,A);
        await guest.click('#op-login');
        await guest.locator('#signin').click();
        await guest.waitForFunction(()=>document.querySelector('#error').textContent.includes('not approved'));
        assert.equal(await guest.locator('#settings').count(),0);
        assert.equal((await guest.goto(C+new URL(loginA).pathname)).status(),404);
        const enrollment=await enroll(a,setupA);
        assert.notEqual(enrollment,first);
        await approve(owner,A,enrollment);
        await signIn(a,loginA);
        console.log('PASS Owner approval required. Separate guest setup did not create an administrator.');
        await a.locator('#sites > summary').click();
        const setupB=await add(a,B);
        const loginB=setupB.slice(0,-6);
        const data=await enroll(b,setupB);
        await approve(a,B,data);
        await signIn(b,loginB);
        await row(a,B).getByText('List address',{exact:true}).click();
        await row(a,B).getByText('Unlist address',{exact:true}).waitFor();
        await guest.goto(A+'/');
        await guest.locator('#addressesList a').waitFor();
        assert.equal(await guest.locator('#addressesList a').count(),1);
        assert.equal(await guest.locator('#addressesList a').getAttribute('href'),B+'/Safecloud/');
        assert.equal(await guest.locator('#sites').count(),0);
        await b.locator('#mode').selectOption('private');
        await b.locator('#switch button').click();
        await b.waitForFunction(()=>document.querySelector('#visibility').textContent==='Private');
        await a.locator('#refresh').click();
        await a.waitForFunction(()=>document.querySelector('#visibility').textContent==='Private');
        await guest.reload();
        await guest.locator('#private').waitFor();
        if (shots) {
            fs.mkdirSync(shots,{recursive:true});
            await a.locator('#sites').evaluate(el=>el.scrollIntoView({block:'start'}));
            await a.screenshot({path:path.join(shots,'operator-1440.png')});
        }
        await a.setViewportSize({width:360,height:800});
        assert(await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        const entry='/Safecloud/account/';
        assert.equal((await guest.goto(A+entry)).status(),404);
        await c.stop(p);
        settings.Safecloud.identity={enabled:true,vault:true,origin:A,origins:[B],users:[]};
        const empty=await start();
        assert.equal((await guest.goto(C+entry)).status(),404);
        async function download(page,selector,file) {
            const waiting=page.waitForEvent('download');
            await page.locator(selector).click();
            await (await waiting).saveAs(file);
        }
        async function capture(page,label,width) {
            await page.setViewportSize({width,height:width>800?970:844});
            await page.evaluate(async()=>{await document.fonts.ready; window.scrollTo(0,0);});
            assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),label+' '+width);
            if(shots)await page.screenshot({path:path.join(shots,label+'-'+width+'.png'),fullPage:true});
        }
        async function fields(page) {
            await page.locator('#account-id').fill('ada');
            await page.locator('#account-stream').fill('work/access');
        }
        async function prepare(page,origin) {
            await page.goto(origin+'/Safecloud/');
            const go=page.locator('a[href="/Safecloud/account/"]');
            await go.click();
            await page.waitForURL(origin+entry);
            assert.equal(await page.locator('#address').innerText(),origin);
            if(page===a){
                await capture(page,'access',1440);
                await capture(page,'access',390);
                await capture(page,'access',320);
                await page.setViewportSize({width:1440,height:970});
            }
            await fields(page);
            await page.locator('#new-key').click();
            await page.locator('#enrolled').waitFor();
            const file=path.join(c.dir,'public-'+(page===a?'one':'two')+'.json');
            await download(page,'#save-public',file);
            const data=JSON.parse(fs.readFileSync(file,'utf8'));
            assert.deepEqual(Object.keys(data).sort(),['id','origin','publicKeySpki']);
            assert.equal(data.origin,origin);
            assert.equal(await page.locator('#fingerprint').innerText(),
                require('node:crypto').createHash('sha256').update(Buffer.from(data.publicKeySpki,'hex')).digest('hex'));
            await page.locator('#enter').click();
            await page.locator('#account-status.problem').waitFor();
            assert.match(await page.locator('#account-status').innerText(), /Check|Confirm|operator/);
            assert(await page.locator('#signed-in').isHidden());
            return {file,data};
        }
        const infoA=await prepare(a,A), infoB=await prepare(b,B);
        const ca=infoA.data, cb=infoB.data;
        console.log('PASS Both approved HTTPS sites issued public records. Neither could create an app account before operator enrollment.');
        const scope={publisherId:'ada',streamName:'work/main',operations:['stream.create','stream.update','stream.read']};
        const uiScope={publisherId:'ada',streamName:'work/access',operations:['stream.read']};
        settings.Safecloud.identity.users=[{userId:'ada',credentials:[ca,cb],scopes:[scope,uiScope]}];
        settings.Safecloud.secureStreams={enabled:true};
        await c.stop(empty);
        const restarted=await start();
        await signIn(a,loginA);
        await signIn(b,loginB);
        assert.equal(await b.locator('#mode').inputValue(),'private');
        console.log('PASS Independent HTTPS operator logins, authenticated domain management, alternate address, shared dashboard and restart.');
        const noteText='An encrypted test note on both domains. ☁';
        const protectedFile=path.join(c.dir,'sealed.json');
        async function signIntoApp(page,origin,file,remember=false) {
            await page.goto(origin+entry);
            await fields(page);
            if (page===b) {
                await page.locator('#public-file').setInputFiles(infoA.file);
                await page.locator('#account-status.problem').waitFor();
                assert.match(await page.locator('#account-status').innerText(), /this exact site/);
                assert(await page.locator('#forget').isHidden());
            }
            await page.locator('#public-file').setInputFiles(file);
            await page.locator('#forget').waitFor();
            if (remember) await page.locator('#remember').check();
            await page.locator('#enter').click();
            await page.locator('#signed-in').waitFor();
        }
        await signIntoApp(a,A,infoA.file);
        await a.locator('#create-vault').click();
        await a.locator('#linked').waitFor();
        await a.locator('#vault-note').fill('é'.repeat(16385));
        await a.locator('#save-note').click();
        await a.locator('#account-status.problem').waitFor();
        assert.match(await a.locator('#account-status').innerText(),/32,768 UTF-8 bytes/);
        await a.locator('#vault-note').fill(noteText);
        await download(a,'#save-note',protectedFile);
        assert(!fs.readFileSync(protectedFile).includes(Buffer.from(noteText)));
        await a.locator('#vault-note').clear();
        await signIntoApp(b,B,infoB.file,true);
        await b.locator('#request-link').click();
        await b.locator('#challenge').waitFor();
        const value=await b.locator('#linking-code').innerText();
        assert.match(value,/^[a-f0-9 ]{29}$/);
        await a.locator('#destination').fill(B);
        await a.locator('#pair-code').fill(value);
        await a.locator('#owner-confirm').check();
        await a.locator('#approve button').click();
        await a.getByText('Approved. Choose Finish linking',{exact:false}).waitFor();
        await b.locator('#source').fill(A);
        await b.locator('#complete').click();
        await b.locator('#linked').waitFor();
        await b.locator('#verify-key').click();
        await b.getByText('Verified. This passkey',{exact:false}).waitFor();
        for(const width of [1440,390,320])await capture(b,'vault',width);
        await b.locator('#exit').click();
        await b.locator('#signed-out').waitFor();
        console.log('PASS Owner-linked account vault and encrypted note through the browser UI.');
        async function user(page,rec) {
            await page.goto(rec.origin+'/Safecloud/');
            for(const name of ['ocp','identity-protocol','identity-client']) await page.addScriptTag({url:rec.origin+'/js/'+name+'.js'});
            const account=await page.evaluate(async({id,scope})=>{
                window.session=await SafecloudIdentity.login(id,scope);
                return {id:session.session.userId,audience:session.session.audience};
            },{id:rec.id,scope});
            assert.deepEqual(account,{id:'ada',audience:rec.origin+'/Safecloud/identity'});
        }
        await user(a,ca);
        await a.evaluate(()=>session.streams.mutate('stream.create',{type:'Streams/chat',title:'A private work',
            content:'Available from either address',attributes:{},readLevel:0,writeLevel:0,adminLevel:0,inheritAccess:[]},null));
        const box=await a.evaluate(async()=>{
            const v=session.vault;
            if(!v)throw Error('No PRF extension');
            await v.initialize();
            return v.seal('draft',new TextEncoder().encode('Encrypted cross-domain draft'));
        });
        await user(b,cb);
        const pair=await b.evaluate(()=>session.vault.requestLink());
        await assert.rejects(a.evaluate(({code,origin})=>session.vault.approveLink(code,origin),{code:pair.code,origin:C}),/destination domain/);
        await a.evaluate(({code,origin})=>session.vault.approveLink(code,origin),pair);
        await b.evaluate(origin=>session.vault.finishLink(origin),A);
        const vaultFile=path.join(n.cwd,'local','account-vault','envelopes.sqlite');
        assert(!fs.readFileSync(vaultFile).includes(Buffer.from('Encrypted cross-domain draft')));
        await c.stop(restarted);
        await start();
        // Do not allow the backup browser to consult the first domain.
        let consultedFirst=0;
        await b.context().route(A+'/**',r=>{consultedFirst++;return r.abort('internetdisconnected');});
        await b.goto(B+entry);
        assert.equal(await b.locator('#account-id').inputValue(),'ada');
        assert(await b.locator('#remember').isChecked());
        await b.locator('#enter').click();
        await b.locator('#linked').waitFor();
        assert.deepEqual(await b.evaluate(()=>JSON.parse(localStorage.getItem('safecloud.account.public.v1'))),
            {user:'ada',stream:'work/access',record:cb});
        await b.locator('#sealed-note').setInputFiles(infoB.file);
        await b.locator('#account-status.problem').waitFor();
        assert.equal(await b.locator('#vault-note').inputValue(),'');
        await b.locator('#sealed-note').setInputFiles(protectedFile);
        await b.waitForFunction(text=>document.querySelector('#vault-note').value===text,noteText);
        await b.locator('#exit').click();
        assert.equal(await b.locator('#vault-note').inputValue(),'');
        await b.locator('#forget').click();
        assert.equal(await b.locator('#vault-note').inputValue(),'');
        await b.reload();
        assert.equal(await b.locator('#account-id').inputValue(),'');
        console.log('PASS Encrypted note restored from the second site after restart. Sign-out cleared text and forgetting removed the public record.');
        await user(b,cb);
        const clear=await b.evaluate(async box=>new TextDecoder().decode(await session.vault.unseal('draft',box)),box);
        assert.equal(clear,'Encrypted cross-domain draft');
        await assert.rejects(b.evaluate(box=>session.vault.unseal('other',box),box));
        console.log('PASS PRF, HKDF and encrypted key linking. Second domain decrypts after Jet restart without the first.');
        const work=await b.evaluate(()=>session.streams.read());
        assert.equal(work.stream.content,'Available from either address');
        assert.equal(consultedFirst,0,'Backup sign-in and recovery should not contact the first address');
        console.log('PASS User account reads the same private stream while the original domain is unavailable to that browser.');
        // Linked account vaults can open the same volume from two HTTPS
        // origins. The receipt never redirects a reader to the first origin.
        const pass='silver lake cloud oak',name='Notebook.txt';
        async function files(page,origin,info) {
            await page.goto(origin+'/Backup');
            const cmd=id=>page.locator('[data-cmd="'+id+'"]:visible').first();
            const input=id=>page.locator('[data-id="'+id+'"]');
            await cmd('account').click();
            const dialog=page.locator('dialog[open]');
            await dialog.getByLabel('Account ID').fill('ada');
            await dialog.getByLabel('Stream name').fill('work/access');
            await dialog.locator('input[type=file]').setInputFiles(info.file);
            await dialog.getByRole('button',{name:'Sign in with passkey'}).click();
            await page.getByText(/Your Jet vault is unlocked/).waitFor();
            return {cmd,input};
        }
        const filesA=await files(a,A,infoA);
        await filesA.input('files').setInputFiles({name,mimeType:'text/plain',buffer:Buffer.from(noteText)});
        assert.equal(await filesA.input('method').inputValue(),'account');
        await filesA.input('extra').check();
        await filesA.input('password').fill(pass);
        const linkFile=path.join(c.dir,'file-link.json');
        await download(a,'[data-cmd=save]',linkFile);
        await filesA.input('success').waitFor();
        const raw=fs.readFileSync(linkFile,'utf8');
        assert(!raw.includes(pass)&&!raw.includes(name)&&!raw.includes(noteText));
        assert.equal(JSON.parse(raw).access.kind,'account');
        await filesA.cmd('account').click();
        const filesB=await files(b,B,infoB);
        await filesB.cmd('open').click();
        await filesB.input('link').setInputFiles(linkFile);
        await filesB.input('original').waitFor();
        assert.equal(await filesB.input('unlock-method').inputValue(),'account');
        assert(await filesB.input('unlock-extra').isChecked());
        await filesB.input('unlock-password').fill(pass);
        await filesB.cmd('unlock').click();
        await b.locator('.sc-item').filter({hasText:name}).click();
        await b.getByRole('button',{name:'Edit text'}).click();
        assert.equal(await b.locator('textarea[aria-label="File contents"]').inputValue(),noteText);
        await b.keyboard.press('Escape');
        await filesB.cmd('account').click();
        await b.getByText('Signed out and locked.').waitFor();
        assert.equal(await b.locator('.sc-item:visible').count(),0);
        assert.equal(consultedFirst,0);
        console.log('PASS Account passkey plus volume password opened a backup at a linked Jet origin with the first offline.');
        await signIn(a,loginA);
        await signIn(b,loginB);
        await a.locator('#sites > summary').click();
        await row(a,B).getByText('Revoke passkey').click();
        await row(a,B).getByText(/No passkeys approved/).waitFor();
        if(await b.locator('#refresh').isVisible()) await b.locator('#refresh').click();
        await b.locator('#failure').waitFor();
        await b.reload();
        await b.locator('#signin').waitFor();
        assert.equal(await b.locator('#settings').count(),0);
        assert.deepEqual(errors,[]);
        console.log((native?'Native':'Source')+' Jet PASS Revocation ended active operator access. All test domains and accounts were disposable.');
    } finally {await browser.close();await c.close();}
}
main().catch(e=>{
    console.error(String(e.stack||e).replace(/operator-[A-Za-z0-9_-]{24,96}/g,'operator-[redacted]').replace(/#[a-z0-9_-]{43}/ig,'#[redacted]'));
    process.exitCode=1;
});
