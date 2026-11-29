'use strict';
/**
 * Tests for Safecloud/Keys/DeviceCache — platform-native key caching.
 */

var pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log('  ' + (cond ? '✓' : '✗ FAIL:') + ' ' + name + (!cond && detail ? ' — ' + detail : ''));
}
function section(t) { console.log('\n── ' + t + ' ──'); }

var DeviceCache = require('../../classes/Safecloud/Keys/DeviceCache');
var crypto = require('crypto');
var fs = require('fs');
var path = require('path');
var os = require('os');

var tempDir = path.join(os.tmpdir(), 'safecloud-test-devcache-' + process.pid);
fs.mkdirSync(tempDir, { recursive: true });
var cachePath = path.join(tempDir, 'device-cache.enc');

var testKey = crypto.randomBytes(32);

// ── store ─────────────────────────────────────────────────────────────────────

section('store');

var storeResult = DeviceCache.store(testKey, { path: cachePath, autoLockMinutes: 60, label: 'test-device' });
check('store returns path', storeResult && storeResult.path === cachePath);
check('store returns expiresAt', typeof storeResult.expiresAt === 'string');
check('file exists after store', fs.existsSync(cachePath));

var envelope = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
check('envelope has version', envelope.version === 1);
check('envelope has iv', typeof envelope.iv === 'string');
check('envelope has tag', typeof envelope.tag === 'string');
check('envelope has encrypted', typeof envelope.encrypted === 'string');

// Bad inputs
var threw = false;
try { DeviceCache.store(Buffer.alloc(16), { path: cachePath + '.bad' }); } catch (e) { threw = true; }
check('rejects non-32-byte key', threw);

// ── retrieve ──────────────────────────────────────────────────────────────────

section('retrieve');

var retrieved = DeviceCache.retrieve({ path: cachePath });
check('retrieve returns Buffer', Buffer.isBuffer(retrieved));
check('retrieve returns correct key', retrieved.equals(testKey));

// Missing file
var missing = DeviceCache.retrieve({ path: cachePath + '.nope' });
check('retrieve returns null for missing file', missing === null);

// ── isExpired ─────────────────────────────────────────────────────────────────

section('isExpired');

check('cache is not expired immediately', !DeviceCache.isExpired({ path: cachePath }));
check('missing file is "expired"', DeviceCache.isExpired({ path: cachePath + '.nope' }));

// Store with 0-minute auto-lock (expires immediately)
var expiredPath = path.join(tempDir, 'expired-cache.enc');
// We need to manually create an expired cache entry
// Store with 1 minute, then manipulate
DeviceCache.store(testKey, { path: expiredPath, autoLockMinutes: 0.001 }); // ~60ms

// Give it a moment to expire
var start = Date.now();
while (Date.now() - start < 100) { /* busy wait */ }

check('near-zero auto-lock expires quickly', DeviceCache.isExpired({ path: expiredPath }));

// ── clear ─────────────────────────────────────────────────────────────────────

section('clear');

var clearPath = path.join(tempDir, 'clear-cache.enc');
DeviceCache.store(testKey, { path: clearPath, autoLockMinutes: 60 });
check('file exists before clear', fs.existsSync(clearPath));

DeviceCache.clear({ path: clearPath });
check('file gone after clear', !fs.existsSync(clearPath));

var afterClear = DeviceCache.retrieve({ path: clearPath });
check('retrieve returns null after clear', afterClear === null);

// Clear non-existent is safe
DeviceCache.clear({ path: clearPath });
check('clear non-existent is safe', true);

// ── expired key auto-clears on retrieve ───────────────────────────────────────

section('auto-clear on expired retrieve');

var autoPath = path.join(tempDir, 'autoclear-cache.enc');
DeviceCache.store(testKey, { path: autoPath, autoLockMinutes: 0.001 });

start = Date.now();
while (Date.now() - start < 100) { /* busy wait */ }

var expiredRetrieve = DeviceCache.retrieve({ path: autoPath });
check('expired cache returns null on retrieve', expiredRetrieve === null);
check('expired cache file auto-deleted', !fs.existsSync(autoPath));

// ── multiple stores overwrite ─────────────────────────────────────────────────

section('overwrite');

var overPath = path.join(tempDir, 'overwrite-cache.enc');
var key1 = crypto.randomBytes(32);
var key2 = crypto.randomBytes(32);

DeviceCache.store(key1, { path: overPath });
DeviceCache.store(key2, { path: overPath });

var overRetrieved = DeviceCache.retrieve({ path: overPath });
check('overwrite stores latest key', overRetrieved.equals(key2));
check('overwrite does not keep old key', !overRetrieved.equals(key1));

// ── cleanup ───────────────────────────────────────────────────────────────────

var files = fs.readdirSync(tempDir);
files.forEach(function (f) { try { fs.unlinkSync(path.join(tempDir, f)); } catch (e) {} });
try { fs.rmdirSync(tempDir); } catch (e) {}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
