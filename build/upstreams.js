'use strict';
// Pinned source is retained in the release, including Git metadata. Never edit
// upstream code from this build. Network access is needed only for bootstrap.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const root = path.resolve(__dirname, '..');
const lock = require('../upstreams.lock.json');

function verify(name) {
  const dep = lock.dependencies[name];
  if (!dep) throw Error('Unknown upstream: ' + name);
  const dir = path.join(root, dep.path);
  const git = (...args) => cp.execFileSync('git', ['-C', dir, ...args], {encoding: 'utf8'}).trim();
  if (git('rev-parse', 'HEAD') !== dep.revision || git('rev-parse', 'HEAD^{tree}') !== dep.tree) {
    throw Error('Upstream pin mismatch: ' + name);
  }
  // Include staged and unstaged edits; missing tracked files fail as well.
  if (git('status', '--porcelain', '--untracked-files=no')) throw Error('Modified upstream: ' + name);
  return dir;
}

function bootstrap() {
  for (const dep of Object.values(lock.dependencies)) {
    const dir = path.join(root, dep.path);
    if (!fs.existsSync(path.join(dir, '.git'))) {
      cp.execFileSync('git', ['submodule', 'update', '--init', '--depth', '1', '--', dep.path], {cwd: root, stdio: 'inherit'});
    }
  }
  for (const name of Object.keys(lock.dependencies)) verify(name);
}
module.exports = {root, lock, verify, bootstrap};
if (require.main === module) {
  if (process.argv.includes('--fetch')) bootstrap();
  for (const name of Object.keys(lock.dependencies)) console.log(name + ': ' + verify(name));
}
