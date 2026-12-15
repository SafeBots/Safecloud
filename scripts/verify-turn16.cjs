'use strict';
// Recreated acceptance runner from the surviving Turn 5-16 reports. Each
// command runs actual source or native code; no historical result is reused.
const cp=require('node:child_process'),path=require('node:path'),fs=require('node:fs');
const root=path.resolve(__dirname,'..'),native=process.argv.includes('--native');
const dir=path.resolve(process.env.SAFECLOUD_VERIFY_DIR||path.join(root,'verification/turn16-rerun'));
fs.mkdirSync(dir,{recursive:true});const results=[];
function run(name,cmd,args,env={}){const file=path.join(dir,name+'.log'),fd=fs.openSync(file,'w'),at=Date.now();let r;try{r=cp.spawnSync(cmd,args,{cwd:root,env:{...process.env,...env},stdio:['ignore',fd,fd],timeout:15*60*1000})}finally{fs.closeSync(fd)}const status=r.status??1;results.push({name,status,signal:r.signal,durationMs:Date.now()-at});fs.writeFileSync(path.join(dir,'results.json'),JSON.stringify(results,null,2)+'\n');console.log(name,status===0?'PASS':'FAIL');}
const node=(name,args,env)=>run(name,process.execPath,args,env),npm=(name,script)=>run(name,'npm',['run',script]);
node('pins',['build/upstreams.js']);node('portable-build',['build/intercloud.js']);npm('portable','test:intercloud');npm('base','test');npm('integration','test:integration');npm('db','test:db');npm('core','test:5');npm('desktop','test:desktop');npm('evm','test:evm');npm('identity','test:identity');
node('units',['--test',...['registration.test','reconstructed-cloudflare.test','network-stats.test','pilot.test','evidence.test','finality.test','finality-cli.test','endorsement.test','reconstructed-protocol.test','streams-store.test','replicated-beacon-bounds.test'].map(x=>'tests/roadmap/'+x+'.cjs')]);node('anti-eclipse',['tests/anti_eclipse.test.js']);
for(const name of ['registration-live','cloudflare-live','network-stats-live','network-stats-site','network-stats-clients','lifecycle','reconstructed-evidence','commitments-live','finality-live','streams-browser','endorsement-live','recovery-live','beacon-live','beacon-guards','replicated-beacon-live','reconstructed-core','rolling-beacon-live'])node(name,['tests/roadmap/'+name+'.cjs']);
if(native){run('native-build',process.env.SAFECLOUD_BUILD_NODE||process.execPath,['scripts/build-native.cjs']);node('native-smoke',['tests/sea_smoke_5.js','dist/native/safecloud-jet']);for(const name of ['registration-live','cloudflare-live','lifecycle','reconstructed-evidence','finality-live','streams-browser','endorsement-live','recovery-live','beacon-guards','rolling-beacon-live'])node(name+'-native',['tests/roadmap/'+name+'.cjs'],{SAFECLOUD_NATIVE:'1'})}
if(results.some(x=>x.status!==0))process.exitCode=1;
