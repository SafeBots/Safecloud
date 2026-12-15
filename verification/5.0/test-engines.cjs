'use strict';
// Optional Linux desktop runs. Install Playwright Firefox and WebKit first.
// Use the published test bodies and swap only the browser factory in a
// temporary test tree. Each xdg-open call starts a separate real browser.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');
const assert = require('node:assert/strict');
const {performance} = require('node:perf_hooks');
const root = path.resolve(__dirname, '../..');
const client = path.join(root, 'dist/native/safecloud-client');
const tests = [
  ['desktop_launch_5.cjs', [client], 2],
  ['desktop_browser_5.js', [], 1],
  ['desktop/apps-live.cjs', ['--native'], 1]
];
const engines = process.argv.length > 2 ? process.argv.slice(2) : ['firefox', 'webkit'];
assert.equal(process.platform, 'linux', 'Run this supplementary xdg-open test on Linux');
assert.ok(engines.every(e => ['firefox', 'webkit'].includes(e)));
fs.accessSync(client, fs.constants.X_OK);
fs.accessSync(path.join(root, 'dist/native/safecloud-jet'), fs.constants.X_OK);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'safecloud-engines-'));
const dir = path.join(tmp, 'tests');
const factory = `
'use strict';
const fs = require('node:fs');
exports.launch = async function() {
  const engine = process.env.SC_TEST_ENGINE;
  const b = await require('playwright')[engine].launch({headless: true});
  fs.appendFileSync(process.env.SC_TEST_VERSIONS, b.version() + '\\n');
  return b;
};
`;

function run(engine, script, args, launches) {
  const versions = path.join(tmp, 'browser-versions');
  fs.writeFileSync(versions, '');
  const env = {...process.env, SC_TEST_ENGINE: engine, SC_TEST_VERSIONS: versions};
  if (env.SAFECLOUD_SCREENSHOT_DIR) {
    env.SAFECLOUD_SCREENSHOT_DIR = path.resolve(env.SAFECLOUD_SCREENSHOT_DIR, engine);
  }
  const start = performance.now();
  const result = spawnSync(process.execPath, [path.join(dir, script), ...args], {
    env, cwd: tmp, encoding: 'utf8', timeout: 240000
  });
  const versionsRead = fs.readFileSync(versions, 'utf8').split('\n').filter(Boolean);
  const passed = result.status === 0 && !result.signal && versionsRead.length === launches
    && new Set(versionsRead).size === 1;
  console.log(JSON.stringify({engine, version: versionsRead[0], script: 'tests/' + script,
    launches: versionsRead.length, status: result.status, signal: result.signal, passed,
    ms: Math.round(performance.now() - start)}));
  if (!passed) {
    const reason = String(result.error || result.stderr || 'Browser launch count mismatch');
    console.error(engine, script, reason.replace(/#[a-f0-9]{64}/gi, '#[redacted]').slice(0, 1600));
    process.exitCode = 1;
  }
}

try {
  for (const file of ['package.json', 'desktop', 'dist', 'node_modules']) {
    fs.symlinkSync(path.join(root, file), path.join(tmp, file));
  }
  for (const script of ['support/cluster.cjs', ...tests.map(([file]) => file)]) {
    const copy = path.join(dir, script);
    fs.mkdirSync(path.dirname(copy), {recursive: true});
    fs.copyFileSync(path.join(root, 'tests', script), copy);
  }
  fs.writeFileSync(path.join(dir, 'browser-launcher.cjs'), factory);
  for (const engine of engines) {
    for (const test of tests) run(engine, ...test);
  }
} finally {
  fs.rmSync(tmp, {force: true, recursive: true, maxRetries: 3});
}
