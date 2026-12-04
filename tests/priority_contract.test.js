'use strict';
/**
 * PriorityContract tests — priority storage auctions and eviction ordering.
 */

var PC = require('../classes/Safecloud/PriorityContract');

var GB = 1024 * 1024 * 1024; // 1 GB in bytes
var passed = 0, failed = 0;
function ok(msg)   { passed++; console.log('  ✓ ' + msg); }
function fail(msg, got) { failed++; console.error('  ✗ ' + msg + (got !== undefined ? ' — got: ' + JSON.stringify(got) : '')); }
function eq(a, b, msg) { JSON.stringify(a) === JSON.stringify(b) ? ok(msg) : fail(msg, a); }
function assert(cond, msg) { cond ? ok(msg) : fail(msg); }

// ── Setup ────────────────────────────────────────────────────────────────────
PC.reset();
PC.init({ jetId: 'jet-test-1', durations: [7, 30, 90] });

// ── 1. Priority ID derivation ────────────────────────────────────────────────
console.log('── Priority ID derivation ──────────────────────────');

var pid1 = PC.derivePriorityId('secret-org-1', 'net-main');
var pid2 = PC.derivePriorityId('secret-org-2', 'net-main');
var pid3 = PC.derivePriorityId('secret-org-1', 'net-test');
var pid1b = PC.derivePriorityId('secret-org-1', 'net-main');

eq(pid1.length, 64, 'priorityId is 64 hex chars (SHA-256)');
assert(pid1 !== pid2, 'Different orgs produce different IDs');
assert(pid1 !== pid3, 'Same org, different network produces different ID');
eq(pid1, pid1b, 'Same inputs produce same ID (deterministic)');

// ── 2. Priority key and proof ────────────────────────────────────────────────
console.log('\n── Priority proof ──────────────────────────────────');

var pkey1 = PC.derivePriorityKey('secret-org-1', 'net-main');
eq(pkey1.length, 32, 'priorityKey is 32 bytes');

var proof = PC.createProof(pkey1, pid1, 'jet-test-1', 'drop-abc');
eq(proof.priorityId, pid1, 'Proof contains priorityId');
assert(proof.signature.length === 64, 'Proof signature is 64 hex chars (HMAC-SHA256)');

// Same inputs produce same proof
var proof2 = PC.createProof(pkey1, pid1, 'jet-test-1', 'drop-abc');
eq(proof.signature, proof2.signature, 'Same inputs produce same proof signature');

// Different drop produces different proof
var proof3 = PC.createProof(pkey1, pid1, 'jet-test-1', 'drop-xyz');
assert(proof.signature !== proof3.signature, 'Different dropId produces different signature');

// ── 3. Sealed bid auction ────────────────────────────────────────────────────
console.log('\n── Sealed bid auction ──────────────────────────────');

PC.reset();
PC.init({ jetId: 'jet-test-1', durations: [7, 30, 90] });

// Seal bids
var bidHash1 = PC.sealBid(pid1, 100, 'nonce1');
var bidHash2 = PC.sealBid(pid2, 200, 'nonce2');
var bidHash3 = PC.sealBid(pid1, 100, 'nonce1');
eq(bidHash1, bidHash3, 'Same inputs produce same bid hash');
assert(bidHash1 !== bidHash2, 'Different bids produce different hashes');

// Submit sealed bids
var r1 = PC.submitSealedBid({ hash: bidHash1, capacityGB: 100, durationDays: 30 });
assert(r1.ok, 'Sealed bid 1 submitted');
var r2 = PC.submitSealedBid({ hash: bidHash2, capacityGB: 50, durationDays: 7 });
assert(r2.ok, 'Sealed bid 2 submitted');

// Duplicate rejection
var r3 = PC.submitSealedBid({ hash: bidHash1, capacityGB: 100, durationDays: 30 });
assert(!r3.ok, 'Duplicate bid hash rejected');

// Invalid duration
var r4 = PC.submitSealedBid({ hash: 'fakehash', capacityGB: 10, durationDays: 15 });
assert(!r4.ok, 'Invalid duration rejected');

// Reveal bids
var rv1 = PC.revealBid({ hash: bidHash1, priorityId: pid1, amountWei: 100, nonce: 'nonce1' });
assert(rv1.ok, 'Bid 1 revealed successfully');

// Wrong preimage
var rv_bad = PC.revealBid({ hash: bidHash2, priorityId: pid2, amountWei: 999, nonce: 'wrong' });
assert(!rv_bad.ok, 'Wrong preimage rejected on reveal');

var rv2 = PC.revealBid({ hash: bidHash2, priorityId: pid2, amountWei: 200, nonce: 'nonce2' });
assert(rv2.ok, 'Bid 2 revealed successfully');

// Double reveal
var rv_dup = PC.revealBid({ hash: bidHash1, priorityId: pid1, amountWei: 100, nonce: 'nonce1' });
assert(!rv_dup.ok, 'Double reveal rejected');

// Run auction
var auction = PC.runAuction({ availableGB: 200 });
eq(auction.accepted.length, 2, 'Both bids accepted (total 150GB < 200GB available)');

// Verify contracts created
var contracts = PC.list({ state: 'active' });
eq(contracts.length, 2, 'Two active contracts');

// Higher bidder (pid2, 200 wei) should have a contract
var c2 = contracts.find(function (c) { return c.priorityId === pid2; });
assert(c2, 'pid2 has a contract');
eq(c2.amountWei, 200, 'pid2 contract has correct amount');
eq(c2.capacityGB, 50, 'pid2 contract has correct capacity');

// ── 4. Capacity-limited auction ──────────────────────────────────────────────
console.log('\n── Capacity-limited auction ────────────────────────');

PC.reset();
PC.init({ jetId: 'jet-test-1', durations: [7, 30, 90] });

var h1 = PC.sealBid('org-a', 300, 'n1');
var h2 = PC.sealBid('org-b', 100, 'n2');
PC.submitSealedBid({ hash: h1, capacityGB: 80, durationDays: 30 });
PC.submitSealedBid({ hash: h2, capacityGB: 80, durationDays: 30 });
PC.revealBid({ hash: h1, priorityId: 'org-a', amountWei: 300, nonce: 'n1' });
PC.revealBid({ hash: h2, priorityId: 'org-b', amountWei: 100, nonce: 'n2' });

var auc = PC.runAuction({ availableGB: 100 });
eq(auc.accepted.length, 1, 'Only one bid accepted (80GB fits in 100GB)');
eq(auc.rejected.length, 1, 'One bid rejected (160GB > 100GB)');
eq(auc.accepted[0].priorityId, 'org-a', 'Higher bidder (org-a) wins');

// ── 5. Direct grant (no auction) ─────────────────────────────────────────────
console.log('\n── Direct grant ────────────────────────────────────');

PC.reset();
PC.init({ jetId: 'jet-test-1' });

var g = PC.grant({ priorityId: 'direct-org', capacityGB: 500, durationDays: 90 });
assert(g.ok, 'Direct grant succeeds');
assert(PC.hasActiveContract('direct-org'), 'Direct grant creates active contract');
eq(PC.totalReservedGB(), 500, 'Reserved GB reflects grant');

// ── 6. Contract expiry ───────────────────────────────────────────────────────
console.log('\n── Contract expiry ─────────────────────────────────');

PC.reset();
PC.init({ jetId: 'jet-test-1' });

// Create a contract that expires "now" (0 days)
var cid = _grantExpiring('expire-org', 50, -1); // already expired
var c = PC.get(cid);
// Manually check — it should auto-expire on next check
PC.expireContracts();
c = PC.get(cid);
eq(c.state, 'expired', 'Contract expired after endTime');
assert(!PC.hasActiveContract('expire-org'), 'No active contract after expiry');

// ── 7. Eviction ordering ─────────────────────────────────────────────────────
console.log('\n── Eviction ordering ───────────────────────────────');

PC.reset();
PC.init({ jetId: 'jet-test-1' });

PC.grant({ priorityId: 'high-bidder', capacityGB: 100, durationDays: 30, amountWei: 500 });
PC.grant({ priorityId: 'low-bidder',  capacityGB: 100, durationDays: 30, amountWei: 50 });
_grantExpiring('expired-org', 100, -1);
PC.expireContracts();

var order = PC.evictionOrder([null, 'high-bidder', 'low-bidder', 'expired-org', 'unknown-org']);
eq(order[0].priorityId, null, 'Unprioritized evicted first');
eq(order[1].priorityId, 'unknown-org', 'Unknown org evicted second (same as unprioritized)');
eq(order[2].priorityId, 'expired-org', 'Expired contract evicted third');
eq(order[3].priorityId, 'low-bidder', 'Low bidder evicted before high bidder');
eq(order[4].priorityId, 'high-bidder', 'High bidder evicted last (most protected)');

// ── 8. Renewal ───────────────────────────────────────────────────────────────
console.log('\n── Renewal ─────────────────────────────────────────');

PC.reset();
PC.init({ jetId: 'jet-test-1' });

var rg = PC.grant({ priorityId: 'renew-org', capacityGB: 100, durationDays: 7 });
var rc = PC.get(rg.contractId);
var origEnd = rc.endTime;

var rr = PC.renew(rg.contractId, { durationDays: 30 });
assert(rr.ok, 'Renewal succeeds');
assert(rr.newEndTime > origEnd, 'End time extended');
var rc2 = PC.get(rg.contractId);
eq(rc2.durationDays, 30, 'Duration updated');
eq(rc2.state, 'active', 'State remains active');

// Renew expired contract
_grantExpiring('renew-expired', 50, -1);
PC.expireContracts();
var expiredContracts = PC.list({ priorityId: 'renew-expired', state: 'expired' });
assert(expiredContracts.length > 0, 'Has expired contract');
var rr2 = PC.renew(expiredContracts[0].contractId);
assert(rr2.ok, 'Expired contract can be renewed');
assert(PC.hasActiveContract('renew-expired'), 'Renewed expired contract is active again');

// ── 9. Serialization / restore ───────────────────────────────────────────────
console.log('\n── Serialization ───────────────────────────────────');

PC.reset();
PC.init({ jetId: 'jet-test-1' });
PC.grant({ priorityId: 'ser-org', capacityGB: 200, durationDays: 30 });

var serialized = PC.serialize();
PC.reset();
eq(PC.list().length, 0, 'After reset, no contracts');

PC.restore(serialized);
var restored = PC.list();
eq(restored.length, 1, 'After restore, one contract');
eq(restored[0].priorityId, 'ser-org', 'Restored correct priorityId');
assert(PC.hasActiveContract('ser-org'), 'Restored contract is active');

// ── 10. Capacity reservation ─────────────────────────────────────────────────
console.log('\n── Capacity reservation ────────────────────────────');

PC.reset();
PC.init({ jetId: 'jet-test-1' });
PC.setTotalCapacity(1000); // 1000 GB total across all drops

PC.grant({ priorityId: 'org-a', capacityGB: 300, durationDays: 30 });
PC.grant({ priorityId: 'org-b', capacityGB: 200, durationDays: 30 });

eq(PC.totalReservedGB(), 500, 'Total reserved: 500 GB');
eq(PC.unreservedCapacityGB(), 500, 'Unreserved: 500 GB (1000 - 500)');
eq(PC.totalCapacityGB(), 1000, 'Total capacity: 1000 GB');

eq(PC.reservedGB('org-a'), 300, 'org-a reserved 300 GB');
eq(PC.reservedGB('org-b'), 200, 'org-b reserved 200 GB');
eq(PC.reservedGB('org-c'), 0, 'org-c has no reservation');

// ── 11. Usage tracking ───────────────────────────────────────────────────────
console.log('\n── Usage tracking ──────────────────────────────────');

PC.reportUsage('org-a', 100 * GB);
eq(PC.usedBytes('org-a'), 100 * GB, 'org-a used 100 GB');
assert(PC.hasRoom('org-a', 50 * GB), 'org-a has room for 50 GB more');
assert(!PC.hasRoom('org-a', 250 * GB), 'org-a does NOT have room for 250 GB');

var remaining = PC.remainingBytes('org-a');
eq(remaining, 200 * GB, 'org-a remaining: 200 GB (300 - 100)');

// Delete some data
PC.reportUsage('org-a', -30 * GB);
eq(PC.usedBytes('org-a'), 70 * GB, 'After deleting 30 GB: 70 GB used');

// ── 12. Physical room and eviction ───────────────────────────────────────────
console.log('\n── Physical room and eviction ───────────────────────');

// Non-priority data can use any physical space (including reserved space temporarily)
assert(PC.hasPhysicalRoom(100 * GB, 0), 'Physical room: 100 GB when nothing stored');
assert(PC.hasPhysicalRoom(100 * GB, 900 * GB), 'Physical room: 100 GB when 900 of 1000 GB used');
assert(!PC.hasPhysicalRoom(200 * GB, 900 * GB), 'No physical room: 200 GB when 900 of 1000 GB used');

// Eviction needed on a specific drop
eq(PC.evictionNeeded(100 * GB, 90 * GB, 5 * GB), 0, 'No eviction needed: 10 GB free, want 5 GB');
eq(PC.evictionNeeded(100 * GB, 95 * GB, 10 * GB), 5 * GB, 'Evict 5 GB: only 5 free, want 10');
eq(PC.evictionNeeded(100 * GB, 100 * GB, 10 * GB), 10 * GB, 'Evict 10 GB: drop full, want 10');

// Global pool under pressure (non-priority data spilled into reserved space)
// org-a used 70 GB of 300 reserved. org-b used 0 of 200 reserved.
// unreserved = 500 GB. If total used is 600 GB, global used = 600 - 70 = 530 > 500 → pressure
assert(PC.globalPoolUnderPressure(600 * GB), 'Global pool under pressure when non-priority data spills into reserved space');
assert(!PC.globalPoolUnderPressure(400 * GB), 'No pressure when total usage is below unreserved capacity');

// ── 13. Capacity changes when drops go offline ───────────────────────────────
console.log('\n── Capacity changes ────────────────────────────────');

PC.setTotalCapacity(800);
eq(PC.unreservedCapacityGB(), 300, 'Unreserved drops to 300 GB when total drops to 800 GB');
eq(PC.reservedGB('org-a'), 300, 'org-a reservation unchanged at 300 GB');
eq(PC.reservedGB('org-b'), 200, 'org-b reservation unchanged at 200 GB');

// When capacity drops below total reservations, unreserved goes to 0
PC.setTotalCapacity(400);
eq(PC.unreservedCapacityGB(), 0, 'Unreserved = 0 when total < reserved');
// Reservations still hold — the org can still store up to their ceiling
assert(PC.hasRoom('org-a', 10 * GB), 'org-a still has room within its reservation');
// But physically there might not be room — the Jet must evict to make space
assert(!PC.hasPhysicalRoom(350 * GB, 70 * GB), 'Physically no room for 350 GB on 400 GB total with 70 GB used');

// ── 14. Serialization with capacity state ────────────────────────────────────
console.log('\n── Capacity serialization ──────────────────────────');

var capSer = PC.serialize();
PC.reset();
PC.restore(capSer);
eq(PC.totalCapacityGB(), 400, 'Restored totalCapacity');
eq(PC.usedBytes('org-a'), 70 * GB, 'Restored org-a usage');
eq(PC.reservedGB('org-a'), 300, 'Restored org-a reservation');

// ── Summary ──────────────────────────────────────────────────────────────────
console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed > 0) process.exit(1);

// ── Helpers ──────────────────────────────────────────────────────────────────
function _grantExpiring(pid, gb, daysFromNow) {
    var r = PC.grant({ priorityId: pid, capacityGB: gb, durationDays: 1 });
    // Backdate the endTime
    var c = PC.list({ priorityId: pid }).find(function (x) { return x.contractId === r.contractId; });
    // Access internal state to set endTime in the past
    var internal = require('../classes/Safecloud/PriorityContract');
    var contracts = internal.serialize().contracts;
    contracts[r.contractId].endTime = Date.now() + daysFromNow * 86400000;
    // Restore with the modified endTime
    var ser = internal.serialize();
    ser.contracts = contracts;
    internal.restore(ser);
    return r.contractId;
}
