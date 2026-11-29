'use strict';
/**
 * Tests for Safecloud/Keys/Keychain — cross-platform encrypted keychain.
 */

var pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log('  ' + (cond ? '✓' : '✗ FAIL:') + ' ' + name + (!cond && detail ? ' — ' + detail : ''));
}
function section(t) { console.log('\n── ' + t + ' ──'); }

var Keychain = require('../../classes/Safecloud/Keys/Keychain');
var crypto = require('crypto');
var fs = require('fs');
var path = require('path');
var os = require('os');

var tempDir = path.join(os.tmpdir(), 'safecloud-test-keychain-' + process.pid);
fs.mkdirSync(tempDir, { recursive: true });
var testPath = path.join(tempDir, 'keychain.enc');

// Use fast scrypt params for testing
var fastParams = { N: 1024, r: 8, p: 1 };

// ── create ────────────────────────────────────────────────────────────────────

section('create');

var testKey = crypto.randomBytes(32);
var result = Keychain.create('my-passphrase', testKey, { path: testPath, kdfParams: fastParams });
check('create returns path', result && result.path === testPath);
check('file exists after create', fs.existsSync(testPath));

var envelope = JSON.parse(fs.readFileSync(testPath, 'utf8'));
check('envelope has version 1', envelope.version === 1);
check('envelope has kdf scrypt', envelope.kdf === 'scrypt');
check('envelope has kdfParams', !!envelope.kdfParams && !!envelope.kdfParams.salt);
check('envelope has iv', typeof envelope.iv === 'string' && envelope.iv.length === 24);
check('envelope has tag', typeof envelope.tag === 'string' && envelope.tag.length === 32);
check('envelope has encrypted', typeof envelope.encrypted === 'string' && envelope.encrypted.length > 0);

// Reject bad inputs
var threw = false;
try { Keychain.create('', testKey, { path: testPath + '.bad', kdfParams: fastParams }); } catch (e) { threw = true; }
check('rejects empty passphrase', threw);

threw = false;
try { Keychain.create('pass', Buffer.alloc(16), { path: testPath + '.bad', kdfParams: fastParams }); } catch (e) { threw = true; }
check('rejects non-32-byte key', threw);

// ── open ──────────────────────────────────────────────────────────────────────

section('open');

var opened = Keychain.open('my-passphrase', { path: testPath });
check('open returns a Buffer', Buffer.isBuffer(opened));
check('open returns correct key', opened.equals(testKey));

threw = false;
try { Keychain.open('wrong-passphrase', { path: testPath }); } catch (e) { threw = true; }
check('wrong passphrase throws', threw);

threw = false;
try { Keychain.open('anything', { path: testPath + '.nonexistent' }); } catch (e) { threw = true; }
check('missing file throws', threw);

// ── round-trip with different keys ────────────────────────────────────────────

section('round-trip');

var key2 = crypto.randomBytes(32);
var path2 = path.join(tempDir, 'keychain2.enc');
Keychain.create('p@ssw0rd!', key2, { path: path2, kdfParams: fastParams });
var opened2 = Keychain.open('p@ssw0rd!', { path: path2 });
check('round-trip with different key', opened2.equals(key2));

// Unicode passphrase
var key3 = crypto.randomBytes(32);
var path3 = path.join(tempDir, 'keychain3.enc');
Keychain.create('пароль-密码-🔑', key3, { path: path3, kdfParams: fastParams });
var opened3 = Keychain.open('пароль-密码-🔑', { path: path3 });
check('unicode passphrase round-trip', opened3.equals(key3));

// ── changePassphrase ──────────────────────────────────────────────────────────

section('changePassphrase');

var changePath = path.join(tempDir, 'keychain-change.enc');
var changeKey = crypto.randomBytes(32);
Keychain.create('old-pass', changeKey, { path: changePath, kdfParams: fastParams });

Keychain.changePassphrase('old-pass', 'new-pass', { path: changePath, kdfParams: fastParams });

threw = false;
try { Keychain.open('old-pass', { path: changePath }); } catch (e) { threw = true; }
check('old passphrase no longer works', threw);

var afterChange = Keychain.open('new-pass', { path: changePath });
check('new passphrase decrypts correctly', afterChange.equals(changeKey));

// ── exists ────────────────────────────────────────────────────────────────────

section('exists');

check('exists returns true for existing file', Keychain.exists({ path: testPath }));
check('exists returns false for missing file', !Keychain.exists({ path: testPath + '.nope' }));

// ── destroy ───────────────────────────────────────────────────────────────────

section('destroy');

var destroyPath = path.join(tempDir, 'keychain-destroy.enc');
Keychain.create('destroy-me', crypto.randomBytes(32), { path: destroyPath, kdfParams: fastParams });
check('file exists before destroy', fs.existsSync(destroyPath));

Keychain.destroy({ path: destroyPath });
check('file gone after destroy', !fs.existsSync(destroyPath));

// Destroy non-existent file (should not throw)
Keychain.destroy({ path: destroyPath });
check('destroy non-existent is safe', true);

// ── cleanup ───────────────────────────────────────────────────────────────────

var files = fs.readdirSync(tempDir);
files.forEach(function (f) { try { fs.unlinkSync(path.join(tempDir, f)); } catch (e) {} });
try { fs.rmdirSync(tempDir); } catch (e) {}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
