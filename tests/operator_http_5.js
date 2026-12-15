'use strict';
// Real HTTP server, synthetic ES256 authenticator assertions (not a browser ceremony).
const assert=require('node:assert/strict'),crypto=require('node:crypto'),http=require('node:http'),net=require('node:net'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const entry=path.resolve(process.argv[2]),nodeEntry=process.argv.includes('--node-entry');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'sc5-operator-')),origin='https://operator-test.example',host=new URL(origin).host,route='/operator-'+crypto.randomBytes(24).toString('hex');
const pair=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'}),id=crypto.randomBytes(24).toString('base64url');
const cred={id,publicKeySpki:pair.publicKey.export({type:'spki',format:'der'}).toString('hex')};
const sha=b=>crypto.createHash('sha256').update(b).digest();
function assertion(challenge,flags=5,site=origin,rp=host){const c=Buffer.from(JSON.stringify({type:'webauthn.get',challenge,origin:site,crossOrigin:false})),a=Buffer.alloc(37);sha(rp).copy(a);a[32]=flags;return {id,response:{clientDataJSON:c.toString('base64url'),authenticatorData:a.toString('base64url'),signature:crypto.sign('sha256',Buffer.concat([a,sha(c)]),pair.privateKey).toString('base64url')}}}
(async()=>{let child;try{
 const port=await new Promise((resolve,reject)=>{const s=net.createServer();s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})});
 fs.mkdirSync(path.join(root,'local'));fs.writeFileSync(path.join(root,'local','app.json'),JSON.stringify({Safecloud:{ui:{mode:'jet'},node:{host:'127.0.0.1',port},swarm:{enabled:false},requirePayment:false,apps:{enabled:false},admin:{path:route,origin,credentials:[cred]}}}),{mode:0o600});
 child=cp.spawn(nodeEntry?process.execPath:entry,nodeEntry?[entry]:[],{cwd:root,stdio:['ignore','pipe','pipe'],env:{...process.env,SAFECLOUD_DIR:root,SAFECLOUD_CONFIG:path.join(root,'local','app.json')}});let log='';child.stdout.on('data',d=>log+=d);child.stderr.on('data',d=>log+=d);
 function req(p,method='GET',body,headers={}){return new Promise((resolve,reject)=>{let data=body===undefined?null:JSON.stringify(body);const r=http.request({hostname:'127.0.0.1',port,path:p,method,headers:{Host:host,'X-Forwarded-Proto':'https',...(data?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}:{}),...headers}},res=>{let b='';res.on('data',c=>b+=c);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:b}))});r.setTimeout(3000,()=>r.destroy(Error('HTTP timeout')));r.on('error',reject);r.end(data)})}
 let healthy=false;for(let i=0;i<60;i++){try{if((await req('/Safecloud/health')).status===200){healthy=true;break}}catch(_){}await new Promise(r=>setTimeout(r,200))}assert.ok(healthy,log);
 let r=await req(route);assert.equal(r.status,200);assert.match(r.body,/Sign in with passkey/);assert.doesNotMatch(r.body,/Read-only operational dashboard/);assert.match(r.headers['content-security-policy'],/frame-ancestors 'none'/);assert.equal(r.headers['cache-control'],'no-store');
 assert.equal((await req(route,'GET',undefined,{Host:'wrong.example'})).status,404);assert.equal((await req('/Safecloud/admin/')).status,404);
 const options=async()=>{const r=await req(route+'/options');assert.equal(r.status,200);return JSON.parse(r.body)};
 const a=await options();assert.equal(a.rpId,host);assert.equal(a.userVerification,'required');assert.equal(a.allowCredentials[0].id,id);
 assert.equal((await req(route+'/login','POST',assertion(a.challenge),{Origin:'https://evil.example'})).status,403);
 const b=await options();assert.notEqual(a.challenge,b.challenge);assert.equal((await req(route+'/login','POST',assertion(b.challenge,1),{Origin:origin})).status,401);
 assert.equal((await req(route+'/login','POST',assertion(b.challenge),{Origin:origin})).status,401);
 const c=await options();r=await req(route+'/login','POST',assertion(c.challenge),{Origin:origin});assert.equal(r.status,200,r.body);let cookie=r.headers['set-cookie'][0];assert.match(cookie,/Secure; HttpOnly; SameSite=Strict/);const token=cookie.split(';')[0];assert.equal((await req(route+'/login','POST',assertion(c.challenge),{Origin:origin})).status,401);
 r=await req(route,'GET',undefined,{Cookie:token});assert.match(r.body,/Read-only operational dashboard/);assert.equal((await req(route+'/logout','POST',undefined,{Cookie:token,Origin:'https://evil.example'})).status,403);
 assert.equal((await req(route+'/logout','POST',undefined,{Cookie:token,Origin:origin})).status,303);assert.match((await req(route,'GET',undefined,{Cookie:token})).body,/Sign in with passkey/);
 console.log('Operator HTTP login, origin/host checks, failed assertions, replay rejection, cookie flags, logout and session revocation passed');
}finally{if(child&&child.exitCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill();await exited}fs.rmSync(root,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
