'use strict';
// Exercise the installed desktop menu command with a temporary home and the
// standard GIO and xdg-open path. The chosen browser is an isolated Chromium.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {execFileSync} = require('node:child_process');
const {once} = require('node:events');
const {until} = require('./support/cluster.cjs');
async function main() {
    assert.equal(process.platform,'linux');
    const base = path.resolve(process.argv[2]);
    const entry = path.join(base,'.local/share/applications/tech.safecloud.desktop.desktop');
    execFileSync('desktop-file-validate',[entry]);
    const probe = require('node:net').createServer();
    probe.listen(17643,'127.0.0.1');
    await once(probe,'listening');
    await new Promise(r=>probe.close(r));
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(),'safecloud-menu-'));
    const env = {...process.env, HOME:base, XDG_DATA_HOME:path.join(base,'.local/share'),
        XDG_CONFIG_HOME:path.join(base,'.config'), BROWSER:path.join(scratch,'browser'),
        SC_BROWSER_HOME:os.homedir(), SC_LAUNCH_NODE:process.execPath,
        SC_LAUNCH_TEST:path.join(__dirname,'desktop_launch_5.cjs'),
        SC_RESULT:path.join(scratch,'result'), SC_QUIT:'yes'};
    for (const key of ['DISPLAY','WAYLAND_DISPLAY','XDG_CURRENT_DESKTOP','XDG_SESSION_DESKTOP',
        'DESKTOP_SESSION','KDE_FULL_SESSION','GNOME_DESKTOP_SESSION_ID','DBUS_SESSION_BUS_ADDRESS']) delete env[key];
    fs.writeFileSync(env.BROWSER,
        '#!/bin/sh\nexport HOME="$SC_BROWSER_HOME"\nexec "$SC_LAUNCH_NODE" "$SC_LAUNCH_TEST" --browser "$1"\n',
        {mode:0o700});
    try {
        // GIO leaves the Client running. Never inherit pipes from a synchronous exec.
        execFileSync('gio',['launch',entry],{env,stdio:'ignore',timeout:10000,cwd:scratch});
        const result = await until(()=>fs.existsSync(env.SC_RESULT) && fs.readFileSync(env.SC_RESULT,'utf8'),60000);
        assert.equal(result,'http://127.0.0.1:17643');
        await until(()=>fetch(result,{signal:AbortSignal.timeout(500)}).then(()=>false,e=>e.cause?.code==='ECONNREFUSED'));
        assert.equal(fs.existsSync(path.join(env.XDG_DATA_HOME,'safecloud','desktop-instance.json')),false);
        console.log('GIO desktop entry → authenticated automatic browser open → private Client shutdown passed');
    } finally {fs.rmSync(scratch,{recursive:true,force:true});}
}
main().catch(e=>{console.error(String(e.stack).replace(/#[0-9a-f]{64}/g,'#[redacted]'));process.exitCode=1;});
