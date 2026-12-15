'use strict';
// A one-viewer publisher fixture. The author and trusted license service
// share a local process. It accepts no user files, real accounts or money.
const https=require('node:https'),fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {once}=require('node:events');
const {randomBytes}=require('node:crypto');
const assert=require('node:assert/strict');
const {cluster,until,native}=require('../../tests/support/cluster.cjs');
const {launch}=require('../../tests/browser-launcher.cjs');
const S=require('../../classes/Safecloud/DB/Signed');
const L=require('../../classes/Safecloud/AuthorLicenses');
const {encryptAsync}=require('../../classes/Safecloud/DB/ProtectedFiles');
const {ordered}=require('../../web/archive/codec');
const {socketFor,request}=require('../../classes/Safecloud/DB/JetStorage');
const Track=require('../../classes/Safecloud/DB/Track');
const asset=name=>fs.readFileSync(path.join(__dirname,name));
const fmt='Safecloud/example/VP8/1';
const link=['track','data'];
const site='watch.example.test';
const shots=process.env.SAFECLOUD_SCREENSHOT_DIR;

// The WebM initialization header accompanies the first cluster. The Clip
// ID binds the contents, order, duration and independent segment keys.
async function publish(wire) {
    const init=asset('fixture/clip/header.webm');
    const parts=[0,1,2].map(i=>Buffer.concat([i?Buffer.alloc(0):init,asset('fixture/clip/part'+i+'.webm')]));
    const clip=Track.address(Buffer.concat(parts));
    const index=[];
    await ordered(parts.entries(),3,async ([i,plain])=>{
        const context=[fmt,clip,i], key=randomBytes(32);
        const padded=Buffer.alloc(65536-33);
        padded.writeUInt32BE(plain.length);
        assert.equal(plain.copy(padded,4),plain.length);
        const body=await encryptAsync(key,context,padded);
        padded.fill(0);
        const chunk=Track.chunk(body);
        const receipt=await request(wire,'subtree/put',{rootCid:chunk.cid,link,chunks:[chunk]});
        assert.equal(receipt.results[0]?.cid,chunk.cid);
        assert.equal(receipt.results[0]?.stored,true);
        return {key,context,hash:Track.address(body),requestId:S.randomId()};
    },segment=>index.push(segment));
    const rootCid=Track.address(Buffer.from(JSON.stringify([fmt,clip,2,index.map(x=>x.hash)])));
    return {index,rootCid};
}

function serverIdentity(dir) {
    const key=path.join(dir,'key.pem'), cert=path.join(dir,'cert.pem');
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
        '-subj','/CN='+site,'-addext','subjectAltName=DNS:'+site,'-keyout',key,'-out',cert],{stdio:'ignore'});
    return {key:fs.readFileSync(key),cert:fs.readFileSync(cert)};
}
async function run(){
    const c=cluster('sc5-video-');
    const errors=[],released=[],reads=[];
    let ledger,service,wire,browser,origin,grant;
    try {
        const jet=await c.create('media');
        await c.start(jet);
        await c.drop(jet,'video-drop');
        wire=socketFor(jet.url);
        const waiting=once(wire,'connect',{signal:AbortSignal.timeout(10000)});
        wire.connect();await waiting;
        const {index,rootCid}=await publish(wire);
        ledger=L.open(path.join(c.dir,'author'));
        const resource=i=>({origin,rootCid,segment:'Part '+(i+1),seconds:2,safebux:'0.25'});
        const terms=i=>({...resource(i),requestId:index[i].requestId,licenseId:grant.id});
        const files=new Map([
            ['/', ['text/html; charset=utf-8',asset('index.html')]],
            ['/player.js',['text/javascript',asset('player.js')]],
            ['/safecloud.svg',['image/svg+xml',asset('../../web/safecloud.svg')]]
        ]);
        service=https.createServer(serverIdentity(c.dir),async(req,res)=>{
            res.setHeader('Cache-Control','no-store');
            res.setHeader('Content-Security-Policy',"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'self'; media-src blob:; connect-src 'self'; frame-ancestors 'none'");
            if('https://'+req.headers.host!==origin)return res.writeHead(403).end();
            if(req.method==='GET' && files.has(req.url)){
                const [type,bytes]=files.get(req.url);
                return res.writeHead(200,{'Content-Type':type}).end(bytes);
            }
            const route=req.url.match(/^\/(block|allow)\/([012])$/);
            if(!route)return res.writeHead(404).end();
            const i=Number(route[2]), record=index[i];
            try {
                if(req.method==='GET' && route[1]==='block'){
                    const result=await request(wire,'subtree/get',{rootCid:Track.cid(record.hash),link});
                    const sealed=Track.decode(result.chunks[0],record.hash);
                    reads.push(i);
                    return res.writeHead(200,{'Content-Type':'application/octet-stream'}).end(sealed);
                }
                // Only the local test controller is pre-approved. All terms
                // come from the server's manifest, never from a viewer.
                if(req.method!=='POST'||route[1]!=='allow'||req.headers.origin!==origin)
                    return res.writeHead(403).end();
                const proof=ledger.authorize(terms(i));
                if(!ledger.redeem(proof,resource(i)).allowed)throw Error('No permit');
                released.push(i);
                const {today}=ledger.list().licenses[0];
                res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
                    context:record.context,hash:record.hash,key:record.key.toString('hex'),
                    seconds:today.seconds,spent:today.safebux
                }));
            } catch(e) {
                if(!e.status)errors.push(e.message);
                res.writeHead(e.status||500,{'Content-Type':'text/plain'}).end(e.status===429?e.message:'Unavailable');
            }
        });
        service.listen(0,'127.0.0.1');
        await once(service,'listening');
        origin='https://'+site+':'+service.address().port;
        browser=await launch({channel:'chromium',args:['--host-resolver-rules=MAP '+site+' 127.0.0.1','--no-proxy-server']});
        const page=await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1280,height:840}});
        page.setDefaultTimeout(22000);
        page.on('pageerror',err=>errors.push(err.message));
        // Do not let a real UTC midnight divide the two charges across days.
        await until(()=>86400-S.seconds()%86400>45,50000);
        const now=S.seconds();
        const {certificate}=ledger.issue({title:'Test pattern',rootCid,origin,start:now-2,end:now+600,
            minutesPerDay:1,safebuxPerDay:'0.50'});
        grant=L.verifyCertificate(certificate,ledger.issuer);
        assert.throws(()=>ledger.authorize({...terms(0),origin:'https://another.example.test'}),{status:403});
        await page.goto(origin);
        assert.deepEqual(released,[]);
        await page.click('#play');
        await page.waitForFunction(()=>document.querySelector('#play').textContent==='Preview ended');
        const playback=await page.evaluate(()=>{
            const v=document.querySelector('video');
            return {width:v.videoWidth,height:v.videoHeight,time:v.currentTime,frames:v.getVideoPlaybackQuality().totalVideoFrames,
                decodedByPart:JSON.parse(v.dataset.observedFrames),ended:v.ended,status:document.querySelector('#status').textContent};
        });
        assert.ok(playback.ended && playback.width===480 && playback.height===270);
        assert.equal(playback.decodedByPart.length,2);
        for(const [i,t] of playback.decodedByPart.entries())assert.ok(t>=i*2 && t<(i+1)*2);
        assert.ok(playback.time>3.85 && playback.time<4.15 && playback.frames>1);
        assert.equal(playback.status,'Daily Safebux cap reached. Segment 3 stayed locked.');
        assert.deepEqual(released,[0,1]);
        assert.deepEqual(reads,[0,1]);
        assert.equal(ledger.history(grant.id).filter(r=>r.redeemed).length,2);
        assert.deepEqual(ledger.list().licenses[0].today,{seconds:4,secondsLeft:56,safebux:'0.5',safebuxLeft:'0'});
        assert.throws(()=>ledger.authorize({...terms(2),seconds:57,safebux:'0'}),/playback limit/);
        for(const width of [1280,390]){
            await page.setViewportSize({width,height:900});
            assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
            if(shots) {
                fs.mkdirSync(shots,{recursive:true});
                await page.screenshot({path:path.join(shots,'licensed-video-'+width+'.png'),fullPage:true});
            }
        }
        ledger.revoke(grant.id);
        assert.equal(await page.evaluate(async()=>(await fetch('/allow/2',{method:'POST'})).status),403);
        assert.deepEqual(released,[0,1]);
        assert.deepEqual(errors,[]);
        console.log('PASS Chromium decoded two encrypted VP8 segments from a Jet and Drop, each key released only on a redeemed permit.');
        console.log('PASS First frames preceded the second grant, the spending cap stopped part 3, excess time and revoked access refused.');
        console.log(JSON.stringify({native,browser:browser.version(),...playback,keysReleased:released.length,
            encryptedSegments:3,played:reads.length,seconds:4,approved:'0.50',settled:false,passed:true}));
    } finally {
        await browser?.close();
        if(service){service.closeAllConnections();service.close();}
        ledger?.close();wire?.disconnect();await c.close();
    }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
