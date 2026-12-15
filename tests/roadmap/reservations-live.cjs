'use strict';
// A real 1 MiB browser Drop, signed requests from two independent owners,
// approved by the Jet launcher, actual wire PUT/GET and IndexedDB rehydration.
const {launch}=require('../browser-launcher.cjs');
const {cluster,until,port,native}=require('../support/cluster.cjs');
const S=require('../../classes/Safecloud/DB/Signed');
const L=require('../../classes/Safecloud/AuthorLicenses');
const CID=require('../../classes/Safecloud/RawCID');
const {io}=require('socket.io-client');
const testnet=require('hyperdht/testnet');
const {keyPair}=require('hypercore-crypto');
const crypto=require('node:crypto'),path=require('node:path'),fs=require('node:fs');
const assert=require('node:assert/strict'),{once}=require('node:events');
const shots=process.env.SAFECLOUD_SCREENSHOT_DIR;
const limit=1048576,pool=Math.floor(limit*0.8);
function chunk(length) {
    const iv=crypto.randomBytes(12);
    const cipher=crypto.createCipheriv('aes-256-gcm',crypto.randomBytes(32),iv);
    const ciphertext=Buffer.concat([cipher.update(crypto.randomBytes(length-28)),cipher.final()]),tag=cipher.getAuthTag();
    return {cid:CID(S.digest(Buffer.concat([ciphertext,tag]))),iv:iv.toString('base64'),
        ciphertext:ciphertext.toString('base64'),tag:tag.toString('base64'),size:0};
}
async function main() {
    const c=cluster('sc-lease-'), browser=await launch();
    let wire,first,second,net;
    const errors=[];
    try {
        const n=await c.create('Jet'),dir=await c.create('Client'),peer=await c.create('Private-peer');
        net=await testnet(3);
        const keys=[crypto.randomBytes(32),crypto.randomBytes(32)],networkId='private:film-cooperative';
        const pub=k=>keyPair(k).publicKey.toString('hex');
        const group=i=>({network:{mode:'private',networkId},swarm:{enabled:true,privateMesh:true,networkId,
            shareCiphertext:true,bootstrap:net.bootstrap,seed:keys[i].toString('hex'),trustedPeers:[pub(keys[1-i])]}});
        const absent='http://127.0.0.1:'+await port();
        fs.writeFileSync(path.join(dir.cwd,'private-network.json'),JSON.stringify({networkId,jets:[absent,peer.url]}));
        await c.start(peer,group(1));
        const base=n.url.replace('127.0.0.1','localhost');
        fs.writeFileSync(path.join(n.cwd,'local/app.json'),JSON.stringify({Safecloud:{storage:{backend:'indexeddb'},
            ...group(0),apps:{enabled:false},requirePayment:false}}));
        const jet=async()=>{
            const p=c.processFor('jet',['--port',String(n.port),'--manage','--dashboard','public'],n.cwd);
            const link=await until(()=>p.log.match(/Private local manager .+?: (http:\/\/127\.0\.0\.1:\d+\/#[a-z0-9_-]{43})/i)?.[1]);
            return {p,link};
        };
        const j=await jet();
        const manager=await browser.newPage({viewport:{width:1440,height:1080}});
        const drop=await browser.newPage({viewport:{width:1420,height:1020}});
        const client=await browser.newPage({viewport:{width:1380,height:990}});
        for (const page of [manager,drop,client]) {
            page.setDefaultTimeout(17000);
            page.on('pageerror',e=>errors.push(e.message));
            page.on('dialog',d=>d.accept());
        }
        const cdp=await drop.context().newCDPSession(drop);
        await cdp.send('WebAuthn.enable');
        await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{
            protocol:'ctap2',ctap2Version:'ctap2_1',transport:'internal',hasResidentKey:true,hasUserVerification:true,
            hasPrf:true,isUserVerified:true,automaticPresenceSimulation:true
        }});
        const snap=async(p,name,selector)=>{
            if(!shots)return;
            fs.mkdirSync(shots,{recursive:true});
            if(selector)await p.locator(selector).evaluate(e=>e.scrollIntoView({block:'start'}));
            await p.screenshot({path:path.join(shots,name+'.png')});
        };
        async function connect() {
            await drop.goto(base+'/Drop');
            await drop.waitForFunction(()=>!document.querySelector('#launch').disabled);
            await drop.selectOption('#storageUnit','MiB');
            await drop.fill('#quota','1');
            assert.equal(await drop.textContent('#quotaValue'),'1 MiB');
            await drop.click('#launch');
            await drop.locator('#live').waitFor({timeout:35000});
            await until(async()=> (await (await fetch(base+'/Safecloud/api/status')).json()).capacityBytes===limit);
            wire=io(base+'/Safecloud/cloud',{forceNew:true,transports:['websocket'],reconnection:false});
            await once(wire,'connect');
        }
        const stop=async()=>{wire.close();await drop.click('#stop');await drop.locator('#setup').waitFor();};
        const call=(method,body)=>new Promise((resolve,reject)=>{
            wire.timeout(20000).emit('Safecloud/subtree/'+method,body,(timeout,err,r)=>{
                if(timeout||err)return reject(Object.assign(Error(err?.error?.message||'Storage operation failed'),{code:err?.error?.code}));
                resolve(r);
            });
        });
        const pos=x=>({rootCid:x.cid,link:['track','data']});
        const put=async(x,user,req)=>{
            const b={...pos(x),chunks:[x]};
            if(req)b.reservation=user.protect(req,b);
            return (await call('put',b)).results[0];
        };
        const read=async x=>assert.equal((await call('get',{...pos(x),cids:[x.cid]})).chunks[0]?.ciphertext===x.ciphertext,true);
        const inventory=()=>drop.evaluate(async()=>{
            const d=Q.Safecloud.Drops,db=await new Promise((resolve,reject)=>{
                const r=indexedDB.open('Q.Safecloud.Drops');
                r.onsuccess=()=>resolve(r.result);
                r.onerror=()=>reject(r.error);
            });
            const all=await new Promise((res,rej)=>{
                const r=db.transaction('lru','readonly').objectStore('lru').getAll();
                r.onsuccess=()=>res(r.result);
                r.onerror=()=>rej(r.error);
            });
            db.close();
            return {rows:all.map(r=>({cid:r.cid,size:r.size,leases:r.leases?.length||0})),stats:await d.getStats()};
        });
        await connect();
        console.log('PASS 1 MiB Drop connected through the public page.');
        const ordinary=Array.from({length:4},()=>chunk(245000));
        for(const x of ordinary)assert((await put(x)).stored);
        assert.equal((await inventory()).stats.storedBytes,980000);
        await manager.goto(j.link);
        await manager.click('#space > summary');
        const jetId=await manager.textContent('#storage-jet');
        assert(S.hex(jetId));
        const app=c.processFor('client',['--no-open','--port','0','--data-dir',dir.cwd],dir.cwd);
        const clientLink=await until(()=>app.log.match(/Client\] Open (http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]{64})/)?.[1]);
        await client.goto(clientLink);
        await client.click('[data-tab="network"]');
        await client.getByText('Private group · film-cooperative',{exact:true}).waitFor();
        assert(await client.locator('#directory').isHidden());
        await client.click('#check');
        await client.locator('#knownJet').waitFor();
        assert.equal(await client.getAttribute('#knownJet','href'),peer.url+'/Safecloud/');
        await snap(client,'private-profile','#network');
        await client.click('[data-tab="authors"]');
        await client.click('#storage-request > summary');
        await client.fill('#storage-id',jetId);
        await client.fill('#storage-mib','1');
        await client.click('#storage-form [type=submit]');
        await client.locator('#storage-record').waitFor();
        const a=JSON.parse(await client.inputValue('#storage-record'));
        first=L.open(path.join(dir.cwd,'author'));
        second=L.open(path.join(c.dir,'publisher'));
        const b=second.reservation({jetId,role:'publisher',bytes:limit,days:30});
        await manager.fill('#space-requests',JSON.stringify([a,b]));
        await manager.click('#space-review button');
        await manager.locator('#space-approve').waitFor();
        assert.equal(await manager.locator('#space-offers article').count(),2);
        await manager.click('#space-approve');
        await manager.locator('#space-list article').first().waitFor();
        const plan=JSON.parse(fs.readFileSync(path.join(n.cwd,'local/jet-reservations.json')));
        assert.deepEqual(plan.grants.map(g=>g.slices[0].bytes),[pool/2,pool/2]);
        assert.equal((await inventory()).stats.storedBytes,980000);
        await snap(manager,'allocations','#space');
        await manager.setViewportSize({width:365,height:820});
        assert(await manager.evaluate(()=>innerWidth>=document.documentElement.scrollWidth));
        console.log('PASS Signed author and publisher requests were approved equally. Allocation alone evicted nothing.');
        const x=chunk(400000),y=chunk(400000);
        const p={...pos(x),chunks:[x]};
        const wrong={...p,rootCid:S.randomId(),reservation:first.protect(a,p)};
        await assert.rejects(call('put',wrong),e=>e.code==='ReservationDenied');
        assert((await put(x,first,a)).reserved);
        await read(x);
        assert.equal((await put(chunk(20000),first,a)).stored,false);
        assert((await put(y,second,b)).reserved);
        assert((await put(x,first,a)).reserved);
        assert((await put(x)).stored);
        await read(x);await read(y);
        const full=await inventory();
        assert.equal(full.stats.protectedBytes,800000);
        assert.equal(full.stats.storedBytes,1045000);
        assert.equal(full.stats.evictedChunks,3);
        assert.equal(full.rows.length,3);
        assert.equal(full.rows.filter(r=>r.leases).length,2);
        assert(!(await put(chunk(300000))).stored);
        assert.equal((await inventory()).stats.storedBytes,1045000);
        await drop.waitForFunction(()=>document.querySelector('#protected').textContent.includes('3 chunks evicted'));
        await snap(drop,'protected');
        console.log('PASS Real encrypted chunks reclaimed 3 borrowed slots as used. Exact limits, GET, deduplication and both holder ceilings checked.');
        await stop();await c.stop(j.p);
        const reboot=await jet();
        await connect();await read(x);await read(y);
        assert.equal((await inventory()).stats.protectedBytes,800000);
        assert(!(await put(chunk(300000))).stored);
        await manager.goto(reboot.link);
        await until(()=>reboot.p.log.includes('[JetSwarm] Connected Jet'),60000);
        await manager.waitForFunction(()=>document.querySelector('#mesh-status').textContent.includes('1 peer connected'));
        await snap(manager,'private-mesh');
        await manager.click('#space > summary');
        assert.equal(await manager.textContent('#storage-jet'),jetId);
        await manager.locator('#space-list article').filter({hasText:first.issuer}).locator('button').click();
        await manager.waitForFunction(()=>document.querySelectorAll('#space-list article').length===1);
        const z=chunk(600000);
        assert((await put(z)).stored);
        const end=await inventory();
        assert(end.stats.storedBytes<=limit);
        assert.equal(end.stats.protectedBytes,400000);
        assert(!end.rows.some(t=>t.cid===x.cid));
        await read(y);await read(z);
        await assert.rejects(put(x,first,a),e=>e.code==='ReservationDenied');
        // Use an actual author request and the authenticated Client transfer UI.
        await client.click('#storage-form [type=submit]');
        await client.waitForFunction(id=>JSON.parse(document.querySelector('#storage-record').value).stm.requestId!==id,a.stm.requestId);
        const request=await client.inputValue('#storage-record');
        await manager.setViewportSize({width:1380,height:1020});
        await manager.fill('#space-requests',request);
        await manager.click('#space-review button');
        await manager.locator('#space-approve').waitFor();
        await manager.click('#space-approve');
        await manager.waitForFunction(()=>document.querySelectorAll('#space-list article').length===2);
        await client.click('#storage-request > summary');
        await client.click('#storage-transfer > summary');
        await client.fill('#transfer-origin',base);
        const bytes=crypto.randomBytes(320000),pass=crypto.randomBytes(16).toString('hex');
        await client.setInputFiles('#reserved-source',{name:'take-05.flac',mimeType:'application/octet-stream',buffer:bytes});
        await client.fill('#reserved-password',pass);
        await client.fill('#reserved-repeat',pass);
        await client.check('#share-pieces');
        await client.click('#reserved-send');
        await client.waitForFunction(()=>['Save the receipt','Retry here'].some(t=>document.querySelector('#reserved-status').textContent.includes(t)));
        assert((await client.textContent('#reserved-status')).includes('Save the receipt'),await client.textContent('#reserved-status'));
        const [receipt]=await Promise.all([client.waitForEvent('download'),client.click('#reserved-save')]);
        const data=fs.readFileSync(await receipt.path(),'utf8');
        assert(!data.includes(pass)&&!data.includes('take-05'));
        assert.equal(JSON.parse(data).cids.length,2);
        assert.equal(await client.inputValue('#reserved-password'),'');
        await client.reload();
        await client.click('[data-tab="authors"]');
        await client.click('#storage-transfer > summary');
        await client.fill('#transfer-origin',base);
        await client.setInputFiles('#reserved-receipt',{name:'safecloud-receipt.json',mimeType:'application/json',buffer:Buffer.from(data)});
        await client.fill('#reserved-unlock','another-example');
        await client.click('#reserved-fetch');
        await client.waitForFunction(()=>document.querySelector('#reserved-result').textContent.includes('Incorrect file password'));
        await client.fill('#transfer-origin',peer.url);
        await client.fill('#reserved-unlock',pass);
        await client.click('#reserved-fetch');
        await client.waitForFunction(()=>document.querySelector('#reserved-result').textContent.includes('unavailable'));
        await client.check('#fetch-pieces');
        await client.fill('#reserved-unlock',pass);
        const [download]=await Promise.all([client.waitForEvent('download'),client.click('#reserved-fetch')]);
        assert.equal(download.suggestedFilename(),'take-05.flac');
        assert.equal(fs.readFileSync(await download.path()).equals(bytes),true);
        await client.waitForFunction(()=>document.querySelector('#reserved-result').textContent.includes('Verified and decrypted'));
        await snap(client,'transfer','#storage-transfer');
        await client.setViewportSize({width:360,height:780});
        assert(await client.evaluate(()=>innerWidth>=document.documentElement.scrollWidth));
        await snap(client,'transfer-mobile','#reserved-read');
        await read(y);
        assert((await inventory()).stats.storedBytes<=limit);
        console.log('PASS Client used configured fallback, protected and recovered via a second private Jet. Peer consent required, wrong password refused, all 320000 bytes matched.');
        await stop();await client.click('#quit');
        assert.deepEqual(errors,[]);
        console.log((native?'Native':'Source')+' PASS Jet and Drop restart, durable protection, revoked bytes reclaimed and other holder remained intact.');
    } finally {
        first?.close();second?.close();wire?.close();
        await browser.close();await c.close();if(net)await net.destroy();
    }
}
main().catch(e=>{console.error(String(e.stack||e).replace(/#[A-Za-z0-9_-]{43,64}/g,'#[private]'));process.exitCode=1;});
