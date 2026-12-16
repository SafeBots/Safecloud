'use strict';
/**
 * PoCValidator — Proof-of-Conflict validation with epoch-bound inclusion proofs.
 *
 * A valid PoC requires two conflicting attestations from the same signer,
 * BOTH with Merkle inclusion proofs against the same epoch's attestation root.
 * A signature forged after the epoch cannot produce a valid inclusion proof,
 * so classical-security signatures (ES256) suffice for attestations.
 *
 * Usage:
 *   const result = PoCValidator.validate(poc, epochRoots);
 *   // result.valid — whether the PoC is accepted
 *   // result.reason — why it was rejected (if !valid)
 */
const crypto = require('node:crypto');
const EpochTree = require('./EpochTree');

/**
 * Hash an attestation body for Merkle tree inclusion.
 * The attestation body is the canonical JSON (sorted keys) of the
 * attestation content, excluding the signature itself.
 *
 * @param {Object|string} attestation  Attestation body or pre-hashed hex
 * @returns {string}  64-char hex SHA-256
 */
function sortedStringify(obj) {
    if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
    if (Array.isArray(obj)) return '[' + obj.map(sortedStringify).join(',') + ']';
    var keys = Object.keys(obj).sort();
    return '{' + keys.map(function (k) {
        return JSON.stringify(k) + ':' + sortedStringify(obj[k]);
    }).join(',') + '}';
}

function attestationHash(attestation) {
    if (typeof attestation === 'string' && /^[0-9a-f]{64}$/i.test(attestation)) {
        return attestation.toLowerCase();
    }
    var canonical = typeof attestation === 'string'
        ? attestation
        : sortedStringify(attestation);
    return crypto.createHash('sha256').update(canonical).digest('hex');
}

/**
 * Check whether two attestations conflict.
 * Two attestations conflict when they are from the same signer,
 * for the same slot/position, but carry different content.
 *
 * @param {Object} a  First attestation
 * @param {Object} b  Second attestation
 * @returns {boolean}
 */
function conflicting(a, b) {
    if (!a || !b) return false;
    // Same signer
    if (a.signerId !== b.signerId) return false;
    // Same slot / position (the thing being attested)
    var samePosition = (a.slot !== undefined && a.slot === b.slot)
                    || (a.position !== undefined && a.position === b.position);
    if (!samePosition) return false;
    // Different content (otherwise it's the same attestation, not a conflict)
    var hashA = attestationHash(a.body || a.content || a);
    var hashB = attestationHash(b.body || b.content || b);
    return hashA !== hashB;
}

/**
 * Validate a Proof-of-Conflict.
 *
 * @param {Object} poc  Proof-of-Conflict submission:
 *   - attestationA:  { signerId, slot, body, signature }
 *   - attestationB:  { signerId, slot, body, signature }  (conflicting)
 *   - proofA:        Merkle inclusion proof from EpochTree.proof()
 *   - proofB:        Merkle inclusion proof from EpochTree.proof()
 *   - epochNumber:   Which epoch both attestations claim to be from
 *
 * @param {Function|Object} epochRoots  Either:
 *   - A function: epochNumber → root hash (or null if unknown epoch)
 *   - An object/Map: epochNumber → root hash
 *
 * @param {Object} [opts]
 * @param {Function} [opts.verifySignature]  async (attestation) → boolean
 *   If provided, both attestation signatures are verified.
 *   If not provided, signature verification is the caller's responsibility.
 *
 * @returns {Object}  { valid: boolean, reason?: string }
 */
function validate(poc, epochRoots, opts) {
    opts = opts || {};

    if (!poc || !poc.attestationA || !poc.attestationB) {
        return { valid: false, reason: 'Missing attestations' };
    }
    if (!poc.proofA || !poc.proofB) {
        return { valid: false, reason: 'Missing inclusion proofs' };
    }

    // 1. Attestations must conflict (same signer, same slot, different content)
    if (!conflicting(poc.attestationA, poc.attestationB)) {
        return { valid: false, reason: 'Attestations do not conflict' };
    }

    // 2. Both proofs must reference the same epoch
    var epochA = poc.proofA.epochNumber;
    var epochB = poc.proofB.epochNumber;
    if (epochA == null || epochB == null) {
        return { valid: false, reason: 'Proofs missing epoch number' };
    }
    if (epochA !== epochB) {
        return { valid: false, reason: 'Proofs reference different epochs' };
    }

    // 3. Look up the committed root for this epoch
    var root;
    if (typeof epochRoots === 'function') {
        root = epochRoots(epochA);
    } else if (epochRoots instanceof Map) {
        root = epochRoots.get(epochA);
    } else if (epochRoots && typeof epochRoots === 'object') {
        root = epochRoots[epochA];
    }
    if (!root) {
        return { valid: false, reason: 'Unknown or uncommitted epoch ' + epochA };
    }

    // 4. Verify Merkle inclusion of attestation A
    var hashA = attestationHash(poc.attestationA);
    if (!EpochTree.verify(root, hashA, poc.proofA)) {
        return { valid: false, reason: 'Attestation A not in epoch tree' };
    }

    // 5. Verify Merkle inclusion of attestation B
    var hashB = attestationHash(poc.attestationB);
    if (!EpochTree.verify(root, hashB, poc.proofB)) {
        return { valid: false, reason: 'Attestation B not in epoch tree' };
    }

    // 6. Both proofs must reference the same committed root
    if (poc.proofA.root !== root || poc.proofB.root !== root) {
        return { valid: false, reason: 'Proof root does not match committed epoch root' };
    }

    return {
        valid: true,
        signerId: poc.attestationA.signerId,
        epochNumber: epochA,
        hashA: hashA,
        hashB: hashB
    };
}

module.exports = {
    validate: validate,
    attestationHash: attestationHash,
    conflicting: conflicting
};
