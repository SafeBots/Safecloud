'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const crypto = require('node:crypto'), cp = require('node:child_process');
const http = require('node:http'), https = require('node:https');
const express = require('express');
const {once} = require('node:events');
const {mount} = require('../../classes/Safecloud/DropContinuity');
const {save} = require('../../classes/Safecloud/OperatorFile');
const {cluster,until} = require('../support/cluster.cjs');

const nonce = () => crypto.randomBytes(32).toString('hex');
const notice = n => '/Drop/continuity/notice?nonce='+n;
const proof = (origin,n) => '/Drop/continuity/proof?from='+encodeURIComponent(origin)+'&nonce='+n;
const names = ['first.jet.test','second.example.test','retired.jet.test','extra.example.test'];
const [a,b,c] = names.map(x=>'https://'+x);
const plan = {origins:[a,b],retiredSources:[c],transfers:[{from:a,to:b},{from:c,to:b}]};

function fixture(t) {
    const lab = cluster('safecloud-drop-proof-');
    t.after(()=>lab.close());
    const file = name => path.join(lab.dir,name);
    const key = file('drop-continuity-key.json');
    const policy = file('drop-continuity.json');
    const setup = (cfg,host='127.0.0.1') => {
        const app = express();
        mount(app,cfg,file('app.json'),host);
        // Simulate the subsequent general middleware. It must never be
        // responsible for an authorization response, including failure paths.
        app.use((_req,res)=>res.set('Access-Control-Allow-Origin','*').sendStatus(404));
        return app;
    };
    const start = async cfg => {
        const server = http.createServer(setup(cfg));
        server.listen(0,'127.0.0.1');
        await once(server,'listening');
        t.after(()=>new Promise(resolve=>server.close(resolve)));
        return fetchFrom(server.address().port);
    };
    return {lab,key,policy,setup,start};
}

function fetchFrom(port,ca) {
    return function get(site,url,headers={},method='GET') {
        const u = new URL(site);
        return new Promise((resolve,reject)=>{
            const opts = {host:'127.0.0.1',port,path:url,method,agent:false,timeout:8000,
                headers:{host:u.host,...headers}};
            if (ca) Object.assign(opts,{ca,servername:u.hostname});
            const req = (ca?https:http).request(opts,res=>{
                let text='';
                res.setEncoding('utf8');
                res.on('data',data=>{text+=data;});
                res.on('error',reject);
                res.on('end',()=>resolve({status:res.statusCode,h:res.headers,text}));
            });
            req.on('error',reject);
            req.on('timeout',()=>req.destroy(Error('Timed out contacting local test Jet')));
            req.end();
        });
    };
}

function common(r,status,allowed) {
    assert.equal(r.status,status);
    assert.equal(r.h['cache-control'],'no-store');
    assert.equal(r.h['access-control-allow-origin'],allowed);
    assert.equal(r.h['access-control-allow-credentials'],undefined);
    assert.equal(r.h['set-cookie'],undefined);
    assert(!r.text.includes('privateKey'));
    assert(!r.text.includes('credential'));
}
async function verified(r,site,n,kind,extra,allowed) {
    common(r,200,allowed);
    const envelope = JSON.parse(r.text);
    assert.deepEqual(Object.keys(envelope).sort(),['payload','publicKey','signature']);
    const {payload,signature,publicKey} = envelope;
    assert.match(publicKey,/^[a-f0-9]{64}$/);
    assert.match(signature,/^[a-f0-9]{128}$/);
    const verifier = crypto.webcrypto.subtle;
    const key = await verifier.importKey('raw',Buffer.from(publicKey,'hex'),'Ed25519',false,['verify']);
    const check = text => verifier.verify('Ed25519',key,Buffer.from(signature,'hex'),Buffer.from(text));
    assert(await check(payload));
    assert.equal(await check(payload.replace(n,nonce())),false);
    const fields = JSON.parse(payload);
    const {issuedAt,expiresAt} = fields;
    assert(Number.isSafeInteger(issuedAt) && issuedAt<=Date.now() && expiresAt>Date.now());
    assert.equal(expiresAt-issuedAt,60000);
    assert.deepEqual(fields,{v:1,kind:'safecloud.drop.'+kind,nonce:n,origin:site,issuedAt,expiresAt,...extra});
    return publicKey;
}

test('configuration is opt-in and accepts only named, directed transfers to active sites',async t=>{
    const {setup,start,key} = fixture(t);
    for (const cfg of [undefined,{enabled:false}]) {
        const get = await start(cfg);
        common(await get(a,notice(nonce())),404);
        common(await get(b,proof(a,nonce()),{origin:a}),404);
        assert(!fs.existsSync(key));
    }
    const invalid = [
        {origins:[]}, {origins:[a,a]}, {retiredSources:[a]}, {transfers:{}},
        {transfers:[{from:a,to:a}]}, {transfers:[{from:a,to:c}]}, {transfers:[{from:a,to:b,ttl:1}]},
        {transfers:[{from:a,to:b},{from:a,to:b}]}, {transfers:[{from:'https://unknown.example.test',to:b}]},
        {origins:Array.from({length:17},(_,i)=>'https://'+i+'.example.org')},
        {policyFile:true}, {allowLoopbackTlsProxy:'true'}, {trustEverything:true}
    ];
    for (const x of ['http://first.jet.test','https://first.jet.test/','https://*.jet.test',
        'https://first.jet.test:443','https://FIRST.jet.test','https://127.0.0.1','https://invalid',
        'https://first.jet.test/a','https://first.jet.test?x']) invalid.push({origins:[a,b,x]});
    for (const x of invalid) assert.throws(()=>setup({enabled:true,...plan,...x}));
    assert.throws(()=>setup({enabled:true,...plan,allowLoopbackTlsProxy:true},'0.0.0.0'));
    assert(!fs.existsSync(key));
});

test('signing identity is private and stable, and invalid keys are never replaced',t=>{
    const {key,setup} = fixture(t);
    const cfg = {enabled:true,...plan};
    setup(cfg);
    const record = fs.readFileSync(key,'utf8');
    const kp = JSON.parse(record);
    assert.match(kp.publicKey,/^[0-9a-f]{64}$/);
    setup(cfg);
    assert.equal(fs.readFileSync(key,'utf8'),record);
    if (process.platform!=='win32') {
        assert.equal(fs.statSync(key).mode&0o077,0);
        fs.chmodSync(key,0o644);
        assert.throws(()=>setup(cfg),/permissions/);
        fs.chmodSync(key,0o600);
    }
    for (const bad of ['{invalid',JSON.stringify({...kp,privateKey:'00'}),
        JSON.stringify({...kp,publicKey:nonce()}),JSON.stringify({...kp,version:2})]) {
        fs.writeFileSync(key,bad);
        assert.throws(()=>setup(cfg),/Drop continuity/);
        assert.equal(fs.readFileSync(key,'utf8'),bad);
    }
});

test('only exact TLS addresses and an opted-in local HTTPS proxy can sign',async t=>{
    const {start} = fixture(t);
    const cfg = {enabled:true,...plan};
    const raw = await start(cfg);
    const tls = {'x-forwarded-proto':'https'};
    common(await raw(a,notice(nonce()),tls),404);
    const get = await start({...cfg,allowLoopbackTlsProxy:true});
    common(await get(a,notice(nonce())),404);
    common(await get(a,notice(nonce()),{'x-forwarded-proto':'https, https'}),404);
    common(await get(a+':8080',notice(nonce()),tls),404);
    common(await get(c,notice(nonce()),tls),404);
    common(await get(a,notice(nonce()),{...tls,origin:b}),403);
    common(await get(b,proof(a,nonce()),{...tls,origin:c}),403);
    common(await get(a,proof(b,nonce()),{...tls,origin:b}),403);
    common(await get(b,proof(a,nonce()),{...tls,'sec-fetch-site':'cross-site'}),403);
    for (const method of ['HEAD','POST','OPTIONS']) common(await get(b,proof(a,nonce()),tls,method),405);
    const n = nonce();
    for (const bad of [notice(''),notice(n+'a'),notice('A'.repeat(64)),notice('p'.repeat(64)),
        notice(n)+'&arg=2',notice(n)+'&nonce='+n,proof(a,n)+'&from='+encodeURIComponent(a),
        '/Drop/continuity/proof?nonce='+n,'/Drop/continuity/proof?from='+encodeURIComponent(a)])
        common(await get(b,bad,tls),400);
    const pk = await verified(await get(a,notice(n),tls),a,n,'notice',{sources:[],targets:[b],origins:[a,b]});
    const next = nonce();
    assert.equal(await verified(await get(b,proof(a,next),{...tls,origin:b}),b,next,'proof',
        {from:a,scope:'drop-recovery'}),pk);
});

test('a running HTTPS Jet signs new links, revokes them live and keeps its key after restart',async t=>{
    const {lab} = fixture(t);
    const node = await lab.create('Jet with spaces');
    const file = name => path.join(node.cwd,'local',name);
    const [source,target,retired,other] = names.map(name=>'https://'+name+':'+node.port);
    const key = file('server.key'), cert = file('server.crt');
    cp.execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
        '-subj','/CN='+names[0],'-addext','subjectAltName='+names.map(n=>'DNS:'+n).join(','),
        '-keyout',key,'-out',cert],{stdio:'ignore'});
    const origins = [source,target];
    const policy = file('drop-continuity.json');
    const inbound = [{from:source,to:target},{from:retired,to:target}];
    const set = transfers => save(policy,{origins,retiredSources:[retired],transfers});
    set([]);
    save(file('app.json'), {Q:{node:{https:{key,cert}}},Safecloud:{
        node:{host:'127.0.0.1',port:node.port},swarm:{enabled:false},apps:{enabled:false},
        requirePayment:false,storage:{backend:'indexeddb'},dropContinuity:{enabled:true,policyFile:true}
    }});
    const start = async () => {
        const runner = lab.processFor('jet',[],node.cwd);
        await until(()=>runner.log.includes('Jet server ready')||runner.child.exitCode!==null);
        assert.equal(runner.child.exitCode,null,'Jet should start with a valid continuity policy');
        return runner;
    };
    const get = fetchFrom(node.port,fs.readFileSync(cert));
    const first = await start();
    let challenge = nonce();
    const pinned = await verified(await get(source,notice(challenge)),source,challenge,'notice',
        {sources:[],targets:[],origins});
    common(await get(target,proof(source,nonce()),{origin:source}),403);
    set(inbound);
    challenge = nonce();
    assert.equal(await verified(await get(target,notice(challenge)),target,challenge,'notice',
        {sources:[source,retired],targets:[],origins}),pinned);
    for (const from of [source,retired]) {
        const n = nonce();
        const r = await get(target,proof(from,n),{origin:from,'sec-fetch-site':'cross-site'});
        assert.equal(await verified(r,target,n,'proof',{from,scope:'drop-recovery'},from),pinned);
    }
    common(await get(target,proof(other,nonce()),{origin:other}),403);
    common(await get(other,proof(source,nonce()),{origin:source}),404);
    common(await get(retired,proof(source,nonce()),{origin:source}),404);
    common(await get(source,proof(target,nonce())),403);
    common(await get(target,notice(nonce()),{origin:source}),403);
    set([]);
    common(await get(target,proof(source,nonce()),{origin:source}),403);
    fs.writeFileSync(policy,'{');
    common(await get(target,notice(nonce())),503);
    set([{from:target,to:retired}]);
    common(await get(target,proof(source,nonce())),503);
    set(inbound);
    if (process.platform!=='win32') {
        fs.chmodSync(policy,0o666);
        common(await get(target,notice(nonce())),503);
        fs.chmodSync(policy,0o600);
    }
    const stopped = policy+'.saved';
    fs.renameSync(policy,stopped);
    common(await get(target,proof(source,nonce())),503);
    fs.renameSync(stopped,policy);
    challenge = nonce();
    assert.equal(await verified(await get(source,notice(challenge)),source,challenge,'notice',
        {sources:[],targets:[target],origins}),pinned);
    await lab.stop(first);
    await start();
    challenge = nonce();
    const r = await get(target,proof(retired,challenge));
    assert.equal(await verified(r,target,challenge,'proof',{from:retired,scope:'drop-recovery'}),pinned);
});
