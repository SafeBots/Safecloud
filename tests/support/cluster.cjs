'use strict';
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const cp=require('node:child_process'),net=require('node:net'),{once}=require('node:events');
const delay=require('node:timers/promises').setTimeout;
const root=path.resolve(__dirname,'../..');
const native=process.argv.includes('--native')||process.env.SAFECLOUD_NATIVE==='1';

async function port() {
    const s=net.createServer();
    s.listen(0,'127.0.0.1');await once(s,'listening');
    const n=s.address().port;
    s.close();await once(s,'close');
    return n;
}
async function until(fn,ms=30000) {
    const end=Date.now()+ms;
    let last;
    while (Date.now()<end) {
        try { const result=await fn();if(result)return result; }
        catch(e) { last=e; }
        await delay(100);
    }
    throw Error('Timed out awaiting live process',{cause:last});
}
function command(kind,args) {
    return native ? [path.join(root,'dist/native/safecloud-'+kind+(process.platform==='win32'?'.exe':'')),args] :
        [process.execPath,[path.join(root,'bin/'+kind+'.js'),...args]];
}
function cluster(prefix='sc5-') {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),prefix));
    const nodes=new Set();
    function processFor(kind,args,cwd) {
        const [exe,params]=command(kind,args);
        const child=cp.spawn(exe,params,{cwd,env:{...process.env,SAFECLOUD_DIR:cwd},stdio:['pipe','pipe','pipe']});
        const n={child,cwd,log:''};nodes.add(n);
        for (const stream of [child.stdout,child.stderr]) stream.on('data',data=>{n.log=(n.log+data).slice(-1000000);});
        return n;
    }
    async function stop(n,signal='SIGTERM') {
        if (!n||!nodes.has(n)) return;
        const p=n.child;
        if (p.exitCode===null&&p.signalCode===null) {
            const done=once(p,'exit');
            const force=setTimeout(()=>p.kill('SIGKILL'),4000);
            p.kill(signal); await done;clearTimeout(force);
        }
        nodes.delete(n);
    }
    async function create(name) {
        const cwd=path.join(dir,name);fs.mkdirSync(path.join(cwd,'local'),{mode:0o700,recursive:true});
        const p=await port();return {name,cwd,port:p,url:'http://127.0.0.1:'+p};
    }
    async function start(n,config=n.config||{}) {
        n.config=config;
        fs.writeFileSync(path.join(n.cwd,'local/app.json'),JSON.stringify({Safecloud:{node:{host:'127.0.0.1',port:n.port},
            ui:{mode:'jet'},swarm:{enabled:false},storage:{backend:'indexeddb'},apps:{enabled:false},requirePayment:false,...config}}),{mode:0o600});
        n.process=processFor('jet',[],n.cwd);
        await until(async()=> {
            if(n.process.child.exitCode!==null)return {stopped:true};
            const r=await fetch(n.url+'/Safecloud/health',{signal:AbortSignal.timeout(2000)});
            return r.ok && (await r.json()).signing;
        });
        if(n.process.child.exitCode!==null)throw Error('Jet stopped during startup');
        return n;
    }
    async function drop(n,name='storage-'+n.name) {
        const cwd=path.join(dir,name);fs.mkdirSync(cwd,{recursive:true,mode:0o700});
        const p=processFor('jet',['--storage-drop',n.url,cwd,name],cwd);
        await until(()=>p.log.includes('Drop ready'));
        return p;
    }
    async function close() {
        await Promise.all(Array.from(nodes,n=>stop(n)));
        fs.rmSync(dir,{recursive:true,force:true,maxRetries:4});
    }
    return {dir,nodes,create,start,processFor,stop,drop,close};
}
module.exports={cluster,command,until,port,native};
