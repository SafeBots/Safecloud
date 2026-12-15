'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
const {isSea}=require('node:sea');
const {check,canonical,snapshot,phases}=require('./Values');
const root=isSea()?null:path.resolve(__dirname,'../../..');
const runtimeHash='6e3ab7640002cb8454337a40c3d7242b18149a95e20f9a2b8e4c7504b5dbd2b2';

function workerCommand(native) {
    const flags=['--permission','--disable-proto=throw','--max-old-space-size=64','--max-semi-space-size=4','--no-addons'];
    const sea=native||isSea();
    const exe=typeof native==='string'?path.resolve(native):process.execPath;
    const args=sea?['--activity-worker']:[...flags,
        '--allow-fs-read='+path.join(root,'vendor/safescript/runtime-source.json'),
        '--allow-fs-read='+path.join(root,'classes/Safecloud/Activities/PhaseWorker.js'),
        path.join(root,'bin/activity-worker.js')];
    const env={LANG:'C',TZ:'UTC'};
    if (process.platform==='win32') env.SystemRoot=process.env.SystemRoot;
    if (sea) env.NODE_OPTIONS=flags.join(' ');
    if(process.platform==='linux') {
        // Drop privilege gains and disallow core dumps and file output.
        // Wall clock, V8 heap, payload and queue limits are independent.
        return {exe:'/usr/bin/setpriv',args:['--no-new-privs','--pdeathsig','KILL',
            '/usr/bin/prlimit','--core=0','--fsize=0','--nofile=64','--',exe,...args],env};
    }
    return {exe,args,env};
}

class Worker {
    constructor(pool) { this.pool=pool;this.jobs=0; }
    async start() {
        if (this.proc) return;
        const {exe,args,env}=workerCommand(this.pool.native);
        env.SAFECLOUD_PHASE_MS=String(this.pool.phaseMs);
        const child=this.proc=spawn(exe,args,{cwd:this.pool.dir,env,stdio:['pipe','pipe','pipe'],windowsHide:true});
        this.pool.starts++;
        this.buf='';this.jobs=0;
        const fail=()=>{ if (child===this.proc) this.abort('Activity child stopped'); };
        child.once('error',fail);child.once('exit',fail);
        child.stdin.on('error',fail);
        child.stderr.resume();
        child.stdout.setEncoding('utf8');
        child.stdout.on('data',piece=>{
            if(child!==this.proc)return;
            this.buf+=piece;
            if (!this.pending || Buffer.byteLength(this.buf)>65536) return fail();
            const nl=this.buf.indexOf('\n');
            if(nl===-1)return;
            if(nl!==this.buf.length-1)return fail();
            let value;
            try { value=JSON.parse(this.buf); }
            catch { return fail(); }
            this.buf='';
            const {resolve,timer}=this.pending;
            this.pending=null;clearTimeout(timer);resolve(value);
        });
        const msg=await this.recv(this.pool.startupMs);
        if (!msg.ready || msg.runtime!==runtimeHash || msg.pid!==child.pid || msg.phaseMs!==this.pool.phaseMs) {
            this.abort();throw Error('Incorrect Activity process');
        }
    }
    recv(timeout) {
        return new Promise((resolve,reject)=>{
            this.pending={resolve,reject,timer:setTimeout(()=>this.abort('Activity deadline exceeded'),timeout)};
        });
    }
    async phase(phase,source,scope) {
        check(!this.pending && phases.includes(phase) && typeof source==='string','Invalid phase');
        const data=canonical({phase,source,scope},250*1024);
        await this.start();
        const result=this.recv(this.pool.phaseMs);
        this.proc.stdin.write(data+'\n');
        const answer=await result;
        this.pool.evaluations++;
        if (answer.timeout===true) throw Object.assign(Error('Activity VM deadline exceeded'),{phase,status:422});
        if (!answer.ok) throw Object.assign(Error('SafeScript rejected '+phase),{phase,status:422});
        return snapshot(answer.value,64*1024);
    }
    abort(message='Activity child closed') {
        const p=this.pending;
        this.pending=null;
        if (p) { clearTimeout(p.timer);p.reject(Error(message)); }
        if (this.proc) {this.proc.kill('SIGKILL');this.proc=null;}
    }
}

// A ready Activity occupies a single place in the round-robin queue. While
// it runs no other worker can dequeue its next operation. Both admission
// limits include in-flight work, so a slow Activity cannot absorb the pool.
class Scheduler {
    constructor({workers=2,maxPending=128,maxPerActivity=32,phaseMs=2000,startupMs=8000,native}={}) {
        for (const [v,max] of [[workers,16],[maxPending,4096],[maxPerActivity,1024],[phaseMs,10000],[startupMs,60000]])
            check(Number.isSafeInteger(v) && v>0 && v<=max,'Invalid scheduler bounds');
        Object.assign(this,{maxPending,maxPerActivity,phaseMs,startupMs,native});
        this.dir=fs.mkdtempSync(path.join(os.tmpdir(),'safecloud-phases-'));
        this.workers=Array.from({length:workers},()=>new Worker(this));
        this.free=this.workers.slice();
        this.lanes=new Map();this.ready=[];this.wait=[];
        this.active=0;this.pending=0;this.peak=0;this.completed=0;this.denied=0;this.errors=0;
        this.starts=0;this.evaluations=0;
    }
    schedule(id,fn) {
        if(this.closed)return Promise.reject(Error('Closed Activity scheduler'));
        const lane=this.lanes.get(id)||{id,tasks:[],active:false};
        if(this.pending>=this.maxPending || lane.tasks.length+Number(lane.active)>=this.maxPerActivity) {
            this.denied++;
            return Promise.reject(Object.assign(Error('Activity queue full'),{status:429,retryAfter:1}));
        }
        this.pending++;
        return new Promise((resolve,reject)=>{
            if(!lane.tasks.length && !lane.active) this.ready.push(lane);
            lane.tasks.push({fn,resolve,reject});
            this.lanes.set(id,lane);
            this.dispatch();
        });
    }
    dispatch() {
        while(this.free.length && this.ready.length) {
            const lane=this.ready.shift(),task=lane.tasks.shift(),worker=this.free.pop();
            lane.active=true;
            this.peak=Math.max(this.peak,++this.active);
            const timeout=setTimeout(()=>worker.abort('Activity execution timeout'),this.phaseMs*6+this.startupMs);
            Promise.resolve().then(()=>task.fn(worker)).then(
                result=>{this.completed++;return {result};},
                error=>{this.errors++;return {error,rejected:true};}
            ).then(({error,result,rejected})=>{
                clearTimeout(timeout);
                if (++worker.jobs>=256 || worker.pending) worker.abort();
                lane.active=false;this.active--;this.pending--;
                if(lane.tasks.length)this.ready.push(lane);
                else this.lanes.delete(lane.id);
                this.free.push(worker);
                if(!this.pending)for(const done of this.wait.splice(0))done();
                this.dispatch();
                if(rejected)task.reject(error);else task.resolve(result);
            });
        }
    }
    stats() {
        const {active,pending,peak,completed,errors,denied,starts,evaluations}=this;
        return {active,pending,peak,completed,errors,denied,starts,evaluations};
    }
    idle() { return this.pending?new Promise(r=>this.wait.push(r)):Promise.resolve(); }
    async close() {
        if(this.closing)return this.closing;
        this.closed=true;
        return this.closing=this.idle().then(async()=>{
            const exits=this.workers.map(w=>w.proc?new Promise(r=>w.proc.once('close',r)):Promise.resolve());
            this.workers.forEach(w=>w.abort());
            await Promise.all(exits);
            fs.rmdirSync(this.dir);
        });
    }
}
module.exports={Scheduler};
