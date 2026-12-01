'use strict';

var GroupEpoch = require('../classes/Safecloud/GroupEpoch');

var passed = 0, failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; process.stdout.write('  \x1b[32m✓\x1b[0m ' + msg + '\n'); }
    else { failed++; process.stdout.write('  \x1b[31m✗\x1b[0m ' + msg + '\n'); }
}

function throws(fn, msg) {
    try { fn(); assert(false, msg); }
    catch (e) { assert(true, msg); }
}

// ─── Test keys ───────────────────────────────────────────────────────────────
var ALICE   = 'aaaa1111aaaa1111aaaa1111aaaa1111';
var BOB     = 'bbbb2222bbbb2222bbbb2222bbbb2222';
var CAROL   = 'cccc3333cccc3333cccc3333cccc3333';
var DAVE    = 'dddd4444dddd4444dddd4444dddd4444';
var EVE     = 'eeee5555eeee5555eeee5555eeee5555';
var FRANK   = 'ffff6666ffff6666ffff6666ffff6666';
var GRACE   = '7777888877778888777788887777aaaa';
var OUTSIDER = '00000000000000000000000000000000';

// ─── 1. supermajority calculation ────────────────────────────────────────────
console.log('\n── supermajority calculation ──');

function makeSuperTest(adminKeys) {
    var admins = adminKeys.map(function (k) { return { pubKey: k, name: 'n' }; });
    var e = new GroupEpoch({ governanceModel: 'quorum', admins: admins, threshold: 1 });
    return e.getGovernance().supermajority();
}

assert(makeSuperTest([ALICE, BOB, CAROL]) === 2, '3 admins → supermajority 2');
assert(makeSuperTest([ALICE, BOB, CAROL, DAVE, EVE]) === 4, '5 admins → supermajority 4');
assert(makeSuperTest([ALICE, BOB]) === 2, '2 admins → supermajority 2');
assert(makeSuperTest([ALICE]) === 1, '1 admin → supermajority 1');
assert(makeSuperTest([ALICE, BOB, CAROL, DAVE, EVE, FRANK, GRACE]) === 5, '7 admins → supermajority 5');
assert(makeSuperTest([ALICE, BOB, CAROL, DAVE]) === 3, '4 admins → supermajority 3');
assert(makeSuperTest([ALICE, BOB, CAROL, DAVE, EVE, FRANK]) === 4, '6 admins → supermajority 4');

// ─── 2. proposeAddAdmin ─────────────────────────────────────────────────────
console.log('\n── proposeAddAdmin ──');

var epoch3 = new GroupEpoch({
    governanceModel: 'quorum',
    admins: [
        { pubKey: ALICE, name: 'Alice' },
        { pubKey: BOB, name: 'Bob' },
        { pubKey: CAROL, name: 'Carol' }
    ],
    threshold: 2
});
var gov3 = epoch3.getGovernance();

var addId = gov3.proposeAddAdmin(ALICE, DAVE, 'Dave');
assert(typeof addId === 'string' && addId.length === 32, 'proposeAddAdmin returns 32-char hex id');

throws(function () { gov3.proposeAddAdmin(OUTSIDER, EVE, 'Eve'); }, 'non-admin proposer throws');
throws(function () { gov3.proposeAddAdmin(ALICE, BOB, 'Bob'); }, 'already-admin target throws');

// ─── 3. signKeyChange for add ────────────────────────────────────────────────
console.log('\n── signKeyChange for add ──');

var epoch3b = new GroupEpoch({
    governanceModel: 'quorum',
    admins: [
        { pubKey: ALICE, name: 'Alice' },
        { pubKey: BOB, name: 'Bob' },
        { pubKey: CAROL, name: 'Carol' }
    ],
    threshold: 2
});
var gov3b = epoch3b.getGovernance();
var addId2 = gov3b.proposeAddAdmin(ALICE, DAVE, 'Dave');
// ALICE already signed by proposing
assert(gov3b.canApplyKeyChange(addId2) === false, '1 of 2 needed → not ready');

var sigCount = gov3b.signKeyChange(addId2, BOB);
assert(sigCount === 2, 'BOB signs → count = 2');

// Duplicate signature ignored
var sigCount2 = gov3b.signKeyChange(addId2, BOB);
assert(sigCount2 === 2, 'duplicate BOB sign → still 2');

// CAROL can also sign
var sigCount3 = gov3b.signKeyChange(addId2, CAROL);
assert(sigCount3 === 3, 'CAROL signs → count = 3');

throws(function () { gov3b.signKeyChange(addId2, OUTSIDER); }, 'non-admin signer throws');
throws(function () { gov3b.signKeyChange('nonexistent', ALICE); }, 'unknown proposal throws');

// ─── 4. canApplyKeyChange + applyKeyChange for add ───────────────────────────
console.log('\n── apply add ──');

assert(gov3b.canApplyKeyChange(addId2) === true, 'supermajority reached → canApply true');

var addResult = gov3b.applyKeyChange(addId2);
assert(addResult.applied === true, 'applied = true');
assert(addResult.action === 'add', 'action = add');
assert(addResult.pubKey === DAVE, 'pubKey = DAVE');
assert(typeof addResult.probationUntil === 'number', 'probationUntil is a number');
assert(addResult.probationUntil > Date.now(), 'probationUntil is in the future');

assert(gov3b.isAdmin(DAVE) === true, 'DAVE is now an admin');
assert(gov3b.admins.length === 4, 'admin count = 4');

// Proposal is consumed
assert(gov3b.canApplyKeyChange(addId2) === false, 'proposal consumed after apply');

// Not-ready apply returns applied: false
var epoch3c = new GroupEpoch({
    governanceModel: 'quorum',
    admins: [{ pubKey: ALICE, name: 'Alice' }, { pubKey: BOB, name: 'Bob' }, { pubKey: CAROL, name: 'Carol' }],
    threshold: 2
});
var gov3c = epoch3c.getGovernance();
var notReadyId = gov3c.proposeAddAdmin(ALICE, FRANK, 'Frank');
var notReadyResult = gov3c.applyKeyChange(notReadyId);
assert(notReadyResult.applied === false, 'not-ready apply returns applied: false');

// ─── 5. Probation enforcement ────────────────────────────────────────────────
console.log('\n── probation enforcement ──');

// DAVE was just added with probation — test he can't do sensitive things
assert(gov3b.isFullAdmin(DAVE) === false, 'DAVE is NOT a full admin (in probation)');
assert(gov3b.isFullAdmin(ALICE) === true, 'ALICE IS a full admin');

throws(function () { gov3b.requestTransition(DAVE, 'test'); }, 'probationary admin cannot requestTransition');

// Create a transition from ALICE, then try to have DAVE sign it
var txId = gov3b.requestTransition(ALICE, 'test transition');
throws(function () { gov3b.signTransition(txId, DAVE); }, 'probationary admin cannot signTransition');

// DAVE cannot propose removals
throws(function () { gov3b.proposeRemoveAdmin(DAVE, BOB); }, 'probationary admin cannot proposeRemoveAdmin');

// DAVE cannot approve removals
var remPropId = gov3b.proposeRemoveAdmin(ALICE, BOB);
throws(function () { gov3b.signKeyChange(remPropId, DAVE); }, 'probationary admin cannot sign removal');

// But DAVE CAN sign an add proposal (non-sensitive)
var addProp2 = gov3b.proposeAddAdmin(ALICE, EVE, 'Eve');
var daveSignCount = gov3b.signKeyChange(addProp2, DAVE);
assert(daveSignCount === 2, 'probationary admin CAN sign add proposals');

// ─── 6. Probation expiry ─────────────────────────────────────────────────────
console.log('\n── probation expiry ──');

// Manually expire DAVE's probation
for (var ai = 0; ai < gov3b.admins.length; ai++) {
    if (gov3b.admins[ai].pubKey === DAVE) {
        gov3b.admins[ai].probationUntil = Date.now() - 1;
    }
}

assert(gov3b.isFullAdmin(DAVE) === true, 'DAVE is full admin after probation expires');

// Now DAVE can requestTransition
var txId2 = gov3b.requestTransition(DAVE, 'dave transition');
assert(typeof txId2 === 'string', 'DAVE can requestTransition after probation');

// And sign transitions
gov3b.signTransition(txId2, ALICE);
assert(gov3b.canTransition(txId2) === true, 'transition has enough signatures');

// ─── 7. proposeRemoveAdmin ───────────────────────────────────────────────────
console.log('\n── proposeRemoveAdmin ──');

var epoch4 = new GroupEpoch({
    governanceModel: 'quorum',
    admins: [
        { pubKey: ALICE, name: 'Alice' },
        { pubKey: BOB, name: 'Bob' },
        { pubKey: CAROL, name: 'Carol' },
        { pubKey: DAVE, name: 'Dave' }
    ],
    threshold: 2
});
var gov4 = epoch4.getGovernance();

var remId = gov4.proposeRemoveAdmin(ALICE, DAVE);
assert(typeof remId === 'string' && remId.length === 32, 'proposeRemoveAdmin returns id');

throws(function () { gov4.proposeRemoveAdmin(ALICE, ALICE); }, 'cannot propose removing yourself');
throws(function () { gov4.proposeRemoveAdmin(OUTSIDER, BOB); }, 'non-admin cannot propose removal');
throws(function () { gov4.proposeRemoveAdmin(ALICE, OUTSIDER); }, 'target must be an admin');

// Probationary admin cannot propose removal
var epoch4b = new GroupEpoch({
    governanceModel: 'quorum',
    admins: [
        { pubKey: ALICE, name: 'Alice' },
        { pubKey: BOB, name: 'Bob' },
        { pubKey: CAROL, name: 'Carol' }
    ],
    threshold: 2
});
var gov4b = epoch4b.getGovernance();
var addProbId = gov4b.proposeAddAdmin(ALICE, FRANK, 'Frank');
gov4b.signKeyChange(addProbId, BOB);
gov4b.applyKeyChange(addProbId);
throws(function () { gov4b.proposeRemoveAdmin(FRANK, CAROL); }, 'probationary admin cannot propose removal');

// ─── 8. signKeyChange for remove ─────────────────────────────────────────────
console.log('\n── signKeyChange for remove ──');

var sc = gov4.signKeyChange(remId, BOB);
assert(sc === 2, 'BOB signs removal → count = 2');

// Target cannot sign own removal
throws(function () { gov4.signKeyChange(remId, DAVE); }, 'target cannot approve own removal');

// ─── 9. canApplyKeyChange for remove ─────────────────────────────────────────
console.log('\n── canApply remove ──');

// 4 admins, removing DAVE, eligible = 3 (ALICE, BOB, CAROL), supermajority of 3 = 2
// ALICE (proposer) + BOB signed = 2 → should be enough
assert(gov4.canApplyKeyChange(remId) === true, 'supermajority of eligible → canApply true');

// ─── 10. applyKeyChange for remove ───────────────────────────────────────────
console.log('\n── apply remove ──');

var remResult = gov4.applyKeyChange(remId);
assert(remResult.applied === true, 'removal applied');
assert(remResult.action === 'remove', 'action = remove');
assert(remResult.pubKey === DAVE, 'removed DAVE');
assert(gov4.isAdmin(DAVE) === false, 'DAVE no longer admin');
assert(gov4.admins.length === 3, 'admin count = 3');

// ─── Threshold auto-adjust ───────────────────────────────────────────────────
console.log('\n── threshold auto-adjust ──');

var epoch2high = new GroupEpoch({
    governanceModel: 'quorum',
    admins: [
        { pubKey: ALICE, name: 'Alice' },
        { pubKey: BOB, name: 'Bob' },
        { pubKey: CAROL, name: 'Carol' }
    ],
    threshold: 3
});
var gov2h = epoch2high.getGovernance();
assert(gov2h.threshold === 3, 'threshold starts at 3');

// Remove BOB
var remBob = gov2h.proposeRemoveAdmin(ALICE, BOB);
gov2h.signKeyChange(remBob, CAROL);
gov2h.applyKeyChange(remBob);
assert(gov2h.admins.length === 2, '2 admins after removal');
assert(gov2h.threshold === 2, 'threshold auto-adjusted to 2');

// ─── 11. pendingKeyChanges ───────────────────────────────────────────────────
console.log('\n── pendingKeyChanges ──');

var epoch5 = new GroupEpoch({
    governanceModel: 'quorum',
    admins: [
        { pubKey: ALICE, name: 'Alice' },
        { pubKey: BOB, name: 'Bob' },
        { pubKey: CAROL, name: 'Carol' }
    ],
    threshold: 2
});
var gov5 = epoch5.getGovernance();

assert(gov5.pendingKeyChanges().length === 0, 'no pending initially');

gov5.proposeAddAdmin(ALICE, DAVE, 'Dave');
gov5.proposeRemoveAdmin(BOB, CAROL);

var pending = gov5.pendingKeyChanges();
assert(pending.length === 2, 'two pending proposals');
assert(pending[0].signatureCount === 1 || pending[1].signatureCount === 1, 'each has 1 signature');
assert(pending.some(function (p) { return p.action === 'add'; }), 'one is add');
assert(pending.some(function (p) { return p.action === 'remove'; }), 'one is remove');
assert(typeof pending[0].required === 'number', 'required field present');
assert(typeof pending[0].createdAt === 'number', 'createdAt field present');

// ─── 12. requestTransition blocked for probationary ──────────────────────────
console.log('\n── transition blocking ──');

var epochProb = new GroupEpoch({
    governanceModel: 'quorum',
    admins: [
        { pubKey: ALICE, name: 'Alice' },
        { pubKey: BOB, name: 'Bob' },
        { pubKey: CAROL, name: 'Carol' }
    ],
    threshold: 2,
    chainLength: 100
});
var govProb = epochProb.getGovernance();

// Add EVE with probation
var addEveId = govProb.proposeAddAdmin(ALICE, EVE, 'Eve');
govProb.signKeyChange(addEveId, BOB);
govProb.applyKeyChange(addEveId);
assert(govProb.isAdmin(EVE) === true, 'EVE is admin');
assert(govProb.isFullAdmin(EVE) === false, 'EVE in probation');

throws(function () { govProb.requestTransition(EVE, 'epoch change'); }, 'probationary EVE cannot request transition');

// Full admin can
var txFull = govProb.requestTransition(ALICE, 'epoch change');
assert(typeof txFull === 'string', 'ALICE can request transition');

// EVE cannot sign the transition
throws(function () { govProb.signTransition(txFull, EVE); }, 'probationary EVE cannot sign transition');

// BOB (full) can
govProb.signTransition(txFull, BOB);
assert(govProb.canTransition(txFull) === true, 'transition approved by full admins');

// ─── 13. Edge: 2-admin quorum ────────────────────────────────────────────────
console.log('\n── 2-admin edge cases ──');

var epoch2 = new GroupEpoch({
    governanceModel: 'quorum',
    admins: [
        { pubKey: ALICE, name: 'Alice' },
        { pubKey: BOB, name: 'Bob' }
    ],
    threshold: 2
});
var gov2 = epoch2.getGovernance();

assert(gov2.supermajority() === 2, '2-admin supermajority = 2');

// Both must approve add
var add2Id = gov2.proposeAddAdmin(ALICE, CAROL, 'Carol');
assert(gov2.canApplyKeyChange(add2Id) === false, '1 of 2 → not ready');
gov2.signKeyChange(add2Id, BOB);
assert(gov2.canApplyKeyChange(add2Id) === true, '2 of 2 → ready');
gov2.applyKeyChange(add2Id);
assert(gov2.admins.length === 3, 'now 3 admins');
assert(gov2.isFullAdmin(CAROL) === false, 'CAROL in probation');

// Remove with 2-admin + 1 probationary
// removing BOB: eligible = ALICE + CAROL(probationary), only ALICE is full
// supermajority of 2 eligible = 2, but CAROL can't sign removal → need both full admins
// Actually eligible = admins.length - 1 = 2 (ALICE, CAROL minus BOB), needed = ceil(2*2/3) = 2
// But CAROL is probationary and can't sign removals → only ALICE can sign → 1 < 2 → blocked
var remBob2 = gov2.proposeRemoveAdmin(ALICE, BOB);
assert(gov2.canApplyKeyChange(remBob2) === false, 'cannot remove BOB — not enough full admins');

// Expire CAROL's probation
for (var ci = 0; ci < gov2.admins.length; ci++) {
    if (gov2.admins[ci].pubKey === CAROL) {
        gov2.admins[ci].probationUntil = Date.now() - 1;
    }
}
gov2.signKeyChange(remBob2, CAROL);
assert(gov2.canApplyKeyChange(remBob2) === true, 'can remove BOB after CAROL exits probation');

gov2.applyKeyChange(remBob2);
assert(gov2.admins.length === 2, 'back to 2 admins');
assert(gov2.isAdmin(BOB) === false, 'BOB removed');
assert(gov2.isAdmin(ALICE) === true, 'ALICE remains');
assert(gov2.isAdmin(CAROL) === true, 'CAROL remains');

// ─── 14. Probation duration configurable ─────────────────────────────────────
console.log('\n── configurable probation ──');

var epochShort = new GroupEpoch({
    governanceModel: 'quorum',
    admins: [{ pubKey: ALICE, name: 'Alice' }, { pubKey: BOB, name: 'Bob' }],
    threshold: 1
});
var govShort = epochShort.getGovernance();
// Default probation is 7 days
assert(govShort._probationMs === 604800000, 'default probation = 7 days');

// Custom
var epochCustom = new GroupEpoch({
    governanceModel: 'quorum',
    admins: [{ pubKey: ALICE, name: 'Alice' }, { pubKey: BOB, name: 'Bob' }],
    threshold: 1
});
// Access internal to set custom probation (the constructor passes options through)
// Actually, let's test via GroupEpoch constructor options
// The QuorumGovernance constructor accepts options as 3rd param but GroupEpoch doesn't pass it yet
// So test directly
var directGov = new GroupEpoch.QuorumGovernance(
    [{ pubKey: ALICE, name: 'Alice' }, { pubKey: BOB, name: 'Bob' }],
    1,
    { probationMs: 60000 }
);
assert(directGov._probationMs === 60000, 'custom probation = 60s');

// ─── 15. toJSON includes new fields ──────────────────────────────────────────
console.log('\n── toJSON ──');

var json = gov2.toJSON();
assert(json.model === 'quorum', 'toJSON model');
assert(Array.isArray(json.admins), 'toJSON admins is array');
assert(json.admins[0].addedAt !== undefined, 'toJSON includes addedAt');
assert(json.admins[0].probationUntil !== undefined, 'toJSON includes probationUntil');
assert(json.probationMs === 604800000, 'toJSON includes probationMs');

// ─── 16. Founding members have no probation ──────────────────────────────────
console.log('\n── founding members ──');

var epochFound = new GroupEpoch({
    governanceModel: 'quorum',
    admins: [
        { pubKey: ALICE, name: 'Alice' },
        { pubKey: BOB, name: 'Bob' }
    ],
    threshold: 1
});
var govFound = epochFound.getGovernance();
assert(govFound.isFullAdmin(ALICE) === true, 'founding ALICE is full admin immediately');
assert(govFound.isFullAdmin(BOB) === true, 'founding BOB is full admin immediately');
assert(govFound.admins[0].probationUntil === 0, 'founding member probationUntil = 0');

console.log('\n' + '='.repeat(50));
console.log('KeyGovernance: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed > 0 ? 1 : 0);
