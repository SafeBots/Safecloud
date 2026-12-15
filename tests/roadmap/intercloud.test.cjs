'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {pathToFileURL} = require('node:url');
const path = require('node:path');
const scenario = require('./runtime-scenario.cjs');
const {verify} = require('../../build/upstreams');
const root = path.resolve(__dirname, '../..');

test('all bundled upstream trees match immutable source pins', () => {
  for (const name of ['intercloud', 'safescript', 'qbix-platform']) assert.ok(verify(name));
});

test('CJS loader resolves the actual canonical ESM classes', async () => {
  const actual = await import('../../upstream/intercloud/src/index.js');
  const loaded = await require('../../classes/Safecloud/Intercloud').load();
  assert.equal(loaded.Activity, actual.Activity);
  assert.equal(loaded.Action, actual.Action);
  assert.equal(loaded.Crypto, actual.Crypto);
  await scenario(loaded);
});

test('native CJS and ESM bundles agree on a signed, committed InterActivity', async () => {
  const cjs = require('../../dist/intercloud/index.cjs');
  const esm = await import(pathToFileURL(path.join(root, 'dist/intercloud/index.mjs')).href);
  const [a, b] = await Promise.all([scenario(cjs), scenario(esm)]);
  assert.equal(a.head, b.head);
  assert.equal(a.canonical, b.canonical);
  assert.deepEqual(a.state, b.state);
  assert.equal(await cjs.Action.fromObject(b.action).verify({all: true}), true);
  assert.equal(cjs.Crypto.decrypt(new Uint8Array(b.packed), new Uint8Array(b.key)), 'public fixture payload');
});

test('host ports require explicit methods, bind receivers and expose no raw key fields', async () => {
  const {createHostPorts} = await require('../../classes/Safecloud/Intercloud').load();
  assert.throws(() => createHostPorts({}), /Missing Intercloud host port/);
  const storage = {value: 42, async put(){return this.value;}, async get(){return this.value;}, async has(){return true;}};
  const ports = createHostPorts({storage, transport: {send(){}, subscribe(){}},
    identity: {privateKey: 'unit-test-not-a-key', sign(){}, verify(){}}, commitments: {submit(){}, get(){}}});
  assert.equal(await ports.storage.put(), 42);
  assert.equal('privateKey' in ports.identity, false);
  assert.equal(Object.isFrozen(ports), true);
  assert.equal(Object.isFrozen(ports.identity), true);
  assert.throws(() => createHostPorts({storage: {}, transport: {}}), /transport.send/);
});

test('characterize upstream ES256 prehash interoperability blocker with independent Node crypto', async () => {
  const {Crypto} = await require('../../classes/Safecloud/Intercloud').load();
  const crypto = require('node:crypto');
  const message = Buffer.from('public ES256 interoperability fixture');
  const kp = await Crypto.deriveKeypair(new Uint8Array(32).fill(11), 'ES256');
  const signature = await Crypto.sign(message, kp.privateKey, 'ES256');
  const spki = Buffer.from(Crypto.encodeKeyURI(kp.publicKey).split(',')[1], 'base64');
  const key = crypto.createPublicKey({key: spki, format: 'der', type: 'spki'});
  const verifier = {key, dsaEncoding: 'ieee-p1363'};
  // This is a characterization, NOT a successful standards-conformance test.
  // The pinned implementation hashes explicitly then asks noble to prehash.
  assert.equal(crypto.verify('sha256', message, verifier, signature), false);
  assert.equal(crypto.verify('sha256', crypto.createHash('sha256').update(message).digest(), verifier, signature), true);
});
