'use strict';
// Exercise Git and OCI wire formats with their independent reference clients.
// Only a fresh directory, one self-generated text layer and loopback are used.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const assert=require('node:assert/strict'),http=require('node:http'),crypto=require('node:crypto'),zlib=require('node:zlib');
const {once}=require('node:events'),exec=require('node:util').promisify(cp.execFile);
const Git=require('../../classes/Safecloud/Backup/GitView'),CIDStore=require('../../classes/Safecloud/CIDStore');
const CDC=require('../../classes/Safecloud/Backup/CDC'),SharedFolder=require('../../classes/Safecloud/Backup/SharedFolder');
const ContainerRegistry=require('../../classes/Safecloud/ContainerRegistry');
const digest=b=>'sha256:'+crypto.createHash('sha256').update(b).digest('hex');
const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'sc-formats-'));
const file=k=>path.join(cwd,k);
const text=Buffer.from('Safecloud local archive test \u2600\n');
function testGit() {
    const git=(args,input)=>cp.execFileSync('git',args,{cwd,input,stdio:['pipe','pipe','pipe']});
    git(['init','--quiet','--bare','--object-format=sha1','--initial-branch=main']);
    const objects=[];
    function add(type,content) {
        const sha=Git.computeSha(type,content);
        assert.equal(git(['hash-object','-t',type,'--stdin'],content).toString().trim(),sha);
        objects.push({type,content});return {sha};
    }
    const leaf=add('blob',text);
    const sub=add('tree',Git.treeFromManifest({children:[{name:'hello'}]},{hello:leaf}));
    const map={'α.txt':leaf,'a.txt':leaf,a:sub,'café':leaf};
    const root=add('tree',Git.treeFromManifest({children:Object.keys(map).map(name=>({name:name==='a'?'a/':name}))},map));
    const first=add('commit',Git.commitFromMessage({ordinal:1,timestamp:1700000000,deviceId:'sample'},root.sha));
    const second=add('commit',Git.commitFromMessage({ordinal:2,timestamp:1700000100,deviceId:'sample',parentCommitSha:first.sha},root.sha));
    const pack=Git.writePackfile(objects);
    git(['index-pack','--strict','--stdin'],pack);
    git(['update-ref','refs/heads/main',second.sha]);
    git(['fsck','--full','--strict']);
    assert.deepEqual(git(['show','HEAD:a/hello']),text);
    assert.equal(git(['rev-list','--count','HEAD']).toString().trim(),'2');
    return {commits:2,objects:objects.length,packBytes:pack.length,fsck:true};
}
async function testRegistry() {
    const base=file('chunks');
    const registry=new ContainerRegistry({
        cidStore:new CIDStore({backend:'filesystem',path:base}),cdc:new CDC(),
        sharedFolder:new SharedFolder({syncRoot:crypto.randomBytes(32),folderId:'fixture'}),
        auth:req=>({authenticated:req.socket.remoteAddress==='127.0.0.1'&&!req.headers.origin,userId:'local'})
    });
    const server=http.createServer((q,r)=>{
        const u=new URL(q.url,'http://127.0.0.1');
        if(!registry.handleRequest(q,r,decodeURIComponent(u.pathname),Object.fromEntries(u.searchParams))) {
            r.writeHead(404);r.end();
        }
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    try {
        const address='127.0.0.1:'+server.address().port,origin='http://'+address;
        const repo=origin+'/v2/local/demo';
        fs.writeFileSync(file('hello.txt'),text);
        const tar=cp.execFileSync('tar',['-cf','-','hello.txt'],{cwd});
        const layer=zlib.gzipSync(tar);
        const config=Buffer.from(JSON.stringify({architecture:'amd64',os:'linux',config:{},rootfs:{type:'layers',diff_ids:[digest(tar)]}}));
        const descriptor=(mediaType,b)=>({mediaType:'application/vnd.oci.image.'+mediaType,digest:digest(b),size:b.length});
        const manifest=Buffer.from(JSON.stringify({schemaVersion:2,mediaType:'application/vnd.oci.image.manifest.v1+json',
            config:descriptor('config.v1+json',config),layers:[descriptor('layer.v1.tar+gzip',layer)]},null,2)+'\n');
        for(const b of [config,layer]) {
            const start=await fetch(repo+'/blobs/uploads/',{method:'POST'});
            assert.equal(start.status,202);
            const location=origin+start.headers.get('location');
            const push=await fetch(location+'?digest='+digest(b),{method:'PUT',body:b});
            assert.equal(push.status,201);
            const read=await fetch(repo+'/blobs/'+digest(b));assert.equal(read.status,200);
            assert.deepEqual(Buffer.from(await read.arrayBuffer()),b);
        }
        const write=ref=>fetch(repo+'/manifests/'+ref,{method:'PUT',body:manifest,headers:{'Content-Type':'application/vnd.oci.image.manifest.v1+json'}});
        assert.equal((await write('example')).status,201);
        assert.equal((await write(digest(config))).status,400);
        for(const ref of ['example',digest(manifest)]) {
            const head=await fetch(repo+'/manifests/'+ref,{method:'HEAD'});
            assert.equal(head.headers.get('docker-content-digest'),digest(manifest));
            const res=await fetch(repo+'/manifests/'+ref);
            assert.deepEqual(Buffer.from(await res.arrayBuffer()),manifest);
        }
        const stored=fs.readdirSync(base,{recursive:true,withFileTypes:true}).filter(f=>f.isFile());
        assert.ok(stored.length>=2);
        for(const file of stored) {
            const data=fs.readFileSync(path.join(file.parentPath,file.name));
            assert.ok(!data.includes(text)&&!data.includes(config)&&!data.includes(layer));
        }
        let skopeo=false;
        if(process.env.SAFECLOUD_SKOPEO) {
            const image='docker://'+address+'/local/demo:example';
            const env={PATH:process.env.PATH,HOME:cwd,LANG:'C',XDG_RUNTIME_DIR:cwd};
            const run=(...args)=>exec(process.env.SAFECLOUD_SKOPEO,args,{cwd,env,timeout:30000,encoding:'buffer'});
            // Only the loopback repository generated above is permitted.
            fs.writeFileSync(file('policy.json'),JSON.stringify({default:[{type:'reject'}],transports:{
                docker:{[address+'/local/demo']:[{type:'insecureAcceptAnything'}]}}}));
            const policy=['--policy',file('policy.json')];
            assert.deepEqual((await run(...policy,'inspect','--tls-verify=false','--raw',image)).stdout,manifest);
            await run(...policy,'copy','--preserve-digests','--src-tls-verify=false',image,'dir:'+file('copy'));
            assert.deepEqual(fs.readFileSync(file('copy/manifest.json')),manifest);
            assert.deepEqual(fs.readFileSync(file('copy/'+digest(layer).slice(7))),layer);
            assert.deepEqual(fs.readFileSync(file('copy/'+digest(config).slice(7))),config);
            skopeo=(await run('--version')).stdout.toString().trim();
        }
        return {http:true,encrypted:true,exactBytes:true,blobs:2,skopeo};
    } finally {server.close();server.closeAllConnections();}
}
async function main() {
    try {console.log(JSON.stringify({git:testGit(),oci:await testRegistry()}));}
    finally{fs.rmSync(cwd,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
