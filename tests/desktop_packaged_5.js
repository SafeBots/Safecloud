'use strict';
// Exercise the actual installed client SEA, with its sibling Jet binary. Never mock the Jet here.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const client=path.resolve(process.argv[2]),jet=path.resolve(process.argv[3]);const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-packaged-client-'));let child;
const version=require('../package.json').version;const wait=async fn=>{for(let i=0;i<100;i++){const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,200))}throw Error('Timed out')};
(async()=>{try{
 assert.equal(path.dirname(client),path.dirname(jet),'Jet must be a sibling of Client');
 assert.equal(cp.execFileSync(client,['--version'],{encoding:'utf8',cwd:dir}).trim(),'safecloud-client '+version);
 assert.equal(cp.execFileSync(jet,['--version'],{encoding:'utf8',cwd:dir}).trim(),'safecloud-jet '+version);
 for (const program of [client,jet]) {
   const run = option => cp.execFileSync(program,[option],{cwd:dir,encoding:'utf8',timeout:20000,maxBuffer:4*1024*1024});
   const help=run('--help');
   assert.ok(help.includes('--licenses') && help.includes(program===client?'--no-open':'--check-addons'));
   const license=run('--licenses');
   for (const name of ['GNU AFFERO GENERAL PUBLIC LICENSE','Node.js '+require('node:fs').readFileSync(path.join(__dirname,'../.node-version'),'utf8').trim(),
         'github.com/Intercoin/Intercloud.git','github.com/SafeScript/safescript.git','socket.io-client ']) assert.ok(license.includes(name),name);
   if(program===jet)for(const name of ['sodium-native ','udx-native ','yjs '])assert.ok(license.includes(name),name);
 }
 child=cp.spawn(client,['--no-open','--port','0','--data-dir',dir],{cwd:dir,stdio:['ignore','pipe','pipe'],windowsHide:true});let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
 const u=await wait(()=>{if(child.exitCode!==null)throw Error('Client exited: '+output.replace(/#[a-f0-9]{64}/g,'#[redacted]'));return (output.match(/Open (http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]{64})/)||[])[1]});const origin=new URL(u).origin;
 assert.equal((await fetch(origin+'/api/status')).status,401);const auth=await fetch(origin+'/api/session',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({token:u.split('#')[1]})});assert.equal(auth.status,200);const session=(await auth.json()).session;
 const call=(p,m='GET')=>fetch(origin+p,{method:m,headers:{Origin:origin,'X-Safecloud-Session':session},body:m==='POST'?'{}':undefined});
 for(const route of ['/','/client.js','/client.css','/snapshot.js'])assert.equal((await fetch(origin+route)).status,200);
 const status=()=>call('/api/status').then(r=>r.json());assert.equal((await status()).jet.state,'disabled');assert.equal((await call('/api/jet/start','POST')).status,202);
 const j=await wait(async()=>{const x=(await status()).jet;if(x.state==='error')throw Error(x.error);return x.state==='running'?x.url:null});assert.notEqual(j,origin);assert.equal(new URL(j).hostname,'127.0.0.1');const pub=await fetch(j+'/Safecloud/api/status');assert.equal(pub.status,200);assert.equal((await pub.json()).version,version);for(const p of ['/desktop/index.html','/console/control-panel.html','/Safecloud/admin/'])assert.equal((await fetch(j+p)).status,404);
 assert.equal((await call('/api/jet/stop','POST')).status,200);assert.equal((await status()).jet.state,'disabled');await assert.rejects(fetch(j));
 const exited=new Promise(r=>child.once('exit',r));assert.equal((await call('/api/quit','POST')).status,200);await Promise.race([exited,new Promise((_,reject)=>setTimeout(()=>reject(Error('Client did not quit')),10000).unref())]);assert.equal(child.exitCode,0);console.log('Packaged Client + real optional Jet smoke passed');
 }finally{if(child&&child.exitCode===null){child.kill();await new Promise(r=>child.once('exit',r))}fs.rmSync(dir,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
