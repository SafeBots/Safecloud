'use strict';
// A launcher and offline passkey enrollment tool. The application uses only
// the standard Safecloud Jet routes. No custom HTTP service is installed.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto');
const D=require('../../classes/Safecloud/DB/DurableFile');
const store=require('../../classes/Safecloud/Streams/SecureStore');
const Adapter=require('../../classes/Safecloud/Streams/SafeDBStore');
const P=require('../../web/js/identity-protocol');
function assert(v,reason) {if(!v)throw Error(reason);}
function configure(dir,port,files) {
    assert(Number.isInteger(port)&&port>=1024&&port<=65535,'Choose a port between 1024 and 65535');
    const first=!fs.existsSync(dir)||!fs.readdirSync(dir).length;
    const local=path.join(dir,'local'),file=path.join(local,'app.json'),marker=path.join(dir,'daybook.json');
    const origin='http://localhost:'+port;
    if(first) {
        D.mkdir(dir);D.mkdir(local);
        Adapter.factory(store.schema).initialize(dir);
    } else {
        assert(fs.existsSync(marker)&&fs.lstatSync(marker).isFile()&&fs.lstatSync(file).isFile(),
            'Choose an empty Daybook directory or an existing Daybook installation');
    }
    const db=store.open(dir,{backend:'safedb'});
    const receiptKey=db.publicKey;db.close();
    const config=first?{origin,receiptKey,users:[]} : JSON.parse(D.read(marker,512*1024));
    assert(config.origin===origin&&config.receiptKey===receiptKey,'Wrong Daybook origin or receipt key');
    for(const name of files) {
        const {userId,credential}=JSON.parse(D.read(path.resolve(name),8192));
        assert(['alice','bob'].includes(userId)&&P.exact(credential,['id','publicKeySpki'])&&
            typeof credential.id==='string'&&/^[a-zA-Z0-9_-]{1,2048}$/.test(credential.id)&&P.hex(credential.publicKeySpki,182),
            'Supply the public enrollment downloaded by Alice or Bob');
        const key=crypto.createPublicKey({key:Buffer.from(credential.publicKeySpki,'hex'),type:'spki',format:'der'});
        assert(key.asymmetricKeyDetails?.namedCurve==='prime256v1','Expected an ES256 public key');
        const old=config.users.find(u=>u.userId===userId);
        if(old) {
            assert(old.credentials[0].id===credential.id&&old.credentials[0].publicKeySpki===credential.publicKeySpki,
                'This account is already enrolled. Use a fresh directory for new identities.');
            continue;
        }
        assert(!config.users.some(u=>u.credentials[0].id===credential.id||
            u.credentials[0].publicKeySpki===credential.publicKeySpki),'Use a separate passkey for each user');
        config.users.push({userId,credentials:[credential],scopes:[{publisherId:'alice',
            streamName:'projects/morning',operations:P.operations}]});
    }
    const enabled=config.users.length>0;
    const Safecloud={node:{host:'127.0.0.1',port},ui:{mode:'jet'},swarm:{enabled:false},requirePayment:false,
        storage:{backend:'indexeddb'},apps:{enabled:false},secureStreams:{enabled,backend:'safedb'},
        identity:{enabled,origin,allowLoopbackHttp:true,sessionSeconds:1800,users:config.users}};
    D.atomic(file,JSON.stringify({Safecloud},null,2));
    D.atomic(marker,JSON.stringify(config,null,2));
    return {url:origin+'/room/index.html#key='+receiptKey,enrolled:config.users.map(u=>u.userId)};
}
async function run(dir,port,files) {
    const result=configure(dir,port,files);
    const exe=process.env.SAFECLOUD_NATIVE==='1'?path.resolve(__dirname,'../../dist/native/safecloud-jet'):null;
    const child=cp.spawn(exe||process.execPath,exe?[]:[path.resolve(__dirname,'../../bin/jet.js')],
        {cwd:dir,stdio:['ignore','inherit','inherit'],env:{...process.env,SAFECLOUD_DIR:dir}});
    const stop=()=>{if(child.exitCode===null)child.kill();};
    process.on('SIGINT',stop);process.on('SIGTERM',stop);
    child.on('exit',code=>{process.exitCode=code??0;});
    for(let i=0;i<150;i++) {
        if(child.exitCode!==null||child.signalCode!==null)throw Error('Jet exited during startup');
        try {
            const r=await fetch(new URL('/Safecloud/health',result.url),{signal:AbortSignal.timeout(1200)});
            if(r.ok) {
                console.log(JSON.stringify(result));
                if(!result.enrolled.length)console.log('Create the passkeys in separate browser profiles. Stop with Ctrl+C and restart with their public JSON files.');
                return;
            }
        } catch { /* starting */ }
        await new Promise(resolve=>setTimeout(resolve,100));
    }
    stop();throw Error('Jet readiness timeout');
}
if(require.main===module) {
    const [dir,port,...files]=process.argv.slice(2);
    if(!dir)throw Error('Usage: node examples/room/start.cjs APP_DIR PORT [alice.json] [bob.json]');
    run(path.resolve(dir),Number(port),files).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={configure};
