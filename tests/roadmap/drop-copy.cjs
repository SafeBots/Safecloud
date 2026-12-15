'use strict';
// Local browser data-layer test. The transport test separately checks the
// site permissions, signed Jet notices and cross-window exchange.
const assert = require('node:assert/strict');
const {randomBytes, generateKeyPairSync, createCipheriv} = require('node:crypto');
const path = require('node:path');
const {once} = require('node:events');
const {io} = require('socket.io-client');
const {launch} = require('../browser-launcher.cjs');
const {cluster, until, native} = require('../support/cluster.cjs');
const R = require('../../classes/Safecloud/Reservations');
const S = require('../../classes/Safecloud/DB/Signed');
const cid = require('../../classes/Safecloud/RawCID');

const MiB = 1024*1024, limit = 3*MiB;
function encrypt(bytes) {
    const iv = randomBytes(12);
    const aes = createCipheriv('aes-256-gcm',randomBytes(32),iv);
    const ct = Buffer.concat([aes.update(randomBytes(bytes-28)),aes.final()]);
    const tag = aes.getAuthTag();
    return {cid:cid(S.digest(Buffer.concat([ct,tag]))), iv:iv.toString('base64'),
        tag:tag.toString('base64'), ciphertext:ct.toString('base64')};
}
const order = (a,b) => a.cid < b.cid ? -1 : a.cid === b.cid ? 0 : 1;
const sum = list => list.reduce((n,item) => n + 28 + Buffer.byteLength(item.ciphertext,'base64'),0);
async function load(page) {
    if (!await page.evaluate(() => !!window.DropInventory)) {
        await page.addScriptTag({url:'/Safecloud/player/js/drop-inventory.js'});
    }
    assert(await page.evaluate(() => typeof window.DropInventory?.summary === 'function'));
}
async function start(page, url, jet) {
    await page.bringToFront();
    await page.goto(url+'/Drop');
    await page.waitForFunction(() => !document.getElementById('launch').disabled);
    await load(page);
    await page.selectOption('#storageUnit','MiB');
    await page.fill('#quota',String(limit/MiB));
    await page.click('#launch');
    await page.locator('#live').waitFor({timeout:35000});
    await until(async () => (await (await fetch(jet.url+'/Safecloud/api/status')).json()).capacityBytes === limit);
}
async function inspect(page) {
    return page.evaluate(async () => {
        const request = req => new Promise((resolve,reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        const db = await request(indexedDB.open('Q.Safecloud.Drops'));
        try {
            const tx = db.transaction(['lru','meta','log'],'readonly');
            const [rows, id, logs] = await Promise.all([request(tx.objectStore('lru').getAll()),
                request(tx.objectStore('meta').get('reservationStore')), request(tx.objectStore('log').count())]);
            return {rows, id:id.value, logs};
        } finally { db.close(); }
    });
}
// Construct an actual signed allocation scoped to this inventory. Feed the
// resulting Jet plan into the same writer used by its normal socket handler.
async function reserve(c,page,name,item) {
    const key = generateKeyPairSync('ed25519').privateKey;
    const store = {storage:{GB:limit/2**30}, socket:{connected:true}, reserveStore:(await inspect(page)).id};
    const dir = await c.create(name);
    const pool = R.create(path.join(dir.cwd,'local/app.json'),true);
    pool.attach(() => [store]);
    const {jetId,revision} = pool.info();
    const req = R.request(key,{jetId,role:'author',days:1,bytes:sum([item])});
    const review = {revision,requests:[req]};
    const {proof} = pool.change({...review,action:'review'});
    pool.change({...review,proof,action:'allocate'});
    const body = {rootCid:item.cid,chunks:[item]};
    body.reservation = R.signBatch(key,req,body);
    const plan = pool.plan(store,pool.authorize(body));
    const result = await page.evaluate(([item,reservations]) =>
        Q.Safecloud.Drops.put([item],{reservations}),[item,plan]);
    assert.equal(result.results[0].reserved,true);
}
// Optional --reader firefox|webkit|chromium. Browser engines without the
// virtual PRF authenticator still exercise the real IndexedDB reader. Only
// synthetic encrypted records are used, with no Jet login or user profile.
async function reader(engine) {
    assert(['firefox','webkit','chromium'].includes(engine));
    const js = require('node:fs').readFileSync(path.join(__dirname,'../../web/js/drop-inventory.js'));
    const server = require('node:http').createServer((req,res)=>{
        if (req.url==='/drop-inventory.js') return res.writeHead(200,{'Content-Type':'text/javascript'}).end(js);
        res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><title>Reader</title><script src="/drop-inventory.js"></script>');
    });
    let browser;
    try {
        server.listen(0,'127.0.0.1');
        await once(server,'listening');
        browser = engine==='chromium' ? await launch() : await require('playwright')[engine].launch({headless:true});
        const ctx = await browser.newContext();
        const a = await ctx.newPage(), b = await ctx.newPage();
        const errors = [];
        for (const p of [a,b]) p.on('pageerror',e=>errors.push(e.message));
        await a.goto('http://127.0.0.1:'+server.address().port);
        await b.goto('http://localhost:'+server.address().port);
        const records = Array.from({length:11},(_,i)=>encrypt(49152+i)).sort(order);
        await a.evaluate(async items=>{
            if (window.Q || await DropInventory.summary()!==null) throw Error('Expected an empty reader');
            const db = await new Promise((resolve,reject)=>{
                const req = indexedDB.open('Q.Safecloud.Drops',1);
                req.onupgradeneeded = ()=>{
                    for (const name of ['chunks','lru','meta']) {
                        req.result.createObjectStore(name,{keyPath:name==='meta'?'key':'cid'});
                    }
                };
                req.onsuccess=()=>resolve(req.result);
                req.onerror=()=>reject(req.error);
            });
            await new Promise((resolve,reject)=>{
                const tx = db.transaction(['chunks','lru','meta'],'readwrite');
                tx.oncomplete=resolve;
                tx.onabort=()=>reject(tx.error);
                tx.objectStore('meta').put({key:'reservationStore',value:'temporary-marker'});
                items.forEach((item,index)=>{
                    const size = 28 + atob(item.ciphertext).length;
                    const until = index===0 ? Math.floor(Date.now()/1000)+60 : 1;
                    tx.objectStore('chunks').put({...item,size,storedAt:123,local:'private fixture field'});
                    tx.objectStore('lru').put({cid:item.cid,size,leases:[{until}],lastAccessed:123});
                });
            });
            db.close();
        },records);
        server.closeAllConnections();
        await new Promise(resolve=>server.close(resolve));
        const data = await a.evaluate(async()=>{
            const totals = await DropInventory.summary(indexedDB);
            const first = await DropInventory.batch(indexedDB,null);
            const last = await DropInventory.batch(indexedDB,first.next);
            return {totals,first,last};
        });
        assert.deepEqual(data.totals,{chunks:11,bytes:sum(records),protectedBytes:sum([records[0]])});
        assert.deepEqual(data.first,{items:records.slice(0,8),next:records[7].cid,done:false});
        assert.deepEqual(data.last,{items:records.slice(8),next:records[10].cid,done:true});
        assert.equal(await b.evaluate(()=>DropInventory.summary()),null);
        assert.deepEqual(errors,[]);
        console.log('PASS '+engine+' '+browser.version()+': offline IndexedDB reader, 11 encrypted records in pages of 8 and 3, isolated second origin, no private fields.');
    } finally {
        if (server.listening) { server.closeAllConnections(); server.close(); }
        await browser?.close();
    }
}
async function main() {
    const arg = process.argv.indexOf('--reader');
    if (arg!==-1) return reader(process.argv[arg+1]);
    const c = cluster('safecloud-drop-copy-');
    let browser, wire;
    try {
        // Different origins for the same Jet. The original Jet retains the
        // publisher's track index. Encrypted Drop chunks cannot replace it.
        const jet = await c.start(await c.create('same-jet'));
        const from = jet.url.replace('127.0.0.1','localhost');
        const to = jet.url.replace('127.0.0.1','copy.localhost');
        browser = await launch({args:['--host-resolver-rules=MAP copy.localhost 127.0.0.1']});
        const ctx = await browser.newContext();
        const source = await ctx.newPage(), target = await ctx.newPage();
        const errors = [];
        for (const page of [source,target]) {
            page.on('pageerror',e => errors.push(e.message));
            page.setDefaultTimeout(16000);
            const tools = await ctx.newCDPSession(page);
            await tools.send('WebAuthn.enable');
            await tools.send('WebAuthn.addVirtualAuthenticator',{options:{
                protocol:'ctap2',ctap2Version:'ctap2_1',transport:'internal',
                hasResidentKey:true,hasUserVerification:true,hasPrf:true,
                isUserVerified:true,automaticPresenceSimulation:true
            }});
        }
        const blank = async () => {
            await source.goto(from+'/inventory-example');
            await load(source);
            assert.equal(await source.evaluate(()=>typeof window.Q),'undefined');
        };
        await ctx.route(from+'/inventory-example',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><title>Local reader</title>'}));
        await blank();
        assert.deepEqual(await source.evaluate(async () => {
            const none = await DropInventory.summary();
            const fallback = await DropInventory.summary({open:indexedDB.open.bind(indexedDB)});
            return {none,fallback,exists:(await indexedDB.databases()).some(d=>d.name==='Q.Safecloud.Drops')};
        }),{none:null,fallback:null,exists:false});
        await assert.rejects(source.evaluate(()=>DropInventory.batch(indexedDB,null)),/No saved Drop/);
        console.log('PASS missing storage stayed absent, including the fallback without IDBFactory.databases().');
        await start(source,from,jet);
        const small = Array.from({length:19},()=>encrypt(8500));
        const all = [...small,encrypt(600000),encrypt(570000),encrypt(MiB+12000)].sort(order);
        const reserved = small[0];
        await reserve(c,source,'original-plan',reserved);
        wire = io(jet.url+'/Safecloud/cloud',{forceNew:true,transports:['websocket'],reconnection:false});
        await once(wire,'connect');
        const call = (method,payload) => new Promise((resolve,reject) => wire.timeout(15000)
            .emit('Safecloud/subtree/'+method,payload,(timeout,err,r)=>timeout||err ?
                reject(timeout||Error(err?.error?.message||'Storage operation failed')) : resolve(r)));
        const sample = small[1];
        const position = {rootCid:sample.cid, link:['track','data']};
        const put = await call('put',{...position,chunks:[sample]});
        assert(put.results[0].stored);
        const seeded = await source.evaluate(chunks=>Q.Safecloud.Drops.put(chunks),all);
        assert(seeded.results.every(r=>r.stored));
        const original = await inspect(source);
        await source.click('#stop');
        await source.locator('#setup').waitFor();
        await until(async()=>(await (await fetch(jet.url+'/Safecloud/api/status')).json()).drops===0);
        await blank();
        const summary = page => page.evaluate(()=>DropInventory.summary());
        const batch = after => source.evaluate(after=>DropInventory.batch(indexedDB,after),after);
        const receive = items => target.evaluate(items=>DropInventory.receive(items),items);
        // Simulate shutdown before the local announce log or a lost response
        // after the Jet has received the signed announcement.
        const interrupt = (items,afterSend) => target.evaluate(async ({items,afterSend})=>{
            const api = afterSend ? Q.Safecloud.Jets : Q.Safecloud.Drops;
            const method = afterSend ? 'dropAnnounce' : 'announce';
            const send = api[method];
            api[method] = async (...args)=>{
                if (afterSend) await send.apply(api,args);
                throw Error('Test interruption');
            };
            try { return await DropInventory.receive(items); }
            finally { api[method] = send; }
        },{items,afterSend});
        assert.deepEqual(await summary(source),{chunks:all.length,bytes:sum(all),protectedBytes:sum([reserved])});
        await assert.rejects(source.evaluate(()=>DropInventory.summary(null)),/Cannot read/);
        await assert.rejects(batch('bad cursor'),/Invalid Drop checkpoint/);
        await start(target,to,jet);
        assert.deepEqual(await summary(target),{chunks:0,bytes:0,protectedBytes:0});
        const retained = encrypt(4096);
        await reserve(c,target,'receiving-plan',retained);
        const prior = await inspect(target);
        assert.notEqual(prior.id,original.id);
        assert.equal(prior.rows.length,1);
        console.log('PASS two isolated origins, passkey Drops and independently approved protected bytes.');

        const before = await summary(target);
        const bad = encrypt(640);
        await assert.rejects(receive([{...bad,leases:[]}]), /Invalid encrypted Drop chunk/);
        await assert.rejects(receive([{...bad,iv:'A'.repeat(15)}]), /Invalid encrypted Drop chunk/);
        await assert.rejects(receive([{...bad,tag:bad.tag.slice(0,-2)}]), /Invalid encrypted Drop chunk/);
        await assert.rejects(receive([{...bad,ciphertext:bad.ciphertext+'    '}]), /Invalid encrypted Drop chunk/);
        await assert.rejects(receive([{...bad,cid:encrypt(680).cid}]), /Invalid encrypted Drop chunk/);
        await assert.rejects(receive([bad,bad]), /Invalid Drop batch/);
        await assert.rejects(receive([...small].sort(order)), /Invalid Drop batch/);
        await assert.rejects(receive([encrypt(590000),encrypt(590000)].sort(order)), /Invalid Drop batch/);
        await assert.rejects(target.evaluate(item=>DropInventory.receive([{...item,ciphertext:'AAAA'.repeat(1400000)}]),bad),
            /Invalid encrypted Drop chunk/);
        const pair = [encrypt(741),encrypt(849)].sort(order);
        pair[1].tag = bad.tag;
        await assert.rejects(receive(pair), /Invalid encrypted Drop chunk/);
        await assert.rejects(receive([{...retained,iv:bad.iv}]), /Conflicting Drop chunk/);
        assert.deepEqual(await summary(target),before);
        assert.deepEqual(await inspect(target),prior);
        console.log('PASS malformed, oversized, conflicting and partially invalid batches changed no rows.');

        let cursor = null, index = 0, pages = 0, large = 0;
        while (true) {
            const {items,next,done} = await batch(cursor);
            assert(items.length > 0 && items.length <= 8);
            assert.equal(items.every(x=>Object.keys(x).sort().join() === 'cid,ciphertext,iv,tag'),true);
            assert.deepEqual(items,all.slice(index,index+items.length));
            const bytes = sum(items);
            if (bytes>MiB) { assert.equal(items.length,1); large++; }
            assert.equal(next,items.at(-1).cid);
            pages++;
            if (pages<=2) {
                const before = await inspect(target);
                await assert.rejects(interrupt(items,pages===2),/Saved locally. Reconnect to the Jet and retry/);
                const pending = await inspect(target);
                assert.equal(pending.logs,before.logs+(pages===2 ? 1 : 0));
                assert.deepEqual(pending.rows.filter(r=>r.pendingCopy).map(r=>r.cid),items.map(i=>i.cid));
                if (pages===1) {
                    await target.click('#stop');
                    await target.locator('#setup').waitFor();
                    await start(target,to,jet);
                    await source.reload();
                    await load(source);
                }
                const retry = await inspect(target);
                assert.deepEqual(retry.rows,pending.rows);
                assert.deepEqual(await receive(items),{chunks:items.length,bytes,added:0});
                const confirmed = await inspect(target);
                assert.equal(confirmed.logs,retry.logs+1);
                assert.deepEqual(confirmed.rows,pending.rows.map(({pendingCopy,...row})=>row));
                // A third delivery is a complete no-op, even for the log.
                assert.deepEqual(await receive(items),{chunks:items.length,bytes,added:0});
                assert.deepEqual(await inspect(target),confirmed);
            } else {
                assert.deepEqual(await receive(items),{chunks:items.length,bytes,added:items.length});
            }
            index += items.length;
            cursor = next;
            if (done) break;
        }
        assert.equal(index,all.length);
        assert.equal(large,1);
        assert(pages>=4);
        assert.deepEqual(await batch(cursor),{items:[],next:null,done:true});
        assert.deepEqual(await receive([]),{chunks:0,bytes:0,added:0});
        assert.deepEqual(await inspect(source),original);
        const targetInfo = await inspect(target);
        assert.deepEqual(targetInfo.rows.find(r=>r.cid===retained.cid),prior.rows[0]);
        assert.equal(targetInfo.rows.filter(r=>r.leases?.length).length,1);
        const transferred = {chunks:all.length+1, bytes:sum(all)+sum([retained]), protectedBytes:sum([retained])};
        assert.deepEqual(await summary(target),transferred);
        assert(!targetInfo.rows.some(row=>row.pendingCopy));
        console.log('PASS resumed after a pre-notification restart and lost Jet acknowledgement. Subsequent replay changed no rows or logs.');
        console.log('PASS bounded encrypted pages including a single record over 1 MiB. Only ciphertext, CID, IV and tag crossed origins.');

        // A normal PUT interleaves with migration. Accounting for its new
        // bytes must invalidate the preceding page's totals.
        const other = encrypt(4526);
        const ordinary = await target.evaluate(x=>Q.Safecloud.Drops.put([x]),other);
        assert(ordinary.results[0].stored);
        const free = limit-transferred.bytes-sum([other]);
        const afterPut = await inspect(target);
        assert(free>100 && free<MiB);
        const over = [encrypt(Math.floor(free/2)),encrypt(Math.ceil(free/2)+1)].sort(order);
        await assert.rejects(receive(over),/Not enough free Drop space/);
        assert.deepEqual(await inspect(target),afterPut);
        const last = encrypt(free);
        const both = await target.evaluate(item=>Promise.all([DropInventory.receive([item]),DropInventory.receive([item])]),last);
        assert.deepEqual(both.map(x=>x.added).sort(),[0,1]);
        assert.equal((await summary(target)).bytes,limit);
        await assert.rejects(receive([bad]),/Not enough free Drop space/);
        const stats = await target.evaluate(()=>Q.Safecloud.Drops.getStats());
        assert.equal(stats.evictedChunks,0);
        assert.equal(stats.servedBytes,0);
        assert.equal(stats.protectedBytes,4096);
        assert.equal(stats.storedBytes,limit);
        assert.equal(stats.storedChunks,all.length+3);
        console.log('PASS exact 3 MiB ceiling, interleaved PUT, concurrent retry, over-capacity refusal and zero evictions.');

        const result = await call('get',{...position,cids:[sample.cid]});
        for (const k of Object.keys(sample)) assert.equal(result.chunks[0][k]===sample[k],true);
        assert.deepEqual(errors,[]);
        console.log('PASS '+(native?'packaged':'source')+' Jet served the verified encrypted copy while the original Drop was offline.');
    } finally {
        wire?.close();
        await browser?.close();
        await c.close();
    }
}
main().catch(e=>{console.error(e.stack || e.message || 'Drop transfer trial failed');process.exitCode=1;});
