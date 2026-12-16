'use strict';
/**
 * EpochTree unit tests — insert, close, proof, verify, capacity, serialization.
 */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const EpochTree = require('../../classes/Safecloud/Intercloud/EpochTree');

function randomHash() {
    return crypto.randomBytes(32).toString('hex');
}

test('empty tree produces a deterministic root', () => {
    const t = new EpochTree({ maxLeaves: 4 });
    assert.equal(t.size, 0);
    const root = t.close();
    assert.match(root, /^[0-9a-f]{64}$/);
    // A second empty tree with the same capacity produces the same root
    const t2 = new EpochTree({ maxLeaves: 4 });
    assert.equal(t2.close(), root);
});

test('single insert changes the root', () => {
    const h = randomHash();
    const t = new EpochTree({ maxLeaves: 4 });
    const emptyRoot = new EpochTree({ maxLeaves: 4 }).close();
    t.insert(h);
    const root = t.close();
    assert.notEqual(root, emptyRoot);
    assert.match(root, /^[0-9a-f]{64}$/);
});

test('insert returns sequential indices', () => {
    const t = new EpochTree({ maxLeaves: 8 });
    assert.equal(t.insert(randomHash()), 0);
    assert.equal(t.insert(randomHash()), 1);
    assert.equal(t.insert(randomHash()), 2);
    assert.equal(t.size, 3);
});

test('insert rejects after close', () => {
    const t = new EpochTree({ maxLeaves: 4 });
    t.insert(randomHash());
    t.close();
    assert.throws(() => t.insert(randomHash()), /closed/);
});

test('insert rejects when capacity is reached', () => {
    const t = new EpochTree({ maxLeaves: 4 });
    for (let i = 0; i < 4; i++) t.insert(randomHash());
    assert.throws(() => t.insert(randomHash()), /capacity/);
});

test('insert rejects invalid hash format', () => {
    const t = new EpochTree({ maxLeaves: 4 });
    assert.throws(() => t.insert('not-a-hash'), /hex/);
    assert.throws(() => t.insert(123), /hex/);
    assert.throws(() => t.insert('abcd'), /hex/);
});

test('maxLeaves must be a power of 2', () => {
    assert.throws(() => new EpochTree({ maxLeaves: 3 }), /power of 2/);
    assert.throws(() => new EpochTree({ maxLeaves: 5 }), /power of 2/);
    assert.doesNotThrow(() => new EpochTree({ maxLeaves: 2 }));
    assert.doesNotThrow(() => new EpochTree({ maxLeaves: 16 }));
});

test('proof verifies for every inserted leaf', () => {
    const t = new EpochTree({ maxLeaves: 8 });
    const hashes = [];
    for (let i = 0; i < 5; i++) {
        const h = randomHash();
        hashes.push(h);
        t.insert(h);
    }
    t.close();
    for (let i = 0; i < hashes.length; i++) {
        const p = t.proof(i);
        assert.equal(p.leaf, hashes[i]);
        assert.equal(p.root, t.root);
        assert.ok(EpochTree.verify(t.root, hashes[i], p));
    }
});

test('proof fails for wrong leaf', () => {
    const t = new EpochTree({ maxLeaves: 4 });
    const h = randomHash();
    t.insert(h);
    t.close();
    const p = t.proof(0);
    // Tamper with the leaf
    assert.ok(!EpochTree.verify(t.root, randomHash(), p));
});

test('proof fails for wrong root', () => {
    const t = new EpochTree({ maxLeaves: 4 });
    t.insert(randomHash());
    t.close();
    const p = t.proof(0);
    assert.ok(!EpochTree.verify(randomHash(), p.leaf, p));
});

test('proof rejects out-of-range index', () => {
    const t = new EpochTree({ maxLeaves: 4 });
    t.insert(randomHash());
    t.close();
    assert.throws(() => t.proof(1), /out of range/);
    assert.throws(() => t.proof(-1), /out of range/);
});

test('proof rejects before close', () => {
    const t = new EpochTree({ maxLeaves: 4 });
    t.insert(randomHash());
    assert.throws(() => t.proof(0), /closed/);
});

test('different insertion order produces different root', () => {
    const a = randomHash(), b = randomHash();
    const t1 = new EpochTree({ maxLeaves: 4 });
    t1.insert(a); t1.insert(b); t1.close();
    const t2 = new EpochTree({ maxLeaves: 4 });
    t2.insert(b); t2.insert(a); t2.close();
    assert.notEqual(t1.root, t2.root);
});

test('full capacity tree works correctly', () => {
    const t = new EpochTree({ maxLeaves: 4 });
    const hashes = [];
    for (let i = 0; i < 4; i++) {
        const h = randomHash();
        hashes.push(h);
        t.insert(h);
    }
    t.close();
    for (let i = 0; i < 4; i++) {
        const p = t.proof(i);
        assert.ok(EpochTree.verify(t.root, hashes[i], p));
    }
});

test('toJSON / fromJSON round-trips correctly', () => {
    const t = new EpochTree({ maxLeaves: 8, epochNumber: 42 });
    const hashes = [];
    for (let i = 0; i < 5; i++) {
        const h = randomHash();
        hashes.push(h);
        t.insert(h);
    }
    t.close();
    const json = t.toJSON();
    const t2 = EpochTree.fromJSON(json);
    assert.equal(t2.root, t.root);
    assert.equal(t2.epochNumber, 42);
    // Proofs from reconstructed tree match originals
    for (let i = 0; i < hashes.length; i++) {
        const p = t2.proof(i);
        assert.ok(EpochTree.verify(t2.root, hashes[i], p));
    }
});

test('fromJSON rejects tampered data', () => {
    const t = new EpochTree({ maxLeaves: 4 });
    t.insert(randomHash());
    t.close();
    const json = t.toJSON();
    json.root = randomHash(); // tamper
    assert.throws(() => EpochTree.fromJSON(json), /does not match/);
});

test('close is idempotent', () => {
    const t = new EpochTree({ maxLeaves: 4 });
    t.insert(randomHash());
    const r1 = t.close();
    const r2 = t.close();
    assert.equal(r1, r2);
});

test('case-insensitive hash insertion', () => {
    const h = randomHash().toUpperCase();
    const t = new EpochTree({ maxLeaves: 4 });
    t.insert(h);
    t.close();
    const p = t.proof(0);
    assert.ok(EpochTree.verify(t.root, h.toLowerCase(), p));
});
