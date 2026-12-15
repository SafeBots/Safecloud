'use strict';
// Safecloud 5 acceptance. Keep raw logs private. The portable result contains
// only check names, command arguments, runtime, time, exit status and hashes.
const cp=require('node:child_process'),crypto=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const {parseArgs}=require('node:util');
const root=path.resolve(__dirname,'..');
const {values:opts}=parseArgs({options:{
    native:{type:'boolean'},interop:{type:'boolean'},nsm:{type:'boolean'},kernels:{type:'boolean'},upstream:{type:'boolean'},
    image:{type:'boolean'},only:{type:'string'},screenshots:{type:'boolean'},list:{type:'boolean'}
}});
process.chdir(root);
const only=opts.only?.split(',');
const dest=path.resolve(process.env.SAFECLOUD_VERIFY_DIR||'dist/verification');
const tag=cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const dirty=cp.execFileSync('git',['status','--porcelain','--untracked-files=normal'],{encoding:'utf8'}).trim()!=='';
const meta={schema:1,revision:tag,dirty,platform:process.platform,arch:process.arch,node:process.version,
    started:new Date().toISOString(),options:opts,checks:[]};
const plans=[],stages=new Set();
const title=(file)=>file.split('/').pop().replace(/\.(?:test\.)?c?js$/,'');
const pattern=(folder,re)=>fs.readdirSync('tests/'+folder).sort().filter(s=>re.test(s)).map(s=>'tests/'+folder+'/'+s);
function job(stage,name,argv,extra={}) {
    const id=stage+'-'+name;
    if(plans.some(p=>p.id===id))throw Error('Duplicate check '+id);
    stages.add(stage);plans.push({stage,id,argv,...extra});
}
const node=(stage,name,params,env)=>job(stage,name,['node',...params],{env});
const npm=(stage,script)=>job(stage,script.replaceAll(':','-'),['npm','run',script]);
const go=script=>npm('foundation',script);
go('deps:verify');go('build:runtime');go('build:intercloud');go('check:docs');
if(opts.native)go('build:native');
go('test');go('test:integration');go('test:db');go('test:5');go('test:desktop');go('test:evm');go('test:release');
node('protocol','units',['--test',...pattern('roadmap',/\.test\.cjs$/)]);
node('protocol','browser',['tests/roadmap/browser.cjs']);
node('protocol','reconstructed-core',['tests/roadmap/reconstructed-core.cjs']);
node('protocol','network-stats-site',['tests/roadmap/network-stats-site.cjs']);
node('protocol','network-stats-clients',['tests/roadmap/network-stats-clients.cjs']);
node('protocol','anti-eclipse',['tests/anti_eclipse.test.js']);
const portable=['private-swarm','author-client','reservations-live','jet-dashboard','jet-origins','drop-copy','drop-continuity','listener','identity-browser','registration-live','cloudflare-live','network-stats-live','lifecycle',
    'reconstructed-evidence','reconstructed-network','reconstructed-streams','finality-live','streams-browser',
    'endorsement-live','recovery-live','beacon-guards','rolling-beacon-live'];
for(const name of [...portable,'commitments-live','beacon-live','replicated-beacon-live']) {
    node('protocol',name,['tests/roadmap/'+name+'.cjs']);
}
node('protocol','editors',['examples/editors/trial.cjs']);
node('protocol','datasets',['examples/datasets/trial.cjs']);
node('protocol','video',['examples/video/trial.cjs']);
node('legacy','duress-keychain',['tests/duress-keychain.js']);
node('legacy','micropayments',['tests/micropayments.e2e.js']);
node('legacy','drop-schema',['tests/db-schema.e2e.js']);
node('legacy','console-fixtures',['tests/e2e-console.js']);
npm('legacy','test:formats');
npm('legacy','test:streaming');
npm('legacy','test:e2e');
node('legacy','data-browser',['tests/browser_test.playwright.js']);
node('legacy','file-browser',['tests/console/test-file-browser.js']);
const covered=['test:integration','test:5','test:formats','test:desktop','test:evm']
    .map(name=>require('../package.json').scripts[name]).join(' ');
const legacy=fs.readdirSync('tests').sort().map(name=>'tests/'+name)
    .filter(f=>f.endsWith('.test.js')&&!covered.includes(f)&&!f.endsWith('/anti_eclipse.test.js'));
for(const file of [...legacy,...pattern('crypto',/\.test\.js$/),'tests/e2e/full-circuit.test.js']) {
    node('legacy',title(file),[file]);
}
for(const folder of ['archive','backup','desktop','editors','keys']) {
    for(const file of pattern(folder,/^test-.+\.js$/))if(!covered.includes(file))node('legacy',folder+'-'+title(file),[file]);
}
npm('database','test:safedb-v2');
for(const file of ['client-mysql','mysql-jet','replication-live','failover-live','s3-checkout']) {
    node('database',file,['tests/safedb/'+file+'.cjs']);
}
node('database','streams-migration',['tests/roadmap/streams-browser.cjs'],{SAFECLOUD_STREAMS_MIGRATE:'1'});
const features=['stream-proofs','activities','applications','sdk','room','daybook','registry','catalog',
    'watchers','compute','desktop-apps','directory','docs'];
for(const name of features)npm('apps','test:'+name);
npm('apps','market');npm('apps','test:browser:client');
if(opts.native) {
    const jet='dist/native/safecloud-jet',client='dist/native/safecloud-client';
    node('native','sea',['tests/sea_smoke_5.js',jet],{SAFECLOUD_BROWSER_GATE:'1'});
    node('native','drop-schema',['tests/db-schema.e2e.js','--native']);
    node('native','package',['tests/desktop_packaged_5.js',client,jet]);
    node('native','browser-launch',['tests/desktop_launch_5.cjs',client]);
    for(const name of portable)node('native',name,['tests/roadmap/'+name+'.cjs'],{SAFECLOUD_NATIVE:'1'});
    node('native','editors',['examples/editors/trial.cjs','--native']);
    node('native','datasets',['examples/datasets/trial.cjs','--native']);
    node('native','video',['examples/video/trial.cjs','--native']);
    node('native','streams-migration',['tests/roadmap/streams-browser.cjs'],{SAFECLOUD_STREAMS_MIGRATE:'1',SAFECLOUD_NATIVE:'1'});
    for(const file of ['client-mysql','mysql-jet','replication-live','failover-live','s3-checkout'])
        node('native',file,['tests/safedb/'+file+'.cjs','--native']);
    for(const name of features)npm('native','test:'+name+':native');
}
node('performance','storage',['tests/safedb/storage-bench.cjs']);
for(const [kind,entry] of [['mysql','safedb/workload-bench'],['activities','activities/bench']]) {
    node('performance',kind,['tests/'+entry+'.cjs']);
    if(opts.native)node('performance',kind+'-native',['tests/'+entry+'.cjs','--native']);
}
if(opts.interop) {
    node('interop','skopeo',['tests/roadmap/compatibility.cjs'],{SAFECLOUD_SKOPEO:process.env.SAFECLOUD_SKOPEO||'skopeo'});
    job('interop','kubo',['bash','scripts/verify-kubo.sh']);
    node('interop','acme',['tests/lab/acme.cjs']);
    if(opts.native)node('interop','acme-native',['tests/lab/acme.cjs','--native']);
    job('interop','workflow',['actionlint','.github/workflows/release.yml']);
}
if(opts.image)npm('image','test:image');
if(opts.nsm)npm('nsm','test:nsm');
if(opts.kernels)job('kernels','recovery',['python3','-u','tests/lab/linux.py'],{timeout:1100000});
if(opts.upstream) {
    job('upstream','intercloud',['node','--experimental-vm-modules','node_modules/jest/bin/jest.js','--runInBand',
        '--testPathIgnorePatterns','console.e2e|docs.e2e|/intercloud/intercloud/'],{cwd:'upstream/intercloud'});
    for(const file of ['test','test-compiler','test-battle','test-header','test-v2.1-security','test-deterministic'])
        job('upstream','safescript-'+file,['node',file+'.js'],{cwd:'upstream/safescript'});
}
npm('audit','deps:verify');
if(only?.some(k=>!stages.has(k)))throw Error('Requested unknown or disabled section. Enabled: '+[...stages].join(', '));
const selected=plans.filter(p=>!only||only.includes(p.stage));
if(opts.list) {
    for(const {id,argv} of selected)console.log(id,argv.join(' '));
    console.log(selected.length+' checks');process.exit(0);
}
if((opts.kernels||opts.image)&&!opts.native)throw Error('Use --native with --kernels or --image');
if(process.platform!=='linux')throw Error('Use the release workflow for desktop acceptance outside Linux');
fs.mkdirSync(dest,{mode:0o700,recursive:true});
const logdir=fs.mkdtempSync(path.join(dest,'run-'));
const result=path.join(logdir,'results.json');
console.log('Local verification directory '+logdir);
function store() {
    const failed=meta.checks.filter(x=>x.status!==0).map(x=>x.id);
    meta.summary={planned:selected.length,finished:meta.checks.length,passed:meta.checks.length-failed.length,failures:failed};
    fs.writeFileSync(result+'.tmp',JSON.stringify(meta,null,2)+'\n',{mode:0o600});
    fs.renameSync(result+'.tmp',result);
}
for(const {id,stage,argv,env,cwd='',timeout=900000} of selected) {
    const out=path.join(logdir,id+'.log'),fd=fs.openSync(out,'wx',0o600);
    const start=Date.now();
    const childEnv={...process.env,FORCE_COLOR:'0'};
    for(const name of ['SAFECLOUD_NATIVE','SAFECLOUD_STREAMS_MIGRATE','SAFECLOUD_SCREENSHOT_DIR','IPFS_API_URL',
        'SAFECLOUD_BUILD_TARGET','SAFECLOUD_TARGET_NODE','SAFECLOUD_MAC_ADDON_IDENTITY'])delete childEnv[name];
    if(opts.screenshots)childEnv.SAFECLOUD_SCREENSHOT_DIR=path.join(logdir,'screenshots',stage);
    const [exe,...params]=argv;
    let ret;
    try {
        ret=cp.spawnSync(exe==='node'?process.execPath:exe,params,{cwd:path.resolve(root,cwd),
            env:{...childEnv,...env},stdio:['ignore',fd,fd],timeout,killSignal:'SIGKILL'});
    } finally {fs.closeSync(fd);}
    const entry={stage,id,argv,cwd,status:ret.status,signal:ret.signal,error:ret.error?.code,
        ms:Date.now()-start,sha256:crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex')};
    meta.checks.push(entry);store();
    console.log(entry.status===0?'PASS':'FAIL',id,entry.ms+' ms');
}
meta.finished=new Date().toISOString();
store();console.log(JSON.stringify(meta.summary));
if(meta.summary.failures.length)process.exitCode=1;
