'use strict';
// Runs as an unprivileged user inside each disposable guest. The only NIC
// connects these two machines. There are no host mounts, gateway or DNS.
const path=require('node:path'),fs=require('node:fs'),tls=require('node:tls'),https=require('node:https');
const crypto=require('node:crypto'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{setTimeout:delay}=require('node:timers/promises');
const {ProofLog}=require('../../classes/Safecloud/Intercloud/ProofLog');
const {WriterAuthority,purpose,makePromotion}=require('../../classes/Safecloud/DB/WriterAuthority');
const S=require('../../classes/Safecloud/DB/Signed');
const DB=require('../../classes/Safecloud/DB/Database');
const {DBReplicator}=require('../../classes/Safecloud/DB/DBReplicator');
const {connect}=require('../../classes/Safecloud/DB/JetStorage');
const {Host}=require('../../classes/Safecloud/Activities/Host');
const {Scheduler}=require('../../classes/Safecloud/Activities/Scheduler');
const Policy=require('../../classes/Safecloud/Activities/Policy'),Package=require('../../classes/Safecloud/Activities/Package');
const Checkpoint=require('../../classes/Safecloud/Activities/Checkpoint'),D=require('../../classes/Safecloud/Activities/Distribution');
const n=Number(process.argv[2]),start=(n-1)*2,other=2-start;
const here='10.74.0.'+n,there='10.74.0.'+(3-n),local='127.0.0.1';
const url=i=>'http://127.0.0.1:'+(18000+i);
const cfg=JSON.parse(fs.readFileSync('launch.json'));
const {anchor,genesis,tenant,executor,owner,writer}=cfg;
const writerPolicy={tenant,activity:anchor.activity,owner,writer};
const key=fs.readFileSync('db.key');
const credentials={key:fs.readFileSync('tls.key'),cert:fs.readFileSync('tls.pem'),ca:fs.readFileSync('ca.pem'),
    minVersion:'TLSv1.3',rejectUnauthorized:true};
const serverOpts={...credentials,requestCert:true};
const processes=new Set(),tunnels=new Set(),stores=[];
const state={ready:false};
let failure,fromWriter,scheduler,host,db,log,author;
const listen=async(server,ip,port)=>{server.listen(port,ip);await once(server,'listening');};
async function wait(fn,why,ms=150000) {
    let e;
    const until=Date.now()+ms;
    while(Date.now()<until) {
        if(failure)throw failure;
        try {const r=await fn();if(r)return r;} catch(err){e=err;}
        await delay(450);
    }
    throw Error('Timeout waiting for '+why,{cause:e});
}
const {readGuestJSON: json,nextPeerObservation}=require('./guest-json.cjs');
const status=()=>json(url(start)+'/intercloud');
function startProcess(label,folder,args=[]) {
    const cwd=path.resolve(folder);
    const proc=spawn('/usr/bin/safecloud-jet',args,{cwd,env:{...process.env,SAFECLOUD_DIR:cwd},stdio:['ignore','pipe','pipe']});
    proc.label=label;proc.log='';processes.add(proc);
    for(const s of [proc.stdout,proc.stderr])s.on('data',d=>{proc.log=(proc.log+d).slice(-6000);});
    proc.on('exit',(code,signal)=>{
        if(processes.has(proc))failure=Error(label+' stopped '+code+' '+signal);
    });
    return proc;
}
async function stopAll() {
    for(const p of [...processes]) {
        processes.delete(p);
        if(p.signalCode!==null||p.exitCode!==null)continue;
        const done=once(p,'exit');p.kill('SIGKILL');await done;
    }
}
async function startServices() {
    for(const id of [start,start+1])startProcess('voter'+id,'jet'+id);
    await Promise.all([start,start+1].map(id=>wait(async()=>
        (await json(url(id)+'/intercloud/finality')).state==='running','voter '+id)));
    fs.mkdirSync('storage',{mode:0o700});
    const drop=startProcess('drop','storage',['--storage-drop',url(start),path.resolve('storage'),'guest'+n]);
    await wait(()=>drop.log.includes('Drop ready'),'Drop');
    state.ready=true;
    console.log('Two independent voters and one storage Drop ready');
}
// Dedicated mTLS tunnels leave every Jet and the finality control interface
// bound to loopback. There is no untrusted proxy and no HTTP fallback.
function bridge(a,b) {
    for(const s of [a,b]) {
        tunnels.add(s);
        s.on('error',()=>s.destroy());
        s.on('close',()=>{tunnels.delete(s);(s===a?b:a).destroy();});
    }
    a.pipe(b);b.pipe(a);
}
function allowed(s) {
    return s.authorized&&!tls.checkServerIdentity(there,s.getPeerCertificate());
}
async function wire() {
    for(const i of [0,1]) {
        await listen(tls.createServer(serverOpts,s=>{
            if(!allowed(s))return s.destroy();
            bridge(s,net.connect(18000+start+i,local));
        }),here,19500+i);
        await listen(net.createServer(s=>bridge(s,tls.connect({...credentials,host:there,port:19500+i}))),
            local,18000+other+i);
    }
    await listen(https.createServer(serverOpts,(req,res)=>{
        if(!allowed(req.socket)||req.url!=='/lab')return res.writeHead(403).end();
        if(req.method==='GET')return res.end(JSON.stringify(state));
        if(n!==2||req.method!=='POST'||fromWriter)return res.writeHead(409).end();
        const pieces=[];let size=0;
        req.on('data',b=>{if((size+=b.length)>2000000)req.destroy();else pieces.push(b);});
        req.on('end',()=>{
            fromWriter=JSON.parse(Buffer.concat(pieces));res.end('{"stored":true}');
        });
    }),here,19600);
}
function control(packet) {
    return new Promise((resolve,reject)=>{
        const req=https.request({...credentials,hostname:there,port:19600,path:'/lab',agent:false,
            method:packet?'POST':'GET',signal:AbortSignal.timeout(7000)},res=>{
            let body='';res.setEncoding('utf8');res.on('data',b=>body+=b);
            res.on('end',()=>{
                if(res.statusCode!==200)return reject(Error('Control status '+res.statusCode));
                try{resolve(JSON.parse(body));}catch(e){reject(e);}
            });
        });
        req.on('error',reject);req.end(packet?JSON.stringify(packet):null);
    });
}
async function exchange() {
    await wait(async()=>(await control()).ready,'remote Jet and Drop');
    const v=await wait(async()=>{const x=await status();return x.verified>0&&x.accepted>0&&x.peers[0].online&&x;},
        'authenticated bidirectional observations');
    console.log('Authenticated observation exchange, TLS 1.3');
    return v;
}
function storageCheck() {
    for(const folder of ['jet'+start,'jet'+(start+1),'storage']) {
        for(const file of fs.readdirSync(folder,{recursive:true,withFileTypes:true})) {
            if(!file.isFile())continue;
            const bytes=fs.readFileSync(path.join(file.parentPath,file.name));
            for(const item of [tenant,key,Buffer.from(key.toString('hex'))])assert.ok(!bytes.includes(item));
        }
    }
}
function secret(name) {
    return crypto.createPrivateKey(fs.readFileSync(name+'.pem'));
}
function spec(cid) {
    return {activity:'counter',package:cid,type:'counter',visibility:'private',role:'client',
        environment:'device',trust:'owner',grants:{alice:{key:owner,methods:['add'],read:true}}};
}
async function certify(fn) {
    // Emulated signatures can take longer than an RPC deadline. A recovery
    // retry must use the exact durable proposal, never a second transaction.
    for(let attempt=1; ; attempt++) {
        try {return await fn();}catch(e) {
            if(!/^Insufficient (prepare|confirm) quorum$/.test(e.message)||attempt===4)throw e;
            assert.ok(log.pending());
            console.log(e.message+', retrying the same durable proposal ('+attempt+')');
            await delay(1500*attempt);
        }
    }
}
async function cutAndPromote(authority,claim) {
    const starting=await nextPeerObservation(status,await status());
    console.log('Fresh observation confirmed a connected peer before the partition');
    fs.writeFileSync('request-cut','');
    await wait(()=>fs.existsSync('/run/link-down'),'guest NIC shutdown');
    assert.equal(fs.readFileSync('/sys/class/net/eth0/operstate','utf8').trim(),'down');
    for(const socket of tunnels)socket.destroy();
    await assert.rejects(control());
    await wait(async()=>!(await status()).peers[0].online,'peer offline');
    const slot=log.tip().slot;
    await assert.rejects(authority.promote(claim),/Insufficient prepare quorum/);
    assert.equal(log.tip().slot,slot);assert.equal(authority.state.epoch,1);
    assert.equal(log.pending().kind,'promote');
    // An observation in flight when the cable went down must not count
    // toward the exchange that proves the peer is back.
    const isolated=await status();
    assert.equal(isolated.boot,starting.boot);
    assert.equal(isolated.peers[0].id,starting.peers[0].id);
    assert.equal(isolated.peers[0].online,false);
    assert.ok(isolated.verified>=starting.verified&&isolated.accepted>=starting.accepted);
    console.log('2/4 cannot promote, durable proposal retained');
    fs.writeFileSync('request-reconnect','');
    await wait(()=>fs.existsSync('/run/link-up'),'guest NIC reconnection');
    await nextPeerObservation(status,isolated);
    console.log('Fresh observations in both directions after reconnection');
    const locked=log.pending();
    assert.deepEqual(locked,{kind:'promote',claim});
    await certify(async()=>{
        assert.deepEqual(log.pending(),locked);
        const hints=await Promise.all(cfg.peers.map(p=>
            json(p.url+'/intercloud/finality/'+anchor.activity).then(v=>v.slot,()=>null)));
        console.log('Returning voter slots before exact retry: '+JSON.stringify(hints));
        return authority.promote(claim);
    });
    assert.equal(log.pending(),null);
    assert.equal(authority.state.epoch,2);
    assert.equal(log.tip().slot,slot+1);
    console.log('Peer reverified, same promotion certified after reconnect');
}
async function send() {
    const p=Package.loadDirectory(path.resolve('app'));
    const ownerKey=secret('owner'),publisherKey=secret('writer'),executorKey=secret('executor');
    const announcement=D.announce(ownerKey,p);
    await D.publish(url(0),announcement,p);
    const mirrored=await D.mirror(url(0),url(2));assert.equal(mirrored.length,1);
    const origins=await D.discover([url(0),url(2)],{publisher:owner,minimum:1});
    assert.equal(origins.length,1);assert.equal(origins[0].peers.length,2);
    console.log('Signed package located on both machines');
    const {Commitments:K}=await require('../../classes/Safecloud/Intercloud').load();
    author=await K.createAuthor(fs.readFileSync('author.seed'));
    log=await ProofLog.open({anchor,genesis,author,peers:cfg.peers,purpose,dir:path.resolve('history'),key:crypto.randomBytes(32)});
    const authority=new WriterAuthority(writerPolicy,log);
    for(const id of [0,2])stores.push(await connect(url(id)));
    db=new DB(path.resolve('original'),{tenant,key,requireOSWriterLock:true});
    const publisher=new DBReplicator({db,key,tenant,stores,writer:publisherKey,authority});
    host=new Host({key:executorKey,scheduler});host.install(p,p.cid);
    const policy=host.deploy(spec(p.cid),db,{create:true,writer:()=>publisher.assertCurrent()});
    const request=(expectedVersion,delta)=>Policy.request(ownerKey,policy,{actor:'alice',method:'add',expectedVersion,input:{delta}});
    const first=await host.invoke(request(0,6));
    const latest=await host.invoke(request(1,9));
    assert.equal(host.inspect('counter').state.count,15);
    console.log('Executed two private SafeScript transitions');
    const checkpoint=await certify(()=>Checkpoint.publish(host,'counter',publisher));
    assert.equal(log.tip().slot,1);
    console.log('Both storage replicas acknowledged, checkpoint certified');
    await cutAndPromote(authority,makePromotion(authority.state,ownerKey,cfg.successor));
    await assert.rejects(host.invoke(request(2,1)),/Stale/);
    const transfer={entries:log.history(),expected:log.tip(),checkpoint,first,latest};
    assert.ok(!JSON.stringify(transfer).includes(key.toString('hex')));
    storageCheck();
    await host.close();host=null;db.close();db=null;
    stores.forEach(x=>x.close());stores.length=0;
    assert.equal((await control(transfer)).stored,true);
    console.log('Previous writer fenced, authenticated handoff complete, shutting down');
}
async function recover() {
    await wait(()=>fromWriter,'writer handoff',525000);
    await wait(async()=>{try {await control();return false;}catch{return true;}},'source shutdown');
    await wait(async()=>!(await status()).peers[0].online,'source offline');
    await assert.rejects(json(url(0)+'/Safecloud/health'));
    console.log('Original host unavailable, recovering from only the second Drop');
    const {entries,expected,checkpoint,first,latest}=fromWriter;
    const history={anchor,genesis,policy:writerPolicy,entries,expected};
    assert.equal(expected.slot,2);
    await assert.rejects(WriterAuthority.inspect({...history,entries:entries.slice(0,1)}),/Stale/);
    const verified=await WriterAuthority.inspect(history);
    assert.equal(verified.state.epoch,2);
    assert.equal(verified.state.writer,S.publicKey(secret('successor')));
    const [row]=await D.discover([url(2)],{publisher:owner});
    const p=await D.retrieve(url(2),row.announcement,owner);
    const policy=Policy.admit(spec(p.cid),executor);
    stores.push(await connect(url(2)));
    const inputs={dest:path.resolve('recovered'),key,stores,policy,packages:[p],scheduler,
        authority:{pin:()=>structuredClone(verified.pin)},checkpoint};
    await assert.rejects(Checkpoint.recover({...inputs,expected:first}),/Stale/);
    assert.equal(fs.existsSync(inputs.dest),false);
    const result=await Checkpoint.recover({...inputs,expected:latest});
    assert.equal(result.current.root,latest.root);assert.equal(result.current.version,2);
    assert.deepEqual(result.current.state,{count:15});storageCheck();
    console.log(JSON.stringify({hosts:2,voters:4,drops:2,certifiedSlots:2,partitionPreventedPromotion:true,
        staleCheckpointRejected:true,replayedTransitions:2,objects:result.objects,bytes:result.bytes,matchedRoot:true}));
}
async function main() {
    assert.equal(process.getuid(),1000);
    console.log('Starting Linux SEA services');
    await wire();await startServices();await exchange();
    scheduler=new Scheduler({native:'/usr/bin/safecloud-client',workers:1,phaseMs:10000,startupMs:45000});
    try {if(n===1)await send();else await recover();}
    finally {
        await host?.close();db?.close();await scheduler.close();
        stores.forEach(s=>s.close());log?.close();author?.close();key.fill(0);
    }
}
main().then(async()=>{await stopAll();process.exit(0);}).catch(async e=>{
    console.error(e.stack,e.cause?.message||'');
    for(const p of processes)console.error(p.label,p.log.split('\n').filter(v=>/error|failed|refused/i.test(v)).slice(-3).join(' ').slice(-250));
    await stopAll();process.exit(1);
});
