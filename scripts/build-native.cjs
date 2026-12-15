'use strict';
// GitHub Actions always runs on the target. Cross builds are an explicit
// additional check in Linux development environments with pinned target Node.
const fs = require('node:fs'), path = require('node:path');
const cp = require('node:child_process'), crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const nativeOutput = require('./native-output.cjs');
const target = require('../build/target.cjs')();
const {os, ext, cross} = target;
const out = path.join(root, 'dist', cross ? target.name : 'native');
const exec = (cmd, args) => cp.execFileSync(cmd, args, {cwd:root, stdio:'inherit'});
const run = args => exec(process.execPath, args);
const expected = fs.readFileSync(path.join(root,'.node-version'),'utf8').trim();
if (process.versions.node !== expected) throw Error('Use the .node-version release runtime (' + expected + ')');
if (cross && (process.platform !== 'linux' || !process.env.SAFECLOUD_TARGET_NODE || process.env.GITHUB_ACTIONS)) {
  throw Error('Need a native runner for ' + target.name + ' or a verified target Node for a local Linux cross build');
}
const node = cross ? path.resolve(process.env.SAFECLOUD_TARGET_NODE) : process.execPath;
run(['build/bundle.js']);
run(['--experimental-sea-config', 'sea-config.generated.json']);
run(['build/desktop/bundle.js']);
run(['--experimental-sea-config', 'sea-client.generated.json']);

function prepare(file) {
  if (cross && os === 'win32') {
    const stripped = file + '.unsigned';
    if (fs.existsSync(stripped)) fs.unlinkSync(stripped);
    exec('osslsigncode',['remove-signature','-in',node,'-out',stripped]);
    fs.renameSync(stripped, file);
    return;
  }
  fs.copyFileSync(node, file);
  fs.chmodSync(file, 0o755);
  if (os === 'win32') {
    const kits = path.join(process.env['ProgramFiles(x86)'],'Windows Kits','10','bin');
    const tool = fs.readdirSync(kits).filter(v => /^10\.[\d.]+$/.test(v))
      .sort((a,b) => b.localeCompare(a,'en',{numeric:true}))
      .map(v => path.join(kits,v,'x64','signtool.exe')).find(f => fs.existsSync(f));
    if (!tool) throw Error('Install Windows SDK SignTool');
    const data = fs.readFileSync(file);
    if (data.readUInt32LE(data.readUInt32LE(0x3c) + 24 + 112 + 32)) exec(tool,['remove','/s',file]);
  } else if (os === 'darwin') {
    if (cross) exec('python3',['build/desktop/strip-macho.py',file,target.arch]);
    else exec('codesign',['--remove-signature',file]);
  }
}

const programs = [['safecloud-jet','sea-prep.blob'],['safecloud-client','sea-client.blob']];
nativeOutput(out, programs.map(([base]) => base + ext), stage => {
  const artifacts = [];
  for (const [base, blob] of programs) {
    const name = base + ext, file = path.join(stage, name);
    prepare(file);
    run(['node_modules/postject/dist/cli.js',file,'NODE_SEA_BLOB',blob,
      '--sentinel-fuse','NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
      ...(os === 'darwin' ? ['--macho-segment-name','NODE_SEA'] : [])]);
    fs.chmodSync(file,0o755);
    if (os === 'darwin') {
      if (cross) {
        exec('rcodesign',['sign','--binary-identifier','tech.safecloud.' + base,file]);
        exec('python3',['build/desktop/verify-macho.py',file,target.arch,blob]);
      } else {
        exec('codesign',['--force','--sign','-',file]);
        exec('codesign',['--verify','--strict',file]);
      }
    }
    if (!cross) {
      exec(file,['--version']);
      if (base === 'safecloud-jet') exec(file,['--check-addons']);
    }
    artifacts.push({name,bytes:fs.statSync(file).size,
      sha256:crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')});
  }
  return {
    node:process.version, platform:os, arch:target.arch, cross,
    distributionSigned:false, upstreams:require('../upstreams.lock.json'), artifacts
  };
});
