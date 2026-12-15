'use strict';
// Run only on a disposable Linux x64 test host. This checks the supplied
// beta tarball. No personal desktop settings, profiles or display are used.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {once} = require('node:events');
const {execFileSync, spawnSync} = require('node:child_process');
const {setTimeout: pause} = require('node:timers/promises');
const {performance} = require('node:perf_hooks');
const origin = 'http://127.0.0.1:17643';
const version = require('../../package.json').version;
const link = 'tech.safecloud.desktop.desktop';
const handler = 'local-firefox-test.desktop';

// A persistent HTTP request can fail while the Client shuts down. Check two
// fresh TCP connections after the instance marker disappears. A reset or a
// timeout cannot count as proof that the listener is gone.
function refused() {
  return new Promise((resolve, reject) => {
    const s = require('node:net').createConnection({host:'127.0.0.1',port:Number(new URL(origin).port)});
    s.setTimeout(1800, () => { s.destroy(); reject(Error('Listener check timed out')); });
    s.once('connect', () => { s.destroy(); resolve(false); });
    s.once('error', e => {
      if (e.code === 'ECONNREFUSED') return resolve(true);
      if (e.code === 'ECONNRESET') return resolve(false);
      reject(e);
    });
  });
}
async function stopped(marker) {
  if (fs.existsSync(marker) || !await refused()) return false;
  await pause(125);
  return !fs.existsSync(marker) && await refused();
}
async function running() {
  try {
    const response = await fetch(origin + '/api/status', {signal: AbortSignal.timeout(1800), redirect: 'error', headers:{connection:'close'}});
    assert.equal(response.status, 401, 'Unexpected anonymous access');
    await response.arrayBuffer();
    return true;
  } catch (e) {
    if (e.cause?.code === 'ECONNREFUSED') return false;
    throw e;
  }
}

async function run(archive) {
  assert.equal(process.platform, 'linux');
  assert.equal(process.arch, 'x64');
  assert.notEqual(process.getuid(), 0, 'Use an ordinary account');
  assert(archive, 'Pass the path to Safecloud-linux-x64.tar.gz');
  const manifest = require('./artifacts.json').files.find(x => x.name === 'Safecloud-linux-x64.tar.gz');
  const digest = createHash('sha256');
  for await (const bytes of fs.createReadStream(archive)) digest.update(bytes);
  assert.equal(digest.digest('hex'), manifest.sha256, 'Expected the documented Linux beta archive');
  const firefox = require('playwright').firefox.executablePath();
  fs.accessSync(firefox, fs.constants.X_OK);
  assert(!await running(), 'Port 17643 must be free');
  const base = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), 'safecloud-firefox-'));
  const home = path.join(base, 'Desktop User');
  const config = path.join(home, '.config');
  const data = path.join(home, '.local', 'share');
  const profile = path.join(base, 'profile');
  const apps = path.join(data, 'applications');
  const runtime = path.join(base, 'runtime');
  const result = path.join(base, 'result.json');
  const exe = path.join(home, '.local', 'lib', 'safecloud', 'safecloud-client');
  const env = {
    PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: home, XDG_CONFIG_HOME: config,
    XDG_DATA_HOME: data, XDG_CONFIG_DIRS: path.join(base, 'xdg'), XDG_DATA_DIRS: '/usr/share',
    XDG_CURRENT_DESKTOP: 'GNOME', XDG_RUNTIME_DIR: runtime, XDG_CACHE_HOME: path.join(home, '.cache'),
    // Some xvfb-run versions split the Xauthority filename on spaces.
    // Keep the display's temporary directory independent of the install.
    GSETTINGS_BACKEND: 'memory', NO_AT_BRIDGE: '1'
  };
  const local = (program, args) => execFileSync(program, args, {cwd: base, env, timeout: 90000});
  let passed = false;
  try {
    for (const d of [config, apps, profile, runtime, env.XDG_CONFIG_DIRS, env.XDG_CACHE_HOME])
      fs.mkdirSync(d, {recursive: true, mode: 0o700});
    local('tar', ['-xzf', path.resolve(archive), 'Safecloud']);
    local(path.join(base, 'Safecloud', 'install.sh'), []);
    local('desktop-file-validate', [path.join(apps, link)]);
    // Force non-loopback browser traffic through an unused local endpoint.
    const prefs = {
      'browser.shell.checkDefaultBrowser': false, 'browser.tabs.warnOnClose': false,
      'browser.startup.page': 0, 'browser.startup.homepage': 'about:blank',
      'browser.startup.homepage_override.mstone': 'ignore', 'browser.aboutwelcome.enabled': false,
      'browser.newtabpage.enabled': false, 'browser.discovery.enabled': false,
      'datareporting.healthreport.uploadEnabled': false, 'datareporting.policy.dataSubmissionEnabled': false,
      'toolkit.telemetry.enabled': false, 'network.captive-portal-service.enabled': false,
      'network.connectivity-service.enabled': false, 'network.proxy.type': 1,
      'network.proxy.http': '127.0.0.1', 'network.proxy.http_port': 9,
      'network.proxy.ssl': '127.0.0.1', 'network.proxy.ssl_port': 9,
      'network.proxy.no_proxies_on': 'localhost, 127.0.0.1, ::1'
    };
    fs.writeFileSync(path.join(profile, 'user.js'), Object.entries(prefs).map(([k, v]) =>
      'user_pref(' + JSON.stringify(k) + ', ' + JSON.stringify(v) + ');\n').join(''));
    for (const p of [firefox, profile]) assert.match(p, /^\/[a-zA-Z0-9 ._+/-]+$/, 'Use simple desktop paths');
    const types = ['x-scheme-handler/http', 'x-scheme-handler/https', 'text/html'];
    fs.writeFileSync(path.join(apps, handler), [
      '[Desktop Entry]', 'Name=Temporary Firefox', 'Type=Application',
      'Exec="' + firefox + '" -profile "' + profile + '" --remote-debugging-port 0 -new-tab %u',
      'Terminal=false', 'MimeType=' + types.join(';') + ';', ''
    ].join('\n'));
    local('desktop-file-validate', [path.join(apps, handler)]);
    local('update-desktop-database', [apps]);
    fs.writeFileSync(path.join(config, 'mimeapps.list'),
      '[Default Applications]\n' + types.map(t => t + '=' + handler).join('\n') + '\n');
    const child = spawnSync('dbus-run-session', ['--', 'xvfb-run', '-a', '-s', '-screen 0 1440x1024x24',
      process.execPath, __filename, '--session'], {env, cwd: base, stdio: 'inherit', timeout: 160000});
    if (child.error) throw child.error;
    assert.equal(child.status, 0, 'Desktop session failed');
    const summary = JSON.parse(fs.readFileSync(result));
    assert.equal(summary.launches, 2);
    assert.equal(summary.events.length, 5);
    assert(!await running(), 'Client remained active after Quit');
    passed = true;
    console.log(JSON.stringify({...summary, archiveSha256: manifest.sha256}));
  } finally {
    if (!passed) {
      // GIO detaches the process. On failure stop only this unique test install.
      for (const pid of fs.readdirSync('/proc').filter(x => /^\d+$/.test(x))) {
        try {
          if (fs.readlinkSync('/proc/' + pid + '/exe') === exe) process.kill(Number(pid), 'SIGTERM');
        } catch (e) { if (!['ENOENT', 'EACCES', 'EPERM', 'ESRCH'].includes(e.code)) throw e; }
      }
    }
    fs.rmSync(base, {recursive: true, force: true, maxRetries: 4});
  }
}

async function until(label, probe) {
  const end = performance.now() + 30000;
  while (performance.now() < end) {
    const value = await probe();
    if (value) return value;
    await pause(125);
  }
  throw Error('Timed out waiting for ' + label);
}

// Use Firefox's WebDriver BiDi to observe the tabs opened by the desktop.
// The test itself never creates a tab or passes a launch URL to the browser.
async function observe() {
  const file = path.resolve('profile', 'WebDriverBiDiServer.json');
  const endpoint = await until('private Firefox profile', () => {
    try { return JSON.parse(fs.readFileSync(file)); } catch { return null; }
  });
  assert.equal(endpoint.ws_host, '127.0.0.1');
  assert(Number.isInteger(endpoint.ws_port) && endpoint.ws_port > 0 && endpoint.ws_port <= 65535);
  const ws = new WebSocket('ws://127.0.0.1:' + endpoint.ws_port + '/session');
  await once(ws, 'open', {signal: AbortSignal.timeout(8000)});
  let id = 0;
  async function ask(method, params = {}) {
    const seq = ++id;
    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('No response to ' + method)), 15000);
        ws.onmessage = ({data}) => {
          const message = JSON.parse(data);
          if (message.id !== seq) return;
          clearTimeout(timer);
          if (message.type === 'success') resolve(message.result);
          else reject(Error('Firefox rejected ' + method + ' (' + message.error + ')'));
        };
        ws.send(JSON.stringify({id: seq, method, params}));
      });
    } finally { ws.onmessage = null; }
  }
  return {
    async identify() {
      const {capabilities} = await ask('session.new', {capabilities: {}});
      assert.equal(capabilities.browserName, 'firefox');
      return capabilities.browserVersion;
    },
    async tabs(readyOnly = false) {
      return (await ask('browsingContext.getTree', {maxDepth: 0})).contexts
        .filter(t => t.url.startsWith(origin + '/') && (!readyOnly || !new URL(t.url).hash))
        .map(t => t.context);
    },
    async evaluate(context, expression) {
      const result = await ask('script.evaluate', {target: {context}, expression, awaitPromise: true});
      assert.equal(result.type, 'success');
      return result.result.value;
    },
    async close() {
      try { await ask('browser.close'); } finally { ws.close(); }
    }
  };
}

async function desktop() {
  assert.equal(process.env.BROWSER, undefined);
  assert.equal(process.env.HOME, path.resolve('Desktop User'));
  assert.equal(process.env.XDG_DATA_HOME, path.resolve('Desktop User/.local/share'));
  assert(fs.existsSync('profile/user.js') && process.env.DBUS_SESSION_BUS_ADDRESS && process.env.DISPLAY);
  execFileSync('xdpyinfo', [], {timeout: 8000, stdio: 'ignore'});
  const data = process.env.XDG_DATA_HOME;
  const entry = path.join(data, 'applications', link);
  const marker = path.join(data, 'safecloud', 'desktop-instance.json');
  const assigned = execFileSync('gio', ['mime', 'x-scheme-handler/http'], {encoding: 'utf8'});
  assert(assigned.split('\n')[0].endsWith(' ' + handler), 'Firefox must be the selected HTTP handler');
  assert(!fs.existsSync(marker) && !await running());
  const start = performance.now(), events = [];
  const note = event => {
    events.push({event, ms: Math.round(performance.now() - start)});
    console.log('PASS', event);
  };
  const launch = () => execFileSync('gio', ['launch', entry], {stdio: 'ignore', timeout: 12000});
  launch();
  await until('Client', running);
  note('Installed menu entry started a private Client');
  const browser = await observe();
  try {
    const browserVersion = await browser.identify();
    note('The operating system launched registered Firefox');
    async function checkTab(previous) {
      // BiDi can report the navigation while Firefox is still replacing
      // the initial document. Wait for this page to clear its fragment
      // before evaluating readiness on the new browsing context.
      const id = await until('new tab with a clean address',
        async () => (await browser.tabs(true)).find(t => t !== previous));
      const ready = [
        'location.origin === ' + JSON.stringify(origin), '!location.hash',
        "document.body?.innerText.includes('Local Client ready.')",
        "document.querySelector('#version')?.textContent.trim() === " + JSON.stringify('Client · v' + version),
        "document.querySelector('#jetState')?.textContent.trim() === 'disabled'",
        "document.querySelector('#quit')?.disabled === false"
      ].join(' && ');
      await until('authenticated page', () => browser.evaluate(id, ready));
      assert.equal(fs.statSync(marker).mode & 0o777, 0o600);
      return id;
    }
    const first = await checkTab();
    const instance = fs.statSync(marker).ino;
    note('Authenticated local page, clean URL, correct version, Jet off');
    launch();
    const second = await checkTab(first);
    assert.equal(fs.statSync(marker).ino, instance);
    assert.equal((await browser.tabs()).length, 2);
    note('Second desktop launch opened another tab on the same Client');
    await browser.evaluate(second, "document.querySelector('#quit').click()");
    await until('Quit message', () => browser.evaluate(second, "document.body?.innerText.includes('Safecloud stopped.')"));
    await until('Client shutdown', () => stopped(marker));
    note('Quit stopped the service and cleared the instance file');
    fs.writeFileSync('result.json', JSON.stringify({
      version: browserVersion, systemHandler: true, client: version, launches: 2, automatic: true, events
    }), {flag: 'wx'});
  } finally { await browser.close(); }
}

process.umask(0o077);
const worker = process.argv[2] === '--session';
const watchdog = worker && setTimeout(() => { console.error('Desktop session timed out'); process.exit(1); }, 145000);
(worker ? desktop() : run(process.argv[2])).catch(e => {
  console.error(String(e.stack).replace(/#[a-f0-9]{64}/gi, '#[redacted]'));
  process.exitCode = 1;
}).finally(() => { if (watchdog) clearTimeout(watchdog); });
