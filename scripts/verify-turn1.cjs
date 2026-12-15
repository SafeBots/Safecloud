'use strict';
// Every check runs even when an upstream suite fails. Nonzero aggregate exit
// preserves the release blockers instead of hiding them behind passing tests.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const os = require('node:os');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'verification/turn-1');
fs.mkdirSync(out, {recursive: true});
const checks = [];
function check(id, args, opts = {}) {
  const start = Date.now();
  const cwd = path.resolve(root, opts.cwd || '.');
  const log = path.join(out, id + '.log');
  const fd = fs.openSync(log, 'w');
  const result = cp.spawnSync(opts.node || process.execPath, args, {cwd, stdio: ['ignore', fd, fd],
    timeout: opts.timeout || 180000, env: {...process.env, FORCE_COLOR: '0',
      SAFECLOUD_SCREENSHOT_DIR: path.join(out, 'screenshots'), ...opts.env}});
  fs.closeSync(fd);
  const entry = {id, cwd: path.relative(root, cwd) || '.', args, node: opts.node || process.execPath,
    exitCode: result.status, signal: result.signal, error: result.error?.message || null,
    durationMs: Date.now() - start, log: path.relative(root, log), upstream: !!opts.upstream};
  checks.push(entry);
  console.log((result.status === 0 ? 'PASS ' : 'FAIL ') + id + ' (' + entry.durationMs + 'ms)');
}
check('pins', ['build/upstreams.js']);
check('runtime-build', ['build/prepare-5-runtime.js']);
check('intercloud-build', ['build/intercloud.js']);
// Existing tests deliberately include fixtures; only integration/browser checks
// labelled "real" claim actual browser, process, crypto or disk execution.
const p = require('../package.json');
const integration = p.scripts['test:integration'].split(' && ').map(s => s.replace(/^node /, ''));
for (const file of ['test/validateManifest.test.js', 'test/delegation.test.js', 'test/recipientsHash.test.js']) {
  check('unit-' + path.basename(file, '.js'), [file], {env: {NODE_PATH: 'test/shims'}});
}
for (const file of integration) check('integration-' + path.basename(file, '.js'), [file]);
check('safescript-apps', ['--test', 'tests/jet_portal_5.test.js', 'tests/safescript_apps_5.test.js',
  'tests/drop_quota_5.test.js', 'tests/app_authorization_compute_5.test.js']);
check('safedb', ['tests/db/run_all.js']);
check('desktop-http', ['--test', 'tests/desktop_release_5.test.js']);
check('intercloud-adapter', ['--test', 'tests/roadmap/intercloud.test.cjs']);
check('intercloud-browser', ['tests/roadmap/browser.cjs']);
check('desktop-browser', ['tests/desktop_browser_5.js']);
check('native-build', ['scripts/build-native.cjs']);
check('native-jet-browser', ['tests/sea_smoke_5.js', 'dist/native/safecloud-jet'],
  {env: {SAFECLOUD_BROWSER_GATE: '1'}, timeout: 240000});
check('native-client', ['tests/desktop_packaged_5.js', 'dist/native/safecloud-client', 'dist/native/safecloud-jet']);
check('evm-compile', ['tests/evm/compile.js']);
check('evm-local-settlement', ['tests/evm/onchain.test.js']);
check('upstream-intercloud-core', ['--experimental-vm-modules', 'node_modules/jest/bin/jest.js', '--runInBand',
  '--testPathIgnorePatterns', 'console.e2e|docs.e2e|/intercloud/intercloud/'], {cwd: 'upstream/intercloud', upstream: true});
for (const file of ['test.js', 'test-compiler.js', 'test-battle.js', 'test-header.js', 'test-v2.1-security.js', 'test-deterministic.js']) {
  check('upstream-safescript-' + path.basename(file, '.js'), [file], {cwd: 'upstream/safescript', upstream: true});
}
const node22 = path.join(root, '.tools/node22/node_modules/node-linux-x64/bin/node');
if (fs.existsSync(node22)) {
  check('node22-intercloud', ['--test', 'tests/roadmap/intercloud.test.cjs'], {node: node22});
  check('node22-core', ['--test', 'tests/desktop_release_5.test.js', 'tests/safescript_apps_5.test.js',
    'tests/app_authorization_compute_5.test.js', 'tests/drop_quota_5.test.js', 'tests/jet_portal_5.test.js'], {node: node22});
}
check('pins-after-tests', ['build/upstreams.js']);
const failed = checks.filter(c => c.exitCode !== 0);
const report = {turn: 1, node: process.version, platform: process.platform, arch: process.arch,
  os: os.release(), generatedAt: new Date().toISOString(), upstreams: require('../upstreams.lock.json'),
  checks, summary: {checks: checks.length, passed: checks.length - failed.length, failed: failed.length,
    implementationFailures: failed.filter(c => !c.upstream).map(c => c.id),
    upstreamFailures: failed.filter(c => c.upstream).map(c => c.id)},
  productionReady: false};
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report.summary));
process.exitCode = failed.length ? 1 : 0;
