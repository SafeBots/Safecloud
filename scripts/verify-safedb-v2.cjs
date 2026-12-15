'use strict';
// Run the storage acceptance gates from a clean installation of both lockfiles.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const crypto=require('node:crypto');
const root=path.resolve(__dirname,'..');
const results=[], native=process.argv.includes('--native');
const base=path.join(root,'dist','verification');
if(!process.env.SAFECLOUD_VERIFY_DIR)fs.mkdirSync(base,{recursive:true,mode:0o700});
const out=process.env.SAFECLOUD_VERIFY_DIR ? path.resolve(process.env.SAFECLOUD_VERIFY_DIR) :
    fs.mkdtempSync(path.join(base,'safedb-'));
fs.mkdirSync(out,{recursive:true,mode:0o700});
console.log('Local verification directory',out);

function run(name,cmd,args,env={}) {
    const log=path.join(out,name+'.log'), fd=fs.openSync(log,'w',0o600),at=Date.now();
    let r;
    try {
        r=cp.spawnSync(cmd,args,{cwd:root,env:{...process.env,...env},stdio:['ignore',fd,fd],timeout:15*60*1000});
    } finally { fs.closeSync(fd); }
    const status=r.status??1;
    results.push({name,status,signal:r.signal,error:r.error?.code,durationMs:Date.now()-at,
        sha256:crypto.createHash('sha256').update(fs.readFileSync(log)).digest('hex')});
    fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(results,null,2)+'\n',{mode:0o600});
    console.log(name,status===0?'PASS':'FAIL');
}
const node=(name,args,env)=>run(name,process.execPath,args,env);
const npm=(name,script)=>run(name,'npm',['run',script]);
node('pins',['build/upstreams.js']);
// The source tests exercise the same generated runtimes as the packaged Jet.
// Building the native binary later cannot supply these prerequisites in time.
npm('runtime','build:runtime');
npm('intercloud','build:intercloud');
npm('storage','test:safedb-v2');
node('storage-bench',['tests/safedb/storage-bench.cjs']);
npm('core','test:5');
npm('desktop','test:desktop');
node('intercloud-core',['tests/roadmap/reconstructed-core.cjs']);
npm('db','test:db');
npm('integration','test:integration');
for(const n of ['mysql_server','mysql_e2e','mysql_to_sqlite'])node(n,['tests/'+n+'.test.js']);
node('sqlite-streams',['--test','tests/roadmap/streams-store.test.cjs']);
node('source-migration',['tests/roadmap/streams-browser.cjs'],{SAFECLOUD_STREAMS_MIGRATE:'1'});
if(native) {
    run('native-build',process.env.SAFECLOUD_BUILD_NODE||process.execPath,['scripts/build-native.cjs']);
    node('native-smoke',['tests/sea_smoke_5.js','dist/native/safecloud-jet']);
    node('native-migration',['tests/roadmap/streams-browser.cjs'],
        {SAFECLOUD_STREAMS_MIGRATE:'1',SAFECLOUD_NATIVE:'1'});
}
for (const mode of native ? ['source','native'] : ['source']) {
    const args=mode==='native'?['--native']:[];
    for(const test of ['client-mysql','replication-live','failover-live','workload-bench']) {
        node(mode+'-'+test,['tests/safedb/'+test+'.cjs',...args]);
    }
}
if(results.some(r=>r.status!==0))process.exitCode=1;
