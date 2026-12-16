'use strict';
/**
 * Attestation durability integration test.
 *
 * Covers the full flow: submit attestation during epoch, get receipt,
 * epoch closes, verify proof against committed root, attempt PoC with
 * forged attestation (rejected), valid PoC with two real conflicting
 * attestations (accepted), witness dropout, and epoch pruning.
 */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const EpochTree = require('../../classes/Safecloud/Intercloud/EpochTree');
const EpochWitness = require('../../classes/Safecloud/Intercloud/EpochWitness');
const PoCValidator = require('../../classes/Safecloud/Intercloud/PoCValidator');

function randomHash() {
    return crypto.randomBytes(32).toString('hex');
}
function attestation(signerId, slot, content) {
    return { signerId, slot, body: { content } };
}

test('submit and verify inclusion across an epoch lifecycle', () => {
    const w = new EpochWitness({ maxLeavesPerEpoch: 16 });
    w.openEpoch(1);

    const h1 = PoCValidator.attestationHash(attestation('alice', 5, 'vote-yes'));
    const h2 = PoCValidator.attestationHash(attestation('bob', 5, 'vote-no'));
    const r1 = w.submit(h1);
    const r2 = w.submit(h2);

    assert.equal(r1.epochNumber, 1);
    assert.equal(r1.leafIndex, 0);
    assert.equal(r2.leafIndex, 1);

    const { root } = w.closeEpoch(1);
    assert.match(root, /^[0-9a-f]{64}$/);

    // Proofs verify
    const p1 = w.proof(1, r1.leafIndex);
    const p2 = w.proof(1, r2.leafIndex);
    assert.ok(EpochTree.verify(root, h1, p1));
    assert.ok(EpochTree.verify(root, h2, p2));
});

test('forged attestation rejected — no inclusion proof possible', () => {
    const w = new EpochWitness({ maxLeavesPerEpoch: 16 });
    w.openEpoch(1);

    // Honest attestation submitted during epoch
    const honest = attestation('watcher-1', 10, 'block-hash-abc');
    const hHash = PoCValidator.attestationHash(honest);
    w.submit(hHash);

    const { root } = w.closeEpoch(1);

    // Forged attestation created AFTER the epoch closed
    const forged = attestation('watcher-1', 10, 'block-hash-FORGED');
    const fHash = PoCValidator.attestationHash(forged);

    // The forger cannot produce a valid inclusion proof
    // because the forged hash was never inserted into the epoch tree
    assert.ok(!EpochTree.verify(root, fHash, w.proof(1, 0)));

    // PoC with the forged attestation is rejected
    const poc = {
        attestationA: honest,
        attestationB: forged,
        proofA: w.proof(1, 0),
        proofB: w.proof(1, 0), // reusing proof from A — won't match B's hash
        epochNumber: 1
    };
    const result = w.validatePoC(poc);
    assert.ok(!result.valid);
});

test('valid PoC with two real conflicting attestations accepted', () => {
    const w = new EpochWitness({ maxLeavesPerEpoch: 16 });
    w.openEpoch(1);

    // Dishonest watcher signs two conflicting attestations in the same epoch
    const a = attestation('evil-watcher', 10, 'block-hash-A');
    const b = attestation('evil-watcher', 10, 'block-hash-B');
    const hA = PoCValidator.attestationHash(a);
    const hB = PoCValidator.attestationHash(b);

    const rA = w.submit(hA);
    const rB = w.submit(hB);

    const { root } = w.closeEpoch(1);

    const poc = {
        attestationA: a,
        attestationB: b,
        proofA: w.proof(1, rA.leafIndex),
        proofB: w.proof(1, rB.leafIndex),
        epochNumber: 1
    };
    const result = w.validatePoC(poc);
    assert.ok(result.valid, 'PoC should be valid: ' + JSON.stringify(result));
    assert.equal(result.signerId, 'evil-watcher');
    assert.equal(result.epochNumber, 1);
});

test('PoC rejected when proofs reference different epochs', () => {
    const w = new EpochWitness({ maxLeavesPerEpoch: 16 });

    const a = attestation('w', 1, 'A');
    const b = attestation('w', 1, 'B');

    w.openEpoch(1);
    const rA = w.submit(PoCValidator.attestationHash(a));
    w.closeEpoch(1);

    w.openEpoch(2);
    const rB = w.submit(PoCValidator.attestationHash(b));
    w.closeEpoch(2);

    const poc = {
        attestationA: a,
        attestationB: b,
        proofA: w.proof(1, rA.leafIndex),
        proofB: w.proof(2, rB.leafIndex),
        epochNumber: 1
    };
    const result = w.validatePoC(poc);
    assert.ok(!result.valid);
    assert.match(result.reason, /different epochs/);
});

test('PoC rejected for non-conflicting attestations', () => {
    const w = new EpochWitness({ maxLeavesPerEpoch: 16 });
    w.openEpoch(1);

    // Same signer, DIFFERENT slots — not a conflict
    const a = attestation('w', 1, 'A');
    const b = attestation('w', 2, 'B');

    const rA = w.submit(PoCValidator.attestationHash(a));
    const rB = w.submit(PoCValidator.attestationHash(b));
    w.closeEpoch(1);

    const poc = {
        attestationA: a,
        attestationB: b,
        proofA: w.proof(1, rA.leafIndex),
        proofB: w.proof(1, rB.leafIndex)
    };
    const result = w.validatePoC(poc);
    assert.ok(!result.valid);
    assert.match(result.reason, /do not conflict/);
});

test('epoch pruning retains root but drops tree', () => {
    const w = new EpochWitness({ maxLeavesPerEpoch: 4, retentionEpochs: 2 });

    w.openEpoch(1);
    w.submit(randomHash());
    const { root: root1 } = w.closeEpoch(1);

    w.openEpoch(2);
    w.submit(randomHash());
    w.closeEpoch(2);

    w.openEpoch(3);
    w.submit(randomHash());
    w.closeEpoch(3);

    // After epoch 3 closes with retention=2, epoch 1 should be pruned
    // but its root is still available
    w.openEpoch(4);
    w.closeEpoch(4);

    assert.equal(w.root(1), root1, 'root is retained after pruning');
    assert.equal(w.proof(1, 0), null, 'proof is unavailable after pruning');
});

test('submit rejects when no epoch is open', () => {
    const w = new EpochWitness({ maxLeavesPerEpoch: 4 });
    assert.throws(() => w.submit(randomHash()), /no epoch is open/);
});

test('closeEpoch rejects mismatched epoch number', () => {
    const w = new EpochWitness({ maxLeavesPerEpoch: 4 });
    w.openEpoch(5);
    assert.throws(() => w.closeEpoch(6), /not the current epoch/);
});

test('opening a new epoch auto-closes the previous one', () => {
    const w = new EpochWitness({ maxLeavesPerEpoch: 4 });
    w.openEpoch(1);
    w.submit(randomHash());
    // Opening epoch 2 should close epoch 1
    w.openEpoch(2);
    assert.ok(w.root(1), 'epoch 1 root should exist after auto-close');
    assert.equal(w.currentEpoch, 2);
});

test('import/export round-trip', () => {
    const w1 = new EpochWitness({ maxLeavesPerEpoch: 8 });
    w1.openEpoch(10);
    const h = randomHash();
    const r = w1.submit(h);
    w1.closeEpoch(10);

    const exported = w1.exportEpoch(10);
    assert.ok(exported);

    const w2 = new EpochWitness({ maxLeavesPerEpoch: 8 });
    w2.importEpoch(exported);

    assert.equal(w2.root(10), w1.root(10));
    const p = w2.proof(10, r.leafIndex);
    assert.ok(EpochTree.verify(w2.root(10), h, p));
});

test('committedEpochs returns sorted list', () => {
    const w = new EpochWitness({ maxLeavesPerEpoch: 4 });
    for (const e of [3, 1, 2]) {
        w.openEpoch(e);
        w.closeEpoch(e);
    }
    assert.deepEqual(w.committedEpochs(), [1, 2, 3]);
});

test('witness dropout: partial tree still produces valid root and proofs', () => {
    // Simulate: 20 witnesses were selected, 8 dropped out.
    // The remaining 12 submitted attestations. The tree is valid
    // and all 12 attestations have inclusion proofs.
    const w = new EpochWitness({ maxLeavesPerEpoch: 32 });
    w.openEpoch(1);

    const hashes = [];
    const receipts = [];
    // 12 surviving witnesses each submit one attestation
    for (let i = 0; i < 12; i++) {
        const h = randomHash();
        hashes.push(h);
        receipts.push(w.submit(h));
    }
    // 8 witnesses dropped out — they never submit anything.
    // The tree still closes fine with 12 leaves.

    const { root, size } = w.closeEpoch(1);
    assert.equal(size, 12);
    assert.match(root, /^[0-9a-f]{64}$/);

    // Every surviving attestation has a valid proof
    for (let i = 0; i < 12; i++) {
        const p = w.proof(1, receipts[i].leafIndex);
        assert.ok(EpochTree.verify(root, hashes[i], p));
    }
});
