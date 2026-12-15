'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict'),net=require('node:net');
const binary=path.resolve(process.argv[2]),version=require('../package.json').version;
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'safecloud-sea-5-'));
(async()=>{let child;try{
 assert.equal(cp.execFileSync(binary,['--version'],{cwd:tmp,encoding:'utf8'}).trim(),'safecloud-jet '+version);
 const port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})});
 fs.mkdirSync(path.join(tmp,'local'));fs.writeFileSync(path.join(tmp,'local','app.json'),JSON.stringify({Safecloud:{ui:{mode:'jet'},node:{host:'127.0.0.1',port},requirePayment:false,swarm:{enabled:false},storage:{backend:'indexeddb'},apps:{enabled:false}}}),{mode:0o600});
 child=cp.spawn(binary,[],{cwd:tmp,stdio:['ignore','pipe','pipe']});child.stdout.pipe(process.stdout);child.stderr.pipe(process.stderr);const url='http://127.0.0.1:'+port;let health;
 for(let i=0;i<60;i++){try{const r=await fetch(url+'/Safecloud/health',{signal:AbortSignal.timeout(1500)});if(r.ok){health=await r.json();break}}catch(_){}await new Promise(r=>setTimeout(r,500))}
 assert.ok(health&&health.signing&&/^0x[0-9a-f]{40}$/i.test(health.jetAddress),'wallet/health');
 const s=await(await fetch(url+'/Safecloud/api/status')).json();assert.equal(s.version,version);
 for(const p of ['/Drop','/Safecloud/player/js/jet-drop.js','/Safecloud/player/js/Safecloud.js','/Safecloud/player/q-runtime/js/Q.js','/Safecloud/player/socket.io.js']){const r=await fetch(url+p);assert.equal(r.status,200,p);assert.ok((await r.arrayBuffer()).byteLength>100,p)}
 for(const p of ['/Safecloud/admin/','/admin.html','/console/control-panel.html','/Safecloud/registerRootKey'])assert.equal((await fetch(url+p)).status,404,p);
 cp.execFileSync(process.execPath,[path.join(__dirname,'jet_transport_5.js'),url],{stdio:'inherit',timeout:60000});
 if(process.env.SAFECLOUD_BROWSER_GATE==='1')cp.execFileSync(process.execPath,[path.join(__dirname,'jet_browser_5.js'),url],{stdio:'inherit',timeout:360000});
 cp.execFileSync(process.execPath,[path.join(__dirname,'operator_http_5.js'),binary],{stdio:'inherit',timeout:60000});
 console.log('SEA 5.0 smoke passed');
}finally{if(child&&child.exitCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill();await exited}fs.rmSync(tmp,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
