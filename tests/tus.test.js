/**
 * tus resumable upload endpoint — protocol behaviour, then the Safecloud ingest.
 *
 *   node tests/tus.test.js
 *
 * Needs express and tus-js-client (a devDependency). Parts A and B drive classes/Safecloud/Tus.js
 * over real HTTP with raw requests. Part C boots the real Jets.listen() as
 * tests/http_routes.test.js does, mounts the real /Safecloud/tus route, and uploads with the
 * real tus-js-client, including an interrupted upload that is resumed.
 */
'use strict';
const http   = require('http');
const os     = require('os');
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const express = require('express');
const tusClient = require('tus-js-client');

let pass = 0, fail = 0;
function check(n, c, d) { c ? (pass++, console.log('  ✓', n)) : (fail++, console.log('  ✗ FAIL:', n, d ? ('— ' + d) : '')); }
function section(t) { console.log('\n── ' + t + ' ──'); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function until(fn, ms) { const end = Date.now() + (ms || 5000); while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(25); } return null; }

const OFFSET = 'application/offset+octet-stream';
const b64 = (s) => Buffer.from(s).toString('base64');
function meta(o) { return Object.keys(o).map(k => k + ' ' + b64(String(o[k]))).join(','); }

function raw(server, method, urlPath, headers, body) {
  return new Promise((resolve, reject) => {
    const h = Object.assign({ 'Tus-Resumable': '1.0.0' }, headers || {});
    if (body != null) h['Content-Length'] = Buffer.byteLength(body);
    const r = http.request({ host: '127.0.0.1', port: server.address().port, path: urlPath, method, headers: h }, (res) => {
      const parts = []; res.on('data', c => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString() }));
    });
    r.on('error', reject);
    if (body != null) r.write(body);
    r.end();
  });
}
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), 'sc-tus-' + n + '-'));
function listen(app) { const s = http.createServer(app); return new Promise(r => s.listen(0, '127.0.0.1', () => r(s))); }

// Frames: [u32be ctLen][iv 12][ct][tag 16]. These tests do not encrypt; the server only frames and hashes.
function frameOf(ct) {
  const head = Buffer.alloc(4); head.writeUInt32BE(ct.length);
  return Buffer.concat([head, crypto.randomBytes(12), ct, crypto.randomBytes(16)]);
}
function cidOf(frame) {
  const n = frame.readUInt32BE(0);
  const ct = frame.subarray(16, 16 + n), tag = frame.subarray(16 + n);
  return require('../classes/Safecloud/RawCID')(crypto.createHash('sha256').update(ct).update(tag).digest());
}

(async () => {
  const Tus = require('../classes/Safecloud/Tus');

  // ════════════════════════════════════════════════════════════════════════
  section('A. protocol: creation, HEAD, PATCH, errors');
  const completed = [];
  let clock = 1000000;
  const dirA = tmp('a');
  const tusA = Tus.create({ dir: dirA, maxSize: 1024 * 1024, maxActive: 3, expireMs: 60000, now: () => clock,
    onComplete: async (info) => { completed.push(info.id); } });
  const appA = express(); appA.use('/Safecloud/tus', tusA.handler);
  const srvA = await listen(appA);

  let r = await raw(srvA, 'OPTIONS', '/Safecloud/tus', {});
  check('OPTIONS 204 with Tus-Version', r.status === 204 && r.headers['tus-version'] === '1.0.0');
  check('OPTIONS lists creation, expiration, termination, checksum',
    ['creation', 'expiration', 'termination', 'checksum'].every(x => (r.headers['tus-extension'] || '').includes(x)));
  check('OPTIONS gives Tus-Max-Size and checksum algorithm', r.headers['tus-max-size'] === '1048576' && r.headers['tus-checksum-algorithm'] === 'sha256');
  check('CORS exposes Upload-Offset and Location to a browser', /Upload-Offset/.test(r.headers['access-control-expose-headers']) && /Location/.test(r.headers['access-control-expose-headers']));

  r = await raw(srvA, 'POST', '/Safecloud/tus', { 'Tus-Resumable': '0.2.0', 'Upload-Length': '10' });
  check('unsupported Tus-Resumable gives 412', r.status === 412);
  r = await raw(srvA, 'POST', '/Safecloud/tus', {});
  check('creation without Upload-Length gives 400', r.status === 400);
  r = await raw(srvA, 'POST', '/Safecloud/tus', { 'Upload-Length': String(2 * 1024 * 1024) });
  check('creation over Tus-Max-Size gives 413', r.status === 413);
  r = await raw(srvA, 'POST', '/Safecloud/tus', { 'Upload-Length': '10', 'Upload-Metadata': 'bad key!' + ' ' + b64('x') });
  check('creation with a bad metadata key gives 400', r.status === 400);

  const payload = crypto.randomBytes(100000);
  r = await raw(srvA, 'POST', '/Safecloud/tus', { 'Upload-Length': String(payload.length), 'Upload-Metadata': meta({ name: 'a b', empty: '' }) });
  check('creation gives 201 and a Location', r.status === 201 && /^\/Safecloud\/tus\/[0-9a-f]{32}$/.test(r.headers.location));
  const url = r.headers.location;
  check('creation reports Upload-Expires', !!r.headers['upload-expires']);

  r = await raw(srvA, 'HEAD', url, {});
  check('HEAD reports offset 0 and the length', r.status === 200 && r.headers['upload-offset'] === '0' && r.headers['upload-length'] === String(payload.length));
  check('HEAD is not cacheable', /no-store/.test(r.headers['cache-control']));
  check('HEAD echoes metadata', /name /.test(r.headers['upload-metadata'] || ''));

  r = await raw(srvA, 'PATCH', url, { 'Content-Type': 'text/plain', 'Upload-Offset': '0' }, 'x');
  check('PATCH with the wrong Content-Type gives 415', r.status === 415);
  r = await raw(srvA, 'PATCH', url, { 'Content-Type': OFFSET, 'Upload-Offset': '5' }, 'x');
  check('PATCH at the wrong offset gives 409', r.status === 409 && r.headers['upload-offset'] === '0');
  r = await raw(srvA, 'PATCH', url, { 'Content-Type': OFFSET }, 'x');
  check('PATCH without Upload-Offset gives 400', r.status === 400);

  r = await raw(srvA, 'PATCH', url, { 'Content-Type': OFFSET, 'Upload-Offset': '0' }, payload.subarray(0, 30000));
  check('PATCH appends and returns the new offset', r.status === 204 && r.headers['upload-offset'] === '30000');

  const goodSum = 'sha256 ' + crypto.createHash('sha256').update(payload.subarray(30000, 50000)).digest('base64');
  r = await raw(srvA, 'PATCH', url, { 'Content-Type': OFFSET, 'Upload-Offset': '30000', 'Upload-Checksum': 'sha256 ' + Buffer.alloc(32).toString('base64') }, payload.subarray(30000, 50000));
  check('a wrong checksum gives 460', r.status === 460);
  r = await raw(srvA, 'HEAD', url, {});
  check('a rejected PATCH leaves the offset unchanged', r.headers['upload-offset'] === '30000');
  r = await raw(srvA, 'PATCH', url, { 'Content-Type': OFFSET, 'Upload-Offset': '30000', 'Upload-Checksum': goodSum }, payload.subarray(30000, 50000));
  check('a correct checksum is accepted', r.status === 204 && r.headers['upload-offset'] === '50000');
  r = await raw(srvA, 'PATCH', url, { 'Content-Type': OFFSET, 'Upload-Offset': '50000', 'Upload-Checksum': 'md5 abc' }, 'x');
  check('an unsupported checksum algorithm gives 400', r.status === 400);

  r = await raw(srvA, 'PATCH', url, { 'Content-Type': OFFSET, 'Upload-Offset': '50000' }, Buffer.alloc(60000));
  check('a body that would pass Upload-Length gives 413', r.status === 413);
  r = await raw(srvA, 'HEAD', url, {});
  check('the offset is still 50000 after the 413', r.headers['upload-offset'] === '50000');

  // Concurrent PATCH at the same offset: one wins, one gets 409.
  const [p1, p2] = await Promise.all([
    raw(srvA, 'PATCH', url, { 'Content-Type': OFFSET, 'Upload-Offset': '50000' }, payload.subarray(50000, 60000)),
    raw(srvA, 'PATCH', url, { 'Content-Type': OFFSET, 'Upload-Offset': '50000' }, payload.subarray(50000, 60000))
  ]);
  check('two PATCHes at the same offset: exactly one succeeds', [p1.status, p2.status].sort().join() === '204,409', p1.status + ',' + p2.status);

  r = await raw(srvA, 'PATCH', url, { 'Content-Type': OFFSET, 'Upload-Offset': '60000' }, payload.subarray(60000));
  check('the last PATCH completes the upload', r.status === 204 && r.headers['upload-offset'] === String(payload.length));
  await until(() => completed.length === 1);
  check('onComplete fires exactly once', completed.length === 1);
  check('the staged file equals what was sent', fs.readFileSync(tusA.binPath(url.split('/').pop())).equals(payload));
  r = await raw(srvA, 'PATCH', url, { 'Content-Type': OFFSET, 'Upload-Offset': String(payload.length) }, '');
  await sleep(50);
  check('an empty PATCH on a finished upload does not run onComplete again', r.status === 204 && completed.length === 1);

  // method override
  r = await raw(srvA, 'POST', '/Safecloud/tus', { 'Upload-Length': '4' });
  const ov = r.headers.location;
  r = await raw(srvA, 'POST', ov, { 'X-HTTP-Method-Override': 'HEAD' });
  check('X-HTTP-Method-Override works on POST', r.status === 200 && r.headers['upload-offset'] === '0');

  // abort mid-body keeps the part that arrived
  r = await raw(srvA, 'POST', '/Safecloud/tus', { 'Upload-Length': '500000' });
  const ab = r.headers.location;
  await new Promise((resolve) => {
    const q = http.request({ host: '127.0.0.1', port: srvA.address().port, path: ab, method: 'PATCH',
      headers: { 'Tus-Resumable': '1.0.0', 'Content-Type': OFFSET, 'Upload-Offset': '0', 'Content-Length': '400000' } });
    q.on('error', () => {});
    q.write(Buffer.alloc(150000, 7));
    setTimeout(() => { q.destroy(); resolve(); }, 100);
  });
  const part = await until(async () => { const h = await raw(srvA, 'HEAD', ab, {}); return Number(h.headers['upload-offset']) > 0 ? h : null; });
  check('an interrupted PATCH keeps the bytes that arrived', !!part && Number(part.headers['upload-offset']) > 0 && Number(part.headers['upload-offset']) <= 150000, part && part.headers['upload-offset']);
  check('and the staged file size matches that offset', !!part && fs.statSync(tusA.binPath(ab.split('/').pop())).size === Number(part.headers['upload-offset']));

  // termination
  r = await raw(srvA, 'DELETE', ab, {});
  check('DELETE terminates an upload (204)', r.status === 204);
  r = await raw(srvA, 'HEAD', ab, {});
  check('a terminated upload is gone (404)', r.status === 404);
  check('and its staged file is removed', !fs.existsSync(tusA.binPath(ab.split('/').pop())));

  // path hygiene and 404s
  r = await raw(srvA, 'HEAD', '/Safecloud/tus/..%2F..%2Fetc%2Fpasswd', {});
  check('an id with path characters gives 404', r.status === 404);
  r = await raw(srvA, 'HEAD', '/Safecloud/tus/' + '0'.repeat(32), {});
  check('an unknown id gives 404', r.status === 404);
  r = await raw(srvA, 'GET', '/Safecloud/tus/' + url.split('/').pop(), {});
  check('GET is not allowed (405)', r.status === 405);

  // expiry
  r = await raw(srvA, 'POST', '/Safecloud/tus', { 'Upload-Length': '10' });
  const ex = r.headers.location;
  clock += 61000;
  r = await raw(srvA, 'HEAD', ex, {});
  check('an upload past its expiry gives 404', r.status === 404);

  // quota
  clock += 1;
  const made = [];
  for (let i = 0; i < 4; i++) { made.push(await raw(srvA, 'POST', '/Safecloud/tus', { 'Upload-Length': '10' })); }
  check('maxActive limits unfinished uploads (429 on the next)', made.filter(x => x.status === 201).length <= 3 && made.some(x => x.status === 429),
    made.map(x => x.status).join());

  // ════════════════════════════════════════════════════════════════════════
  section('B. restart: staged uploads survive, and an unfinished ingest is re-run');
  const dirB = tmp('b');
  const runs = [];
  const mk = (onComplete) => Tus.create({ dir: dirB, onComplete });
  let tusB = mk(async (info) => { runs.push(info.id); await new Promise(() => {}); });   // never resolves: a crash in the middle
  const appB = express(); appB.use('/Safecloud/tus', (rq, rs, nx) => tusB.handler(rq, rs, nx));
  const srvB = await listen(appB);
  r = await raw(srvB, 'POST', '/Safecloud/tus', { 'Upload-Length': '20' });
  const idB = r.headers.location;
  await raw(srvB, 'PATCH', idB, { 'Content-Type': OFFSET, 'Upload-Offset': '0' }, Buffer.alloc(8, 1));
  const done = await raw(srvB, 'POST', '/Safecloud/tus', { 'Upload-Length': '6' });
  await raw(srvB, 'PATCH', done.headers.location, { 'Content-Type': OFFSET, 'Upload-Offset': '0' }, Buffer.alloc(6, 2));
  await until(() => runs.length === 1);
  tusB.close();
  const rerun = [];
  tusB = mk(async (info) => { rerun.push(info.id); });
  const resumed = tusB.recover();
  r = await raw(srvB, 'HEAD', idB, {});
  check('after a restart HEAD still reports the partial offset', r.status === 200 && r.headers['upload-offset'] === '8');
  r = await raw(srvB, 'PATCH', idB, { 'Content-Type': OFFSET, 'Upload-Offset': '8' }, Buffer.alloc(12, 1));
  check('and the upload can be finished', r.status === 204 && r.headers['upload-offset'] === '20');
  await until(() => rerun.length >= 2);
  check('an upload that was complete but not ingested is ingested again after the restart', resumed === 1 && rerun.includes(done.headers.location.split('/').pop()), 'resumed=' + resumed);
  tusB.close();

  // ════════════════════════════════════════════════════════════════════════
  section('C. Safecloud ingest through the real Jets.listen() and the real tus-js-client');
  const stored = new Map();
  const putCalls = [];
  const configStore = { Safecloud: {
    requirePayment: false, requireGrants: false,
    jet: { privateKey: '0x' + 'ce'.repeat(32) },
    tus: { dir: tmp('c'), batchBytes: 40000 }
  } };
  const appC = express();
  const Q = {
    Config: {
      get: (k, d) => { let o = configStore; for (const x of k) { if (o == null) return d; o = o[x]; } return o === undefined ? d : o; },
      set: (k, v) => { let o = configStore; for (let i = 0; i < k.length - 1; i++) { o[k[i]] = o[k[i]] || {}; o = o[k[i]]; } o[k[k.length - 1]] = v; }
    },
    log: () => {}, extend: Object.assign,
    getObject: (k, f) => { let o = f; for (const x of k) { if (o == null) return undefined; o = o[x]; } return o; },
    makeEventEmitter: (o) => { const ls = {}; o.on = (e, f) => { (ls[e] = ls[e] || []).push(f); }; o.emit = (e, ...a) => { (ls[e] || []).forEach(f => f(...a)); }; },
    listen: () => ({ attached: { express: appC } }),
    require: (n) => { if (n === 'Users') return { Socket: { listen: () => ({ io: { of: () => ({ on: () => {} }) } }) } }; throw new Error('no ' + n); },
    app: { DIR: tmp('app') }, Crypto: { OpenClaim: { EVM: {} } }, Data: {}, Assets: {}, Socket: {}, Safecloud: {}
  };
  const Module = require('module'); const origLoad = Module._load;
  Module._load = function (rq) {
    if (rq === 'Q') return Q;
    if (rq === './Client') return { verifyGrant: async () => true };
    if (rq === './Drops') return { verifyChallengeResponse: () => true };
    if (rq === './JetSwarm') return { init: async () => {}, stats: () => ({ peerCount: 0 }), announceRanges: () => {} };
    return origLoad.apply(this, arguments);
  };
  const Jets = require(path.join(process.cwd(), 'classes/Safecloud/Jets.js'));
  Jets.listen({});
  let dropOk = true;
  Jets.selectDrops = async () => [{ dropId: 'd1' }];
  Jets.callDrop = async (drop, method, p) => {
    if (!dropOk) throw new Error('drop offline');
    putCalls.push({ n: p.chunks.length, first: p.chunks[0].cid });
    p.chunks.forEach(c => stored.set(c.cid, c));
    return { results: p.chunks.map(c => ({ cid: c.cid, stored: true })) };
  };
  const srvC = await listen(appC);
  const endpoint = 'http://127.0.0.1:' + srvC.address().port + '/Safecloud/tus';
  check('the real Jets.listen() mounted /Safecloud/tus', !!Jets.tus);

  // 40 chunks of varying size, so frames are not aligned to anything
  const cts = Array.from({ length: 40 }, (_, i) => crypto.randomBytes(1000 + (i * 977) % 7000));
  const frames = cts.map(frameOf);
  const body = Buffer.concat(frames);
  const cids = frames.map(cidOf);
  const digest = crypto.createHash('sha256').update(cids.join('\n')).digest('hex');
  const metaOf = (extra) => Object.assign({ rootCid: 'broot', chunkCount: String(frames.length), treeN: '2', treeDepth: '6', cidsDigest: digest, tags: JSON.stringify(['t1']) }, extra || {});

  function upload(buf, metadata, opts) {
    return new Promise((resolve, reject) => {
      const u = new tusClient.Upload(buf, Object.assign({ endpoint, metadata, chunkSize: 30000, retryDelays: null,
        onError: reject, onSuccess: () => resolve(u) }, opts || {}));
      u.start();
    });
  }
  async function status(u) { const h = await raw(srvC, 'HEAD', new URL(u.url).pathname, {}); return h; }

  // C1 one shot
  let u = await upload(body, metaOf());
  let st = await until(async () => { const h = await status(u); return h.headers['safecloud-status'] === 'stored' ? h : null; });
  check('a one-shot upload ends in status stored', !!st);
  check('Safecloud-Stored and Total report all 40 chunks', !!st && st.headers['safecloud-stored'] === '40' && st.headers['safecloud-total'] === '40');
  check('all 40 chunks reached the Drop', stored.size === 40);
  check('the Drop received them in batches, not one call', putCalls.length > 1 && putCalls.length < 40, 'calls=' + putCalls.length);
  const sample = stored.get(cids[7]);
  check('a stored chunk carries the ciphertext, iv and tag that were sent',
    sample && Buffer.from(sample.ciphertext, 'base64').equals(frames[7].subarray(16, 16 + cts[7].length)) && Buffer.from(sample.iv, 'base64').equals(frames[7].subarray(4, 16)) && sample.size === cts[7].length);
  check('the tags metadata is attached to every chunk', sample && sample.tags.join() === 't1');
  check('the staged bytes are deleted after a successful ingest', !fs.existsSync(Jets.tus.binPath(new URL(u.url).pathname.split('/').pop())));

  // C2 interrupted and resumed with the real client; compare against C1
  stored.clear(); putCalls.length = 0;
  let firstUrl = null;
  const u1 = new tusClient.Upload(body, { endpoint, metadata: metaOf({ rootCid: 'broot2' }), chunkSize: 20000, retryDelays: null,
    onError: () => {},
    onProgress: (sent) => { if (sent > 90000 && !u1._aborted) { u1._aborted = true; u1.abort(false); } } });
  u1.start();
  await until(() => u1._aborted && u1.url);
  firstUrl = u1.url;
  await sleep(100);
  const mid = await raw(srvC, 'HEAD', new URL(firstUrl).pathname, {});
  const midOffset = Number(mid.headers['upload-offset']);
  check('the interrupted upload is partly staged on the server', midOffset > 0 && midOffset < body.length, 'offset=' + midOffset);
  check('and nothing has been handed to the Drops yet', stored.size === 0 && mid.headers['safecloud-status'] === 'receiving');
  const patchOffsets = [];
  const u2 = await new Promise((resolve, reject) => {
    const x = new tusClient.Upload(body, { endpoint, uploadUrl: firstUrl, chunkSize: 20000, retryDelays: null,
      onError: reject, onSuccess: () => resolve(x),
      onBeforeRequest: (rq) => { if (rq.getMethod() === 'PATCH') patchOffsets.push(Number(rq.getHeader('Upload-Offset'))); } });
    x.start();
  });
  check('the client resumed at the server offset, not at zero', u2.url === firstUrl && patchOffsets[0] === midOffset, 'first PATCH at ' + patchOffsets[0] + ', server had ' + midOffset);
  st = await until(async () => { const h = await status(u2); return h.headers['safecloud-status'] === 'stored' ? h : null; });
  check('the resumed upload ends in status stored', !!st);
  check('the resumed upload stored the same 40 CIDs as the one-shot upload', stored.size === 40 && cids.every(c => stored.has(c)));

  // C3 integrity: a resume whose bytes differ must be refused at ingest
  stored.clear();
  const wrong = Buffer.from(body); wrong[1500] ^= 0xff;
  u = await upload(wrong, metaOf({ rootCid: 'broot3' }));
  st = await until(async () => { const h = await status(u); return ['failed', 'stored'].includes(h.headers['safecloud-status']) ? h : null; });
  check('bytes that do not match cidsDigest are rejected before anything is stored', st && st.headers['safecloud-status'] === 'failed' && stored.size === 0, st && st.headers['safecloud-error']);
  check('the failure reason is reported to the client', st && /cidsDigest/.test(st.headers['safecloud-error'] || ''));

  // C4 a Drop outage fails the ingest; once it is back an empty PATCH re-runs it
  stored.clear(); dropOk = false;
  u = await upload(body, metaOf({ rootCid: 'broot4' }));
  st = await until(async () => { const h = await status(u); return h.headers['safecloud-status'] === 'failed' ? h : null; });
  check('a Drop outage leaves the upload in status failed', !!st);
  check('and the staged bytes are kept for a retry', fs.existsSync(Jets.tus.binPath(new URL(u.url).pathname.split('/').pop())));
  dropOk = true;
  await raw(srvC, 'PATCH', new URL(u.url).pathname, { 'Content-Type': OFFSET, 'Upload-Offset': String(body.length) }, '');
  st = await until(async () => { const h = await status(u); return h.headers['safecloud-status'] === 'stored' ? h : null; });
  check('an empty PATCH re-runs the ingest and it completes', !!st && stored.size === 40);

  // C5 creation-time validation
  r = await raw(srvC, 'POST', '/Safecloud/tus', { 'Upload-Length': String(body.length) });
  check('creation without rootCid is refused', r.status === 400);
  r = await raw(srvC, 'POST', '/Safecloud/tus', { 'Upload-Length': '10', 'Upload-Metadata': meta({ rootCid: 'x', chunkCount: '5' }) });
  check('an Upload-Length too small for chunkCount is refused', r.status === 400);
  r = await raw(srvC, 'POST', '/Safecloud/tus', { 'Upload-Length': String(body.length), 'Upload-Metadata': meta(metaOf({ link: 'track/db' })) });
  check('only the data track is accepted (track/db is refused)', r.status === 400);
  Q.Config.set(['Safecloud', 'requireGrants'], true);
  r = await raw(srvC, 'POST', '/Safecloud/tus', { 'Upload-Length': String(body.length), 'Upload-Metadata': meta(metaOf()) });
  check('with requireGrants set, creation without grants is refused (403)', r.status === 403);
  Q.Config.set(['Safecloud', 'requireGrants'], false);

  // C6 malformed framing
  const bad = Buffer.concat([frames[0], Buffer.from([0, 0, 0, 9, 1, 2, 3])]);
  u = await upload(bad, metaOf({ chunkCount: '2', cidsDigest: '' }));
  st = await until(async () => { const h = await status(u); return h.headers['safecloud-status'] === 'failed' ? h : null; });
  check('a truncated frame fails the ingest with a reason', !!st && /truncated|run/.test(st.headers['safecloud-error'] || ''), st && st.headers['safecloud-error']);

  // C7 payment gate is honoured (the socket path's rule, unchanged)
  Q.Config.set(['Safecloud', 'requirePayment'], true);
  u = await upload(body, metaOf({ rootCid: 'broot7' }));
  st = await until(async () => { const h = await status(u); return h.headers['safecloud-status'] === 'failed' ? h : null; });
  check('with requirePayment set and no payments, the put refuses and the upload fails', !!st && /balance|Payment/i.test(st.headers['safecloud-error'] || ''), st && st.headers['safecloud-error']);
  Q.Config.set(['Safecloud', 'requirePayment'], false);

  // C8 the guard in front of the Jet's routes does not swallow tus
  r = await raw(srvC, 'OPTIONS', '/Safecloud/tus', {});
  check('OPTIONS /Safecloud/tus works behind the Jet portal guard', r.status === 204);

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
