# PLAN: Tree-parallel encryption + rsync-style sync (Safecloud 5.1b)

Status: DRAFT
Depends on: tus patch (applied), Q.Data.Prolly, Q.Data.Merkle, Q.Data.Bloom

## Context

The tus patch gives us resumable byte-level uploads. This plan adds two things on top of it:

1. **Tree-parallel encryption** — encrypt chunks concurrently instead of sequentially
2. **Rsync-style sync** — use prolly tree diffs and bloom filters to upload only what's missing from an archive or a Drop, without exposing what is stored

Both operate under the security boundary: clients hold keys, Jets never see plaintext, Drops never see keys.

---

## Part A: Tree-parallel encryption

### A1. The current bottleneck

`store()` encrypts chunks sequentially on the main thread. For each chunk it walks the key derivation tree from root to leaf (one `Q.Crypto.delegate` call per tree level). With treeN=2 and 41 chunks, that's 291 delegate ceremonies. `deriveByPathFast` cut the ceremony cost (4 HKDF calls instead of 291 public-key operations), but the encryption loop itself is still serial: encrypt chunk 0, then chunk 1, then chunk 2.

AES-GCM encryption is CPU-bound. Each chunk is independent once you have its derived key and IV. The tree structure already tells you which chunks can run in parallel.

### A2. Architecture

```
                    rootKey
                   /       \
              left            right
             / \              / \
         LL    LR          RL    RR
        / \   / \         / \   / \
       c0 c1 c2 c3      c4 c5 c6 c7     ← leaf keys, one per chunk
```

Every subtree is independent once its parent key is derived. The derivation path from root to leaf is O(log_N(chunks)) HKDF calls. Once a leaf key is derived, encryption of that chunk can happen on any thread.

### A3. Implementation: `encryptTreeParallel`

New module: `web/js/Safecloud/encryptParallel.js` (browser) and `classes/Safecloud/EncryptParallel.js` (Node).

```
encryptTreeParallel(plainChunks, rootKey, options)
  → Promise<{ frames: Buffer[], cids: string[], rootCid: string }>
```

**Step 1: Derive all leaf keys.** Walk the tree top-down. At each internal node, derive the left and right child keys with one HKDF call each. This is sequential but fast (pure HKDF, no public-key ops). For N chunks with treeN=2, this is 2×N HKDF calls total.

**Step 2: Encrypt chunks in parallel.** Once all leaf keys are in hand, partition the chunks across workers. Each worker receives `(chunkIndex, leafKey, plaintextChunk)` and returns `(frame, cid)`.

- **Browser:** Use a pool of Web Workers (default: `navigator.hardwareConcurrency` or 4). Each worker imports SubtleCrypto. The main thread posts chunks to workers round-robin. Workers post back `{ index, frame, cid }`.
- **Node:** Use `worker_threads`. Same pool pattern. For Node 18+, `crypto.subtle` is available in workers.
- **Fallback:** If workers aren't available (old browser, restricted env), encrypt sequentially on the main thread as today.

**Step 3: Assemble.** Collect frames in chunk order. Compute Merkle root from CIDs. Return.

### A4. Integration with `storeResumable`

`storeResumable` currently calls `store()` which encrypts sequentially then sends via tus. With tree-parallel encryption:

1. Derive root key from seed + context (unchanged)
2. `encryptTreeParallel(chunks, rootKey)` → frames + CIDs
3. Concat frames into the tus upload body
4. Send via tus (unchanged)

The tus body is still a sequential byte stream. The parallelism is in producing the frames, not in sending them. For a 1 GB file with 1 MB chunks, encrypting 1000 chunks across 8 workers is ~8× faster than serial.

### A5. Streaming variant

For very large files that don't fit in memory, we can pipeline derivation → encryption → tus send:

1. Derive leaf keys for the next batch (e.g. 64 chunks)
2. Encrypt that batch in parallel across workers
3. Stream the encrypted frames to the tus upload as they complete
4. Repeat until all chunks are processed

This requires `creation-defer-length` in the tus protocol (upload length not known upfront) or a pre-computed total from the file size and chunk size (which we do have). Since we know the file size and chunk size, we can compute the exact Upload-Length before starting, so no protocol change is needed.

### A6. Test plan

- Verify tree-parallel output is byte-identical to sequential output for treeN 2, 3, 4
- Verify CIDs and rootCid match
- Benchmark: serial vs 2, 4, 8 workers on 100-chunk and 1000-chunk files
- Verify deterministic re-encryption (same seed → same bytes) for tus resume
- Verify the nonce-safety invariant: different file/context → different IVs even with same seed

---

## Part B: Rsync-style sync with prolly trees and bloom filters

### B1. The problem

When a client uploads a file that partially overlaps with something already on Drops (e.g. an updated version of a large archive, a re-upload after a partial failure, or syncing between devices), the current approach re-uploads everything. With content-defined chunking (CDC) and content-addressed CIDs, many chunks will be identical. We want to upload only the missing ones.

This is the rsync problem: given two sets of chunks (local and remote), find the difference and transfer only what's needed.

### B2. The constraint

Drops must not reveal what they store. A naive "send me your CID list" leaks the archive's contents to anyone who asks. The client must be the one comparing.

Jets sit between clients and Drops. A Jet can know which CIDs are stored (it routes them), but it must not reveal which CIDs belong to which user or archive. Bloom filters let the Jet say "I probably have this" without enumerating what it has.

### B3. Architecture

```
Client                         Jet                          Drop
  |                             |                             |
  |  1. "I have rootCid X,     |                             |
  |     here's my CID bloom"   |                             |
  |  ─────────────────────►    |                             |
  |                             |  2. Jet checks its CID     |
  |                             |     index against bloom     |
  |                             |     (no Drop query needed   |
  |                             |      for cached ranges)     |
  |  3. "these CIDs are        |                             |
  |     probably missing"       |                             |
  |  ◄─────────────────────    |                             |
  |                             |                             |
  |  4. Client sends only      |                             |
  |     the missing chunks     |                             |
  |  ─────────────────────►    |  5. Jet puts to Drops       |
  |                             |  ─────────────────────►    |
```

### B4. Protocol: `Safecloud/sync/diff`

New socket event or HTTP endpoint on the Jet.

**Request (client → Jet):**
```json
{
  "rootCid": "bXYZ...",
  "cids": ["bAAA...", "bBBB...", ...],
  "bloom": "<base64 of Q.Data.Bloom with all CIDs>"
}
```

The client sends either an explicit CID list (for small trees) or a bloom filter (for large trees). The bloom is built from the full set of CIDs in the archive.

**Response (Jet → client):**
```json
{
  "missing": ["bAAA...", "bCCC...", ...],
  "have": 847,
  "total": 1000
}
```

The Jet walks its CID index (the same one `_cidIndex` uses today) and checks each CID against the bloom or the explicit list. CIDs not in the index are reported as missing. The client then uploads only those chunks.

### B5. Using the prolly tree for efficient diff

When the client already has a previous version of the same archive on the Jet (same rootCid prefix, or a known parent rootCid), `Prolly.diff(oldRoot, newRoot, store)` computes the structural diff in O(diff × log n), skipping entire subtrees that haven't changed.

The store adapter for the diff is the Jet's CID index mapped to prolly tree nodes. The client sends the new tree's root hash. The Jet has the old tree's root hash. The diff tells both sides which chunks are new, deleted, or changed, without transferring the entire tree.

**Flow:**
1. Client: "I want to update archive rootCid=X. My new root is Y."
2. Jet: looks up X in its prolly tree store, runs `Prolly.diff(X, Y, jetStore)` — but wait, the Jet doesn't have Y's tree nodes yet.
3. Resolution: the client sends the prolly tree nodes of Y that differ from X. This is exactly what `Prolly.diff` would traverse. The client runs the diff locally (it has both trees) and sends only the new nodes + the new leaf CIDs.

This is rsync-style: the client knows both states, the Jet knows the old state, and only the delta crosses the wire.

### B6. Bloom filter negotiation for cold sync

When the Jet doesn't have the old tree (first upload to this Jet, or the Jet lost its index), the prolly diff can't help. Fall back to bloom filter negotiation:

1. Client builds `Q.Data.Bloom.fromElements(allCids, { falsePositiveRate: 0.01 })` — a compact bitfield.
2. Client sends the bloom to the Jet.
3. Jet tests each CID in its index against the bloom. CIDs the bloom says "no" to are definitely not in the client's set (but that's backwards — we want CIDs the client has that the Jet doesn't).

Correction: the bloom should represent the Jet's CID inventory, not the client's. But the Jet can't send its full bloom to the client (that leaks what it stores). So:

**Revised flow:**
1. Client sends its full CID list (or a bloom of its CIDs).
2. Jet checks each client CID against its own index. Reports which ones it doesn't have.
3. Client uploads only those.

This is safe because the client is revealing its own CIDs (which it's about to upload anyway), and the Jet reveals only "I don't have these" (which is equivalent to what the upload would discover).

For large archives (millions of CIDs), the client sends a bloom instead of the full list. The Jet tests each of its own CIDs against the client's bloom to confirm it has them. CIDs the bloom says the client has, the Jet skips. CIDs the bloom says the client doesn't have — false positives might cause the Jet to request re-upload of chunks it already has, but that's harmless (the put is idempotent).

Wait — we want the opposite direction. The client wants to know what the Jet is MISSING. So:

**Final correct flow:**
1. Client sends its CID list to the Jet.
2. Jet replies with the subset it doesn't have.
3. Client uploads only those.

For privacy: the client is about to upload all these CIDs anyway, so sending the list leaks nothing beyond what the upload itself would reveal. The Jet's response ("I already have bAAA") reveals that some other user uploaded the same ciphertext chunk, but CIDs are SHA-256 of ciphertext, and without keys the Jet can't tell what the plaintext is. Cross-user dedup is already how Safecloud works.

**Optimization with bloom for the response:**
If the Jet has most of the CIDs, it's cheaper to send a bloom of what it HAS (the client can test locally):
1. Client: "here are my 10,000 CIDs"
2. Jet: "here's a bloom filter of the 9,500 I already have" (compact, ~12 KB at 1% FPR)
3. Client: tests each CID locally, uploads the ~500 that the bloom says the Jet doesn't have. False positives mean a few of the 500 are actually there already, but the put is idempotent.

This is safe because the Jet's bloom is scoped to the CIDs the client asked about, not the Jet's full inventory.

### B7. Merkle tree above the prolly tree

Safecloud already has a Merkle tree (Q.Data.Merkle) built from chunk CIDs. The Merkle root IS the rootCid. For tree comparison:

- **Same Merkle root** → trees are identical, nothing to sync
- **Different Merkle root** → walk down both trees, compare subtree hashes, identify which branches differ

This is the classic Merkle sync algorithm. Combined with the prolly tree for key-value data:

```
Layer 3:  Merkle root (rootCid)        ← identity check
Layer 2:  Merkle interior nodes        ← subtree comparison
Layer 1:  Prolly tree nodes            ← structural diff for KV data
Layer 0:  Encrypted chunks (CIDs)      ← the actual data
```

For archive sync, the Merkle tree is sufficient (chunks are ordered, Merkle tree is deterministic). The prolly tree is for the DB layer (key-value data where insertions shift positions).

### B8. `SyncEngine` module

New module: `classes/Safecloud/SyncEngine.js`

```js
SyncEngine.diff(localCids, remoteCids)
  // → { missing: CID[], extra: CID[] }

SyncEngine.merkleSync(localRoot, remoteRoot, store)
  // → { toUpload: CID[], toDelete: CID[] }

SyncEngine.bloomNegotiate(localCids, jetEndpoint)
  // → Promise<CID[]>  (CIDs to upload)
```

### B9. Integration with tus

After the diff/negotiation phase identifies the missing chunks:

1. Build frames for only the missing chunks
2. Update the tus Upload-Metadata: `chunkCount` = missing count, `cidsDigest` = digest of missing CIDs, `syncMode` = "partial"
3. Send via tus as today
4. Jet ingest processes only the missing chunks, then updates the Merkle root

The existing `TusIngest.js` two-pass validation still works: it checks the frames it receives against the declared cidsDigest.

### B10. Test plan

- Prolly diff: build two trees with 1000 entries, change 50, verify diff returns exactly 50
- Bloom negotiation: 10,000 CIDs, Jet has 9,500, verify client gets back ~500 missing
- Bloom false positive rate: verify < 2% with 0.01 configured rate
- Merkle sync: two versions of a 1000-chunk file with 100 chunks changed, verify only 100 are uploaded
- End-to-end: upload a file, modify 10%, re-upload via sync, verify only the delta is transferred
- Security: verify the Jet never receives plaintext or keys during the sync protocol

---

## Part C: Implementation phases

### Phase 1: Tree-parallel encryption (this turn)
- [ ] `EncryptParallel.js` — Node.js tree-parallel encryption with worker_threads
- [ ] `encryptParallel.browser.js` — Browser version with Web Workers
- [ ] Integration into `storeResumable` with `options.parallel` flag
- [ ] Tests: correctness, determinism, nonce safety

### Phase 2: Sync diff protocol
- [ ] `SyncEngine.js` — diff computation (Merkle walk + bloom negotiation)
- [ ] New socket event `Safecloud/sync/diff` on Jets
- [ ] HTTP endpoint `POST /Safecloud/sync/diff` for REST clients
- [ ] Client-side `Q.Safecloud.Client.syncDiff(rootCid, cids)` → missing CIDs

### Phase 3: Partial tus upload
- [ ] Extend TusIngest to handle `syncMode: "partial"` metadata
- [ ] Partial frame assembly (only missing chunks, not full archive)
- [ ] Merkle root update after partial upload
- [ ] Client orchestration: diff → encrypt missing → tus upload → verify

### Phase 4: Prolly tree diff for DB sync
- [ ] Adapt `Q.Data.Prolly.diff` for cross-network comparison
- [ ] Client sends only changed prolly nodes to Jet
- [ ] Jet applies the prolly diff to its local tree
- [ ] Integration with SafeDB replication

---

## Security invariants

1. **Clients hold keys.** All encryption and key derivation happens on the client. Workers receive leaf keys, not root keys.
2. **Jets never see plaintext.** The sync diff operates on CIDs (SHA-256 of ciphertext). The bloom filter contains CIDs, not plaintext hashes.
3. **Drops never see keys.** Unchanged from current architecture.
4. **The sync protocol reveals only CIDs the client intends to upload.** The Jet's response is scoped to those CIDs. The Jet does not enumerate its full inventory.
5. **Cross-user dedup is existing behavior.** Two users uploading the same ciphertext chunk (different keys → different CIDs in practice, unless they share keys via OCP grants) already produces different CIDs. The sync protocol doesn't change this.
6. **Bloom false positives are harmless.** They cause redundant uploads, not data loss. The put is idempotent.
