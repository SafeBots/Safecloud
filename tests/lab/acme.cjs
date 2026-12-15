'use strict';
// Real Caddy, ACME HTTP-01, test CA, WebSocket, Jet and fresh certificates.
// Binding, DNS, trust and shortened renewal times stay inside this test.
const {once}=require('node:events'),fs=require('node:fs'),https=require('node:https');
const path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const HTTP=require('node:http');
const {WebSocket}=require('ws'),{cluster,port,native}=require('../support/cluster.cjs');
const {caddyfile}=require('../../classes/Safecloud/Registration/Agent');
const {setTimeout:delay}=require('node:timers/promises');
const ip='127.0.0.1',host='silver-otter-8f2c41a9d0-jet.safecloud.network';
const c=cluster('sc-acme-'),file=n=>path.join(c.dir,n);
const caddy=process.env.SAFECLOUD_CADDY||'caddy';
const jobs=[],env={PATH:process.env.PATH,HOME:c.dir,XDG_DATA_HOME:file('data'),XDG_CONFIG_HOME:file('config'),
    PEBBLE_VA_NOSLEEP:'1',PEBBLE_AUTHZREUSE:'0',PEBBLE_WFE_NONCEREJECT:'0'};
let died,bridge;
function tool(name,args) {
    const job=cp.spawn(name,args,{cwd:c.dir,env,stdio:['ignore','pipe','pipe']});
    job.logs='';
    for(const s of [job.stdout,job.stderr])s.on('data',b=>{job.logs=(job.logs+b.toString()).slice(-64000);});
    job.on('error',e=>{died=e;});
    job.on('exit',code=>{died=Error(name+' exited '+code);});
    jobs.push(job);return job;
}
async function wait(f,ms=35000) {
    const end=Date.now()+ms;let cause;
    while(Date.now()<end) {
        if(died)throw died;
        try {const x=await f();if(x)return x;}catch(e){cause=e;}
        await delay(600);
    }
    throw Error('Timed out during ACME verification',{cause});
}
function get(port,route,ca,name=ip) {
    return new Promise((resolve,reject)=>{
        const req=https.get({host:ip,port,path:route,headers:{Host:name},...name===ip?{}:{servername:name},
            signal:AbortSignal.timeout(3500),ca,agent:false},res=>{
            const cert=res.socket.getPeerCertificate();
            let text='';res.setEncoding('utf8');res.on('data',d=>text+=d);
            res.on('error',reject);
            res.on('end',()=>{
                if(res.statusCode!==200)return reject(Error('Unexpected status '+res.statusCode));
                resolve({cert,text});
            });
        });
        req.on('error',reject);
    });
}
async function websocket(port,ca) {
    const client=new WebSocket('wss://'+ip+':'+port+'/socket.io/?EIO=4&transport=websocket',{
        ca,servername:host,headers:{Host:host},handshakeTimeout:4500});
    const signal=AbortSignal.timeout(7000);
    try {
        const [bytes]=await once(client,'message',{signal});
        const msg=bytes.toString();
        assert.equal(msg[0],'0');assert.ok(JSON.parse(msg.slice(1)).sid);
    } finally {client.on('error',()=>{});client.terminate();}
}
async function main() {
    const node=await c.start(await c.create('jet'));
    const ports=new Set();
    while(ports.size<7)ports.add(await port());
    const [api,manager,dns,tools,http,tls,proof]=ports;
    // Count unique real challenge paths at the CA's egress instead of relying
    // on a specific version's log wording. Forward the requests unchanged.
    const challenges=new Set();
    bridge=HTTP.createServer((req,res)=>{
        if(req.method!=='GET'||!/^\/\.well-known\/acme-challenge\/[a-zA-Z0-9_-]+$/.test(req.url))return res.writeHead(404).end();
        const out=HTTP.request({hostname:ip,port:http,path:req.url,headers:req.headers},answer=>{
            if(answer.statusCode===200)challenges.add(req.url);
            res.writeHead(answer.statusCode,answer.headers);answer.pipe(res);
        });
        out.on('error',()=>res.writeHead(502).end());req.pipe(out);
    });
    bridge.listen(proof,ip);await once(bridge,'listening');
    const addr=p=>ip+':'+p;
    cp.execFileSync('openssl',['req','-new','-x509','-nodes','-newkey','rsa:2048','-keyout','api.key','-out','api.crt',
        '-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1,DNS:localhost'],{cwd:c.dir,stdio:'ignore'});
    const apiCA=fs.readFileSync(file('api.crt'));
    tool(process.env.SAFECLOUD_CHALLTESTSRV||'pebble-challtestsrv',['-dns01',addr(dns),'-defaultIPv4',ip,
        '-defaultIPv6','','-http01','','-https01','','-tlsalpn01','','-doh','','-management',addr(tools)]);
    fs.writeFileSync(file('pebble.json'),JSON.stringify({pebble:{listenAddress:addr(api),managementListenAddress:addr(manager),
        certificate:file('api.crt'),privateKey:file('api.key'),httpPort:proof,tlsPort:tls,profiles:{
            default:{description:'Short-lived local HTTP-01 certificates',validityPeriod:60}}}}));
    tool(process.env.SAFECLOUD_PEBBLE||'pebble',['-dnsserver',addr(dns),'-config',file('pebble.json')]);
    const root=(await wait(()=>get(manager,'/roots/0',apiCA))).text;
    assert.match(root,/BEGIN CERTIFICATE/);
    console.log('Isolated ACME server and DNS ready');
    const managed=caddyfile(node.port,host);
    fs.writeFileSync(file('Caddyfile'),managed);
    const cfg=JSON.parse(cp.execFileSync(caddy,['adapt','--config','Caddyfile','--adapter','caddyfile'],
        {cwd:c.dir,env,stdio:['ignore','pipe','pipe']}));
    const automation=cfg.apps.tls.automation;
    const policy=automation.policies[0],issuer=policy.issuers[0];
    assert.deepEqual(policy.subjects,[host]);assert.equal(issuer.module,'acme');
    assert.deepEqual(issuer.challenges,{'tls-alpn':{disabled:true}});
    const servers=Object.values(cfg.apps.http.servers);
    assert.deepEqual(servers.flatMap(s=>s.listen).sort(),[':443',':80']);
    // Use the generated routes and ACME challenge policy exactly, on high
    // loopback ports with an explicit local CA and no production fallback.
    for(const s of servers)s.listen=s.listen.map(x=>addr(x===':80'?http:tls));
    Object.assign(cfg.apps.http,{http_port:http,https_port:tls});
    cfg.admin={disabled:true};
    issuer.ca='https://'+addr(api)+'/dir';
    issuer.trusted_roots_pem_files=[file('api.crt')];
    automation.renew_interval='3s';
    policy.renewal_window_ratio=0.55;
    fs.writeFileSync(file('proxy.json'),JSON.stringify(cfg));
    const proxy=tool(caddy,['run','--config','proxy.json']);
    const read=async()=>{
        const response=await get(tls,'/Safecloud/health',root,host);
        assert.ok(JSON.parse(response.text).signing);
        assert.equal(response.cert.subjectaltname,'DNS:'+host);
        return response.cert;
    };
    const first=await wait(read);
    console.log('Caddy obtained a valid per-host certificate via local HTTP-01');
    await websocket(tls,root);
    await assert.rejects(get(tls,'/Safecloud/health',apiCA,host));
    const second=await wait(async()=>{const cert=await read();return cert.serialNumber!==first.serialNumber&&cert;},70000);
    assert.ok(Date.parse(second.valid_to)>Date.parse(first.valid_to));
    assert.ok(Date.parse(second.valid_from)<Date.parse(first.valid_to));
    assert.match(proxy.logs,/renew/i);
    assert.ok(challenges.size>=2,'Each certificate needs a new HTTP-01 challenge');
    await websocket(tls,root);
    const seconds=(Date.parse(second.valid_from)-Date.parse(first.valid_from))/1000;
    console.log(JSON.stringify({native,localTestCA:true,challenge:'http-01',successfulChallenges:challenges.size,certificates:2,
        renewedAfterSeconds:seconds,wrongAuthorityRejected:true,verifiedJetTLS:true,websocketUpgrades:2}));
}
main().catch(e=>{
    for(const p of jobs)console.error(p.logs.split('\n').filter(x=>/error|invalid|fail|unknown/i.test(x)).slice(-4).map(x=>x.slice(0,480)).join('\n'));
    console.error(e);process.exitCode=1;
}).finally(async()=>{
    for(const p of jobs.reverse())if(p.pid&&p.exitCode===null&&p.signalCode===null) {
        const done=once(p,'exit');p.kill('SIGTERM');
        const timer=setTimeout(()=>p.kill('SIGKILL'),3000);await done;clearTimeout(timer);
    }
    bridge?.close();bridge?.closeAllConnections();await c.close();
});
