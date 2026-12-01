'use strict';

var EpochBeacon = require('../classes/Safecloud/EpochBeacon');
var crypto = require('crypto');

var passed = 0, failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; process.stdout.write('  \x1b[32m✓\x1b[0m ' + msg + '\n'); }
    else { failed++; process.stdout.write('  \x1b[31m✗\x1b[0m ' + msg + '\n'); }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeJetId() {
    return crypto.randomBytes(16).toString('hex');
}

function makeSecret() {
    return crypto.randomBytes(32);
}

function commitFromSecret(secret) {
    return crypto.createHash('sha256').update(secret).digest('hex');
}

// ─── init ────────────────────────────────────────────────────────────────────
console.log('\n── init ──');

var threw = false;
try { EpochBeacon.init({}); } catch (e) { threw = true; }
assert(threw, 'init without jetId throws');

EpochBeacon.init({ jetId: 'jet-A', networkId: 'test-net' });
assert(true, 'init succeeds with jetId');

var stats = EpochBeacon.stats();
assert(stats.initialized === true, 'stats: initialized');
assert(stats.jetId === 'jet-A', 'stats: jetId');
assert(stats.networkId === 'test-net', 'stats: networkId');
assert(stats.epochCount === 0, 'stats: epochCount = 0');

// ─── startEpoch ──────────────────────────────────────────────────────────────
console.log('\n── startEpoch ──');

var e1 = EpochBeacon.startEpoch(1);
assert(e1.epochNum === 1, 'startEpoch returns epochNum');
assert(typeof e1.commitment === 'string' && e1.commitment.length === 64, 'commitment is 64-char hex');
assert(e1.jetId === 'jet-A', 'commitment carries jetId');

var state1 = EpochBeacon.currentEpoch(1);
assert(state1.phase === 'commit', 'epoch 1 in commit phase');
assert(state1.commitmentCount === 1, 'own commitment recorded');

// Duplicate epoch
threw = false;
try { EpochBeacon.startEpoch(1); } catch (e) { threw = true; }
assert(threw, 'starting same epoch twice throws');

// Non-number epochNum
threw = false;
try { EpochBeacon.startEpoch('two'); } catch (e) { threw = true; }
assert(threw, 'non-number epochNum throws');

// ─── addCommitment ───────────────────────────────────────────────────────────
console.log('\n── addCommitment ──');

var secretB = makeSecret();
var commitB = commitFromSecret(secretB);
var secretC = makeSecret();
var commitC = commitFromSecret(secretC);

var r1 = EpochBeacon.addCommitment(1, 'jet-B', commitB);
assert(r1.accepted === true, 'jet-B commitment accepted');

var r2 = EpochBeacon.addCommitment(1, 'jet-C', commitC);
assert(r2.accepted === true, 'jet-C commitment accepted');

assert(EpochBeacon.currentEpoch(1).commitmentCount === 3, '3 commitments total');

// Duplicate from same jet
var r3 = EpochBeacon.addCommitment(1, 'jet-B', commitB);
assert(r3.accepted === false, 'duplicate commitment rejected');
assert(r3.reason.indexOf('duplicate') !== -1, 'reason mentions duplicate');

// Unknown epoch
var r4 = EpochBeacon.addCommitment(99, 'jet-X', commitB);
assert(r4.accepted === false, 'unknown epoch rejected');

// Missing fields
assert(EpochBeacon.addCommitment(1, null, commitB).accepted === false, 'null jetId rejected');
assert(EpochBeacon.addCommitment(1, 'jet-X', null).accepted === false, 'null commitment rejected');

// Bad commitment format
assert(EpochBeacon.addCommitment(1, 'jet-X', 'short').accepted === false, 'short commitment rejected');

// Wrong phase: start epoch 2 and finalize it to test phase check later
// (we'll test phase rejection after entering reveal)

// ─── enterRevealPhase ────────────────────────────────────────────────────────
console.log('\n── enterRevealPhase ──');

EpochBeacon.enterRevealPhase(1);
assert(EpochBeacon.currentEpoch(1).phase === 'reveal', 'epoch 1 now in reveal phase');

// Can't add commitments in reveal phase
var r5 = EpochBeacon.addCommitment(1, 'jet-D', commitFromSecret(makeSecret()));
assert(r5.accepted === false, 'commitment rejected in reveal phase');
assert(r5.reason === 'not in commit phase', 'reason: not in commit phase');

// Can't enter reveal phase twice
threw = false;
try { EpochBeacon.enterRevealPhase(1); } catch (e) { threw = true; }
assert(threw, 'entering reveal phase twice throws');

// ─── reveal (own) ────────────────────────────────────────────────────────────
console.log('\n── reveal (own) ──');

var myReveal = EpochBeacon.reveal(1);
assert(typeof myReveal === 'string' && myReveal.length === 64, 'own reveal is 64-char hex');

// Verify own reveal matches own commitment
var ownHash = crypto.createHash('sha256').update(Buffer.from(myReveal, 'hex')).digest('hex');
assert(ownHash === e1.commitment, 'own reveal hashes to own commitment');

// Unknown epoch
threw = false;
try { EpochBeacon.reveal(999); } catch (e) { threw = true; }
assert(threw, 'reveal for unknown epoch throws');

// ─── addReveal ───────────────────────────────────────────────────────────────
console.log('\n── addReveal ──');

// Add own reveal
var ar1 = EpochBeacon.addReveal(1, 'jet-A', myReveal);
assert(ar1.accepted === true, 'own reveal accepted');
assert(ar1.verified === true, 'own reveal verified');

// Add jet-B reveal (valid)
var ar2 = EpochBeacon.addReveal(1, 'jet-B', secretB.toString('hex'));
assert(ar2.accepted === true, 'jet-B reveal accepted');
assert(ar2.verified === true, 'jet-B reveal verified');

// Add jet-C reveal (valid)
var ar3 = EpochBeacon.addReveal(1, 'jet-C', secretC.toString('hex'));
assert(ar3.accepted === true, 'jet-C reveal accepted');
assert(ar3.verified === true, 'jet-C reveal verified');

assert(EpochBeacon.currentEpoch(1).revealCount === 3, '3 reveals total');
assert(EpochBeacon.currentEpoch(1).verifiedCount === 3, '3 verified');

// Duplicate reveal
var ar4 = EpochBeacon.addReveal(1, 'jet-B', secretB.toString('hex'));
assert(ar4.accepted === false, 'duplicate reveal rejected');

// Unknown epoch
assert(EpochBeacon.addReveal(99, 'jet-X', 'ab'.repeat(32)).accepted === false, 'reveal for unknown epoch rejected');

// No commitment
assert(EpochBeacon.addReveal(1, 'jet-unknown', 'ab'.repeat(32)).accepted === false, 'reveal without commitment rejected');

// Missing fields
assert(EpochBeacon.addReveal(1, null, 'ab'.repeat(32)).accepted === false, 'null jetId reveal rejected');
assert(EpochBeacon.addReveal(1, 'jet-X', null).accepted === false, 'null secret reveal rejected');

// ─── tampered reveal ─────────────────────────────────────────────────────────
console.log('\n── tampered reveal ──');

EpochBeacon.reset();
EpochBeacon.init({ jetId: 'jet-honest', networkId: 'test-net' });
EpochBeacon.startEpoch(10);

var evilSecret = makeSecret();
var evilCommit = commitFromSecret(evilSecret);
EpochBeacon.addCommitment(10, 'jet-evil', evilCommit);

EpochBeacon.enterRevealPhase(10);

// Reveal a DIFFERENT secret than what was committed
var fakeSecret = makeSecret();
var tr = EpochBeacon.addReveal(10, 'jet-evil', fakeSecret.toString('hex'));
assert(tr.accepted === true, 'tampered reveal accepted (recorded)');
assert(tr.verified === false, 'tampered reveal NOT verified');
assert(tr.reason.indexOf('hash mismatch') !== -1, 'reason: hash mismatch');

// Marked dishonest
assert(EpochBeacon.isDishonest('jet-evil') !== null, 'jet-evil marked dishonest');
assert(EpochBeacon.isDishonest('jet-evil').reason === 'reveal hash mismatch', 'dishonest reason correct');
assert(EpochBeacon.isDishonest('jet-honest') === null, 'jet-honest not marked dishonest');

var dishAll = EpochBeacon.dishonestJets();
assert(dishAll['jet-evil'] !== undefined, 'dishonestJets contains jet-evil');

// ─── finalize ────────────────────────────────────────────────────────────────
console.log('\n── finalize ──');

EpochBeacon.reset();
EpochBeacon.init({ jetId: 'jet-1', networkId: 'test-net' });

var s1 = makeSecret();
var s2 = makeSecret();
var s3 = makeSecret();

var c1 = EpochBeacon.startEpoch(5);
EpochBeacon.addCommitment(5, 'jet-2', commitFromSecret(s2));
EpochBeacon.addCommitment(5, 'jet-3', commitFromSecret(s3));
EpochBeacon.enterRevealPhase(5);

var ownSecret5 = EpochBeacon.reveal(5);
EpochBeacon.addReveal(5, 'jet-1', ownSecret5);
EpochBeacon.addReveal(5, 'jet-2', s2.toString('hex'));
EpochBeacon.addReveal(5, 'jet-3', s3.toString('hex'));

var fin = EpochBeacon.finalize(5);
assert(typeof fin.epochRandomness === 'string' && fin.epochRandomness.length === 64, 'epochRandomness is 64-char hex');
assert(fin.participantCount === 3, '3 participants');
assert(fin.nonParticipants.length === 0, 'no non-participants');
assert(fin.dishonest.length === 0, 'no dishonest');

assert(EpochBeacon.currentEpoch(5).phase === 'finalized', 'epoch finalized');
assert(EpochBeacon.currentEpoch(5).epochRandomness === fin.epochRandomness, 'randomness stored');

// Verify the XOR manually
var ownBuf = Buffer.from(ownSecret5, 'hex');
var xorManual = Buffer.alloc(32, 0);
for (var i = 0; i < 32; i++) { xorManual[i] = ownBuf[i] ^ s2[i] ^ s3[i]; }
assert(fin.epochRandomness === xorManual.toString('hex'), 'XOR matches manual computation');

// Can't finalize again
threw = false;
try { EpochBeacon.finalize(5); } catch (e) { threw = true; }
assert(threw, 'double finalize throws');

// ─── finalize with non-participants ──────────────────────────────────────────
console.log('\n── finalize non-participants ──');

EpochBeacon.reset();
EpochBeacon.init({ jetId: 'jet-A', networkId: 'test-net' });
var sA = EpochBeacon.startEpoch(20);
var sGhost = makeSecret();
EpochBeacon.addCommitment(20, 'jet-ghost', commitFromSecret(sGhost));
EpochBeacon.enterRevealPhase(20);

// Only jet-A reveals, jet-ghost does not
EpochBeacon.addReveal(20, 'jet-A', EpochBeacon.reveal(20));
// jet-ghost does NOT reveal

var finNP = EpochBeacon.finalize(20);
assert(finNP.nonParticipants.length === 1, '1 non-participant');
assert(finNP.nonParticipants[0] === 'jet-ghost', 'jet-ghost is non-participant');
assert(finNP.participantCount === 1, 'only jet-A counted');

// epochRandomness should be just jet-A's secret (XOR with nothing)
var justA = EpochBeacon.reveal(20); // already revealed, but we can call again
assert(finNP.epochRandomness === justA, 'randomness = just jet-A secret (XOR with nothing)');

// ─── finalize with dishonest ─────────────────────────────────────────────────
console.log('\n── finalize dishonest ──');

EpochBeacon.reset();
EpochBeacon.init({ jetId: 'jet-good', networkId: 'test-net' });
var goodStart = EpochBeacon.startEpoch(30);
var badSecret = makeSecret();
EpochBeacon.addCommitment(30, 'jet-bad', commitFromSecret(badSecret));
EpochBeacon.enterRevealPhase(30);
EpochBeacon.addReveal(30, 'jet-good', EpochBeacon.reveal(30));
EpochBeacon.addReveal(30, 'jet-bad', makeSecret().toString('hex')); // wrong secret

var finD = EpochBeacon.finalize(30);
assert(finD.dishonest.length === 1, '1 dishonest');
assert(finD.dishonest[0] === 'jet-bad', 'jet-bad is dishonest');
assert(finD.participantCount === 1, 'only jet-good counted (dishonest excluded)');

// ─── empty epoch ─────────────────────────────────────────────────────────────
console.log('\n── empty epoch ──');

EpochBeacon.reset();
EpochBeacon.init({ jetId: 'jet-alone', networkId: 'test-net' });
EpochBeacon.startEpoch(40);
EpochBeacon.enterRevealPhase(40);
// No reveals at all — jet-alone committed but doesn't reveal either
var finEmpty = EpochBeacon.finalize(40);
assert(finEmpty.participantCount === 0, 'empty epoch: 0 participants');
assert(finEmpty.epochRandomness === '0'.repeat(64), 'empty epoch: randomness is all zeros');
assert(finEmpty.nonParticipants.length === 1, 'jet-alone is non-participant');

// ─── computeNodeId ───────────────────────────────────────────────────────────
console.log('\n── computeNodeId ──');

EpochBeacon.reset();
EpochBeacon.init({ jetId: 'jet-node', networkId: 'test-net' });
var nodeStart = EpochBeacon.startEpoch(50);
EpochBeacon.enterRevealPhase(50);
EpochBeacon.addReveal(50, 'jet-node', EpochBeacon.reveal(50));
EpochBeacon.finalize(50);

var noiseKey = crypto.randomBytes(32);
var nodeId = EpochBeacon.computeNodeId(50, noiseKey, 'test-net');
assert(typeof nodeId === 'string' && nodeId.length === 64, 'nodeId is 64-char hex');

// Same inputs → same output
var nodeId2 = EpochBeacon.computeNodeId(50, noiseKey, 'test-net');
assert(nodeId === nodeId2, 'deterministic nodeId');

// Different key → different output
var otherKey = crypto.randomBytes(32);
var nodeId3 = EpochBeacon.computeNodeId(50, otherKey, 'test-net');
assert(nodeId3 !== nodeId, 'different key → different nodeId');

// Hex string key works same as Buffer
var nodeId4 = EpochBeacon.computeNodeId(50, noiseKey.toString('hex'), 'test-net');
assert(nodeId4 === nodeId, 'hex string key same as Buffer');

// Not finalized → error
EpochBeacon.startEpoch(51);
threw = false;
try { EpochBeacon.computeNodeId(51, noiseKey); } catch (e) { threw = true; }
assert(threw, 'computeNodeId before finalize throws');

// ─── epochProof ──────────────────────────────────────────────────────────────
console.log('\n── epochProof ──');

var proof = EpochBeacon.epochProof(50);
assert(proof.epochNum === 50, 'proof has epochNum');
assert(typeof proof.epochRandomness === 'string', 'proof has epochRandomness');
assert(Array.isArray(proof.commitments), 'proof has commitments array');
assert(Array.isArray(proof.reveals), 'proof has reveals array');
assert(proof.commitments.length >= 1, 'at least 1 commitment');
assert(proof.reveals.length >= 1, 'at least 1 reveal');
assert(proof.networkId === 'test-net', 'proof has networkId');

// Commitments are sorted by jetId
if (proof.commitments.length > 1) {
    assert(proof.commitments[0].jetId < proof.commitments[1].jetId, 'commitments sorted');
}

// Not finalized → error
threw = false;
try { EpochBeacon.epochProof(51); } catch (e) { threw = true; }
assert(threw, 'epochProof before finalize throws');

// ─── verifyEpochProof ────────────────────────────────────────────────────────
console.log('\n── verifyEpochProof ──');

var vr = EpochBeacon.verifyEpochProof(proof);
assert(vr.valid === true, 'valid proof verifies');
assert(vr.reason === null, 'no reason on valid');

// Verify with noiseKey → get nodeId
var vrNode = EpochBeacon.verifyEpochProof(proof, noiseKey, 'test-net');
assert(vrNode.valid === true, 'proof with key verifies');
assert(vrNode.nodeId === nodeId, 'derived nodeId matches');

// Tamper: change epochRandomness
var tamperedProof = JSON.parse(JSON.stringify(proof));
tamperedProof.epochRandomness = crypto.randomBytes(32).toString('hex');
var vrt = EpochBeacon.verifyEpochProof(tamperedProof);
assert(vrt.valid === false, 'tampered randomness fails');
assert(vrt.reason.indexOf('does not match') !== -1, 'reason: does not match');

// Tamper: change a reveal secret
var tamperedProof2 = JSON.parse(JSON.stringify(proof));
if (tamperedProof2.reveals.length > 0) {
    tamperedProof2.reveals[0].secret = crypto.randomBytes(32).toString('hex');
}
var vrt2 = EpochBeacon.verifyEpochProof(tamperedProof2);
assert(vrt2.valid === false, 'tampered reveal secret fails');

// Tamper: remove a commitment
var tamperedProof3 = JSON.parse(JSON.stringify(proof));
tamperedProof3.commitments = [];
var vrt3 = EpochBeacon.verifyEpochProof(tamperedProof3);
assert(vrt3.valid === false, 'removed commitments fails (reveal without commitment)');

// Null proof
assert(EpochBeacon.verifyEpochProof(null).valid === false, 'null proof fails');

// Missing fields
assert(EpochBeacon.verifyEpochProof({}).valid === false, 'empty proof fails');
assert(EpochBeacon.verifyEpochProof({ commitments: [], reveals: [] }).valid === false, 'proof without randomness fails');

// ─── multi-Jet full lifecycle ────────────────────────────────────────────────
console.log('\n── multi-Jet lifecycle ──');

// Simulate 5 Jets doing a full epoch
EpochBeacon.reset();
var jets = [];
var secrets = [];
for (var j = 0; j < 5; j++) {
    jets.push('jet-' + j);
    secrets.push(makeSecret());
}

EpochBeacon.init({ jetId: jets[0], networkId: 'multi-net' });
var multi = EpochBeacon.startEpoch(100);

// All others commit
for (var jc = 1; jc < 5; jc++) {
    EpochBeacon.addCommitment(100, jets[jc], commitFromSecret(secrets[jc]));
}
assert(EpochBeacon.currentEpoch(100).commitmentCount === 5, '5 commitments in multi-Jet');

EpochBeacon.enterRevealPhase(100);

// All reveal
EpochBeacon.addReveal(100, jets[0], EpochBeacon.reveal(100));
for (var jr = 1; jr < 5; jr++) {
    EpochBeacon.addReveal(100, jets[jr], secrets[jr].toString('hex'));
}
assert(EpochBeacon.currentEpoch(100).verifiedCount === 5, '5 verified reveals');

var multiResult = EpochBeacon.finalize(100);
assert(multiResult.participantCount === 5, '5 participants finalized');

// Each Jet gets a unique nodeId
var noiseKeys = [];
var nodeIds = {};
for (var jn = 0; jn < 5; jn++) {
    noiseKeys.push(crypto.randomBytes(32));
    var nid = EpochBeacon.computeNodeId(100, noiseKeys[jn], 'multi-net');
    assert(!nodeIds[nid], 'jet-' + jn + ' has unique nodeId');
    nodeIds[nid] = true;
}

// Proof verifies
var multiProof = EpochBeacon.epochProof(100);
var multiVerify = EpochBeacon.verifyEpochProof(multiProof);
assert(multiVerify.valid === true, 'multi-Jet proof verifies');

// ─── currentEpoch for unknown ────────────────────────────────────────────────
console.log('\n── edge cases ──');

assert(EpochBeacon.currentEpoch(9999) === null, 'unknown epoch returns null');

// Stats after multiple epochs
var s = EpochBeacon.stats();
assert(s.epochCount >= 1, 'stats shows epochs');
assert(s.jetId === jets[0], 'stats jetId correct');

// Reset
EpochBeacon.reset();
assert(EpochBeacon.stats().initialized === false, 'reset clears state');
assert(EpochBeacon.stats().epochCount === 0, 'reset clears epochs');

console.log('\n' + '='.repeat(50));
console.log('EpochBeacon: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed > 0 ? 1 : 0);
