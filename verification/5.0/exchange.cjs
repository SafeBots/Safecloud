'use strict';
// Export, transfer and restore a real desktop snapshot using fresh data
// directories and browser profiles. Run after "npm run build:native".
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {once} = require('node:events');
const {performance} = require('node:perf_hooks');
const {setTimeout: delay} = require('node:timers/promises');
const {cluster, native, until} = require('../../tests/support/cluster.cjs');
const browsers = require('playwright');

const files = [
  {name: 'Skizze — 雪.txt', buffer: Buffer.from('Orchard and orchard gate\n🍎\n')},
  {name: 'sample.bin', buffer: crypto.randomBytes(1048917)},
  {name: 'empty.txt', buffer: Buffer.alloc(0)}
].map(f => ({...f, mimeType: 'application/octet-stream'}));
const pass = crypto.randomBytes(30).toString('base64url');
const incorrect = 'Incorrect password or corrupted snapshot';

async function download(page, name, expectedName) {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', {name, exact: true}).click()
  ]);
  assert.equal(await file.failure(), null);
  if (expectedName) assert.equal(file.suggestedFilename(), expectedName);
  else assert.match(file.suggestedFilename(), /\.scbackup$/);
  return fs.readFileSync(await file.path());
}

async function recover(page, data) {
  await page.click('[data-tab=backup]');
  const field = page.locator('#import');
  const secret = page.locator('#restorePassword');
  const load = async (buffer, password) => {
    await secret.fill(password);
    await field.setInputFiles({name: 'in.scbackup', mimeType: 'application/octet-stream', buffer});
    // The change handler resets the input in its finally clause.
    await page.waitForFunction(() => !document.querySelector('#import').files.length);
  };
  const changed = Buffer.from(data);
  changed[changed.length - 1] ^= 1;
  for (const [contents, password] of [[data, pass + 'X'], [changed, pass]]) {
    await load(contents, password);
    await page.getByText(incorrect, {exact: true}).waitFor();
    assert.equal(await page.locator('#restoreFiles button').count(), 0);
  }
  await load(data, pass);
  await page.getByText('Decrypted 3 files.', {exact: false}).waitFor();
  assert.equal(await secret.inputValue(), '');
  const copies = [];
  for (const file of files) {
    const bytes = await download(page, 'Download ' + file.name, file.name);
    assert.ok(bytes.equals(file.buffer), 'Unexpected file data');
    copies.push({...file, buffer: bytes});
  }
  return copies;
}

async function publish(page, dir, batch, earlier) {
  await page.click('[data-tab=files]');
  await page.locator('#filesInput').setInputFiles(batch);
  await page.click('#toBackup');
  await page.locator('#password').fill(pass);
  await page.click('#saveButton');
  await page.getByText('Encrypted snapshot saved', {exact: false}).waitFor();
  assert.equal(await page.locator('#password').inputValue(), '');
  const bytes = await download(page, 'Export');
  const list = fs.readdirSync(path.join(dir, 'backups')).filter(p => p.endsWith('.scbackup'));
  assert.equal(list.length, 1);
  assert.ok(bytes.equals(fs.readFileSync(path.join(dir, 'backups', list[0]))));
  assert.equal(bytes.subarray(0, 8).toString(), 'SCBACK01');
  for (const sample of [pass, ...files.map(f => f.name), files[0].buffer]) {
    assert.ok(!bytes.includes(sample), 'Unencrypted sample in exported snapshot');
  }
  if (earlier) assert.ok(!bytes.equals(earlier), 'Re-encryption should change envelope');
  return bytes;
}

async function run(engine, source, last) {
  const start = performance.now();
  const lab = cluster('safecloud-exchange-');
  let browser;
  try {
    const app = lab.processFor('client', ['--no-open', '--port', '0', '--data-dir', lab.dir], lab.dir);
    const url = await until(() => app.log.match(/Open (http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]{64})/)?.[1]);
    browser = engine === 'chromium' ? await require('../../tests/browser-launcher.cjs').launch()
      : await browsers[engine].launch({headless: true});
    const page = await browser.newPage({acceptDownloads: true, viewport: {width: 1280, height: 900}});
    const errors = [];
    page.on('pageerror', e => errors.push(e.name));
    await page.goto(url);
    await page.getByText('Local Client ready.', {exact: false}).waitFor();
    assert.equal(new URL(page.url()).hash, '');
    assert.equal(await page.locator('#jetState').textContent(), 'disabled');
    const input = source ? await recover(page, source) : files;
    const output = last ? null : await publish(page, lab.dir, input, source);
    const exit = once(app.child, 'exit');
    await page.click('#quit');
    await page.getByText('Safecloud stopped.', {exact: false}).waitFor();
    assert.deepEqual(await Promise.race([exit, delay(15000, 'timeout', {ref: false})]), [0, null]);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({engine, version: browser.version(), exportedBytes: output?.length || 0,
      verifiedFiles: source ? input.length : 0, invalidImportsRejected: source ? 2 : 0,
      cleanExit: true, ms: Math.round(performance.now() - start)}));
    return output;
  } finally {
    try { await browser?.close(); } finally { await lab.close(); }
  }
}

async function main() {
  assert.ok(native, 'Use node verification/5.0/exchange.cjs --native');
  const route = ['firefox', 'webkit', 'chromium', 'firefox'];
  let bytes;
  for (const [i, engine] of route.entries()) {
    bytes = await run(engine, bytes, i === route.length - 1);
  }
}
main().catch(error => {
  console.error(String(error.stack).replaceAll(pass, '[redacted]').replace(/#[a-f0-9]{64}/g, '#[redacted]'));
  process.exitCode = 1;
});
