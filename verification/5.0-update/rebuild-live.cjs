'use strict';
// Linux only. Start from a current npm run build:native. Use one checkout
// per build process. The test deliberately opens more Jets while rebuilding.
// No client data or settings are used. Run from the repository root.
const assert = require('node:assert/strict');
const {createRequire} = require('node:module');
const fs = require('node:fs'),path = require('node:path'),cp = require('node:child_process'),crypto = require('node:crypto');
const {once} = require('node:events');
const {cluster,native} = createRequire(path.resolve('package.json'))('./tests/support/cluster.cjs');
const origin = path.join(process.cwd(),'dist','native');
const info = () => JSON.parse(fs.readFileSync(path.join(origin,'build-info.json'),'utf8'));
const sha = name => crypto.createHash('sha256').update(fs.readFileSync(path.join(origin,name))).digest('hex');
const verify = () => {
  const data = info();
  assert.deepEqual(data.artifacts.map(r=>r.name).sort(),['safecloud-client','safecloud-jet']);
  for (const r of data.artifacts) assert.equal(sha(r.name),r.sha256);
  return data;
};
async function run() {
  assert(native && process.platform==='linux','Run this Linux check with --native');
  const before = verify();
  const was = before.artifacts.map(r=>fs.statSync(path.join(origin,r.name)).ino);
  const c = cluster('safecloud-live-rebuild-');
  let rebuild,closed;
  try {
    const jet = await c.create('early');
    await c.start(jet);
    console.log('PASS old Jet serving queries');
    const check = async n => {
      const r=await fetch(n.url+'/Safecloud/health',{signal:AbortSignal.timeout(3200)});
      assert(r.ok);await r.arrayBuffer();
    };
    await check(jet);
    rebuild = cp.spawn(process.execPath,['scripts/build-native.cjs'],{stdio:['ignore','inherit','inherit']});
    closed = once(rebuild,'close');
    closed.catch(()=>{});
    let probes=0,launches=0,pending=false;
    while (rebuild.exitCode===null && rebuild.signalCode===null) {
      await check(jet);
      probes++;
      if (fs.readdirSync(origin).find(p=>p.startsWith('.building-'))) {
        pending=true;
        if (launches===0) {
          const second=await c.create('during');
          await c.start(second);
          await check(second);
          await check(jet);
          launches++;
          console.log('PASS separate Jet launched during build');
        }
        for (const a of before.artifacts) {
          assert.equal(fs.statSync(path.join(origin,a.name)).size,a.bytes);
        }
      }
      await new Promise(r=>setTimeout(r,160));
    }
    assert.deepEqual(await closed,[0,null]);
    assert(pending && launches);
    assert(!(fs.readdirSync(origin).some(p=>p.startsWith('.building-'))));
    await check(jet);
    const after = verify();
    assert.deepEqual(after,before);
    const changed = after.artifacts.map(r=>fs.statSync(path.join(origin,r.name)).ino);
    for (const [index,n] of changed.entries()) assert.notEqual(n,was[index]);
    const last = await c.create('after');await c.start(last);
    await check(last);
    console.log('PASS new Jet started, original server still available and both hashes verified');
    console.log(JSON.stringify({platform:process.platform,arch:process.arch,revision:cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),probes,launches:3,changedInodes:2,originalRunning:true,programs:after.artifacts,passed:true}));
  }finally{
    if(closed)await closed.catch(()=>{});
    await c.close();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
