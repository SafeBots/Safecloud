# Sponsored storage pools

A storage pool is a smart contract that accepts Safebux deposits from multiple sponsors and pays Drops for storing a specific set of content. The pool is tied to a content root (CID hash). Anyone can deposit. Drops claim payment by submitting OCP-signed proofs that they store the content.

## Contracts

Two contracts in `local-evm/contracts/StoragePool.sol`:

**StoragePoolFactory** — deploys pool instances. No admin, no fees. Maintains a registry of content root → pool address.

**StoragePool** — holds deposits and pays claims:
- `deposit(amount)` — anyone sends Safebux (requires prior ERC-20 approval)
- `claim(drop, amount, claimId, expiry, signature)` — a Drop claims payment, verified by the pool's designated signer
- `epochsRemaining(chunkCount)` — how many epochs of storage the balance covers
- `depositsOf(sponsor)` — cumulative deposits by address
- `claimedBy(drop)` — cumulative claims by address

The signer is the Jet operator's address. The Jet verifies proof-of-storage off-chain (spot-check challenges against the Drop) and signs OCP claims for Drops that pass. The pool contract verifies the signer's signature on-chain.

## Flow

```
1. Creator publishes content   →  root CID: bafy...abc
2. Creator calls factory       →  createPool(safebux, keccak(cid), jetAddress, rate)
3. Sponsors deposit            →  pool.deposit(10000)  (multiple sponsors, any amount)
4. Drops store the content     →  addressed by CID, encrypted chunks on disk
5. Jet spot-checks Drops       →  random challenge: "prove you have chunk X"
6. Drop responds               →  hash(nonce || chunkData)
7. Jet signs OCP claim         →  "Drop 0xABC earned 500 SBUX for 100 chunks × 5 epochs"
8. Settlement executes claim   →  pool.claim(drop, 500, claimId, expiry, sig)
9. Safebux transfer            →  pool → Drop
```

## CID aliases

External systems (HuggingFace, IPFS, HTTP URLs) identify the same content by different hashes. A Safecloud CID is SHA-256 of the chunk bytes. A HuggingFace model file has its own SHA-256 (of the whole file, not chunked). An IPFS CID uses a different multihash.

Aliases must be **data-derived** — deterministic from the content bytes, never arbitrary labels. The alias is computed by running the external system's hash function over the same bytes that produce the Safecloud CID.

### Alias types

| Alias type | How it's computed | Example |
|---|---|---|
| `sha256-whole` | SHA-256 of the whole file (before chunking) | HuggingFace model hash |
| `ipfs-cid` | IPFS CIDv1 (sha2-256, dag-pb or raw) | `bafybeig...` |
| `blake3` | BLAKE3 hash of the file | Used by some registries |
| `git-blob` | Git blob SHA-1 (`blob <size>\0<data>`) | Git LFS pointer |

### Alias record

An alias record is stored alongside the archive tree descriptor:

```json
{
  "aliases": {
    "sha256-whole:e3b0c44298fc1c149afbf4c8996fb924": "root-cid-of-safecloud-archive",
    "ipfs-cid:bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi": "root-cid-of-safecloud-archive"
  }
}
```

The alias record is itself content-addressed — its CID is derived from its contents. It can be published alongside the archive root CID. A storage pool can reference either the Safecloud root CID or any of its data-derived aliases.

### Verification

Anyone can verify an alias:

1. Fetch the content by its Safecloud root CID.
2. Reassemble the file from chunks.
3. Compute the external hash (SHA-256 of the whole file, IPFS CID, etc.).
4. Compare with the alias.

If they match, the alias is valid. No trust in the alias publisher is needed — the mapping is deterministic from the bytes.

### Deduplication across aliases

When a Drop stores content that arrives via two different aliases (the same HuggingFace model uploaded by two different users), the chunks are identical and deduplicate automatically. The Drop stores the bytes once and both aliases resolve to the same chunks.

This is the natural consequence of content addressing. A storage pool for `sha256-whole:abc123` and a pool for `ipfs-cid:bafyXYZ` pay for storing the same chunks if they refer to the same underlying data.

## Storage pool for a dataset

HuggingFace example:

1. Someone downloads `meta-llama/Llama-3.3-70B-Instruct` (140 GB, multiple files).
2. They chunk each file into a Safecloud archive using the standard content-defined chunking.
3. They publish the root CID and compute data-derived aliases: the SHA-256 of each original file (matching HuggingFace's hash), plus the archive root CID.
4. They create a storage pool: `createPool(safebux, keccak(rootCid), jetAddress, rate)`.
5. They deposit Safebux. Others who want the model available on Safecloud deposit too.
6. Drops that store the model's chunks claim payment from the pool.
7. Anyone who wants the model fetches it by root CID (or by HuggingFace SHA-256 alias) from any Drop that has it.

If the model is already partially stored on some Drops (because a previous user uploaded it), only the missing chunks need storage. The pool pays for all chunks, but the cost of adding new Drops is marginal — they already have the data.

## Public vs private pools

Pools can fund storage for public or private data:

**Public pools** — the content root is known. Anyone can verify what the pool pays for. Drops know they are storing a specific public dataset. The content is not encrypted (or uses a publicly known key).

**Private pools** — the content root is a hash. Drops store encrypted chunks without knowing what they contain. The pool pays for storage of specific encrypted CIDs. Only the pool creator and authorized users know what the content is. The pool contract does not reveal the content — it only knows the content root hash.

## Multiple pools per content

Different groups can create separate pools for the same content. Each pool has its own balance and rate. A Drop storing that content can claim from all applicable pools. The pools are independent — one running dry does not affect the others.

## Governance

Pools have no admin. The signer address is set at creation and cannot be changed. If the signer's key is compromised, the pool's remaining balance is at risk (the attacker can sign fraudulent claims). Sponsors should monitor pool activity on-chain.

A future version may support multisig signers or time-locked claims. The current design prioritizes simplicity — one signer, one content root, depositors fund it, Drops claim from it.
