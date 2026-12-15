'use strict';
// A separate storage-only child is attached to the optional local Jet.
// A random encrypted round trip measures actual service availability.
const path=require('node:path'),crypto=require('node:crypto'),fs=require('node:fs'),cp=require('node:child_process');
const {connect}=require('../classes/Safecloud/DB/JetStorage');
const {encrypt,decrypt}=require('../classes/Safecloud/DB/ProtectedFiles');
const Durable=require('../classes/Safecloud/DB/DurableFile');
const {check}=require('../classes/Safecloud/Activities/Values');
const quota=64*1024*1024;
class LocalDrop {
    constructor(dir,spec) {
        this.dir=path.join(dir,'optional-drop');
        this.spec=spec;
        this.reset();
    }
    reset() {
        this.data={state:'disabled',used:0,objects:0,quota,verifiedAt:null};
    }
    status() {return {...this.data};}
    async start(url) {
        check(url&&new URL(url).hostname==='127.0.0.1'&&!this.child&&!this.closing,'Start the local Jet first',409);
        this.reset();
        const data=this.data;
        data.state='starting';
        Durable.mkdir(this.dir);
        const id='local-'+crypto.randomBytes(12).toString('hex');
        const env={};
        for(const k of ['PATH','SystemRoot','WINDIR','TMPDIR','TMP','TEMP','HOME','USERPROFILE','LANG'])
            if(process.env[k])env[k]=process.env[k];
        env.HOME=env.USERPROFILE=this.dir;
        env.SAFECLOUD_DESKTOP_CHILD='1';
        const child=this.child=cp.spawn(this.spec.command,[...this.spec.args,'--storage-drop',url,this.dir,id,String(quota)],
            {env,cwd:this.dir,stdio:['ignore','pipe','pipe','ipc'],windowsHide:true});
        child.on('message',m=>{
            if(this.child!==child||m?.type!=='usage')return;
            if(Number.isSafeInteger(m.used)&&m.used>=0&&m.used<=quota&&Number.isSafeInteger(m.objects)&&m.objects>=0) {
                data.used=m.used;data.objects=m.objects;
            }
        });
        try {
            await new Promise((resolve,reject)=>{
                let output='';
                const timer=setTimeout(()=>reject(Error('Drop start timeout')),15000);
                child.on('error',()=>{clearTimeout(timer);reject(Error('Drop start failed'));});
                child.once('exit',()=>{
                    clearTimeout(timer);reject(Error('Drop stopped'));
                    if(this.child===child){this.child=null;data.state='error';}
                });
                child.stdout.on('data',b=>{
                    output=(output+b).slice(-256);
                    if(output.includes('Drop ready '+id)){clearTimeout(timer);resolve();}
                });
                child.stderr.resume();
            });
            const store=await connect(url);
            const key=crypto.randomBytes(32),plain=crypto.randomBytes(4096-33);
            try {
                const context=['desktop.storage.probe',id],ciphertext=encrypt(key,context,plain);
                const address=await store.put(ciphertext);
                const bytes=await store.get(address);
                check(bytes?.equals(ciphertext)&&decrypt(key,context,bytes).equals(plain),'Drop integrity check failed');
                check(this.child===child&&child.exitCode===null,'Drop stopped');
                data.verifiedAt=Date.now();
                let used=0,objects=0;
                for(const file of fs.readdirSync(this.dir,{withFileTypes:true,recursive:true}))if(file.isFile()) {
                    const s=fs.statSync(path.join(file.parentPath,file.name));
                    used+=s.size;objects++;
                }
                check(used>=4096&&used<=quota,'Drop storage mismatch');
                Object.assign(data,{used,objects});
                data.state='running';
            } finally {store.close();key.fill(0);plain.fill(0);}
        } catch {
            if(this.child===child)await this.stop();
            if(this.data===data)data.state='error';
            throw Error('The Drop did not complete a local storage check.');
        }
    }
    stop() {
        if(this.closing)return this.closing;
        const p=this.child;
        this.child=null;this.reset();
        if(!p||p.pid===undefined||p.exitCode!==null||p.signalCode!==null)return Promise.resolve();
        this.data.state='stopping';
        this.closing=(async()=>{
            const done=new Promise(resolve=>p.once('exit',resolve));
            p.kill();
            const timer=setTimeout(()=>p.kill('SIGKILL'),3000);
            try {await done;} finally {clearTimeout(timer);}
        })().finally(()=>{this.closing=null;this.reset();});
        return this.closing;
    }
}
module.exports={LocalDrop};
