'use strict';
/*
 * Local, disposable Activity pairing fixture. The production browser script
 * runs unmodified. The in-memory fixture implements bootstrap and verifies
 * one signed pairing proof per invitation using the project's OCP verifier.
 * It has no invoke, read, funding or storage endpoint. No keys are logged.
 * Run from the checkout root with Playwright engines installed.
 */
const {createServer}=require('node:http');
const {once}=require('node:events');
const {generateKeyPairSync}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const assert=require('node:assert/strict');
const playwright=require('playwright');
const Signed=require(resolve('classes/Safecloud/DB/Signed.js'));
const client=readFileSync(resolve('web/js/activity-client.js'));
const engines=process.argv.slice(2);
const cycles=512;
async function run(engine) {
    assert.ok(['chromium','firefox','webkit'].includes(engine));
    const {privateKey}=generateKeyPairSync('ed25519');
    const members=new Set(),audience='local-pairing-check',pkg='test-v1',issuer=Signed.publicKey(privateKey);
    let site,pairs=0;
    const server=createServer(async(req,res)=>{
        const json=body=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(body));};
        if(req.method==='GET' && req.url==='/') {
            res.setHeader('Content-Type','text/html');
            return res.end('<!doctype html><title>Local activity</title><script src="/client.js"></script>');
        }
        if(req.method==='GET' && req.url==='/client.js'){
            res.setHeader('Content-Type','text/javascript');
            return res.end(client);
        }
        if(req.method==='GET' && req.url==='/_safe/bootstrap.json')
            return json({site,api:site+'/fixture',activity:'trial',issuer,audience,package:pkg});
        if(req.method==='POST' && req.url==='/fixture/v1/pair' && req.headers.origin===site) {
            try {
                let input='';
                for await(const value of req){input+=value;assert.ok(input.length<=8192);}
                const {proof,token}=JSON.parse(input);
                const key=proof.iss.split(',')[1];
                const st=Signed.verify(proof,{issuer:key,sub:'safecloud:activity:pair:v1',
                    fields:['audience','package','codeHash','nonce']});
                assert.equal(st.audience,audience);
                assert.equal(st.package,pkg);
                assert.equal(st.codeHash,'sha256:'+Signed.digest(token).toString('hex'));
                assert.ok(!members.has(key));
                members.add(key);
                return json(Signed.sign(privateKey,'safecloud:activity:device:v1',
                    {id:String(++pairs),key,audience,package:pkg,actor:'local'}));
            }catch {
                res.writeHead(403);return res.end();
            }
        }
        res.writeHead(404);res.end();
    });
    const browser=await playwright[engine].launch({headless:true});
    try {
        server.listen(0,'127.0.0.1');
        await once(server,'listening');
        site='http://127.0.0.1:'+server.address().port;
        // Separate profiles keep repeated invitation navigation within the
        // limits browsers apply to history changes in a single document.
        const metrics={},batch=32;
        for(let base=0;base<cycles;base+=batch){
            const page=await browser.newPage();
            await page.goto(site);
            const counts=await page.evaluate(async ({base,n})=>{
                const m={attempts:0,transient:0,signatures:0,queued:0,reopened:0};
                const subtle=crypto.subtle;
                const create=subtle.generateKey.bind(subtle),sign=subtle.sign.bind(subtle);
                subtle.generateKey=async (algo,...args)=>{
                    if(algo!=='Ed25519')return create(algo,...args);
                    m.attempts++;
                    try {return await create(algo,...args);}
                    catch(err){if(err.name==='OperationError')m.transient++;throw err;}
                };
                subtle.sign=(...args)=>{m.signatures++;return sign(...args);};
                for(let i=0;i<n;i++) {
                    const id=(base+i+1).toString(16).padStart(64,'0');
                    history.replaceState(null,'','/#pair='+id);
                    const session=await SafecloudActivity.connect();
                    const nonce=await session.queue('add',{value:i},0);
                    m.queued++;
                    session.close();
                    if(location.hash)throw Error('Unexpected invitation in browser history');
                    const resumed=await SafecloudActivity.connect();
                    const pending=await resumed.pending();
                    if(resumed.device!==session.device || pending.length!==1 || pending[0].nonce!==nonce)
                        throw Error('Incorrect restored device or queue');
                    await resumed.discard();
                    if((await resumed.pending()).length!==0)throw Error('Queue still present');
                    resumed.close();
                    m.reopened++;
                }
                return m;
            },{base,n:batch});
            await page.context().close();
            for(const [k,v] of Object.entries(counts))metrics[k]=(metrics[k]||0)+v;
        }
        assert.equal(pairs,cycles);
        assert.equal(members.size,cycles);
        assert.equal(metrics.attempts,cycles+metrics.transient);
        assert.equal(metrics.signatures,2*cycles);
        assert.equal(metrics.queued,cycles);
        assert.equal(metrics.reopened,cycles);
        console.log(JSON.stringify({engine,version:browser.version(),cycles,pairs,...metrics,passed:true}));
    } finally {
        server.closeAllConnections();
        server.close();
        await browser.close();
    }
}
(async()=>{
    for(const engine of engines.length?engines:['webkit','firefox','chromium'])await run(engine);
})().catch(err=>{console.error(err);process.exitCode=1;});
