'use strict';

const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {createFixture,phase,method}=require('./fixture.cjs');
const {Package}=require('../../classes/Safecloud/Activities');
const JS=require('../../upstream/safescript');

test('measure upstream JS/PHP differences and reject those constructs before Activity execution',async t=>{
    const f=createFixture(t);
    const probes=['return {};','return "🎵".length;','return "0" ? 1 : 0;'];
    const methods=Object.fromEntries(probes.map((source,i)=>['example'+i,method(phase(source))]));
    const pack=Package.build({name:'conformance',types:{probe:{initial:{},methods}}});
    const file=path.join(f.dir,'conformance.json');
    fs.writeFileSync(file,JSON.stringify(pack));
    const trace=Object.values(pack.manifest.types.probe.methods).map(m=>({phase:'PROPOSE',cid:m.PROPOSE,scope:{}}));
    const values=JSON.parse(cp.execFileSync('php',[path.resolve('examples/activities/replay.php'),file,pack.cid],
        {input:JSON.stringify(trace),encoding:'utf8'}));
    for (const [i,code] of probes.entries()) {
        const js=await JS.run(phase(code),{}),php=values[i].value;
        console.log(JSON.stringify({code,js,php}));
        assert.notEqual(JSON.stringify(js),JSON.stringify(php));
        await assert.rejects(f.scheduler.schedule('probe',w=>w.phase('PROPOSE',phase(code),{})),/rejected/);
    }
});
