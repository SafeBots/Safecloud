'use strict';
// Local integration test only. Use from the repository root after npm ci.
// Exercises the real author ledger, ERC-20, policy contract, Jet, Drop and
// Chromium player. The synthetic buyer approves one clip in this isolated
// process. No user account, persistent balance, real chain or real files.
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const https=require('node:https');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {once}=require('node:events');
const req=require('node:module').createRequire(path.resolve('package.json'));
const {withChain}=require('./safebux-split.cjs');
const {cluster,until,native}=req('./tests/support/cluster.cjs');
const {launch}=req('./tests/browser-launcher.cjs');
const S=req('./classes/Safecloud/DB/Signed');
const L=req('./classes/Safecloud/AuthorLicenses');
const {encrypt}=req('./classes/Safecloud/DB/ProtectedFiles');
const {socketFor,request}=req('./classes/Safecloud/DB/JetStorage');
const Track=req('./classes/Safecloud/DB/Track');
const ethers=req('ethers');
const read=f=>fs.readFileSync(path.resolve('examples/video',f));
const site='watch.example.test',link=['track','data'];
const shots=process.env.SAFECLOUD_SCREENSHOT_DIR;
const fmt='Safecloud/example/paid-clip/1';
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const unit=n=>ethers.formatEther(n);
const num=n=>Number(unit(n)).toFixed(2);

// Use the checked-in VP8 test pattern and stock player. The tiny test view
// adds a read-only display of verified test receipts, amount and balances.
function view(){
    const template=read('index.html').toString('utf8');
    assert.match(template,/<\/meter>/);
    const html=template.replace('Publisher demo','Local blockchain')
        .replace('Licensed video playback','Pay per video segment')
        .replace('Play licensed preview','Play with test Safebux')
        .replace('Safebux approved','Test Safebux paid')
        .replace('<small>Temporary local license · Daily limits reset at midnight UTC · No money changes hands in this demo.</small>','')
        .replace('</meter>', '</meter><dl id="payment" aria-live="polite">'+
          '<dt>Confirmed payments</dt><dd id="confirmed">0</dd>'+
          '<dt>Creator / Jet operator</dt><dd id="split">0.00 / 0.00 SBUX</dd></dl>')
        .replace('</head>', '<script defer src="/receipts.js"></script></head>');
    const script=`'use strict';
const target=document.getElementById('segments');
new MutationObserver(async()=>{
    const status=await fetch('/summary',{cache:'no-store'});
    if (!status.ok) return;
    const data=await status.json();
    const count=document.getElementById('confirmed');
    if (data.confirmed<Number(count.textContent)) return;
    document.getElementById('split').textContent=data.split;
    count.textContent=data.confirmed;
}).observe(target,{childList:true});`;
    return new Map([
        ['/', ['text/html; charset=utf-8',html]],
        ['/player.js',['text/javascript',read('player.js')]],
        ['/receipts.js',['text/javascript',script]],
        ['/safecloud.svg',['image/svg+xml',read('../../web/safecloud.svg')]]
    ]);
}
async function store(wire){
    const parts=[0,1,2].map(i=>Buffer.concat([
        i?Buffer.alloc(0):read('fixture/clip/header.webm'),read('fixture/clip/part'+i+'.webm')
    ]));
    const id=Track.address(Buffer.concat(parts)), records=[];
    for(const [i,plain] of parts.entries()){
        const key=crypto.randomBytes(32), context=[fmt,id,i];
        const padded=Buffer.alloc(65536-33);
        padded.writeUInt32BE(plain.length);
        assert.equal(plain.copy(padded,4),plain.length);
        const body=encrypt(key,context,padded);
        const chunk=Track.chunk(body);
        const stored=await request(wire,'subtree/put',{rootCid:chunk.cid,link,chunks:[chunk]});
        assert.ok(stored.results[0]?.stored && stored.results[0].cid===chunk.cid);
        records.push({key,context,hash:Track.address(body),requestId:S.randomId()});
    }
    const rootCid=Track.address(Buffer.from(JSON.stringify([fmt,id,2,records.map(r=>r.hash)])));
    return {records,rootCid};
}
function identity(dir){
    const key=path.join(dir,'key.pem'),cert=path.join(dir,'cert.pem');
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
        '-subj','/CN='+site,'-addext','subjectAltName=DNS:'+site,'-keyout',key,'-out',cert],{stdio:'ignore'});
    return {key:fs.readFileSync(key),cert:fs.readFileSync(cert)};
}

async function demo(market,browser,funded,late=false){
    const c=cluster('sc5-video-ledger-');
    let ledger,service,wire,grant,origin,certificate,page,index;
    const problem=[],log=[],confirmed=[],unlocks=[],reads=[],timing=[],refusals=[];
    let failed=null;
    try{
        const jet=await c.create('media');
        await c.start(jet);
        await c.drop(jet,'temporary-media-drop');
        wire=socketFor(jet.url);
        const ready=once(wire,'connect',{signal:AbortSignal.timeout(20000)});
        wire.connect();await ready;
        index=await store(wire);
        const {records,rootCid}=index;
        ledger=L.open(path.join(c.dir,'author'));
        const resource=i=>({origin,rootCid,segment:'Part '+(i+1),seconds:2,safebux:'0.25'});
        const terms=i=>({...resource(i),requestId:records[i].requestId,licenseId:grant.id});
        const files=view();
        const active=new Set();
        const runId=S.randomId();
        let split='0.00 / 0.00 SBUX';
        const summary=()=>({confirmed:confirmed.length,split});
        service=https.createServer(identity(c.dir),async(req,res)=>{
            res.setHeader('Cache-Control','no-store');
            res.setHeader('Content-Security-Policy',"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'self'; media-src blob:; connect-src 'self'; frame-ancestors 'none'");
            if('https://'+req.headers.host!==origin||req.headers['x-trial']!==runId)
                return res.writeHead(403).end();
            if(req.method==='GET' && files.has(req.url)){
                const [type,bytes]=files.get(req.url);
                return res.writeHead(200,{'Content-Type':type}).end(bytes);
            }
            if(req.method==='GET' && req.url==='/summary')
                return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(summary()));
            const route=req.url.match(/^\/(block|allow)\/([012])$/);
            if(!route)return res.writeHead(404).end();
            const i=Number(route[2]), record=records[i];
            try {
                if(req.method==='GET' && route[1]==='block'){
                    const result=await request(wire,'subtree/get',{rootCid:Track.cid(record.hash),link});
                    const sealed=Track.decode(result.chunks[0],record.hash);
                    reads.push(i);
                    return res.writeHead(200,{'Content-Type':'application/octet-stream'}).end(sealed);
                }
                if(req.method!=='POST'||route[1]!=='allow'||req.headers.origin!==origin)
                    return res.writeHead(403).end();
                // A receipt is final even when the later playback permit check refuses a key.
                // Quarantine that line for reconciliation instead of settling it again.
                if(active.has(i)||i!==unlocks.length||confirmed.length>i||failed)return res.writeHead(409).end();
                active.add(i);
                try {
                    // Only an exact, preconfigured request can be settled. The
                    // browser cannot set prices or choose recipients.
                    const proof=ledger.authorize(terms(i));
                    const sample={segment:i,started:Date.now(),validUntil:proof.exp*1000};
                    timing.push(sample);
                    const fields=L.verifyPermit(certificate,proof,{issuer:ledger.issuer,...resource(i)});
                    assert.equal(fields.requestId,record.requestId);
                    assert.equal(fields.seconds,2);
                    assert.equal(fields.safebuxMicros,'250000');
                    log.push('permitted '+i);
                    // Bind one independent payment line to the signed approval.
                    // The contract sees the line and the split, not the video.
                    const line=BigInt('0x'+hash(JSON.stringify([fmt,fields.licenseId,fields.requestId,
                        fields.rootCid,fields.origin,fields.segment,fields.seconds,fields.safebuxMicros])));
                    const amount=BigInt(fields.safebuxMicros)*10n**12n;
                    let tx;
                    try { tx=await market.settle(amount,line); }
                    catch(error){
                        if(funded||error.code!=='CALL_EXCEPTION'||error.receipt?.status!==0)throw error;
                        failed=error.receipt.hash;
                        log.push('payment refused '+i);
                        return res.writeHead(402).end();
                    }
                    // Only a mined receipt, two exact transfers and a fresh,
                    // unrevoked one-use permit may cause an unlock. If the
                    // permit expires after payment, stop for reconciliation.
                    sample.confirmed=Date.now();
                    confirmed.push(tx.hash);
                    log.push('settled '+i);
                    const [balance,author,operator]=await market.balances();
                    assert.equal(balance,ethers.parseEther('1')-amount*BigInt(i+1));
                    split=num(author)+' / '+num(operator)+' SBUX';
                    // A separate trial deliberately holds a real local receipt past the
                    // permit deadline. Neither the clock nor the ledger is overridden.
                    if(late)await until(()=>S.seconds()>=proof.exp,10000);
                    sample.checked=Date.now();
                    const redemption=ledger.redeem(proof,resource(i));
                    assert.equal(redemption.allowed,true);
                    assert.equal(redemption.requestId,fields.requestId);
                    unlocks.push(i);
                    log.push('unlocked '+i);
                    const {today}=ledger.list().licenses[0];
                    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
                        context:record.context,hash:record.hash,key:record.key.toString('hex'),
                        seconds:today.seconds,spent:today.safebux
                    }));
                } finally {active.delete(i);}
            }catch(error){
                if(!error.status)problem.push(error.message);
                else refusals.push({code:error.status,message:error.message});
                res.writeHead(error.status||500,{'Content-Type':'text/plain'}).end(error.status===429?error.message:'Unavailable');
            }
        });
        service.listen(0,'127.0.0.1');
        await once(service,'listening');
        origin='https://'+site+':'+service.address().port;
        page=await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1280,height:870}});
        await page.route('**/*',route=>{
            if(new URL(route.request().url()).origin!==origin)return route.abort();
            return route.continue({headers:{...route.request().headers(),'x-trial':runId}});
        });
        page.setDefaultTimeout(25000);
        page.on('pageerror',e=>problem.push(e.message));
        await until(()=>86400-S.seconds()%86400>50,60000);
        const now=S.seconds();
        ({certificate}=ledger.issue({title:'Signed test purchase',rootCid,origin,start:now-1,end:now+600,
            minutesPerDay:1,safebuxPerDay:'0.50'}));
        grant=L.verifyCertificate(certificate,ledger.issuer);
        await page.goto(origin);
        await page.click('#play');
        await page.waitForFunction(()=>['Preview ended','Playback stopped'].includes(document.querySelector('#play').textContent));
        const observation=await page.evaluate(()=>{
            const v=document.querySelector('video');
            return {time:v.currentTime,frames:v.getVideoPlaybackQuality().totalVideoFrames,
                decodedByPart:JSON.parse(v.dataset.observedFrames||'[]'),ended:v.ended,
                status:document.querySelector('#status').textContent};
        });
        assert.deepEqual(problem,[]);
        const limits=ledger.list().licenses[0].today;
        const redeemed=ledger.history(grant.id).filter(r=>r.redeemed).length;
        if(late){
            assert.deepEqual(refusals,[{code:403,message:'Invalid or expired playback permit.'}]);
            assert.equal(confirmed.length,1);
            assert.equal(timing.length,1);
            assert.ok(timing[0].checked>=timing[0].validUntil);
            assert.deepEqual(log,['permitted 0','settled 0']);
            assert.deepEqual(unlocks,[]);
            assert.deepEqual(reads,[]);
            assert.equal(redeemed,0);
            assert.equal(observation.frames,0);
            assert.equal(observation.time,0);
            assert.equal(limits.safebux,'0.25');
        }else if(funded){
            assert.equal(observation.status,'Daily Safebux cap reached. Segment 3 stayed locked.');
            assert.ok(observation.ended&&observation.time>3.85&&observation.time<4.15&&observation.frames>1);
            assert.equal(observation.decodedByPart.length,2);
            assert.ok(observation.decodedByPart.every((t,i)=>t>=2*i&&t<2*i+2));
            assert.deepEqual(log,['permitted 0','settled 0','unlocked 0','permitted 1','settled 1','unlocked 1']);
            assert.equal(new Set(confirmed).size,2);
            assert.equal(redeemed,2);
            assert.equal(limits.safebux,'0.5');
            assert.deepEqual(unlocks,[0,1]);
            assert.deepEqual(reads,[0,1]);
            await page.waitForFunction(()=>document.querySelector('#confirmed').textContent==='2');
            assert.equal(await page.textContent('#split'),'0.45 / 0.05 SBUX');
            for(const width of [1280,390]){
                await page.setViewportSize({width,height:885});
                assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
                if(shots){
                    fs.mkdirSync(shots,{recursive:true});
                    await page.screenshot({path:path.join(shots,'settled-video-'+width+'.png'),fullPage:true});
                }
            }
        }else{
            assert.deepEqual(log,['permitted 0','payment refused 0']);
            assert.ok(failed);
            assert.equal(observation.time,0);
            assert.equal(redeemed,0);
            assert.deepEqual(unlocks,[]);
            assert.deepEqual(reads,[]);
            assert.equal(limits.safebux,'0.25');
        }
        assert.equal(await page.evaluate(async()=> (await fetch('/allow/0',{method:'POST'})).status),409);
        const amounts=(await market.balances()).map(unit);
        assert.deepEqual(amounts,late?['0.75','0.225','0.025']:funded?['0.5','0.45','0.05']:['0.1','0.0','0.0']);
        assert.equal(await market.supply(),ethers.parseEther('1000'));
        assert.deepEqual(problem,[]);
        return {funded,late,...observation,log,timing,refusals,keys:unlocks.length,redeemed,approved:limits.safebux,
            payments:confirmed,failed,buyer:amounts[0],author:amounts[1],jet:amounts[2],duplicateRefused:true};
    }catch(error){
        console.error('Playback observation',JSON.stringify({funded,late,log,refusals,timing,
            confirmed:confirmed.length,unlocked:unlocks.length,read:reads.length}));
        throw error;
    }finally{
        await page?.close();
        if(service){service.closeAllConnections();service.close();}
        for(const r of index?.records||[])r.key.fill(0);
        ledger?.close();wire?.disconnect();await c.close();
    }
}
async function run(){
    const browser=await launch({channel:'chromium',args:['--host-resolver-rules=MAP '+site+' 127.0.0.1','--no-proxy-server']});
    try{
        const tests=[];
        let environment;
        for (const funded of [false,true]){
            await withChain(funded?'1':'0.1',async market=>{
                environment=market.identity;
                tests.push(await demo(market,browser,funded));
                console.log('PASS',funded?'Two test payments and two keys. Part 3 refused.':'Insufficient balance. No payment or key.');
            });
        }
        let expiry;
        await withChain('1',async market=>{
            assert.deepEqual(market.identity,environment);
            expiry=await demo(market,browser,true,true);
            console.log('PASS No key or repeat charge after a confirmed payment outlived its playback permit.');
        });
        console.log(JSON.stringify({native,browser:browser.version(),...environment,tests,expiry,passed:true}));
    }finally{await browser.close();}
}
run().catch(e=>{console.error(e.stack);process.exitCode=1;});
