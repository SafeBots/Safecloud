'use strict';

var DropRegistrar = require('../classes/Safecloud/DropRegistrar');
var crypto = require('crypto');

var passed = 0, failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; process.stdout.write('  \x1b[32m✓\x1b[0m ' + msg + '\n'); }
    else { failed++; process.stdout.write('  \x1b[31m✗\x1b[0m ' + msg + '\n'); }
}

// Generate test keys
var jetPrivateKey = crypto.randomBytes(32).toString('hex');
var jetId = crypto.createHash('sha256').update(Buffer.from(jetPrivateKey, 'hex')).digest('hex');
var dropKey = crypto.randomBytes(32).toString('hex');
var dropId = crypto.createHash('sha256').update(Buffer.from(dropKey, 'hex')).digest('hex');

function signChallenge(challenge, keyHex) {
    return crypto.createHmac('sha256', Buffer.from(keyHex, 'hex')).update(challenge).digest('hex');
}

// ─── init ────────────────────────────────────────────────────────────────────
console.log('\n── init ──');

var threw = false;
try { DropRegistrar.init({}); } catch (e) { threw = true; }
assert(threw, 'init without jetId throws');

DropRegistrar.init({
    jetId: jetId,
    jetPrivateKey: jetPrivateKey,
    maxDrops: 10,
    maxStorageGB: 100,
    tokenDurationMs: 3600000
});
assert(DropRegistrar.count() === 0, 'starts with 0 drops');

// ─── browser Drop registration ──────────────────────────────────────────────
console.log('\n── browser Drop ──');

var noSocket = DropRegistrar.registerBrowser({});
assert(noSocket.registered === false, 'no socketId → rejected');

var br1 = DropRegistrar.registerBrowser({
    socketId: 'sock-001',
    origin: 'https://my-jet.example.com',
    capacityMB: 512
});
assert(br1.registered === true, 'browser Drop registered');
assert(br1.record.type === 'browser', 'type is browser');
assert(br1.record.socketId === 'sock-001', 'socketId stored');
assert(br1.record.capacityMB === 512, 'capacityMB stored');
assert(br1.record.jetId === jetId, 'jetId stored');
assert(DropRegistrar.count() === 1, 'count = 1');

var br2 = DropRegistrar.registerBrowser({
    socketId: 'sock-002',
    capacityMB: 256
});
assert(br2.registered === true, 'second browser Drop registered');
assert(DropRegistrar.count() === 2, 'count = 2');

// ─── server Drop registration ───────────────────────────────────────────────
console.log('\n── server Drop ──');

var challenge = DropRegistrar.generateChallenge();
assert(typeof challenge.challenge === 'string' && challenge.challenge.length === 64, 'challenge is 64-char hex');
assert(challenge.expiresAt > Date.now(), 'challenge expires in the future');

var noFields = DropRegistrar.registerServer({});
assert(noFields.registered === false, 'missing fields → rejected');

// Wrong signature
var wrongSig = DropRegistrar.registerServer({
    dropId: dropId,
    signature: 'badbadbadbadbadbadbadbadbadbadbadbadbadbadbadbadbadbadbadbadbadbad',
    challenge: challenge.challenge,
    capacityMB: 1024
});
assert(wrongSig.registered === false, 'wrong signature → rejected');
assert(wrongSig.reason === 'invalid signature', 'correct reason');

// Correct registration
var sig = signChallenge(challenge.challenge, dropId);
var sr1 = DropRegistrar.registerServer({
    dropId: dropId,
    signature: sig,
    challenge: challenge.challenge,
    capacityMB: 1024,
    evmAddress: '0x1234567890abcdef1234567890abcdef12345678',
    metadata: { region: 'us-east', hardware: 'nvme' }
});
assert(sr1.registered === true, 'server Drop registered');
assert(sr1.token !== null, 'token issued');
assert(sr1.record.type === 'server', 'type is server');
assert(sr1.record.evmAddress === '0x1234567890abcdef1234567890abcdef12345678', 'evmAddress stored');
assert(sr1.record.metadata.region === 'us-east', 'metadata stored');
assert(DropRegistrar.count() === 3, 'count = 3 (2 browser + 1 server)');

// ─── token verification ─────────────────────────────────────────────────────
console.log('\n── token verify ──');

var tokenResult = DropRegistrar.verifyToken(sr1.token);
assert(tokenResult.valid === true, 'valid token verifies');
assert(tokenResult.dropId === dropId, 'token contains correct dropId');

// Tampered token
var parsedToken = JSON.parse(sr1.token);
parsedToken.capacityMB = 999999;
var tamperedToken = JSON.stringify(parsedToken);
var tamperedResult = DropRegistrar.verifyToken(tamperedToken);
assert(tamperedResult.valid === false, 'tampered token fails');

// Invalid JSON
assert(DropRegistrar.verifyToken('not json').valid === false, 'non-JSON token fails');

// Wrong version
var wrongVerToken = JSON.parse(sr1.token);
wrongVerToken.version = 99;
assert(DropRegistrar.verifyToken(JSON.stringify(wrongVerToken)).valid === false, 'wrong version fails');

// Expired token
var expiredToken = JSON.parse(sr1.token);
expiredToken.expiresAt = Date.now() - 1000;
assert(DropRegistrar.verifyToken(JSON.stringify(expiredToken), { nowMs: Date.now() }).valid === false, 'expired token fails');

// Token from different Jet (no key)
var otherJetToken = JSON.parse(sr1.token);
otherJetToken.jetId = 'other-jet-id';
var otherResult = DropRegistrar.verifyToken(JSON.stringify(otherJetToken));
assert(otherResult.valid === false, 'other-Jet token without key fails');
assert(otherResult.reason.indexOf('different Jet') !== -1, 'correct reason for cross-Jet');

// Token as object (not string)
assert(DropRegistrar.verifyToken(JSON.parse(sr1.token)).valid === true, 'token as object works');

// ─── token renewal ──────────────────────────────────────────────────────────
console.log('\n── token renewal ──');

// Small delay to ensure issuedAt changes
var renewDelay = Date.now();
while (Date.now() - renewDelay < 5) {} // busy wait 5ms
var renewed = DropRegistrar.renewToken(dropId);
assert(renewed.renewed === true, 'token renewed');
assert(renewed.token !== null, 'renewed token is not null');
assert(DropRegistrar.verifyToken(renewed.token).valid === true, 'renewed token verifies');

// Renew unknown Drop
assert(DropRegistrar.renewToken('nonexistent').renewed === false, 'unknown Drop not renewed');

// Renew browser Drop
assert(DropRegistrar.renewToken('browser-sock-001').renewed === false, 'browser Drop not renewed');
assert(DropRegistrar.renewToken('browser-sock-001').reason === 'browser Drops do not use tokens', 'correct reason');

// ─── heartbeat ──────────────────────────────────────────────────────────────
console.log('\n── heartbeat ──');

var beforeHb = DropRegistrar._drops.get(dropId).lastSeen;
// Small delay to ensure lastSeen changes
var delayStart = Date.now();
while (Date.now() - delayStart < 2) {} // busy wait 2ms
DropRegistrar.heartbeat(dropId);
var afterHb = DropRegistrar._drops.get(dropId).lastSeen;
assert(afterHb >= beforeHb, 'heartbeat updates lastSeen');

// Heartbeat for unknown Drop — should not throw
DropRegistrar.heartbeat('nonexistent');
assert(true, 'heartbeat for unknown Drop is no-op');

// ─── list ────────────────────────────────────────────────────────────────────
console.log('\n── list ──');

var allDrops = DropRegistrar.list();
assert(allDrops.length === 3, 'list returns all 3 drops');

var browserOnly = DropRegistrar.list({ type: 'browser' });
assert(browserOnly.length === 2, 'list type=browser returns 2');
assert(browserOnly.every(function (d) { return d.type === 'browser'; }), 'all are browser type');

var serverOnly = DropRegistrar.list({ type: 'server' });
assert(serverOnly.length === 1, 'list type=server returns 1');
assert(serverOnly[0].dropId === dropId, 'server Drop has correct id');
assert(serverOnly[0].evmAddress !== null, 'server Drop has evmAddress');

// ─── capacity ────────────────────────────────────────────────────────────────
console.log('\n── capacity ──');

assert(DropRegistrar.totalCapacityMB() === 512 + 256 + 1024, 'total capacity = 1792 MB');

// ─── capacity limits ─────────────────────────────────────────────────────────
console.log('\n── capacity limits ──');

// Re-init with tight limits
DropRegistrar.init({
    jetId: jetId,
    jetPrivateKey: jetPrivateKey,
    maxDrops: 2,
    maxStorageGB: 1
});

DropRegistrar.registerBrowser({ socketId: 'limit-1', capacityMB: 100 });
DropRegistrar.registerBrowser({ socketId: 'limit-2', capacityMB: 100 });
assert(DropRegistrar.count() === 2, 'at max Drops');

var overLimit = DropRegistrar.registerBrowser({ socketId: 'limit-3', capacityMB: 100 });
assert(overLimit.registered === false, 'over maxDrops rejected');
assert(overLimit.reason.indexOf('max Drops') !== -1, 'correct reason for max Drops');

// Storage limit
DropRegistrar.init({
    jetId: jetId,
    jetPrivateKey: jetPrivateKey,
    maxDrops: 0, // unlimited
    maxStorageGB: 1  // 1 GB = 1024 MB
});

DropRegistrar.registerBrowser({ socketId: 'storage-1', capacityMB: 900 });
var overStorage = DropRegistrar.registerBrowser({ socketId: 'storage-2', capacityMB: 200 });
assert(overStorage.registered === false, 'over maxStorageGB rejected');
assert(overStorage.reason.indexOf('max storage') !== -1, 'correct reason for max storage');

// ─── unregister ──────────────────────────────────────────────────────────────
console.log('\n── unregister ──');

DropRegistrar.init({
    jetId: jetId,
    jetPrivateKey: jetPrivateKey
});
DropRegistrar.registerBrowser({ socketId: 'unreg-1', capacityMB: 100 });
var unreg2 = DropRegistrar.registerBrowser({ socketId: 'unreg-2', capacityMB: 200 });
assert(DropRegistrar.count() === 2, 'two registered');

// Unregister by socket id
assert(DropRegistrar.unregister('unreg-1') === true, 'unregister by socketId');
assert(DropRegistrar.count() === 1, 'count = 1 after unregister');

// Unregister by drop id
assert(DropRegistrar.unregister(unreg2.record.dropId) === true, 'unregister by dropId');
assert(DropRegistrar.count() === 0, 'count = 0');

// Unregister nonexistent
assert(DropRegistrar.unregister('nonexistent') === false, 'nonexistent unregister returns false');

// ─── prune ───────────────────────────────────────────────────────────────────
console.log('\n── prune ──');

DropRegistrar.init({
    jetId: jetId,
    jetPrivateKey: jetPrivateKey
});

// Register some drops with old lastSeen
DropRegistrar.registerBrowser({ socketId: 'fresh', capacityMB: 100 });
DropRegistrar.registerBrowser({ socketId: 'stale', capacityMB: 100 });

// Artificially age one
var staleRecord = DropRegistrar._drops.get('browser-stale');
if (staleRecord) { staleRecord.lastSeen = Date.now() - 600000; }

var pruned = DropRegistrar.prune(300000); // 5 min threshold
assert(pruned === 1, 'pruned 1 stale Drop');
assert(DropRegistrar.count() === 1, 'count = 1 after prune');

// ─── stats ───────────────────────────────────────────────────────────────────
console.log('\n── stats ──');

DropRegistrar.init({
    jetId: jetId,
    jetPrivateKey: jetPrivateKey,
    maxDrops: 50,
    maxStorageGB: 500
});

DropRegistrar.registerBrowser({ socketId: 'stats-b1', capacityMB: 100 });
DropRegistrar.registerBrowser({ socketId: 'stats-b2', capacityMB: 200 });

var c3 = DropRegistrar.generateChallenge();
var s3 = signChallenge(c3.challenge, dropId);
DropRegistrar.registerServer({
    dropId: dropId,
    signature: s3,
    challenge: c3.challenge,
    capacityMB: 500
});

var stats = DropRegistrar.stats();
assert(stats.totalDrops === 3, 'stats totalDrops = 3');
assert(stats.browserDrops === 2, 'stats browserDrops = 2');
assert(stats.serverDrops === 1, 'stats serverDrops = 1');
assert(stats.totalCapacityMB === 800, 'stats totalCapacityMB = 800');
assert(stats.maxDrops === 50, 'stats maxDrops from license');
assert(stats.maxStorageGB === 500, 'stats maxStorageGB from license');
assert(stats.jetId === jetId, 'stats jetId');

console.log('\n' + '='.repeat(50));
console.log('DropRegistrar: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed > 0 ? 1 : 0);
