'use strict';
// Supplement to the Chromium test. Serve the same real local HTTPS publisher
// with Playwright request forwarding for browsers without Chromium's DNS flag.
// It retains the test's hostname, TLS port, browser origin, method and request body.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'safecloud-author-engines-'));
const options = process.argv.slice(2);
const engines = options.length ? options : ['firefox','webkit'];
assert.ok(engines.every(e=>['firefox','webkit'].includes(e)));
const factory = `
'use strict';
exports.launch=async function(){
  const engine=process.env.SC_TEST_ENGINE;
  const b=await require('playwright')[engine].launch({headless:true});
  console.log('Browser',engine,b.version());
  const newContext=b.newContext.bind(b);
  b.newContext=async params=>{
    const context=await newContext(params);
    await context.route(/^https:\\/\\/watch\\.example\\.test:\\d+\\//,async route=>{
      const url=new URL(route.request().url());
      url.hostname='127.0.0.1';
      const response=await route.fetch({url:url.href,ignoreHTTPSErrors:true,maxRedirects:0});
      await route.fulfill({response});
    });
    return context;
  };
  return b;
};
`;
try {
  for(const part of ['package.json','desktop','node_modules','dist','classes','bin','web']){
    fs.symlinkSync(path.join(root,part),path.join(tmp,part));
  }
  for(const part of ['tests/support/cluster.cjs','tests/roadmap/author-client.cjs']){
    const copy=path.join(tmp,part);
    fs.mkdirSync(path.dirname(copy),{recursive:true});
    fs.copyFileSync(path.join(root,part),copy);
  }
  fs.writeFileSync(path.join(tmp,'tests/browser-launcher.cjs'),factory);
  for(const engine of engines){
    const env={...process.env,SC_TEST_ENGINE:engine};
    if(env.SAFECLOUD_SCREENSHOT_DIR)env.SAFECLOUD_SCREENSHOT_DIR=path.resolve(env.SAFECLOUD_SCREENSHOT_DIR,engine);
    const start=performance.now();
    const result=spawnSync(process.execPath,['tests/roadmap/author-client.cjs','--native'],{
        cwd:tmp,env,encoding:'utf8',timeout:215000});
    const output=String(result.stdout||'');
    const version=output.match(/^Browser [a-z]+ (\S+)/m)?.[1];
    const passed=result.status===0&&!result.signal&&!!version&&output.includes('played real WAV audio once')&&output.includes('certificate revoked');
    for(const line of output.split('\n'))if(line.startsWith('PASS '))console.log(line);
    console.log(JSON.stringify({engine,version,status:result.status,signal:result.signal,passed,
        ms:Math.round(performance.now()-start),script:'tests/roadmap/author-client.cjs'}));
    if(!passed){
      console.error(String(result.error||result.stderr||'Incomplete author flow').replace(/#[a-z0-9_-]{43,64}/ig,'#[redacted]').slice(0,1400));
      process.exitCode=1;
    }
  }
} finally {
  fs.rmSync(tmp,{force:true,recursive:true,maxRetries:3});
}
