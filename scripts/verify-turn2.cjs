'use strict';
// Reproduce Turn 2 without overwriting the historical Turn 1 evidence.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),out=path.resolve(process.env.SAFECLOUD_VERIFY_DIR||path.join(root,'verification/turn-2-rerun'));
fs.mkdirSync(out,{recursive:true});const checks=[];
const bundled=path.join(root,'.tools/node22/node_modules/node-linux-x64/bin/node');
const native=process.platform==='linux'&&process.arch==='x64'&&fs.existsSync(bundled)?bundled:process.execPath;
function run(id,cmd,args,env={},timeout=240000){const start=Date.now(),file=path.join(out,id+'.log'),fd=fs.openSync(file,'w');const r=cp.spawnSync(cmd,args,{cwd:root,stdio:['ignore',fd,fd],timeout,env:{...process.env,SAFECLOUD_SCREENSHOT_DIR:path.join(out,'screenshots'),...env}});fs.closeSync(fd);checks.push({id,cmd,args,env,exitCode:r.status,signal:r.signal,error:r.error?.message||null,durationMs:Date.now()-start,log:file});console.log((r.status===0?'PASS ':'FAIL ')+id)}
const node=(id,args,env,timeout)=>run(id,process.execPath,args,env,timeout);
const npm=(id,script)=>run(id,process.platform==='win32'?'npm.cmd':'npm',['run',script]);
node('pins',['build/upstreams.js']);node('build-intercloud',['build/intercloud.js']);
node('pilot-unit',['--test','tests/roadmap/pilot.test.cjs','tests/roadmap/intercloud.test.cjs']);
node('lifecycle-source',['tests/roadmap/lifecycle.cjs'],{},300000);
npm('q-shim-unit','test');npm('core-regression','test:5');npm('desktop-regression','test:desktop');npm('integration-regression','test:integration');
node('intercloud-browser',['tests/roadmap/browser.cjs']);node('desktop-browser',['tests/desktop_browser_5.js']);node('safedb',['tests/db/run_all.js'],{},300000);
if(process.platform==='linux'){
 run('native-build',native,['scripts/build-native.cjs']);
 if(checks.at(-1).exitCode===0){node('lifecycle-native',['tests/roadmap/lifecycle.cjs'],{SAFECLOUD_NATIVE:'1'},300000);node('sea-smoke',['tests/sea_smoke_5.js','dist/native/safecloud-jet'],{SAFECLOUD_BROWSER_GATE:'1'},300000);node('desktop-packaged',['tests/desktop_packaged_5.js','dist/native/safecloud-client','dist/native/safecloud-jet'])}
}else checks.push({id:'native-build',blocked:'Linux development harness only'});
npm('evm-local','test:evm');node('pins-after',['build/upstreams.js']);
const failures=checks.filter(x=>x.exitCode!==0);fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({turn:2,node:process.version,platform:process.platform,checks,passed:checks.length-failures.length,failed:failures.length,priorUpstreamFailures:'See verification/turn-1/results.json; not rerun by this runner',productionReady:false},null,2)+'\n');process.exitCode=failures.length?1:0;
