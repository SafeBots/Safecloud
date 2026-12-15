'use strict';
// On Linux, use the real xdg-open dispatch. BROWSER points at our isolated
// Playwright browser so a developer's browser history is never touched.
// On Mac and Windows, consume the installed binary's explicit manual URL.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const sleep = require('node:timers/promises').setTimeout;
const scrub = msg => String(msg).replace(/#[a-f0-9]{64}/g, '#[redacted]');
async function open(url, quit) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/#[0-9a-f]{64}$/.test(url)) throw Error('Invalid launch URL');
  const browser = await require('./browser-launcher.cjs').launch();
  try {
    const page = await browser.newPage({viewport:{width:1280,height:840}});
    const errors = [];
    page.on('pageerror', e => errors.push(scrub(e.message)));
    await page.goto(url);
    await page.getByText('Local Client ready.', {exact:false}).waitFor({timeout:15000});
    assert.equal(await page.locator('#content').isVisible(), true);
    assert.equal(new URL(page.url()).hash, '');
    assert.equal(await page.locator('#version').textContent(), 'Client · v' + require('../package.json').version);
    assert.equal(await page.locator('#jetState').textContent(), 'disabled');
    assert.ok(await page.locator('#quit').isEnabled());
    if (process.env.SAFECLOUD_SCREENSHOT_DIR) {
      fs.mkdirSync(process.env.SAFECLOUD_SCREENSHOT_DIR,{recursive:true});
      await page.screenshot({path:path.join(process.env.SAFECLOUD_SCREENSHOT_DIR,'installed-client.png'),fullPage:true});
    }
    if (quit) {
      await page.locator('#quit').click();
      await page.getByText('Safecloud stopped.', {exact:false}).waitFor();
    }
    assert.deepEqual(errors, []);
    return new URL(page.url()).origin;
  } finally { await browser.close(); }
}
async function main() {
  const exe = path.resolve(process.argv[2]), linux = process.platform === 'linux' && !process.argv.includes('--manual');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'sc-open-'));
  const env = {...process.env};
  const opts = {cwd:dir, env, stdio:['ignore','pipe','pipe'], windowsHide:true};
  let child, output = '';
  try {
    if (linux) {
      for (const key of ['DISPLAY','WAYLAND_DISPLAY','XDG_CURRENT_DESKTOP','XDG_SESSION_DESKTOP','DESKTOP_SESSION','KDE_FULL_SESSION','GNOME_DESKTOP_SESSION_ID','DBUS_SESSION_BUS_ADDRESS']) delete env[key];
      env.BROWSER = path.join(dir,'browser');
      env.SC_LAUNCH_TEST = __filename;
      env.SC_LAUNCH_NODE = process.execPath;
      env.SC_RESULT = path.join(dir,'first');
      fs.writeFileSync(env.BROWSER,'#!/bin/sh\nexec "$SC_LAUNCH_NODE" "$SC_LAUNCH_TEST" --browser "$1"\n',{mode:0o700});
    }
    const args = ['--data-dir',dir,'--port','0'];
    if (!linux) args.push('--no-open');
    child = spawn(exe,args,opts);
    const exit = once(child,'exit');
    child.stdout.on('data', b => output += b);
    child.stderr.on('data', b => output += b);
    async function until(fn) {
      for (let i=0; i<600; i++) {
        const result = fn();
        if (result) return result;
        await sleep(100);
      }
      throw Error('Launch timeout ' + scrub(output));
    }
    const origin = await until(() => {
      if (child.exitCode !== null) throw Error('Client exited early ' + scrub(output));
      return (output.match(/Ready on (http:\/\/127\.0\.0\.1:\d+)/)||[])[1];
    });
    if (linux) {
      const verify = async file => {
        const result = await until(() => fs.existsSync(file) && fs.readFileSync(file,'utf8'));
        assert.equal(result,origin);
      };
      await verify(env.SC_RESULT);
      const second = path.join(dir,'second');
      const another = spawn(exe,['--data-dir',dir,'--port',new URL(origin).port],
        {...opts,env:{...env,SC_RESULT:second,SC_QUIT:'yes'}});
      assert.deepEqual(await once(another,'exit'),[0,null]);
      await verify(second);
      assert.doesNotMatch(output, /#[0-9a-f]{64}/);
    } else {
      const url = await until(() => (output.match(/Open (http:\/\/127\.0\.0\.1:\d+\/#[0-9a-f]{64})/)||[])[1]);
      assert.equal(await open(url,true),origin);
    }
    await until(() => child.exitCode !== null);
    assert.deepEqual(await exit,[0,null]);
    await assert.rejects(fetch(origin,{signal:AbortSignal.timeout(2000)}));
    console.log(linux ? 'Installed Client → xdg-open → Chromium, authenticated reopen and Quit passed'
      : 'Installed Client manual launch URL → Chromium and Quit passed');
  } finally {
    if (child && child.exitCode === null && child.pid) { child.kill(); await once(child,'exit'); }
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
}
module.exports = {open};
if (require.main !== module) { /* Used by the native shell gate. */ }
else if (process.argv[2] === '--browser') {
  open(process.argv[3],process.env.SC_QUIT === 'yes').then(
    origin => fs.writeFileSync(process.env.SC_RESULT,origin),
    e => {fs.writeFileSync(process.env.SC_RESULT,scrub(e.stack)); process.exitCode=1;}
  );
} else main().catch(e => {console.error(scrub(e.stack)); process.exitCode=1;});
