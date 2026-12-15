'use strict';
// Exercise LaunchServices, the portable Windows GUI or the Start menu on a fresh runner.
// This intentionally refuses to control a developer's default desktop profile.
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const path = require('node:path');
const delay = require('node:timers/promises').setTimeout;
const {open} = require('./desktop_launch_5.cjs');
const origin = 'http://127.0.0.1:17643';
async function running() {
  try {
    const r = await fetch(origin + '/api/status',{redirect:'error',signal:AbortSignal.timeout(1500)});
    assert.equal(r.status,401);
    return true;
  } catch(e) {
    if (e.cause?.code === 'ECONNREFUSED') return false;
    throw e;
  }
}
async function main() {
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
  const entry = path.resolve(process.argv[2]);
  const client = path.resolve(process.argv[3]);
  assert.equal(await running(),false);
  if (process.platform === 'darwin') cp.execFileSync('/usr/bin/open',['-n',entry]);
  else if (process.platform === 'win32') {
    cp.execFileSync('powershell.exe',['-NoProfile','-Command','Start-Process -FilePath $env:SC_SHORTCUT -ErrorAction Stop'],
      {env:{...process.env,SC_SHORTCUT:entry},stdio:'ignore',windowsHide:true,timeout:30000});
  } else throw Error('Expected macOS or Windows');
  for (let i = 0; i < 120 && !await running(); i++) await delay(250);
  assert.equal(await running(),true);
  // The second invocation must verify the same instance. Never emit the URL.
  const result = cp.spawnSync(client,['--no-open'],{timeout:10000,encoding:'utf8',windowsHide:true});
  assert.equal(result.status,0);
  const url = result.stdout.match(/Open (http:\/\/127\.0\.0\.1:17643\/#[0-9a-f]{64})/)?.[1];
  if (!url) throw Error('Shell did not start an authenticated desktop instance');
  await open(url,true);
  for (let i=0;i<100 && await running();i++) await delay(100);
  assert.equal(await running(),false);
  console.log('Native shell launch, authenticated Chromium session and Quit passed');
}
main().catch(e=>{console.error(String(e.stack).replace(/#[a-f0-9]{64}/g,'#[redacted]'));process.exitCode=1;});
