'use strict';
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict'),cp=require('node:child_process');
const {createFixture,counter,spec}=require('./fixture.cjs');
const {History}=require('../../classes/Safecloud/Activities');
const V=require('../../classes/Safecloud/Activities/Values');
function compare(dir,pack,trace) {
    const file=path.join(dir,pack.cid.slice(7)+'.json');
    fs.writeFileSync(file,JSON.stringify(pack),{mode:0o600});
    const php=(id,input)=>cp.execFileSync('php',['-d','memory_limit=96M',path.resolve('examples/activities/replay.php'),file,id],
        {input:JSON.stringify(input),encoding:'utf8',stdio:['pipe','pipe','pipe'],timeout:30000});
    const frames=trace.map(({phase,cid,scope})=>({phase,cid,scope}));
    const outputs=JSON.parse(php(pack.cid,frames));
    assert.equal(outputs.length,frames.length);
    for(const [i,{phase,value}] of outputs.entries()) {
        assert.equal(phase,trace[i].phase);
        assert.equal(V.canonical(value),V.canonical(trace[i].result));
    }
    assert.throws(()=>php(V.cid('unknown'),frames));
    assert.throws(()=>php(pack.cid,[{...frames[0],cid:V.cid('foreign')}]));
    return outputs.length;
}
async function main() {
    const native=process.argv.includes('--native');
    const f=createFixture(null,{native:native?path.resolve('dist/native/safecloud-jet'):undefined});
    try {
        const pack=counter();
        f.host.install(pack,pack.cid);
        const policy=f.host.deploy(spec(pack,f.owner),f.database('one'),{create:true});
        for(const delta of [1,6,-2,17,-19,100,125,300,-5,14])
            await f.host.invoke(f.call(policy,f.host.inspect('one').version,delta));
        const records=f.host.history('one'),trace=[];
        const verified=await History.replay({records,policy,expected:f.host.inspect('one'),packages:[pack],scheduler:f.scheduler,trace});
        const phases=compare(f.dir,pack,trace);
        assert.equal(verified.state.count,537);
        console.log(JSON.stringify({native,phases,state:verified.state,root:verified.root,
            passed:'Pinned JS and PHP phase values match. Unknown package and handler rejected.'}));
    } finally { await f.close(); }
}
if(require.main===module)main().catch(e=>{console.error(e.stderr||e);process.exitCode=1;});
module.exports={compare};
