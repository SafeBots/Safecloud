'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const target = require('../build/target.cjs');
const version = require('../package.json').version;
const source = 'Safecloud-' + version + '.zip';
const targets = ['linux-x64','linux-arm64','macos-arm64','macos-x64','windows-x64'];

function check(env) {
  const platform = target(env.SAFECLOUD_BUILD_TARGET);
  if (platform.cross) throw Error('Wrong native runner for ' + platform.name);
  if (env.GITHUB_EVENT_NAME === 'push' && !(
    env.GITHUB_REF_TYPE === 'tag' && /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(env.GITHUB_REF_NAME) &&
    env.GITHUB_REF_NAME.split('-')[0] === 'v' + version
  )) throw Error('Expected a tag matching v' + version + ' or v' + version + '-<prerelease>');
  return platform;
}
function expected(name) {
  const {os,ext} = target(name);
  const desktop = os === 'linux' ? ['Safecloud-' + name + '.tar.gz'] :
    os === 'darwin' ? ['Safecloud-' + name + '-beta.zip'] :
      ['Safecloud-windows-x64-beta-Setup.exe','Safecloud-windows-x64-beta-portable.zip'];
  return [...desktop, 'safecloud-jet-' + name + ext];
}
function validate(dir, names) {
  const actual = fs.readdirSync(dir).sort();
  if (actual.join('\n') !== [...names].sort().join('\n')) throw Error('Unexpected or missing release assets: ' + actual.join(', '));
  for (const file of actual) {
    const stat = fs.lstatSync(path.join(dir,file));
    if (!stat.isFile() || stat.size === 0 || stat.size >= 2**31) throw Error('Invalid asset ' + file);
  }
  return actual;
}
async function manifest(dir, env) {
  const names = validate(dir,[source,...targets.flatMap(expected)]);
  const lines = [];
  for (const name of names) {
    const hash = crypto.createHash('sha256');
    for await (const buf of fs.createReadStream(path.join(dir,name))) hash.update(buf);
    lines.push(hash.digest('hex') + '  ' + name);
  }
  const checksums = lines.join('\n') + '\n';
  const doc = 'https://github.com/' + env.GITHUB_REPOSITORY + '/blob/' + env.GITHUB_SHA + '/docs/desktop.md';
  const notes = [
    'The desktop Client opens your default browser on a private loopback address. It includes an optional Jet, initially off.',
    '',
    '* **macOS 13 or later** · Choose arm64 for Apple Silicon or x64 for Intel. Extract the ZIP and open Safecloud.app. These beta apps are ad hoc signed and have no Apple notarization.',
    '* **Windows x64** · Run Setup for a per-user Start menu installation, or extract the portable ZIP and open Safecloud.exe. These beta files are unsigned.',
    '* **Linux** · Extract the matching archive and run `./install.sh`, then open Safecloud from the applications menu. Use glibc 2.33+, libstdc++ from GCC 11 or later, util-linux, xdg-utils and a browser.',
    '* **Developers** · Extract ' + source + ' for the Git checkout with pinned dependency source. See BUILDING.md for setup.',
    '* **Jet operators** · The separate safecloud-jet downloads run headless. On Linux and macOS, restore the executable permission with chmod +x.',
    '',
    '[Installation, limitations and signing](' + doc + ')',
    '',
    'Check the recorded hashes and verify provenance with `gh attestation verify FILE --repo ' + env.GITHUB_REPOSITORY + '`.',
    '',
    '### SHA-256', '', '```text', ...lines, '```',''
  ].join('\n');
  return {notes,checksums};
}
async function main() {
  const dir = path.resolve('dist-desktop');
  switch (process.argv[2]) {
    case 'check': return check(process.env);
    case 'stage': {
      const {name,ext} = check(process.env);
      fs.copyFileSync('dist/native/safecloud-jet' + ext, path.join(dir,'safecloud-jet-' + name + ext));
      return validate(dir,expected(name));
    }
    case 'manifest': {
      const {notes,checksums} = await manifest(dir,process.env);
      fs.writeFileSync('checksums.txt', checksums);
      fs.writeFileSync('release-notes.md', notes);
      return;
    }
    default: throw Error('Expected check, stage or manifest');
  }
}
module.exports = {check, expected, validate, manifest, targets, source};
if (require.main === module) main().catch(e=>{ console.error(e); process.exitCode=1; });
