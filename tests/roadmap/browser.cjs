'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const scenario = require('./runtime-scenario.cjs');
const {launch} = require('../browser-launcher.cjs');

(async () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../../dist/intercloud/browser.js'));
  const server = http.createServer((q, r) => {
    r.setHeader('Content-Type', q.url === '/runtime.js' ? 'text/javascript' : 'text/html');
    r.end(q.url === '/runtime.js' ? source : '<!doctype html><title>InterActivity browser integration</title><script src="/runtime.js"></script>');
  });
  let browser;
  try {
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    browser = await launch();
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + server.address().port);
    const result = await page.evaluate('(' + scenario.toString() + ')(SafecloudIntercloud)');
    const native = require('../../dist/intercloud/index.cjs');
    const expected = await scenario(native);
    assert.equal(result.head, expected.head);
    assert.equal(result.canonical, expected.canonical);
    assert.deepEqual(result.state, expected.state);
    assert.equal(await native.Action.fromObject(result.action).verify({all: true}), true);
    assert.equal(native.Crypto.decrypt(new Uint8Array(result.packed), new Uint8Array(result.key)), 'public fixture payload');
    const other = await page.evaluate(async expected => {
      const I = SafecloudIntercloud;
      return {signature: await I.Action.fromObject(expected.action).verify({all: true}),
        plaintext: I.Crypto.decrypt(new Uint8Array(expected.packed), new Uint8Array(expected.key))};
    }, expected);
    assert.equal(other.signature, true);
    assert.equal(other.plaintext, 'public fixture payload');
    assert.deepEqual(errors, []);
    console.log('Real Chromium ' + browser.version() + ': canonical InterActivity phases, commit, rollback, signed intent tamper rejection, cross-Node/browser hashes, signatures, HKDF and AES-GCM passed');
  } finally {
    if (browser) await browser.close();
    await new Promise(r => {server.close(r); server.closeAllConnections();});
  }
})().catch(e => {console.error(e); process.exitCode = 1;});
