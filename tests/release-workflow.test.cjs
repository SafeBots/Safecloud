'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const crypto = require('node:crypto');
const A = require('../scripts/release-assets.cjs');
const yaml = fs.readFileSync('.github/workflows/release.yml','utf8');
const {version} = require('../package.json');
const target = require('../build/target.cjs');
const env = {GITHUB_EVENT_NAME:'push',GITHUB_REF_TYPE:'tag',GITHUB_REF_NAME:'v' + version + '-rc.1',
  GITHUB_REPOSITORY:'example/cloud',GITHUB_SHA:'a'.repeat(40)};

test('the matrix checks all supported native targets, pins actions and uses least privileges',()=>{
  assert.deepEqual([...yaml.matchAll(/- \{target: ([\w-]+),/g)].map(m=>m[1]),A.targets);
  for (const m of yaml.matchAll(/uses: (\S+)/g)) assert.match(m[1],/^[a-z]+\/[a-z-]+@[0-9a-f]{40}$/);
  assert.ok(yaml.indexOf('npm ci --prefix upstream/intercloud') < yaml.indexOf('npm run build:native'));
  assert.ok(yaml.indexOf('contents: write') > yaml.indexOf('  release:\n'));
  assert.ok(yaml.indexOf('id-token: write') > yaml.indexOf('  verify:\n'));
  assert.match(yaml,/github\.event_name == 'push' && startsWith/);
  assert.match(yaml,/--verify-tag --prerelease/);
  for (const command of ['npm run test:desktop-apps:native','npm run test:listener:native',
    'run: npm run test:archives:native\n','run: npm run test:archives\n',
    'npm run test:image','build/desktop/package-macos.sh','build/desktop/package-linux.sh',
    'package-windows.ps1','node scripts/release-assets.cjs stage']) assert.ok(yaml.includes(command),command);
  for (const [file, gate] of [['package-linux.sh','desktop_linux_5.cjs'],
    ['package-macos.sh','desktop_shell_5.cjs'],['package-windows.ps1','desktop_shell_5.cjs']]) {
    const script=fs.readFileSync('build/desktop/'+file,'utf8');
    for(const exercise of [gate,'desktop_launch_5.cjs','desktop_packaged_5.js'])assert.ok(script.includes(exercise));
  }
  const windows=fs.readFileSync('build/desktop/package-windows.ps1','utf8');
  assert.ok(windows.includes('verify-portable.ps1'));
  assert.ok(windows.includes('desktop_packaged_5.js "$portable\\safecloud-client.exe"'));
  assert.ok(windows.includes('desktop_shell_5.cjs "$portable\\Safecloud.exe" "$portable\\safecloud-client.exe"'));
  assert.ok(windows.includes('desktop_shell_5.cjs $link "$install\\safecloud-client.exe"'));
  for (const name of A.targets) for (const addon of ['sodium-native','udx-native']) {
    const p = 'node_modules/' + addon + '/prebuilds/' + target(name).node + '/' + addon + '.node';
    assert.ok(fs.statSync(p).size>1000);
  }
});
test('the source and packaged Jet workflows both verify operator and publishing behavior',()=>{
  const {scripts} = require('../package.json');
  const start = yaml.indexOf('      - name: Test Jet operators');
  const end = yaml.indexOf('      - name: Regression and browser gates',start);
  assert.ok(start > yaml.indexOf('npm run build:native') && end > start);
  const run = yaml.slice(start,end);
  assert.match(run,/if: matrix\.target == 'linux-x64'/);
  assert.match(run,/npm run test:operators\n\s+npm run test:operators:native\b/);
  for(const name of ['private-swarm','author-client','reservations-live','jet-dashboard','jet-origins','cloudflare-live','drop-copy','drop-continuity']){
    const cmd = 'node tests/roadmap/'+name+'.cjs';
    assert.ok(scripts['test:operators'].split(' && ').includes(cmd),cmd);
    assert.ok(scripts['test:operators:native'].split(' && ').includes(cmd+' --native'),cmd);
    assert.ok(fs.existsSync(cmd.slice(5)),name);
  }
  assert.ok(scripts['test:operators'].includes('tests/roadmap/drop-continuity.test.cjs'));
  assert.ok(scripts['test:operators'].includes('tests/roadmap/browser-keygen.test.cjs'));
  for(const name of ['editors','datasets','video']) {
    const example='node examples/'+name+'/trial.cjs';
    assert.ok(fs.existsSync(example.slice(5)));
    assert.ok(scripts['test:operators'].split(' && ').includes(example));
    assert.ok(scripts['test:operators:native'].split(' && ').includes(example+' --native'));
  }
  assert.equal((yaml.match(/node-version-file: \.node-version/g)||[]).length,2);
});

test('tag, runner architecture, and supported platform validation',()=>{
  assert.equal(A.check(env).cross,false);
  assert.throws(()=>A.check({...env,GITHUB_REF_NAME:'v1.2.3'}));
  assert.throws(()=>A.check({...env,GITHUB_REF_TYPE:'branch'}));
  assert.throws(()=>A.check({...env,SAFECLOUD_BUILD_TARGET:A.targets.find(t=>target(t).cross)}));
  assert.throws(()=>target('../elsewhere'));
  assert.throws(()=>target('windows-arm64'));
});
test('a prerelease requires every asset, hashes the actual bytes and links its exact commit',async t=>{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'sc-release-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  assert.equal(A.source,'Safecloud-' + require('../package.json').version + '.zip');
  assert.match(yaml,/needs: \[source, build\]/);
  assert.match(yaml,/fetch-depth: 0/);
  assert.ok(yaml.includes('scripts/package-source.py') && yaml.includes('Safecloud-'));
  assert.ok(yaml.includes('path: dist/'+A.source));
  const names = [A.source,...A.targets.flatMap(A.expected)];
  assert.equal(names.length,12);
  for (const name of names) fs.writeFileSync(path.join(dir,name),'payload ' + name);
  const {notes,checksums} = await A.manifest(dir,env);
  assert.ok(notes.includes(env.GITHUB_SHA));
  assert.ok(!notes.includes('$(cat'));
  for (const name of names) {
    const line = crypto.createHash('sha256').update('payload ' + name).digest('hex') + '  ' + name + '\n';
    assert.ok(checksums.includes(line) && notes.includes(line));
  }
  fs.writeFileSync(path.join(dir,'unknown'),'a');
  await assert.rejects(A.manifest(dir,env));
  fs.unlinkSync(path.join(dir,'unknown'));
  fs.writeFileSync(path.join(dir,names[1]),'');
  await assert.rejects(A.manifest(dir,env));
  fs.unlinkSync(path.join(dir,names[1]));
  await assert.rejects(A.manifest(dir,env));
});

test('Mac launcher and bundle support the declared minimum of every embedded Jet library',()=>{
  const packaging=fs.readFileSync('build/desktop/package-macos.sh','utf8');
  const [,major,minor]=packaging.match(/^minimum=(\d+)\.(\d+)$/m);
  const minimum=Number(major)*65536+Number(minor)*256;
  assert.ok(packaging.includes('MACOSX_DEPLOYMENT_TARGET="$minimum" swiftc'));
  assert.ok(packaging.includes('<key>LSMinimumSystemVersion</key><string>$minimum</string>'));
  assert.ok(fs.readFileSync('build/desktop/START-HERE.txt','utf8').includes('macOS '+major+' or later'));
  for(const [arch,cpu] of [['arm64',0x0100000c],['x64',0x01000007]]) {
    for(const name of ['sodium-native','udx-native']) {
      const file='node_modules/'+name+'/prebuilds/darwin-'+arch+'/'+name+'.node';
      const mach=fs.readFileSync(file);
      // The locked prebuilds are thin, little-endian Mach-O dynamic libraries.
      assert.equal(mach.readUInt32LE(0),0xfeedfacf,file);
      assert.equal(mach.readUInt32LE(4),cpu,file);
      assert.equal(mach.readUInt32LE(12),6,file);
      let offset=32,version;
      const end=offset+mach.readUInt32LE(20);
      assert.ok(end<=mach.length,file);
      for(let index=0;index<mach.readUInt32LE(16);index++) {
        const command=mach.readUInt32LE(offset), size=mach.readUInt32LE(offset+4);
        assert.ok(size>=8 && offset+size<=end,file);
        if(command===0x32) { // LC_BUILD_VERSION
          assert.ok(size>=24,file);
          assert.equal(mach.readUInt32LE(offset+8),1,'Expected a macOS library '+file);
          version=mach.readUInt32LE(offset+12);
        }
        offset+=size;
      }
      assert.equal(offset,end,file);
      assert.ok(version>0 && version<=minimum,file+' requires a newer macOS deployment target or build review');
    }
  }
});

const nativeOutput = require('../scripts/native-output.cjs');
const programs = ['safecloud-jet', 'safecloud-client'];
function installation(t, initial=true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native outputs '));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true,maxRetries:4}));
  const names = [...programs,'build-info.json'];
  if (initial) {
    for (const name of names) fs.writeFileSync(path.join(dir,name),'old '+name);
  }
  function expectOld() {
    assert.deepEqual(fs.readdirSync(dir).sort(), initial ? names.slice().sort() : []);
    if (initial) for (const name of names) assert.equal(fs.readFileSync(path.join(dir,name),'utf8'),'old '+name);
  }
  function both(stage) {
    for (const name of programs) fs.writeFileSync(path.join(stage,name),'new '+name);
    return {programs};
  }
  return {dir,expectOld,both};
}

test('a running Jet stays available until both native programs have passed their checks', t => {
  const {dir,both,expectOld} = installation(t);
  const jet = path.join(dir,programs[0]);
  const open = fs.openSync(jet,'r');
  let retry = false;
  try {
    const stageBoth = stage => {
      const result = both(stage);
      for (const name of programs) assert.equal(fs.readFileSync(path.join(dir,name),'utf8'),'old '+name);
      return result;
    };
    try {
      nativeOutput(dir,programs,stageBoth);
    } catch (error) {
      // Windows may deny a rename over an open file. Only that specific
      // refusal is expected, and the old installation must still be usable.
      if (process.platform !== 'win32' || error.syscall !== 'rename' ||
          error.dest !== jet || !['EPERM','EACCES','EBUSY'].includes(error.code)) throw error;
      expectOld();
      retry = true;
    }
    assert.equal(fs.readFileSync(open,'utf8'),'old '+programs[0]);
  } finally { fs.closeSync(open); }
  if (retry) {
    nativeOutput(dir,programs,both);
    t.diagnostic('Open file preserved and replacement succeeded after close');
  }
  for (const name of programs) assert.equal(fs.readFileSync(path.join(dir,name),'utf8'),'new '+name);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'build-info.json'),'utf8')),{programs});
  assert.equal(fs.readdirSync(dir).length,3);
});

test('a failed build or omitted program cannot replace the previous distribution', t => {
  const {dir,expectOld} = installation(t);
  for (const fail of [true,false]) {
    assert.throws(() => nativeOutput(dir,programs,stage => {
      fs.writeFileSync(path.join(stage,programs[0]),'incomplete');
      if (fail) throw Error('verification failed');
      return {programs};
    }), fail ? /verification failed/ : {code:'ENOENT'});
    expectOld();
  }
});

for (const initial of [true,false]) {
  test('a locked destination rolls back earlier replacements on '+(initial?'upgrade':'first install'), t => {
    const {dir,expectOld,both} = installation(t,initial);
    const move = fs.renameSync;
    const locked = path.join(dir,initial ? programs[1] : 'build-info.json');
    t.mock.method(fs,'renameSync',(from,to) => {
      if (to===locked) throw Object.assign(Error('busy'),{code:'EBUSY'});
      return move(from,to);
    });
    assert.throws(() => nativeOutput(dir,programs,both),{code:'EBUSY'});
    expectOld();
  });
}

test('a failed restore preserves its backup and identifies the recovery directory', t => {
  const {dir,both} = installation(t);
  const move = fs.renameSync;
  t.mock.method(fs,'renameSync',(from,to) => {
    if (path.basename(from)===programs[1] || path.basename(from).startsWith('previous-')) throw Error('busy');
    return move(from,to);
  });
  assert.throws(() => nativeOutput(dir,programs,both), err => {
    const saved = fs.readdirSync(dir).find(p=>p.startsWith('.building-'));
    assert(saved && err instanceof AggregateError && err.message.includes(path.join(dir,saved)));
    assert.equal(fs.readFileSync(path.join(dir,saved,'previous-'+programs[0]),'utf8'),'old '+programs[0]);
    return true;
  });
});
