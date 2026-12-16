# Resumable uploads (tus)

A Jet accepts the encrypted data track of a file as a tus 1.0.0 upload at `/Safecloud/tus`. A browser that loses its connection, or reloads, continues from the byte where the Jet stopped instead of starting again. `Q.Safecloud.Client.storeResumable` is the client for it, and `Q.Video.upload.safecloud` is the adapter that lets `Streams/video/preview` use it.

## How the pieces fit

`Q.Safecloud.Client.store` encrypts every chunk, builds the Merkle root, and sends each track to the Jet over the socket. `storeResumable` calls `store` with two differences. The root key is derived from a saved seed instead of being random, and the data track goes through `options.putData`, which sends it as one tus upload. The index and meta tracks are a single small chunk each and still go over the socket.

On the Jet, `classes/Safecloud/Tus.js` is a generic tus server: it stages the bytes in a file and calls a hook when the last byte arrives. `classes/Safecloud/TusIngest.js` is the hook. It reads the staged frames back, computes each chunk's CID, and passes batches to the same subtree put that the socket path uses, with the same `chunkOffset` and `totalChunks` bookkeeping. That put is idempotent per `(rootCid, link, offset)`, so running an ingest twice is safe.

## Why resuming works with client-side encryption

tus addresses bytes by offset. A resumed upload is correct only if the bytes at offset N are the same on every attempt. AES-GCM with a random IV gives different bytes every time, so a retry of a `store()` call can never continue a previous upload: it picks a fresh random root key and every ciphertext byte differs.

`store()` derives each chunk's key and IV from the root key and the chunk index, so the ciphertext is a pure function of the root key and the plaintext. Keep the root key and a retry reproduces the same ciphertext, CIDs and rootCid. Nothing has to be written to IndexedDB except the key material. The ciphertext is recomputed on the retry, which is cheap once key derivation is HKDF-only (see below).

Keeping a root key creates a hazard. The key and IV for chunk 0 are the same for every file encrypted under that root key. A different file, the same file cut at a different chunk size, or the same file with a different title in its metadata would encrypt different plaintext under an identical key and IV, and AES-GCM leaks the XOR of the plaintexts and the authentication key when that happens. `storeResumable` therefore derives the root key as

```
rootKey = HKDF(seed, "safecloud.resume.rootKey", context)
```

where `seed` is 32 random bytes saved in IndexedDB before the first byte is uploaded, and `context` is the canonical JSON of everything that changes an encrypted byte: the SHA-256 of the file, `chunkSize`, `treeN`, `chunkBoundaries`, the fields that `store()` writes into `track/meta` (title, type, description, price, creator address, income contract, split, revenue, size), and the index. Changing any of them gives a different root key. A stale or colliding seed record is harmless, because it can only produce the same key for the same plaintext.

Two values in `store()` used to differ from run to run and are now fixed by the saved record. The `created` timestamp in the meta chunk is saved with the seed and passed in as `options.created`. The index chunk's IV is derived from the index key when `options.reproducible` is set, where `store()` otherwise draws a random IV. Both options default to off, so a plain `store()` call behaves as before.

The seed record is deleted when `store()` completes. The caller keeps the returned `rootKey`, which is the decryption capability. Records that were never completed are deleted after seven days.

## Wire format

The body of the upload is one frame per chunk, in chunk order:

```
[ u32be ciphertext length ][ iv, 12 bytes ][ ciphertext ][ tag, 16 bytes ]
```

`Upload-Length` is the sum of the frame sizes. The Jet never holds a key. A chunk's CID is SHA-256 over ciphertext followed by tag, which the Jet computes itself.

`Upload-Metadata` keys, all UTF-8 strings:

| key | required | meaning |
| --- | --- | --- |
| `rootCid` | yes | Merkle root of the whole object |
| `chunkCount` | yes | number of frames |
| `treeN`, `treeDepth` | no | tree shape, stored in the Jet's CID index |
| `cidsDigest` | no | hex SHA-256 of the chunk CIDs joined with a newline. Checked before anything is stored |
| `tags` | no | JSON array of strings attached to each chunk |
| `grants`, `payments` | no | JSON arrays, passed to the subtree put unchanged |
| `publisherId`, `streamName` | no | enable the Streams write check |
| `link` | no | only `track/data`, which is the default, is accepted |

The tus client fingerprint is `safecloud-tus:<cidsDigest>:<length>`. It names the ciphertext, so an upload can only resume against bytes that are identical, and the file name plays no part.

## Status after the last byte

Pushing thousands of chunks to Drops can take longer than an HTTP request should, so the Jet finishes in the background. `HEAD` on the upload URL reports:

| header | value |
| --- | --- |
| `Safecloud-Status` | `receiving`, `staged`, `storing`, `stored` or `failed` |
| `Safecloud-Stored`, `Safecloud-Total` | chunks handed to Drops so far, and in all |
| `Safecloud-Error` | the reason, when the status is `failed` |

`storeResumable` polls this and reports `onProgress(stored, total)`. A failed ingest keeps the staged bytes. An empty `PATCH` at `Upload-Offset = Upload-Length` runs it again, and the client does that once on its own. The staged file is deleted when the status becomes `stored`, and the small status record stays until it expires.

Before storing anything, the Jet makes a pass over the staged file that checks the framing and the `cidsDigest`. A resumed upload whose bytes differ from the first attempt is refused at that point and no chunk reaches a Drop.

## Configuration

Under `Safecloud.tus` in the Jet's config:

| key | default | meaning |
| --- | --- | --- |
| `disabled` | false | do not mount `/Safecloud/tus` |
| `dir` | `<app dir>/local/Safecloud/tus` | where uploads are staged |
| `maxSize` | 4 GiB | largest single upload |
| `expireMs` | 24 hours | an upload with no activity for this long is deleted |
| `maxActive` | 64 | most unfinished uploads at once, then 429 |
| `maxStagedBytes` | 32 GiB | most declared bytes across unfinished uploads, then 507 |
| `corsOrigin` | `*` | `Access-Control-Allow-Origin`. The body is ciphertext |
| `batchBytes` | 6 MiB | plaintext bytes per subtree put during the ingest |

If `Safecloud.requireGrants` is set, creating an upload without `grants` metadata is refused with 403, and the grants are verified by the subtree put. `Safecloud.requirePayment` applies as it does on the socket path: with no `payments` metadata the put refuses and the upload ends in `failed`. Reservations (`payload.reservation`) are not supported over tus.

## Client

```js
const result = await Q.Safecloud.Client.storeResumable(
    { data: file, name: file.name, type: file.type },
    {
        onUploadProgress: (sent, total) => { /* bytes of the tus transfer */ },
        onProgress: (stored, total) => { /* chunks the Jet has handed to Drops */ }
    }
);
// result = { manifest, rootKey }
```

The options of `store()` apply, except `key`, `videoKey` and `version`. Additional options: `tusEndpoint` (default: the Jet URL plus `/Safecloud/tus`), `tusOptions` (merged into the `tus.Upload` options, for example `chunkSize`, `retryDelays`, `urlStorage`), `resumeStore` (`get`, `set`, `remove`, each returning a Promise; default IndexedDB, or memory where IndexedDB is missing, in which case a reload loses the seed), `tus` (the tus-js-client module; default `window.tus`, loaded from `Q/js/tus.min.js`), and `fetch`.

To resume after a reload, call `storeResumable` again with the same file and options. tus-js-client finds the earlier upload URL in its own URL storage, asks the Jet for the offset, and sends the rest. The whole file and the whole ciphertext are held in memory during the call, as in `store()`.

## Qbix video adapter

`Safecloud.js` registers `Q.Video.upload.safecloud`, the same mechanism the Streams plugin uses for its `muse` and `vimeo` adapters, so Streams needs no change. Set `Q.videos.provider = "safecloud"`. For video files the adapter first runs `buildVideoIndex`, as `Safecloud/upload` does, so the HLS player can stream the result, and falls back to storing the file as it is if that fails. If the remux is not byte-for-byte the same on a retry, the content hash differs, a new seed is made, and the upload starts over, which is safe but not resumed.

The adapter writes `provider`, `Safecloud.rootCid`, `Safecloud.manifest` (public, no key in it), `Q.file.size` and `duration` to the stream attributes. The root key is the decryption capability. It is written to the stream only when `Q.videos.safecloud.storeKeyInAttributes` is true, because attributes are sent to the Qbix server and are readable by everyone who can read the stream. Turn that on when the stream's read access is the access control you want for watching. Otherwise take the key from `res.safecloud` in the callback.

## Key derivation without signatures

`Q.Crypto.delegate` derives a child secret with one HKDF call, then also derives a P-256 keypair, hashes it, loads `sha3.js` and signs a delegation statement. `store()` kept only the secret, so every level of the tree for every chunk cost two public-key operations in JavaScript on the main thread whose results were discarded. `_.deriveByPathFast` computes the secret alone:

```
child = Q.Data.derive(parent, "q.crypto.delegate." + label, { size: 32 })
```

and memoizes each tree node's promise for the duration of one upload. `store()` uses it unless `options.useDelegate` is set. `tests/tus_client.test.js` checks it against the platform's real `Q.Crypto.delegate` for treeN 2, 3 and 4 and up to 100 chunks, and against the key navigation in `web/js/Safecloud/sw.js`, which is written independently. On a 41-chunk upload the old path ran 291 delegate ceremonies and the new path runs 4.

## Tree-parallel encryption

`EncryptParallel.js` encrypts chunks concurrently using the key derivation tree. Each chunk's encryption key and IV are derived deterministically from the root key via HKDF, following the same `Q.Crypto.delegate` tree path that `store()` uses. Once all leaf keys are derived (sequential, O(N) HKDF calls with memoisation of shared ancestors), the actual AES-256-GCM encryption runs across a `worker_threads` pool. The parallel output is byte-identical to sequential encryption.

```js
var ep = EncryptParallel.create({ workers: 4 });
var r  = await ep.encrypt(plainChunks, rootKey, { treeN: 2 });
// r.frames, r.cids, r.rootCid, r.treeDepth
ep.close();
```

Workers receive only their leaf key and IV, never the root key.

## Rsync-style sync

`SyncEngine.js` lets a client upload only the chunks a Jet doesn't have. Three strategies, cheapest first:

1. **Merkle tree walk** — when the Jet has the previous version's CID list, walk both Merkle trees top-down. Each internal node has a hash. Matching subtree hashes are skipped entirely. For 10,000 chunks with 500 changed, the walk compares about 2,000 nodes instead of 10,000.
2. **CID list** — client sends its CIDs, Jet checks its index, replies with the missing ones. Safe because the client is about to upload those CIDs anyway.
3. **Bloom filter** — for large archives, the Jet builds a bloom (Q.Data.Bloom) of the CIDs it has, scoped to the client's list, so the client can test locally. False positives cause harmless redundant uploads (the put is idempotent).

```
POST /Safecloud/sync/diff
{ "cids": [...], "oldCids": [...] }
→ { "missing": [...], "have": 9500, "total": 10000, "strategy": "merkle" }
```

The client then sends only the missing chunks via tus with `syncMode: "partial"` in Upload-Metadata.

## Tests

```
npm i -D tus-js-client
node tests/tus.test.js
node tests/encrypt_parallel.test.js
node tests/sync_engine.test.js
QBIX_Q_PLUGIN=/path/to/platform/plugins/Q node tests/tus_client.test.js
```

`tests/tus.test.js` covers the protocol over raw HTTP (creation, offsets, checksum, partial bodies, concurrent PATCH, termination, expiry, quotas, restart recovery) and the ingest through the real `Jets.listen()` with the real tus-js-client, including an upload cut off and resumed, a digest mismatch, a Drop outage followed by an empty-PATCH retry, and the grant and payment gates.

`tests/encrypt_parallel.test.js` (40 assertions) verifies tree key derivation for treeN 2, 3 and 4, sequential and parallel encryption correctness, deterministic re-encryption, nonce safety (different root key or treeN → all IVs differ), tus wire format compatibility, and performance comparison.

`tests/sync_engine.test.js` (47 assertions) covers CID list negotiation, bloom filter negotiation with false-positive verification, set-based Merkle diff, tree-walk Merkle diff with subtree skipping, auto-strategy selection, end-to-end encrypt→diff→partial-upload, Merkle root consistency with Q.Data.Merkle, the HTTP sync/diff endpoint, and 10,000-CID scale tests.

`tests/tus_client.test.js` loads the platform's own `Q.Data` and `Q.Crypto.delegate` sources and `sw.js` as references. It checks that the output of `store()` is unchanged by the fast path, that a retry reproduces every byte and every IV, that seven variants of the input (one byte changed, another chunk size, another tree arity, another description, another price, another index, one byte shorter) never share an IV with the original even when the seed record is the same, and that an upload interrupted in the middle resumes at the Jet's offset, ends with the same rootCid as an uninterrupted run, and decrypts with `sw.js` to the original file. Not covered: a real browser, IndexedDB, real Drops, and the video remux.
