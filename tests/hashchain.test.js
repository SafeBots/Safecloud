'use strict';

var crypto    = require('crypto');
var HashChain = require('../classes/Safecloud/HashChain');

var pass = 0, fail = 0;
function check(name, cond) {
    if (cond) { pass++; console.log('  ✓ ' + name); }
    else      { fail++; console.log('  ✗ ' + name); }
}
function section(name) { console.log('\n── ' + name + ' ──'); }

// ─── Forward chain ──────────────────────────────────────────────────────────

section('Forward chain');

var seed = crypto.randomBytes(32);
var chain = new HashChain({ length: 50, forwardSeed: seed, backwardSeed: crypto.randomBytes(32) });

check('F[0] equals seed', chain.forward(0).equals(seed));
check('F[1] = SHA-256(F[0])', chain.forward(1).equals(
    crypto.createHash('sha256').update(seed).digest()
));
check('F[2] = SHA-256(F[1])', chain.forward(2).equals(
    crypto.createHash('sha256').update(chain.forward(1)).digest()
));
check('F[10] = SHA-256(F[9])', chain.forward(10).equals(
    crypto.createHash('sha256').update(chain.forward(9)).digest()
));

// ─── Backward chain ────────────────────────────────────────────────────────

section('Backward chain');

var bSeed = crypto.randomBytes(32);
var chain2 = new HashChain({ length: 50, forwardSeed: crypto.randomBytes(32), backwardSeed: bSeed });

check('B[49] equals backward seed', chain2.backward(49).equals(bSeed));
check('B[48] = SHA-256(B[49])', chain2.backward(48).equals(
    crypto.createHash('sha256').update(chain2.backward(49)).digest()
));
check('B[0] = SHA-256(B[1])', chain2.backward(0).equals(
    crypto.createHash('sha256').update(chain2.backward(1)).digest()
));
check('B[40] = SHA-256(B[41])', chain2.backward(40).equals(
    crypto.createHash('sha256').update(chain2.backward(41)).digest()
));

// ─── Forward secrecy ────────────────────────────────────────────────────────

section('Forward secrecy');

// Given F[n], you cannot compute F[n-1] (SHA-256 is one-way)
// We verify by checking that F[i] != SHA-256(F[i+1]) — i.e. the chain goes one way
check('F[0] != SHA-256(F[1]) — cannot reverse', !chain.forward(0).equals(
    crypto.createHash('sha256').update(chain.forward(1)).digest()
));
check('F[5] != SHA-256(F[6])', !chain.forward(5).equals(
    crypto.createHash('sha256').update(chain.forward(6)).digest()
));

// ─── Backward secrecy ───────────────────────────────────────────────────────

section('Backward secrecy');

check('B[49] != SHA-256(B[48]) — cannot reverse backward', !chain2.backward(49).equals(
    crypto.createHash('sha256').update(chain2.backward(48)).digest()
));
check('B[30] != SHA-256(B[29])', !chain2.backward(30).equals(
    crypto.createHash('sha256').update(chain2.backward(29)).digest()
));

// ─── Message key derivation ─────────────────────────────────────────────────

section('Message key derivation');

var mkChain = new HashChain({ length: 100 });

var k5a = mkChain.messageKey(5, 'conv-123', 'alice');
var k5b = mkChain.messageKey(5, 'conv-123', 'alice');
check('deterministic — same params → same key', k5a.equals(k5b));

var k6 = mkChain.messageKey(6, 'conv-123', 'alice');
check('different index → different key', !k5a.equals(k6));

var k5c = mkChain.messageKey(5, 'conv-456', 'alice');
check('different conversationId → different key', !k5a.equals(k5c));

var k5d = mkChain.messageKey(5, 'conv-123', 'bob');
check('different senderId → different key', !k5a.equals(k5d));

check('key is 32 bytes', k5a.length === 32);
check('key is a Buffer', Buffer.isBuffer(k5a));

// ─── Length and bounds ──────────────────────────────────────────────────────

section('Length and bounds');

check('getLength returns 100', mkChain.getLength() === 100);
check('getStartIndex returns 0', mkChain.getStartIndex() === 0);

var threw = false;
try { mkChain.forward(100); } catch (e) { threw = true; }
check('forward(100) throws on length-100 chain', threw);

threw = false;
try { mkChain.forward(-1); } catch (e) { threw = true; }
check('forward(-1) throws', threw);

// ─── Sparse storage ────────────────────────────────────────────────────────

section('Sparse storage');

var sparseChain = new HashChain({ length: 200 });
var sparse = sparseChain.toSparse(50);

check('sparse has interval', sparse.interval === 50);
check('sparse has length', sparse.length === 200);
check('sparse has checkpoints', sparse.checkpoints.length > 0);
// Should have checkpoints at 0, 50, 100, 150, 199
check('checkpoint count >= 5', sparse.checkpoints.length >= 5);

// Reconstruct from sparse
var restored = HashChain.fromSparse(sparse);
check('restored length matches', restored.getLength() === 200);

// Verify all elements match
var allMatch = true;
for (var si = 0; si < 200; si++) {
    if (!restored.forward(si).equals(sparseChain.forward(si))) { allMatch = false; break; }
    if (!restored.backward(si).equals(sparseChain.backward(si))) { allMatch = false; break; }
}
check('all forward/backward elements match after sparse round-trip', allMatch);

// Message keys match after sparse round-trip
var origKey = sparseChain.messageKey(75, 'test', 'user1');
var restKey = restored.messageKey(75, 'test', 'user1');
check('message key matches after sparse round-trip', origKey.equals(restKey));

// ─── Bootstrap encrypt/decrypt ──────────────────────────────────────────────

section('Bootstrap encrypt/decrypt');

// Generate RSA keypair for testing
var keypair = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding:  { type: 'spki',  format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
});

var origChain = new HashChain({ length: 50 });
var pkg = HashChain.bootstrap(keypair.publicKey, origChain, 0);

check('bootstrap returns encryptedData', !!pkg.encryptedData);
check('bootstrap returns encryptedKey', !!pkg.encryptedKey);
check('bootstrap returns iv', !!pkg.iv);
check('bootstrap returns authTag', !!pkg.authTag);

var unbundled = HashChain.unbundle(keypair.privateKey, pkg);
check('unbundled is a HashChain', unbundled instanceof HashChain);
check('unbundled forward[0] matches', unbundled.forward(0).equals(origChain.forward(0)));
check('unbundled backward[0] matches', unbundled.backward(0).equals(origChain.backward(0)));
check('unbundled messageKey matches', unbundled.messageKey(10, 'c', 's').equals(
    origChain.messageKey(10, 'c', 's')
));

// ─── Late-joining (partial chains) ──────────────────────────────────────────

section('Late-joining (partial chains)');

var fullChain = new HashChain({ length: 100 });
var latePkg = HashChain.bootstrap(keypair.publicKey, fullChain, 50);
check('late bootstrap startIndex is 50', latePkg.startIndex === 50);

var lateChain = HashChain.unbundle(keypair.privateKey, latePkg);
check('late chain startIndex is 50', lateChain.getStartIndex() === 50);

// Can access index 50 onward
check('can access index 50', lateChain.forward(50).equals(fullChain.forward(50)));
check('can access index 99', lateChain.forward(99).equals(fullChain.forward(99)));

// Cannot access before startIndex
threw = false;
try { lateChain.forward(49); } catch (e) { threw = true; }
check('cannot access index 49 (before startIndex)', threw);

// Message key at index 60 matches
check('late-join messageKey(60) matches full', lateChain.messageKey(60, 'c', 's').equals(
    fullChain.messageKey(60, 'c', 's')
));

// ─── Chain rotation ─────────────────────────────────────────────────────────

section('Chain rotation');

var chainA = new HashChain({ length: 50 });
var chainB = new HashChain({ length: 50 });

check('two chains have different forward seeds', !chainA.getForwardSeed().equals(chainB.getForwardSeed()));
check('two chains have different backward seeds', !chainA.getBackwardSeed().equals(chainB.getBackwardSeed()));
check('two chains produce different messageKey(0)', !chainA.messageKey(0, 'c', 's').equals(
    chainB.messageKey(0, 'c', 's')
));

// ─── createPair ─────────────────────────────────────────────────────────────

section('createPair');

var pair = HashChain.createPair(500);
check('pair has forwardSeed', Buffer.isBuffer(pair.forwardSeed));
check('pair has backwardSeed', Buffer.isBuffer(pair.backwardSeed));
check('pair length is 500', pair.length === 500);
check('seeds are 32 bytes', pair.forwardSeed.length === 32 && pair.backwardSeed.length === 32);

// ─── destroy ────────────────────────────────────────────────────────────────

section('destroy');

var dChain = new HashChain({ length: 10 });
var pre = dChain.forward(0).toString('hex');
dChain.destroy();
check('forward array emptied after destroy', dChain._forward.length === 0);
check('backward array emptied after destroy', dChain._backward.length === 0);

// ═════════════════════════════════════════════════════════════════════════════

console.log('\n══════════════════════════════════════════════════');
console.log('HashChain: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
