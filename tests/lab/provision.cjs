'use strict';
// All keys and certificates are newly generated for the test in a private
// temporary directory. Only public anchors and the Client recovery key are
// shared, by separate provisioning of the two guest images.
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {build}=require('esbuild');
const F=require('../../classes/Safecloud/Intercloud/finality-store');
const S=require('../../classes/Safecloud/DB/Signed');
const dir=process.argv[2],file=(...parts)=>path.join(dir,...parts);
const guest=n=>file('node'+n,'home','guest');
const put=(name,bytes)=>fs.writeFileSync(name,bytes,{mode:0o600,flag:'wx'});
const ssl=(...args)=>execFileSync('openssl',args,{cwd:dir,stdio:['ignore','pipe','pipe']});
function certs() {
    const args=['req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-sha256'];
    ssl(...args,'-x509','-days','2','-subj','/CN=Safecloud private test CA','-keyout','ca.key','-out','ca.pem',
        '-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign');
    for(const n of [1,2]) {
        const host='10.74.0.'+n,base=guest(n);
        fs.mkdirSync(base,{recursive:true});
        put(path.join(base,'ca.pem'),fs.readFileSync(file('ca.pem')));
        put(file('host'+n+'.cnf'),['basicConstraints=critical,CA:FALSE','keyUsage=critical,digitalSignature',
            'extendedKeyUsage=serverAuth,clientAuth','subjectAltName=IP:'+host].join('\n'));
        ssl(...args,'-subj','/CN=guest-'+n,'-keyout',path.join(base,'tls.key'),'-out','host'+n+'.csr');
        ssl('x509','-req','-in','host'+n+'.csr','-CA','ca.pem','-CAkey','ca.key','-set_serial',String(n),
            '-days','1','-sha256','-extfile','host'+n+'.cnf','-out',path.join(base,'tls.pem'));
    }
}
async function main() {
    certs();
    await build({entryPoints:[path.join(__dirname,'guest.cjs')],bundle:true,platform:'node',target:'node22',
        format:'cjs',outfile:file('guest.cjs'),external:['bufferutil','utf-8-validate','@napi-rs/*']});
    const {Certificates:C,Commitments:K,Pilot:P}=await require('../../classes/Safecloud/Intercloud').load();
    const seed=()=>crypto.randomBytes(32),pilot=[],members=[];
    for(const n of [1,2]) {
        put(path.join(guest(n),'guest.cjs'),fs.readFileSync(file('guest.cjs')));
        for(const i of [0,1]) {
            const index=2*(n-1)+i;
            const cwd=path.join(guest(n),'jet'+index);
            fs.mkdirSync(path.join(cwd,'local'),{recursive:true,mode:0o700});
            const material=seed();
            put(F.seedFile(cwd),material);
            const signer=await C.createSigner(material);
            members.push({id:signer.id,publicKey:signer.publicKey,cwd,index,n,port:18000+index});
            signer.close();
            if(!i) {
                const watcher=seed();
                put(path.join(cwd,'local/intercloud-pilot.seed'),watcher);
                const p=await P.createPilot(watcher);
                pilot[n]=p.publicKey;
                p.close();
            }
        }
    }
    const master=seed(),author=await K.createAuthor(master),controller=await C.createSigner(),activity=K.newActivityId();
    const genesis=await C.issueRoster(controller,{activity,epoch:0,previousRoster:null,activationSlot:0,
        previousHead:null,members:members.map(m=>m.publicKey)});
    const anchor={activity,authorityKey:controller.publicKey,authorKey:author.publicKey,genesisHash:C.hash(genesis)};
    controller.close();author.close();
    const finality={enabled:true,activities:[{anchor,genesis}]};
    const peers=[];
    for(const {id,index,cwd,port,n} of members) {
        await F.initialize(cwd,finality);
        const tokenFile='voter-'+index+'.token';
        put(path.join(guest(1),tokenFile),fs.readFileSync(F.tokenFile(cwd)));
        peers.push({id,url:'http://127.0.0.1:'+port,tokenFile});
        const first=index%2===0;
        const intercloud={finality,...first?{enabled:true,intervalMs:4000,peers:[{
            url:'http://127.0.0.1:'+(n===1?18002:18000),publicKey:pilot[3-n]}]}:{}};
        const config={ui:{mode:'jet'},node:{host:'127.0.0.1',port},swarm:{enabled:false},storage:{backend:'indexeddb'},
            apps:{enabled:false},dbTrack:{enabled:first},packageStore:{enabled:first},intercloud,requirePayment:false};
        put(path.join(cwd,'local/app.json'),JSON.stringify({Safecloud:config}));
    }
    const signers={};
    for(const name of ['owner','executor','writer']) {
        const {privateKey}=crypto.generateKeyPairSync('ed25519');
        put(path.join(guest(1),name+'.pem'),privateKey.export({type:'pkcs8',format:'pem'}));
        signers[name]=S.publicKey(privateKey);
    }
    const successor=crypto.generateKeyPairSync('ed25519').privateKey;
    put(path.join(guest(2),'successor.pem'),successor.export({type:'pkcs8',format:'pem'}));
    const deployment={tenant:S.randomId(),...signers,anchor,genesis,successor:S.publicKey(successor)};
    const cold=seed();
    for(const n of [1,2]) {
        put(path.join(guest(n),'db.key'),cold);
        put(path.join(guest(n),'launch.json'),JSON.stringify({...deployment,...n===1?{peers}:{}}));
    }
    put(path.join(guest(1),'author.seed'),master);
    fs.cpSync(path.resolve('examples/activities/counter'),path.join(guest(1),'app'),{recursive:true});
    cold.fill(0);master.fill(0);
}
main().catch(e=>{console.error(e);process.exitCode=1;});
