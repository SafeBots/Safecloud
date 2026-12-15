'use strict';
const assert=require('node:assert/strict'),path=require('node:path');
const {createFixture,counter,spec}=require('./fixture.cjs');
const {performance}=require('node:perf_hooks');
const native=process.argv.includes('--native');
const count=Number(process.env.SAFECLOUD_BENCH_ACTIONS||192);
assert.ok(Number.isSafeInteger(count)&&count>=16&&count<=768&&count%8===0);
function quantile(nums,p) {return Number(nums.slice().sort((a,b)=>a-b)[Math.ceil(p*nums.length)-1].toFixed(2));}
async function scenario(workers,activities) {
    const f=createFixture(null,{workers,maxPending:1024,maxPerActivity:1024,
        native:native?path.resolve('dist/native/safecloud-client'):undefined});
    try {
        const p=counter(),h=f.host;
        h.install(p,p.cid);
        const policies=Array.from({length:activities},(_,i)=>{
            const id='instance'+i;
            return h.deploy(spec(p,f.owner,id),f.database(id),{create:true});
        });
        await Promise.all(policies.map(policy=>h.invoke(f.call(policy,0))));
        const requests=Array.from({length:count},(_,i)=>f.call(policies[i%activities],1+Math.floor(i/activities)));
        const start=performance.now(),latencies=[];
        await Promise.all(requests.map(async r=>{
            const at=performance.now();
            await h.invoke(r);latencies.push(performance.now()-at);
        }));
        const elapsed=performance.now()-start,throughput=count*1000/elapsed;
        const stats=f.scheduler.stats();
        for(const policy of policies) {
            const current=h.inspect(policy.activity);
            assert.equal(current.state.count,count/activities+1);
            assert.equal(current.version,current.state.count);
            assert.equal(h.history(policy.activity).length,current.version);
        }
        assert.equal(stats.peak,Math.min(activities,workers));
        const next=h.inspect(policies[0].activity).version;
        const competing=await Promise.allSettled(Array.from({length:12},()=>h.invoke(f.call(policies[0],next))));
        assert.equal(competing.filter(x=>x.status==='fulfilled').length,1);
        assert.equal(competing.filter(x=>x.reason?.status===409).length,11);
        return {native,activities,workers,count,peak:stats.peak,ms:Number(elapsed.toFixed(2)),
            commitsPerSecond:Number(throughput.toFixed(2)),p50IncludingQueueMs:quantile(latencies,.50),
            p95IncludingQueueMs:quantile(latencies,.95),conflictsRejected:11};
    } finally {await f.close();}
}
(async()=>{
    const results=[];
    for(const [workers,activities] of [[1,1],[4,1],[1,8],[4,8]])results.push(await scenario(workers,activities));
    console.log(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,
        workload:'Burst of pre-signed five-phase SafeScript increments, encrypted WAL sync and outbox transaction per commit',
        results},null,2));
})().catch(e=>{console.error(e);process.exitCode=1});
