# Safecloud - decentralised, encrypted, self-pricing data storage and streaming network.

## Get started

Role-based guides in **`GetStarted/`**:

- **[Jet](GetStarted/Jet.md)** — run the coordinator that routes and settles
- **[Drop](GetStarted/Drop.md)** — store & serve encrypted chunks in a browser tab, earn Safebux
- **[Author](GetStarted/Author.md)** — publish encrypted content and set your revenue split
- **[Publisher](GetStarted/Publisher.md)** — a website sponsoring its visitors' viewing (web2 bridge)

# Complete Architecture & API Reference

This document is an overview of the internals of the Safecloud ecosystem. It can serve as the canonical context file for new LLM sessions working on the Safecloud project. It covers architecture, cryptographic design, all method signatures, and the role of OpenClaiming (OCP) in the system.

**Release notes:**

- **[RELEASE_NOTES.md](RELEASE_NOTES.md)** — Full release history from 2.0 through 4.4.
- **[RELEASE_4.0.md](RELEASE_4.0.md)** — Detailed notes for 3.7–4.0.
- **[CHANGELOG.md](CHANGELOG.md)** — Detailed changelog.

**Companion documents** — this README covers the storage and compute primitives. The broader ecosystem is documented across several companion files:

- **[Architecture.md](Architecture.md)** — top-level architecture: the unified triangle (Safecloud pull, Intercloud push, Safebox trust), three-tier WASM execution model, tree API, chat and messaging, SafecloudApp deployment, and comparison with related systems.
- **[Ecosystem.md](Ecosystem.md)** — how the pieces connect: the epoch protocol, keychains, delegated identity, organizations, E2E chat, neighborhood cameras, and the unifying role of the bidirectional hash-chain primitive.
- **[EpochProtocol.md](EpochProtocol.md)** — full implementation reference for the bidirectional hash-chain epoch protocol: data structures, algorithms, invariants, failure modes.
- **[Apps.md](Apps.md)** — SafecloudApps: WASM execution model on Jets, tree API for transparent persistence, triggers, outbound endpoints, rooms and E2E encrypted chat (WebRTC mesh, onion-routed persistence, Safebox push gateway), and SafecloudApp deployment (CLI, dashboard, standard includes, OCP access control).
- **[Flagging.md](Flagging.md)** — content moderation: two-layer scanning architecture (Layer 1: client-side WASM scanning before encryption; Layer 2: Safebox chaperone scanning of stored content via attested TEE with scoped grants), reputation system, corroboration and jury verification, and E2E chat safety (bilateral scanning, batched chaperone delivery, severity-tiered deniability, per-message key escrow under threshold ElGamal).
- **[Attacks.md](Attacks.md)** — threat model: 150+ attack entries across storage, compute, payments, epoch protocol, and chat. Sections 10–11 cover epoch protocol and E2E chat specifically.
- **[AdaptiveStreamer.md](AdaptiveStreamer.md)** — adaptive drop selection for striped downloads: probe algorithm, EMA ranking, drop-side serving policy, micropayment ramping.
- **[docs/container-registry.md](docs/container-registry.md)** — OCI container registry architecture: push/pull flows, layer encryption, CDC deduplication, access control.
- **[LLM.md](LLM.md)** — compact LLM-context primer: all APIs, architecture layers, epoch protocol, keychains, chat, content safety, organizations.
- **[docs/ACCESS.md](docs/ACCESS.md)** — **access control system**: roles (Creator, Publisher, Jet Operator, Viewer), identity (Qbix PRF keys + Ed25519 publisher tokens), the cryptographic grant chain (append-only Merkle log of signed grants/negotiations/revocations), grant lifecycle, embed origin enforcement (Origin header + publisher-signed viewer auth tokens), teaser policy, rate limits, price floors, payment modes (Safebux direct vs. website-sponsored), and full API reference.
- **[docs/PayPerMinute.md](docs/PayPerMinute.md)** — pay-per-minute / pay-per-second streaming: access models, per-chunk key derivation (HKDF), the `POST /Safecloud/key` API, rolling-rewind enforcement, and Safebox build attestation to prevent distributed client hacks.

---

## Installation & Quick Start

Safecloud runs in two modes: as a **Qbix plugin** (full-featured, with Users and Streams) or as a **standalone binary** (single executable, no Qbix/PHP/npm required).

### Standalone binary (recommended for Drops and remote Jets)

Download the latest binary from [GitHub Releases](https://github.com/SafeBots/Safecloud/releases) for your platform (Linux x64, Linux arm64, macOS arm64, Windows x64), or build from source with `npm run build:sea`.

```bash
curl -LO https://github.com/SafeBots/Safecloud/releases/latest/download/safecloud-jet-linux-x64
chmod +x safecloud-jet-linux-x64
mkdir -p local
./safecloud-jet-linux-x64
```

The binary provides its own Q shim (`Q.Data`, `Q.Crypto`, `Q.Crypto.OpenClaim`), Express + socket.io server, and WebAuthn auth. Features that depend on the full Qbix platform (Streams subscriptions, Qbix Users sessions) degrade gracefully. See [`docs/install.md`](docs/install.md) for remote deployment, `--config`, `--port`, and first-access ownership setup.

### Qbix plugin (full platform integration)

Requires the `Users` and `Streams` plugins.

**1. Install the plugin** into your app's `plugins/` directory (symlink or
copy this folder as `plugins/Safecloud`), then register it in your app's
`config/app.json` plugins list.

**2. Add routes** — per Qbix convention, plugins do not ship routes. In your
app's `APP_DIR/config/app.json`:

```json
{ "Q": { "routes": {
    "safecloud/demo": { "module": "Safecloud", "action": "demo" },
    "safecloud/drop": { "module": "Safecloud", "action": "drop" }
}}}
```

**3. Serve the service worker with the right header.** Encrypted streaming
registers `web/js/Safecloud/sw.js` at scope `/`, which browsers only allow
when the file is served with `Service-Worker-Allowed: /`.

- Apache: the shipped `web/js/Safecloud/.htaccess` sets it (ensure
  `mod_headers` is enabled and `AllowOverride` permits it).
- nginx:

```nginx
location ~ /Safecloud/js/Safecloud/sw\.js$ {
    add_header Service-Worker-Allowed "/";
}
```

**4. Configure** in `APP_DIR/local/app.json` (deployment overrides —
defaults live in this plugin's `config/plugin.json`):

```json
{ "Safecloud": {
    "requirePayment": false,
    "jetUrl": "https://your-jet.example.com",
    "jet":          { "address": null, "privateKey": null },
    "safebux":      { "address": null, "chainId": "eip155:56", "perChunkWei": "0" },
    "openclaiming": { "address": null },
    "wallet":       { "privateKey": null },
    "swarm":        { "enabled": false }
}}
```

`jet.privateKey` enables Jet→Drop payment-token signing. `wallet.privateKey`
enables the hyperswarm Jet mesh (experimental — leave unset for single-Jet
deployments). With everything null and `requirePayment:false`, the network
runs in free mode.

**5. Start the Jet** from inside the app:

```bash
npm run jet
```

On first start the Jet generates its own wallet, writes it to
`local/app.json` (file mode 600), and prints the address.

**6. Open** `/safecloud/demo` to upload/stream and `/safecloud/drop` to run
a storage node.

---

## 1. What Safecloud Is

Safecloud is a **decentralised, encrypted, self-pricing storage network** built on top of the Q/Intercoin platform. Files are split into encrypted chunks and
distributed across browser tabs and servers. No node ever sees plaintext — every
chunk is encrypted before it leaves the owner's device, and keys are never
transmitted.

The three network roles are:

| Role | Code | Where it runs |
|------|------|--------------|
| **Cloud** | `Q.Safecloud.Client` | Browser — file owner/consumer SDK |
| **Jets** | `Q.Safecloud.Jets` (client) + `classes/Safecloud/Jets.js` (server) | Browser (socket client) + Node.js (routing server) |
| **Drops** | `Q.Safecloud.Drops` | Browser tabs volunteering IndexedDB storage |

Jets never see plaintext. Drops never see plaintext. Only the Cloud (owner or
authorised grantee) has the keys to decrypt.

Beyond storage, Jets also serve as a compute layer — executing SafecloudApp WASM handlers for triggers, chat rooms, and content moderation workflows. See [Apps.md](Apps.md) for the execution model and [Ecosystem.md](Ecosystem.md) for how storage, compute, identity, and governance unify under a single cryptographic primitive.

---

## 2. Technology Stack

**This is a pure JavaScript project.** Node.js (server) and Web Browser (client).
PHP is present only for compatibility — e.g. verifying OCP payment or
authorisation claims that arrive at a PHP web server before being forwarded.

All crypto runs through:

- `Q.Data.*` — primitive operations: `digest`, `hkdf`, `derive`, `importKey`,
  `encrypt`, `decrypt`, `canonicalize`, and the tree structures `Merkle`, `Prolly`, `Bloom`
- `Q.Crypto.*` — typed signing: `internalKeypair`, `sign`, `verify`, `delegate`, `verifyDelegated`
- `Q.Crypto.OpenClaim.*` — OCP claim envelope: `sign`, `verify`, `canonicalize`, `resolve`
- `Q.Crypto.OpenClaim.EVM.*` — EIP-712 payment + authorisation extensions

Browser implementations use `SubtleCrypto` and dynamic `import()` of noble-curves
(`nist.js`, `secp256k1.js`, `sha3.js`, `eip712.js`, `encoder.js`).
Node.js uses `crypto` built-in and `crypto-js` for keccak256.

---

## 3. Cryptographic Primitives

### 3.1 `Q.Data.derive(seed, label, options)` — HKDF key derivation

The core primitive for the entire key hierarchy. **Every key in Safecloud is
derived from a root secret using this function — nothing is stored except the
root.**

```
seed:    Uint8Array   (must be binary — decode hex/base64 first)
label:   String       (HKDF info / domain separation label)
options.size:    Number  (output bytes, default 32)
options.context: String  (HKDF salt = SHA-256(context), default "")

Returns: Promise<Uint8Array>
```

Internally: `salt = SHA-256(context)`, then HKDF-SHA256 with the label as `info`.
This is byte-identical across browser (SubtleCrypto) and Node.js (crypto built-in)
and PHP.

**Domain separation is critical.** Every label used in Safecloud is unique and
hard-coded in `_internal.js`:

```
safecloud.encryption.root      → encryptionRoot (32 bytes) from rootKey
safecloud.access.root          → accessRoot (32 bytes) from rootKey

Three parallel N-ary trees from one rootCid (binary default):
  Merkle tree    — built bottom up from chunk CIDs (public, cacheable)
  Encryption key tree — built top down via chained Q.Crypto.delegate (Cloud only)
  Access level tree   — built top down via chained Q.Crypto.delegate (Jets enforce)

Same link path array navigates all three:
  ["track","data","0","1"]  → Merkle node / encryption subtreeKey / access grant
safecloud.track.data.{S}.{E}    → subtreeKey for data track chunk range [S, E)
safecloud.track.index           → key for the index track (single encrypted chunk)
safecloud.chunk.key.{i}        → AES-256-GCM key for chunk i (relative)
safecloud.chunk.iv.{i}         → 12-byte IV for chunk i (relative)
safecloud.read.{word}          → label for a read-delegation capability
safecloud.write.{word}         → label for a write-delegation capability
safecloud.admin.{word}       → label for an admin-delegation capability
```

### 3.2 `Q.Data.digest(algorithm, payload)` → Promise<Uint8Array>

SHA-256 (and others). Used directly for CID computation and as a building block
inside `derive` and the tree structures.

### 3.3 `Q.Data.hkdf(ikm, salt, info, length)` → Promise<Uint8Array>

Low-level HKDF-SHA256. Called by `derive`. Rarely used directly.

### 3.4 `Q.Data.encrypt(key, plaintext, options)` → Promise<{iv, ciphertext, tag}>

AES-256-GCM encryption. All three fields are base64 strings.

```
key:              CryptoKey (from Q.Data.importKey)
plaintext:        Uint8Array
options.iv:       Uint8Array|String  (base64 or Uint8Array — MUST be supplied for convergent encryption)
options.additional: Uint8Array       (AAD — additional authenticated data)

Returns: { iv: base64, ciphertext: base64, tag: base64 }
```

The `tag` is always separated out. Safecloud passes `tag` and `ciphertext`
separately everywhere; this matters for `decrypt` and CID computation.

### 3.5 `Q.Data.decrypt(key, ivBase64, ciphertextBase64, options)` → Promise<Uint8Array>

```
options.tag:        base64 String   (16-byte auth tag — appended to ciphertext before decryption)
options.additional: Uint8Array      (must match AAD used at encrypt time, or decryption fails)
```

### 3.6 `Q.Data.importKey(keyBytes, algo)` → Promise<CryptoKey>

Imports raw bytes as an AES-GCM key (default). Used before every
`encrypt`/`decrypt` call.

### 3.7 `Q.Data.canonicalize(object)` → String

RFC 8785 / JCS canonical JSON (keys sorted recursively, deterministic number
serialisation). Used by OCP claim signing. Byte-identical to PHP
`Q_Data::canonicalize()`.

---

## 4. Tree Structures

These tree structures underpin both storage (chunk integrity, routing) and SafecloudDB (the prolly-tree-based encrypted database that stores keychains, chat state, organization roles, and audit logs as tracks). See [Ecosystem.md §Storage: SafecloudDB and Drops](Ecosystem.md#storage-safeclouddb-and-drops) for how SafecloudDB uses prolly trees for O(diff × log n) reconciliation.

### 4.1 `Q.Data.Merkle` — ordered Merkle tree for chunk integrity

Used in Safecloud to commit to the ordered set of CIDs in a file. The
Merkle root is stored in the public manifest and allows any party to
verify that a chunk they received was included in the original upload.

Leaf hashing uses domain-separation prefix bytes:
- Leaves: `SHA-256( 0x00 || leafBytes )`
- Internal nodes: `SHA-256( 0x01 || leftHash || rightHash )`

```js
Q.Data.Merkle.build(leaves)           → Promise<rootHex>
  // leaves: Array<Uint8Array|String>

Q.Data.Merkle.proof(leaves, index)    → Promise<{ proof: Array, rootHex: String }>
  // proof: Array<{ hex: String, side: 'left'|'right' }>

Q.Data.Merkle.verify(leaf, proof, rootHex) → Promise<Boolean>
```

### 4.2 `Q.Data.Prolly` — probabilistic B-tree for inventory reconciliation

Used by Drops and Jets to efficiently reconcile chunk inventories after a
reconnect. Structural sharing means subtrees with equal roots are skipped
entirely — diff is O(diff × log n), not O(n).

```js
Q.Data.Prolly.build(entries, store)           → Promise<rootHash>
  // entries: Array<{ key: String, value: String }>
  // store:   { get(hash)->Promise<node|null>, put(hash,node)->Promise } (optional, defaults to in-memory)

Q.Data.Prolly.get(rootHash, key, store)        → Promise<String|null>

Q.Data.Prolly.set(rootHash, key, value, store) → Promise<newRootHash>

Q.Data.Prolly.delete(rootHash, key, store)     → Promise<newRootHash>

Q.Data.Prolly.diff(rootHashA, rootHashB, store) → Promise<Array<{key, before, after}>>
```

### 4.3 `Q.Data.Bloom` — Bloom filter for cold-start inventory hints

Used on first contact between a Drop and a Jet (before any Prolly tree state
is shared). The Drop sends a compact Bloom filter of all its CIDs; the Jet
can probe for specific CIDs before routing.

```js
Q.Data.Bloom.create(n, p)                    → Promise<BloomFilter>
  // n: expected element count, p: false positive rate (e.g. 0.01)

Q.Data.Bloom.fromElements(elements, p)       → Promise<BloomFilter>
  // elements: Array<String> (CID strings), p: false positive rate

Q.Data.Bloom.fromBytes(uint8array, k, m, count) → Promise<BloomFilter>

Q.Data.Bloom.fromBase64(base64str, k, m, count) → Promise<BloomFilter>

// BloomFilter instance methods:
bloom.add(element)     → Promise (adds via SHA-256 hash)
bloom.test(element)    → Promise<Boolean>
bloom.toBase64()       → String
bloom.toBytes()        → Uint8Array
```

---

## 5. Signing and Keypairs

### 5.1 `Q.Crypto.internalKeypair(options)` → Promise<keypair>

**The only place a secret becomes a private key.** Deterministic, no randomness,
no storage.

```js
options.secret: Uint8Array   (32 bytes recommended)
options.format: 'ES256'|'EIP712'

// ES256 (P-256):
//   privateKey = HKDF-SHA256(secret, "q.crypto.p256.private-key", 32 bytes)
//   publicKey  = P-256 uncompressed point (65 bytes: 0x04 || X || Y)

// EIP712 (secp256k1):
//   seed       = keccak256("q.crypto.k256.private-key" || secret)
//   privateKey = seed mod curveOrder
//   publicKey  = secp256k1 uncompressed point (65 bytes)
//   address    = "0x" + last 20 bytes of keccak256(publicKey[1..64])

Returns: { format, curve, hashAlg, privateKey, publicKey, [address] }
```

### 5.2 `Q.Crypto.sign(options)` → Promise<proof>

Signs a typed message. ES256 signs `SHA-256(canonical JSON payload)`. EIP712
signs the EIP-712 struct hash.

```js
options.secret:      Uint8Array
options.format:      'ES256'|'EIP712'
options.message:     Object
options.types:       Object  (EIP-712 type definitions)
options.primaryType: String
options.domain:      Object  (optional)

// ES256 returns DER-encoded signature
// EIP712 returns 65-byte r||s||v (v = 27 + recovery bit)

Returns: { format, curve, hashAlg, domain, primaryType, digest, signature, signatureHex, publicKey, [address] }
```

### 5.3 `Q.Crypto.verify(options)` → Promise<Boolean>

```js
options.format:      'ES256'|'EIP712'
options.message:     Object
options.types:       Object
options.primaryType: String
options.domain:      Object
options.signature:   Uint8Array|String
options.publicKey:   Uint8Array    (ES256 only)
options.address:     String        (EIP712 — expected signer "0x...")
options.recovered:   Object        (optional — .address written here on EIP712 recovery)
```

### 5.4 `Q.Crypto.delegate(options)` → Promise<delegation>

Derives a child secret and creates a signed proof that the parent authorised it.
Used by `Cloud.grant()` to create scoped access tokens. This same primitive underpins keychain entries (§22), identity delegation ([Ecosystem.md §Delegated identity](Ecosystem.md#delegated-identity)), and organizational role grants ([Ecosystem.md §Organizations and DAOs](Ecosystem.md#organizations-and-daos)).

```js
options.rootSecret: Uint8Array    (parent secret)
options.label:      String        (e.g. "safecloud.read.content")
options.context:    String        (JSON-encoded scope: rootCid, start, end, exp)
options.format:     'ES256'|'EIP712'

// Internally:
//   childSecret = Q.Data.derive(rootSecret, "q.crypto.delegate." + label, {size:32})
//   parentKeypair = Q.Crypto.internalKeypair(rootSecret, format)
//   statement = { parent, label, issuedTime, context, secretHash }
//   proof = Q.Crypto.sign({ secret: rootSecret, message: statement, ... })

Returns: {
  label:     String,
  context:   String,
  secret:    Uint8Array,   // the derived child secret
  statement: Object,
  proof:     Object        // the signed proof (contains signature + publicKey)
}
```

### 5.5 `Q.Crypto.verifyDelegated(options)` → Promise<Boolean>

Verifies one delegation step: the child secret matches `statement.secretHash`,
the statement was signed by the declared parent.

```js
options.format:        'ES256'|'EIP712'
options.statement:     Object
options.signature:     Uint8Array|String
options.derivedSecret: Uint8Array
options.parentPublicKey: Uint8Array  (ES256 only)
options.domain:        Object        (EIP712 only)
options.recovered:     Object        (optional)
```

---

## 6. Safecloud Key Hierarchy

Every file has one master secret: the **rootKey** (32 random bytes). From it,
everything is derived deterministically using `Q.Data.derive`. The owner must
store the rootKey securely — it is not in the manifest. This hierarchy covers per-file storage keys. For identity key management (device keys, key rotation, revocation, recovery), see §22 Keychains below. For the epoch-based key derivation used in E2E chat and group membership, see [EpochProtocol.md](EpochProtocol.md).

```
rootKey  (32 bytes — owner must keep this secret)
  │
  ├─ derive("safecloud.encryption.root")
  │    → encryptionRoot  (32 bytes)
  │         │
  │         ├─ Q.Crypto.internalKeypair(ES256)
  │         │    → encryptionRootKeypair
  │         │       publicKey → stored in manifest
  │         │       used to sign the bindingProof
  │         │
  │         └─ derive("safecloud.subtree.{S}.{E}")
  │              → subtreeKey  (32 bytes, covers chunks S..E-1)
  │                   │
  │                   ├─ derive("safecloud.chunk.key.{i}")  (i = relative index)
  │                   │    → AES-256-GCM key for chunk i
  │                   │
  │                   └─ derive("safecloud.chunk.iv.{i}")
  │                        → 12-byte IV for chunk i
  │
  └─ derive("safecloud.access.root")
       → accessRootBytes  (32 bytes)
            │
            └─ Q.Crypto.internalKeypair(ES256)
                 → accessRootKeypair
                    publicKey → stored in manifest
                    used for future access control (v2+)
```

The **subtreeKey** is the unit of delegation. When the owner grants access to
`[start, end)`, they derive `subtreeKey = derive(encryptionRoot, "safecloud.subtree.{start}.{end}")` and run `Q.Crypto.delegate` on it to produce an OCP capability.

The **grantee** receives:
- `capability.secret` — base64 of the subtreeKey (to decrypt chunks)
- `capability.read` / `capability.write` / `capability.admin` — OCP delegation proofs (to present to Jets)

The grantee derives chunk keys using the **relative** index within their range:
`chunkKey = derive(subtreeKey, "safecloud.chunk.key.{relIdx}")` where
`relIdx = absIdx - start`. This means the keys are identical whether derived
by the owner or the grantee.

### Convergent encryption

All key derivation is **deterministic**. Same rootKey + same content → same chunk
keys → same ciphertext → same CIDs. This enables natural deduplication: if the
same file is uploaded twice with the same rootKey, the Jets/Drops can recognise
the identical CIDs and skip redundant storage.

---

## 7. CID (Content Identifier)

Each chunk's identity is a **CIDv1** string: `'b' + base32(bytes)` where:

```
bytes[0]    = 0x01   CIDv1
bytes[1]    = 0x55   raw codec
bytes[2]    = 0x12   sha2-256 multihash
bytes[3]    = 0x20   32-byte digest
bytes[4..35]= SHA-256(ciphertext || tag)
```

The CID is computed over the **ciphertext concatenated with the auth tag** — not
the plaintext. This means:
- CIDs are safe to share publicly (no plaintext leakage)
- The CID commits to the full authenticated ciphertext including the GCM tag
- Drops can verify they have the right chunk without any keys

`Q.Safecloud.Client._internal.chunkCid(ciphertextB64, tagB64)` and
`Q.Safecloud.Drops.cidFromData(arrayBuffer)` must produce identical values.

---

## 8. Additional Authenticated Data (AAD)

Every chunk is encrypted with AAD:
```
aad = UTF-8("safecloud.chunk:" + absoluteIndex)
```

The AAD binds each ciphertext to its absolute position in the file. Even if an
attacker somehow obtained two chunk keys, they could not swap chunks — the AAD
mismatch would cause GCM authentication to fail.

Note: chunk keys and IVs use the **relative** index within the subtree, but AAD
uses the **absolute** index. This is intentional: the relative index is what the
grantee needs to derive keys, while the absolute index is a unique file-wide
position that prevents cross-chunk confusion.

---

## 9. Manifest (public, no secrets)

The manifest is fully public and shareable. It contains everything needed to
locate, verify, and request chunks — but nothing needed to decrypt them.

```js
{
  v:                       1,
  rootCid:                 String,   // Merkle root of all chunk CIDs
  encryptionRootPublicKey: String,   // base64 — verifies bindingProof
  accessRootPublicKey:     String,   // base64 — for access control (v2+)
  bindingProof: {
    statement: { encryptionRootPublicKey, accessRootPublicKey, rootCid },
    proof:     Object   // Q.Crypto.sign result — verifies these two keys belong together
  },
  chunkCount:              Number,
  chunkSize:               Number,   // bytes per chunk (last chunk may be smaller)
  size:                    Number,   // total file bytes
  name:                    String,
  type:                    String,   // MIME type
  created:                 Number,   // Unix timestamp
  jurisdiction:            String|null,
  aiAttestation:           Object|null
}
```

The `bindingProof` is signed by `encryptionRoot` and commits to both public
keys and the `rootCid`. Anyone can verify the two roots belong to the same file
without knowing any secrets.

---

## 10. Q.Safecloud.Client API

**Browser only.** All methods follow `Q.promisify` convention: they accept an
optional callback as the last argument and also return a `Q.Promise`.

### `Q.Safecloud.Client.defaultChunkSize`
`Number` — default chunk size in bytes (256 × 1024 = 262144).

### `Q.Safecloud.Client.manifestVersion`
`Number` — current manifest version (1).

### Level labels
Mapping Streams-compatible level words (e.g. `'content'`) to numeric levels
is handled internally (`methods/Safecloud/Client/_internal.js:levelFromLabel`).
Pass level *words or numbers* in `grant()` options; there is no public
`levelFromLabel` export.

---

### `Q.Safecloud.Client.store(file, options, callback)` → Promise

Chunks, encrypts, and uploads a file to Safecloud via Jets.

```js
file: {
  data:  Blob,           // file content
  name:  String,
  type:  String,         // MIME type (optional)
  tags:  Array           // optional content tags
}

options: {
  key:           Uint8Array,   // existing rootKey (re-upload / update). Omit to generate random key
  chunkSize:     Number,       // default: Q.Safecloud.Client.defaultChunkSize
  authorizations: Array,       // OCP auth claims to send to Jets (v1: accepted but not verified)
  payments:      Array,        // OCP payment claims (v1: accepted but not verified)
  jurisdiction:  String,       // stored in manifest, null in v1
  aiAttestation: Object,       // stored in manifest, null in v1
  onProgress:    function(uploaded, total)
}

callback(err, {
  manifest: Object,          // fully public — safe to store anywhere
  rootKey:  String           // base64 — MUST be kept secret by the caller
})
```

**Steps:**
1. Generate or accept rootKey
2. Derive `encryptionRoot` and `accessRootBytes` from rootKey
3. Derive keypairs for both roots
4. Read blob → split into chunks of `chunkSize`
5. Derive `subtreeKey` for `[0, chunkCount)`
6. For each chunk (in parallel):
   - Derive `chunkKey[i]` and `chunkIV[i]` (relative index)
   - Encrypt with AAD = `"safecloud.chunk:" + i`
   - Compute CIDv1 from `ciphertext || tag`
7. Build Merkle tree over ordered CIDs → `rootCid`
8. Sign binding statement with `encryptionRoot`
9. Upload all chunks via `Q.Safecloud.Jets.chunkPut()`
10. Return manifest + rootKey

---

### `Q.Safecloud.Client.fetch(manifest, capability, options, callback)` → Promise

Downloads, Merkle-verifies, and decrypts a chunk range.

```js
manifest:   Object   // from store()
capability: {
  // Owner path:
  rootKey:  String   // base64

  // Delegated path:
  secret:   String,  // base64 subtreeKey for [start, end)
  read:     Object,  // OCP delegation proof
  start:    Number,
  end:      Number
}

options: {
  start:          Number,   // first chunk (default 0)
  end:            Number,   // last chunk exclusive (default manifest.chunkCount)
  authorizations: Array,
  payments:       Array,
  onProgress:     function(decrypted, total)
}

callback(err, Blob)
```

**Steps:**
1. Resolve `subtreeKey`:
   - Owner: `derive(encryptionRoot, "safecloud.subtree.0.N")`
   - Delegated: `capability.secret` IS the subtreeKey; verify OCP proof covers all requested chunks first
2. Fetch chunks via `Q.Safecloud.Jets.chunkGet({ rootCid, start, end })`
3. For each chunk: verify Merkle proof against `manifest.rootCid`
4. Decrypt using relative index `i = absIdx - start`:
   - `chunkKey = derive(subtreeKey, "safecloud.chunk.key.i")`
   - `chunkIV  = derive(subtreeKey, "safecloud.chunk.iv.i")`
   - AAD = `"safecloud.chunk:" + absIdx`  (absolute)
5. Reassemble decrypted chunks into a `Blob`

---

### `Q.Safecloud.Client.grant(manifest, rootKey, options, callback)` → Promise

Delegates access to a chunk range. Returns a capability that a grantee passes
to `fetch()` and to Jets as OCP authorization proofs.

```js
manifest:  Object
rootKey:   String|Uint8Array   // base64 or Uint8Array

options: {
  start:      Number,   // first chunk (default 0)
  end:        Number,   // last chunk exclusive (default manifest.chunkCount)
  readLevel:  String,   // Streams word e.g. 'content' (always granted)
  writeLevel: String,   // optional
  adminLevel: String,   // optional
  format:     'ES256'|'EIP712',  // default 'ES256'
  exp:        Number    // Unix timestamp expiry
}

callback(err, {
  secret:   String,   // base64 subtreeKey — grantee uses for decryption
  read:     Object,   // Q.Crypto.delegate proof
  write:    Object|null,
  admin:    Object|null,
  manifest: Object,
  start:    Number,
  end:      Number
})
```

**Steps:**
1. Derive `encryptionRoot` from rootKey
2. Derive `subtreeKey = derive(encryptionRoot, "safecloud.subtree.{start}.{end}")`
3. Build context: `JSON.stringify({ rootCid, start, end, [exp] })`
4. For each requested level, call `Q.Crypto.delegate({ rootSecret: subtreeKey, label, context, format })`
5. Return capability with `secret = base64(subtreeKey)` plus delegation proofs

---

### `Q.Safecloud.Client.reshare(chunks, options, callback)` → Promise

Turns this browser tab into a temporary Drop by storing received encrypted
chunks in IndexedDB and announcing them to Jets. Chunks are always encrypted —
resharing never exposes plaintext.

```js
chunks: Array<{ cid, ciphertext, iv, tag, tags }>
options: { authorizations, payments }

callback(err, { announced: Number })
```

---

## 11. Q.Safecloud.Jets API

**Browser only.** Shared socket client used by both `Cloud` (uploaders/downloaders)
and `Drops` (storage providers). All methods follow `Q.promisify` convention. Jets also execute SafecloudApp WASM handlers — see [Apps.md](Apps.md) for the execution model, including triggers, outbound endpoints, and room/chat handlers.

### Connection

#### `Q.Safecloud.Jets.url` — `String|null`
Override to use a specific server URL instead of `Q.nodeUrl()`.

#### `Q.Safecloud.Jets.connect(callback)` → Promise
Connects (or reuses existing connection) to the Jet server. Safe to call
multiple times. Auto-reconnects with exponential backoff + jitter (±30%,
base 500ms, max 30s) on disconnect.

```js
callback(err, Q.Socket)
```

### Drop lifecycle (called by `Q.Safecloud.Drops.init()`)

#### `Q.Safecloud.Jets.dropRegister(info, callback)` → Promise
Registers this browser tab as a Drop.

```js
info: {
  evmAddress:  String,     // Drop's EVM address (WebAuthn-PRF derived)
  delegation:  Object,     // safecloud:session-delegation OCP claim
  publicKey:   String,     // base64 P-256 session public key
  storage:     { GB: Number },
  prollyRoot:  String|null,
  bloomFilter: String|null
}
callback(err, { dropId: String, cold: Boolean, minStake: String })
```

#### `Q.Safecloud.Jets.dropAnnounce(info, callback)` → Promise
Announces updated storage stats and optionally a new Prolly root or Bloom filter.

```js
info: {
  dropId:      String,
  storage:     { GB: Number },
  used:        Number,           // bytes currently used
  prollyRoot:  String,           // hex Prolly root (optional)
  bloomFilter: String            // base64 Bloom filter bytes (optional, cold-start only)
}
callback(err)
```

#### `Q.Safecloud.Jets.dropDisconnect(callback)` → Promise
Signals intentional offline. Clears the stable `dropId` from `sessionStorage`.

```js
callback(err)
```

### Subtree routing (called by `Q.Safecloud.Client`)

#### `Q.Safecloud.Jets.put(subtree, options, callback)` → Promise
Emits `Safecloud/subtree/put`. Uploads encrypted chunks for a link path;
grant secrets are stripped before anything leaves the browser.

```js
subtree: {
  chunks: Array<{
    cid:        String,     // CIDv1
    iv:         String,     // base64
    ciphertext: String,     // base64
    tag:        String,     // base64
    size:       Number,
    tags:       Array
  }>,
  link:      Array,         // e.g. ["track","data"] or ["track","index"]
  grants:    Array,         // OCP Role A grants ({link,statement,proof,start,end})
  treeN:     Number,        // optional tree metadata
  treeDepth: Number,
  rootCid:   String
}
options: { payments: Array, publisherId: String, streamName: String,
           onProgress: fn(stored, total) }
callback(err, { results: Array<{cid, stored}|false> })
```

Rejects if no Drop stored any chunk, so callers can surface upload failure.

#### `Q.Safecloud.Jets.get(subtree, options, callback)` → Promise
Emits `Safecloud/subtree/get`. Fetches a chunk range by link path; the server
returns chunks with Merkle proofs attached. If
`Q.Safecloud.Jets.cloudEvmPrivateKey` is set, an EIP-712 Cloud→Jet payment
token is auto-signed and attached (see §14).

```js
subtree: { rootCid: String, link: Array, grants: Array, manifest: Object }
options: { payments: Array,          // pre-built tokens (override auto-sign)
           skipPayment: Boolean,     // free/public content
           publisherId: String, streamName: String,
           onProgress: fn(received, total) }
callback(err, {
  chunks: Array<{
    cid:        String,
    iv:         String,   // base64
    ciphertext: String,   // base64
    tag:        String,   // base64
    proof:      Array     // Merkle proof [{hex, side}]
  }|null>
})
```

#### `Q.Safecloud.Jets.dropClaimPayments(payload, callback)` → Promise
Relays accumulated payment tokens to the Jet for on-chain claiming
(Jet covers gas). The payload carries a Drop-side EVM signature over
`{dropId, dropEVM, nonce, tokenCount}` which the Jet verifies before relaying.

### Peer routing
Jet-to-Jet peering is server-side: hyperswarm discovery + authenticated
`safecloud.jet.hello` in `classes/Safecloud/Router.js`. There is no browser
`peerConnect` method.

### Events (Q.Event instances)

| Event | Arguments | Fired when |
|-------|-----------|------------|
| `Q.Safecloud.Jets.onConnect` | `(Q.Socket)` | Socket connects |
| `Q.Safecloud.Jets.onDisconnect` | `()` | Socket disconnects |
| `Q.Safecloud.Jets.onDropPut` | `(payload, ack)` | Jet pushes store request to this Drop |
| `Q.Safecloud.Jets.onDropGet` | `(payload, ack)` | Jet pushes retrieve request to this Drop |
| `Q.Safecloud.Jets.onDropChallenge` | `(payload, ack)` | Jet issues proof-of-storage challenge |
| `Q.Safecloud.Jets.onDropSlashed` | `(payload)` | This Drop's stake is slashed |

`Jets.js` wires `onDropPut` and `onDropGet` directly to `Q.Safecloud.Drops.put()`
and `Q.Safecloud.Drops.get()` so Drops don't need to listen to these events manually.

---

## 12. Q.Safecloud.Drops API

**Browser only.** Stores and serves encrypted chunks using IndexedDB. All
methods follow `Q.promisify` convention.

### Lifecycle

#### `Q.Safecloud.Drops.init(options, callback)` → Promise
Opens IndexedDB, replays the diff log, runs the WebAuthn-PRF delegation
ceremony when needed, and registers with the Jet. Storage cap is an option
here (there is no separate `setStorageMax`).

```js
options: { wallet: Object, storageGB: Number, jetUrl: String }
callback(err)
```

#### `Q.Safecloud.Drops.reset(callback)` → Promise
Clears all IndexedDB stores and announces a reset to the Jet. Keeps the
delegation claim and session keypairs.

### CID
CID computation is internal (`methods/Safecloud/Drops/_internal.js:cidFromData`,
SHA-256 over `ciphertext‖tag`); `put()` recomputes it and rejects chunks whose
supplied `cid` does not match.

### Storage

#### `Q.Safecloud.Drops.put(chunks, options, callback)` → Promise
Stores one or more encrypted chunks in IndexedDB. Evicts LRU chunks if storage
limit would be exceeded.

```js
chunks: Array<{
  cid:        String,     // optional — verified against recomputed CID
  iv:         String,     // base64
  ciphertext: String,     // base64
  tag:        String,     // base64
  tags:       Array       // optional content tags
}>
options: {
  authorizations: Array,  // OCP claims
  payments:       Array   // OCP claims
}
callback(err, {
  results: Array<{ cid: String, stored: Boolean, iv: String, size: Number }>
})
```

#### `Q.Safecloud.Drops.get(cids, options, callback)` → Promise
Retrieves encrypted chunks by CID. Missing chunks are `null` (order preserved).
Updates the LRU `lastAccessed` timestamp.

```js
cids:    Array<String>
options: { paymentToken: Object }   // OCP Payment envelope from the Jet
callback(err, {
  chunks: Array<{ cid, iv: String, ciphertext: String, tag: String }|null>
})
```

When a `paymentToken` is present, the Drop pre-screens the Jet's Safebux
funds on-chain (`availableToday` with `balanceOf` fallback, cached per
`Safecloud.drop.balanceCacheTtlMs`; RPC errors fail open) and returns
all-`null` when insufficient. Tokens are stored for later claiming.

#### `Q.Safecloud.Drops.claimPayments(options, callback)` → Promise
Claims accumulated tokens once total value passes
`Safecloud.drop.claimThresholdSafebux` (or `options.force`). Two paths:
`options.direct:true` submits `paymentsExecute` from the Drop's own wallet;
otherwise the tokens relay through the Jet (`dropClaimPayments`), which pays
gas. Unsigned tokens (`sig: []`) are skipped at claim time.

#### Other methods
`getProllyRoot()`, `getBloomFilter()`, `announce(reason)`, `getStats()` —
see the JSDoc in `web/js/Safecloud.js` for signatures.

---

## 13. Node.js Jet Server (`classes/Safecloud/Jets.js`)

The Jet server routes chunks between Cloud clients and Drop storage providers.
It never decrypts anything. For WASM handler execution, including the `WasmRunner` sandbox, see [Apps.md](Apps.md). For content moderation duties (reputation, flagging, jury coordination), see [Flagging.md](Flagging.md).

### Starting the server

```js
Q.require('Safecloud');
Q.Safecloud.listen(options);
// Returns: { internal: httpServer, socket: socketServer }
```

Host/port come from the standard `Q.listen()` / `Users.Socket.listen()`
config (`Q/nodeInternal`). Safecloud-specific config:
- `Q.Config.get(['Safecloud', 'drop', 'offlineGraceMs'])` (default 60000)
- `Q.Config.get(['Safecloud', 'jet', 'privateKey'])` — payment-token signing
- `Q.Config.get(['Safecloud', 'wallet', 'privateKey'])` — enables the swarm

### Drop registry

```js
Q.Safecloud.Jets.drops      // { dropId → dropRecord }
// dropRecord: {
//   dropId, socketId, socket, clientId, userId,
//   storage: { GB }, used,
//   prollyRoot: String|null,
//   offlineSince: Number|null,
//   registeredAt, reconnectedAt
// }
```

### Server methods

#### `Q.Safecloud.Jets.selectDrops(cids, options)` → Promise<Array<dropRecord>>
Selects Drops to store or serve a set of CIDs — delegates to
`Q.Safecloud.Router` (weighted: stake × reliability × available storage),
up to `options.replication` (default 2) Drops.

#### `Q.Safecloud.Jets.callDrop(drop, method, payload, timeoutMs)` → Promise
Emits an event to a Drop socket and waits for the ack. Rejects on timeout (default 10s).

#### `Q.Safecloud.Jets._reconcileDropInventory(drop, dropReportedRoot)`
After reconnect, diffs the Jet's stored Prolly root against the Drop's reported
root. If equal: no-op. If different: calls `Q.Data.Prolly.diff()` to find the
delta and emits `'dropSync'`. On first contact (no jet-side root): emits
`'dropColdSync'`.

### Server events (Q.EventEmitter)

| Event | Arguments | Fired when |
|-------|-----------|------------|
| `'dropRegister'` | `(drop)` | New Drop registers for first time |
| `'dropReconnect'` | `(drop)` | Existing Drop reconnects |
| `'dropOffline'` | `(drop)` | Drop socket disconnects unexpectedly |
| `'dropDisconnect'` | `(drop)` | Drop intentionally disconnects or evicted |
| `'dropAnnounce'` | `(drop)` | Drop announces updated stats |
| `'dropBloom'` | `(drop, bloomFilterBase64)` | Drop sends Bloom filter (cold start) |
| `'dropSync'` | `(drop, changes)` | Prolly diff completed after reconnect |
| `'dropColdSync'` | `(drop, prollyRoot)` | First contact with this Drop (no prior state) |
| `'dropSlash'` | `(drop, payload)` | PHP signals a verified Proof of Corruption |

### Socket events handled

All socket events under the `/Safecloud/cloud` namespace:

| Event (client → server) | Handler |
|--------------------------|---------|
| `Safecloud/drop/register` | Register or reconnect Drop |
| `Safecloud/drop/announce` | Update stats, Prolly root, Bloom filter |
| `Safecloud/drop/disconnect` | Remove Drop from registry |
| `Safecloud/drop/claimPayments` | Relay Drop payment tokens on-chain (Jet pays gas) |
| `Safecloud/subtree/put` | Route encrypted chunks to Drops by link path |
| `Safecloud/subtree/get` | Fetch chunks from Drops, attach Merkle proofs |
| `Safecloud/chunk/challenge` | Forward proof-of-storage challenge to a Drop |

| Event (PHP → server, internal) | Handler |
|--------------------------------|---------|
| `Safecloud/drop/slash` | Signal stake slashing for a Drop |

---

## 14. OpenClaiming (OCP) in Safecloud

**OCP is the authorisation and payment layer that governs who may store and
retrieve chunks.** All chunk routing goes through Jets, so OCP verification
lives primarily in the Jet server. OCP grants are also the mechanism for keychain entries and identity delegation — see §22 Keychains and [Ecosystem.md §Delegated identity](Ecosystem.md#delegated-identity). For a comprehensive list of attacks on OCP payment and authorisation flows, see [Attacks.md](Attacks.md) sections 5–7.

### What OCP is

An OpenClaim is a JSON envelope:
```js
{
  ocp: 1,
  iss: "example.com",    // issuer
  sub: "alice",          // subject
  stm: { ... },          // statement payload
  nbf: 1700000000,       // not-before Unix timestamp
  exp: 1800000000,       // expiry Unix timestamp
  key: ["data:key/es256;base64,..."],    // array of signer public key URIs
  sig: ["<base64 raw r||s 64 bytes>"]   // corresponding signatures
}
```

All signing uses **raw r||s 64 bytes** (IEEE P1363), NOT DER. Canonical JSON
(RFC 8785) with `sig` stripped is what is actually signed.

### OCP in Safecloud — three roles

**1. Access authorization (`Q.Crypto.OpenClaim.sign/verify` — ES256)**

When `Cloud.grant()` calls `Q.Crypto.delegate()`, it produces an OCP-like proof.
The `capability.read`, `capability.write`, `capability.admin` objects from
`grant()` are delegation proofs that the grantee includes in `options.authorizations`
when calling `Cloud.fetch()` and `Cloud.store()`, which pass them to Jets.

Jets call `Q.Crypto.OpenClaim.verify(claim)` to check:
- The proof is validly signed
- The `context` field encodes a `rootCid`, `start`, `end` that covers the
  requested chunks
- `exp` has not passed

**2. Payment (`Q.Crypto.OpenClaim.EVM.sign/verify` — EIP-712 secp256k1)**

Payment claims are EIP-712 typed-data signed by an Ethereum wallet. They
authorise a metered payment from a payer address to storage-provider addresses
for up to `max` tokens on a given `line` (like a trustline — monotonically
incrementing, so each request just presents a higher `max`).

The canonical `verifyingContract` is `0x9999...9999` on the configured chain.

```js
// Payment claim shape:
{
  ocp:        1,
  payer:      "0x...",      // who pays
  token:      "0x...",      // ERC-20 token address
  recipients: ["0x..."],    // Drop operators to pay
  max:        1000,         // max tokens authorised
  line:       1,            // trustline ID (monotonic nonce)
  nbf:        0,
  exp:        9999999999,
  chainId:    1,
  contract:   "0x9999...9999",
  key:        ["data:key/eip712,0x..."],
  sig:        ["<base64 65-byte r||s||v>"]
}
```

Verification: `Q.Crypto.OpenClaim.EVM.verify(claim, sig, expectedAddress)`

**3. Proof of Storage challenge/response**

Jets issue random challenges: "prove you still have CID X by returning the chunk." The Drop returns the chunk and `Drops.verifyChallengeResponse()` recomputes `SHA-256(ciphertext || tag)` to confirm it equals the requested CID. CID mismatch emits `dropChallengeFail` for reputation tracking.

### Key URI formats

| URI format | Meaning |
|------------|---------|
| `data:key/es256;base64,<SPKI-DER-base64>` | P-256 public key (inline) |
| `data:key/eip712,<0x-address>` | Ethereum address (secp256k1 — recover via ecrecover) |
| `https://example.com/...#path` | URL-hosted key document (fetched + cached 60s) |

### `Q.Crypto.OpenClaim.sign(claim, secret, existing)` → Promise<claim>
Signs a claim with ES256. Derives keypair from `secret`, appends the SPKI key
URI to `key[]` and the raw r||s signature to `sig[]`. Multisig-safe (pass
`existing = { keys, signatures }` to add alongside existing signers).

### `Q.Crypto.OpenClaim.verify(claim, policy)` → Promise<Boolean>
Verifies ES256 and/or EIP712 signatures. Policy: `null` = any 1 valid,
`N` = at least N valid, `{mode:'all'}` = all keys must sign.

### `Q.Crypto.OpenClaim.EVM.hashTypedData(claim)` → Promise<{ digest, payload }>
Builds the EIP-712 typed-data digest for a Payment or Authorization claim.
Auto-detects claim type by field presence.

### `Q.Crypto.OpenClaim.EVM.sign(claim, secret, existing)` → Promise<claim>
Signs an EVM (Payment or Authorization) claim from a secret. Delegates to
`Q.Crypto.sign({ format: 'EIP712', ... })`.

### `Q.Crypto.OpenClaim.EVM.verify(claim, signature, expectedAddress, recovered)` → Promise<Boolean>
Verifies an EVM claim signature. Delegates to `Q.Crypto.verify({ format: 'EIP712', ... })`.

---

## 15. OCP wiring (implemented)

All OCP verification is wired into the production code:

| Location | What it does |
|----------|-------------|
| `Jets.js` `_checkPayments()` | `Q.Crypto.OpenClaim.EVM.verify()` on every payment token, with `ethers.verifyTypedData()` fallback. Enforces time bounds (`nbf`/`exp`), chain allow-list, token allow-list, recipients hash, policy split validation (fractions sum to 10000 bps), and economic admission (Jet must be a payee with `>= minInfraBp`). In signature-only mode (`requirePayment: false`), EIP-712 sig is still the gate; only the on-chain balance pre-screen is skipped. |
| `Jets.js` `verifySubtreeGrant()` | `Q.Crypto.OpenClaim.verify(delegation)` on Drop registration — checks expiry, session-key match, and P-256 signature. Invalid delegation → `Unauthorized` error before the Drop is registered. |
| `Jets.js` chunk/challenge handler | Calls `Drops.verifyChallengeResponse(cid, chunk)` — verifies `SHA-256(ciphertext \|\| tag) == requestedCid`. CID mismatch emits `dropChallengeFail` for reputation tracking. |
| `Drops.js` `verifyAnnounce()` | P-256 signature verification on announce payloads (RFC 8785 canonical JSON, raw r‖s → DER conversion, `crypto.verify`). |
| `Drops.js` `verifyChallengeResponse()` | Content-addressed integrity: recomputes CIDv1 from chunk bytes and compares to the requested CID. |

---

## 16. File Locations

```
plugins/Safecloud/
├── node/
│   └── Safe.js                                    ← Jet server (Node.js)
└── web/js/
    ├── Safecloud/
    │   ├── Cloud.js                               ← Q.Method.define wiring for Cloud
    │   ├── Jets.js                                ← Shared socket.io client (Cloud + Drops)
    │   ├── Drops.js                               ← Browser Drop node (IndexedDB)
    │   └── DataTrees.js                           ← Lazy-loads Merkle/Prolly/Bloom on Q.Data
    └── methods/Q/Safecloud/Cloud/
        ├── _internal.js                           ← Key derivation, CID, chunking helpers
        ├── store.js                               ← Encrypt + upload pipeline
        ├── fetch.js                               ← Download + Merkle-verify + decrypt
        ├── grant.js                               ← Capability delegation
        └── reshare.js                             ← Re-announce held chunks to Jets

classes/Safecloud/
├── ContainerRegistry.js                              ← OCI Distribution Spec v2 registry (4.4)
├── Jets/
│   ├── WasmRunner.js                              ← SafecloudApp WASM execution engine
│   └── _bounded.js                               ← BoundedMap + metered WASM sandbox
├── Attestation/
│   ├── index.js                                  ← Public API (Verifier, Fetcher, Policy, PQClaim, TrustStore)
│   ├── AttestationVerifier.js                    ← Provider dispatch + result normalisation
│   ├── AttestationFetcher.js                     ← JWKS + VCEK network fetches
│   ├── AttestationPolicy.js                      ← scannerCID / provider / PQClaim policy enforcement
│   ├── PQClaim.js                                ← ML-DSA-65 scanner-authorization claims (3.1)
│   ├── TrustStore.js                             ← Pinned root certs for all six providers
│   ├── providers/
│   │   ├── Nitro.js                              ← AWS Nitro: CBOR COSE_Sign1 + cert chain
│   │   ├── GCP.js                               ← Google Cloud Confidential VMs: JWT RS256/ES384
│   │   ├── Azure.js                             ← Azure Confidential VMs: JWT RS256
│   │   ├── OCI.js                               ← OCI Confidential: JWT
│   │   ├── SEV_SNP.js                           ← AMD SEV-SNP: binary report + VCEK cert
│   │   └── TDX.js                               ← Intel TDX: DCAP report + Intel root CA
│   └── util/
│       ├── cbor.js                              ← CBOR decoder (zero deps)
│       ├── jwt.js                               ← JWT decode + signature verification
│       ├── certchain.js                         ← X.509 cert chain validation
│       └── cose.js                              ← COSE_Sign1 verification

plugins/Q/web/js/
├── methods/Q/
│   ├── Data/
│   │   ├── derive.js, digest.js, hkdf.js
│   │   ├── encrypt.js, decrypt.js
│   │   ├── importKey.js, generateKey.js
│   │   ├── canonicalize.js, compress.js, decompress.js
│   │   ├── sign.js, verify.js
│   │   ├── Merkle/ (build, verify, proof, _internal)
│   │   ├── Prolly/ (build, get, set, delete, diff, _internal)
│   │   └── Bloom/  (create, fromElements, fromBytes, fromBase64, _internal)
│   └── Crypto/
│       ├── internalKeypair.js, sign.js, verify.js
│       ├── delegate.js, verifyDelegated.js
│       └── OpenClaim/
│           ├── canonicalize.js, sign.js, verify.js, resolve.js
│           └── EVM/
│               ├── hashTypedData.js, sign.js, verify.js
└── crypto/
    ├── eip712.js        ← standalone EIP-712 encoder (also used by PHP)
    ├── secp256k1.js     ← noble-curves secp256k1
    ├── nist.js          ← noble-curves P-256
    ├── sha3.js          ← keccak_256
    └── encoder.js       ← DER/ASN.1 helpers

classes/Q/
├── Crypto/
│   ├── EIP712.php
│   └── OpenClaim/ (EVM.php)
└── OpenClaim.php, OpenClaim_EVM.php
```

---

## 17. Remaining Work

| Item | Status |
|------|--------|
| OCP authorization verification in Jets | Done — `Q.Crypto.OpenClaim.verify()` in `verifySubtreeGrant()` |
| OCP payment verification in Jets | Done — `Q.Crypto.OpenClaim.EVM.verify()` + `ethers.verifyTypedData()` fallback in `_checkPayments()` |
| Drop proof-of-storage challenge | Done — `verifyChallengeResponse()` computes CIDv1 from chunk bytes |
| Range request CID routing index | Done — `_cidIndex` with `_leafRangeStart()` range resolution |
| Prolly-backed Drop selection | Wired — `Router.onDropRegistered(drop, prollyRoot)` passes the root; Router uses it for coverage-weighted selection when `Q.Data.Prolly` is available |
| `Q.Data.Merkle`/`Prolly`/`Bloom` integration | Wired — Jets.js calls the canonical `Q.Data.*` methods with fallbacks when the platform primitives are available |
| Jet-to-Jet peering (JetSwarm) | Implemented — Hyperswarm-based with Noise encryption, fan-out fetch, CID-range announcements, grant forwarding. Mode 2 (epoch-based Sybil resistance) is documented but not yet activated |
| SafecloudApp WASM runtime | Implemented — `WasmRunner.js` with metered sandbox, host API, receipt chaining, composable `call()` |
| Persistent SafecloudDB (Safecloud 3.2) | Done — checkpoint blobs written to Drops after each handler execution; root CID gossiped to peer Jets; restart recovery from checkpoint index; §27 |
| Jet HTTP file serving (Safecloud 3.2) | Done — `express.static` route at `/Safecloud/player`; any Jet serves `embed.html` + `player.js` for iframe embeds; §28 |
| TEE Attestation (Safecloud 3.0) | Done — six-provider `AttestationVerifier` (Nitro, GCP, Azure, OCI, SEV-SNP, TDX), `AttestationFetcher`, `AttestationPolicy`, pinned `TrustStore`, 71 tests |
| PQClaim ML-DSA-65 (Safecloud 3.1) | Done — `PQClaim.sign/verify`, `AttestationPolicy.requirePQClaim`, 16 tests |
| HashChain bidirectional key derivation (4.3) | Done — `HashChain.js`, forward/backward chains, per-message HKDF, O(1) add/remove within epochs, 52 tests |
| CIDStore content-addressed storage (4.3) | Done — `CIDStore.js`, memory/filesystem/drops backends, capability-gated read tokens, 43 tests |
| DocTree document trees (4.3) | Done — `DocTree.js`, CID-addressed trees, Merkle diff (descend only where CIDs differ), snapshot/load, 56 tests |
| PeerTransport peer mesh (4.3) | Done — `PeerTransport.js`, CID-verified chunk fetch (peer first, server fallback), Yjs relay, awareness, 44 tests |
| GroupEpoch governance (4.3) | Done — `GroupEpoch.js`, owner/quorum/DAO governance models, epoch transitions, 75 tests |
| DropTier storage tiers (4.3) | Done — `DropTier.js`, local/online/detachable tiers, OCP commitments, 43 tests |
| SpotCheck proof-of-storage (4.3) | Done — `SpotCheck.js`, HMAC challenge/verify, graduated slashing, 52 tests |
| RestoreRequest retrieval (4.3) | Done — `RestoreRequest.js`, 5-min deadline, cascade across tiers, 33 tests |
| AntiEclipse consistency (4.3) | Done — `AntiEclipse.js`, transitive hash consistency checks, 36 tests |
| StorageMarket drop selection (4.3) | Done — `StorageMarket.js`, price/latency/reputation selection, cold migration, 40 tests |
| CryptoAgility post-quantum (4.3) | Done — `CryptoAgility.js`, scheme dispatch (Ed25519, ECDH-P256, ML-DSA-65, ML-KEM-768, SPHINCS+), hybrid sign/verify/encapsulate, 85 tests |
| OperatorNotify push (4.3) | Done — `OperatorNotify.js`, multi-channel push notifications, 34 tests |
| Encrypted Container Registry (4.4) | Done — `ContainerRegistry.js`, OCI Distribution Spec v2, CDC-chunked encrypted layers, sub-layer dedup, 83 tests |
| JetLicense network membership (4.5) | Done — `JetLicense.js`, license issuance/verification/revocation, OCP-style signed claims, attested/registered/enterprise types, 67 tests |
| NetworkBootstrap discovery (4.5) | Done — `NetworkBootstrap.js`, hardcoded bootstrap list, directory caching, embed player URL generation, public/private/hybrid modes, 50 tests |
| DropRegistrar authentication (4.5) | Done — `DropRegistrar.js`, browser origin-binding, server challenge-response tokens, capacity enforcement, heartbeat pruning, 66 tests |
| EpochBeacon RANDAO (4.5) | Done — `EpochBeacon.js`, commit/reveal randomness beacon, epoch-rotated DHT positions, epoch proof generation/verification, Sybil resistance for JetSwarm Mode 2, 105 tests |
| Gradual key addition (4.5) | Done — `GroupEpoch.js` QuorumGovernance extended with supermajority (⅔) for add/remove, 7-day probation for new admins, probationary admins excluded from sensitive ops, threshold auto-adjustment, 86 tests |
| Drop hot-CID replication | Not yet — Jets publish hot-N CID signal; Drops subscribe and pin |
| TEE orchestrator (minimal trusted binary) | Not yet — manifest CID attestation for Safebox launch |
| Erasure coding | Not yet — replication only. Future work for bandwidth efficiency |

---

## 18. Q Framework Primitives Used in Safecloud

This section documents the Q platform classes that Safecloud builds on top of,
with notes on exactly where and how each is used. These classes are part of the
Q.js plugin framework shared across all Qbix/Intercoin apps.

---

### 18.1 `Q.Promise` — the promise type

`Q.Promise` is Q's canonical Promise wrapper. It is interchangeable with native
`Promise` and `thenable`. All Safecloud async operations return a `Q.Promise`.

The framework also exposes:
- `Q.resolve(value)` — wraps a value in a resolved promise
- `Q.reject(error)` — wraps an error in a rejected promise
- `Q.Promise.all([...])` — equivalent to `Promise.all`

In Safecloud, `Q.Promise` is the return type of every method in `Q.Safecloud.Client`,
`Q.Safecloud.Jets`, and `Q.Safecloud.Drops`. All crypto primitives (`Q.Data.*`,
`Q.Crypto.*`) also return `Q.Promise`.

---

### 18.2 `Q.promisify(fn, [returnThis], [argCount])` — callback↔Promise bridge

`Q.promisify` wraps a callback-style function so it can be called either as
a callback-accepting function or as a Promise-returning function. This is
how every public method in `Q.Safecloud.Client`, `Q.Safecloud.Jets`, and `Q.Safecloud.Drops`
is defined.

```js
// Declaration pattern:
Q.Safecloud.Client.store = Q.promisify(function (file, options, callback) {
    // ... do async work ...
    callback(null, result);   // or callback(err)
}, false, 2);   // false = don't return `this`; 2 = number of required non-callback args

// Call as callback:
Q.Safecloud.Client.store(file, options, function (err, result) { ... });

// Call as Promise:
Q.Safecloud.Client.store(file, options).then(function (result) { ... });

// Call with no options (promisify handles optional trailing args):
Q.Safecloud.Client.store(file).then(...);
```

The `argCount` parameter tells `Q.promisify` how many non-callback arguments
the function expects, so it can correctly detect whether the caller passed a
callback. For example `store` has `argCount=2` because it expects `(file, options)`.

---

### 18.3 `Q.exports(fn)` — method file declaration

Every `Q.Data.*`, `Q.Crypto.*`, and `Q.Safecloud.Client.*` file is wrapped in
`Q.exports(function(Q, _) { ... })`. This is the Q framework's mechanism
for declaring method files that are loaded on demand.

- `Q` — the global Q namespace, available in every method file
- `_` — a shared internal helpers object loaded via `options.require`, passed
  to all method files in the same sub-namespace (e.g. all `Q.Data.Merkle.*`
  files share the same `_internal.js` helper object `_`)

In Safecloud:
- `Q/Safecloud/Cloud/_internal.js` exports the `_` object used by `store.js`,
  `fetch.js`, `grant.js`, and `reshare.js`
- `Q/Data/Merkle/_internal.js` exports shared Merkle helpers
- `Q/Data/Prolly/_internal.js` exports shared Prolly helpers
- `Q/Data/Bloom/_internal.js` exports the `BloomFilter` class and helpers

---

### 18.4 `Q.extend(target, ...sources)` — shallow object merge

`Q.extend` is Q's equivalent of `Object.assign`. It merges properties from
source objects into target, returning the target. Used throughout Safecloud:

```js
// In store.js — merging context into delegation options:
var context = JSON.stringify(Q.extend(
    { rootCid: manifest.rootCid, start: start, end: end },
    options.exp ? { exp: options.exp } : {}
));

// In node/Safecloud/.js — building a Drop record:
var drop = Q.extend({
    dropId:    dropId,
    socketId:  client.id,
    ...
}, info);
```

---

### 18.5 `Q.Event` — typed, named event system

`Q.Event` is Q's lightweight observable / event system. It differs from
Node.js `EventEmitter` in that each event is a **first-class object** with
its own `.set()` / `.handle()` / `.remove()` methods, and handlers can be
named for later removal.

```js
// Create:
var myEvent = new Q.Event();

// Register a named handler:
myEvent.set(function (payload, ack) {
    // handle the event
}, 'myHandler');

// Fire the event:
myEvent.handle(payload, ack);

// Remove a specific handler by name:
myEvent.remove('myHandler');
```

**Where used in Safecloud:**

`Q.Safecloud.Jets` exposes six `Q.Event` instances:

| Property | Fires when |
|----------|-----------|
| `Q.Safecloud.Jets.onConnect` | Socket connects to Jet server |
| `Q.Safecloud.Jets.onDisconnect` | Socket disconnects |
| `Q.Safecloud.Jets.onDropPut` | Jet pushes a store request to this Drop |
| `Q.Safecloud.Jets.onDropGet` | Jet pushes a retrieve request to this Drop |
| `Q.Safecloud.Jets.onDropChallenge` | Jet issues a proof-of-storage challenge |
| `Q.Safecloud.Jets.onDropSlashed` | This Drop's stake is slashed by the network |

`Jets.js` wires `onDropPut` and `onDropGet` directly to `Q.Safecloud.Drops` by
registering named handlers on them:

```js
Q.Safecloud.Jets.onDropPut.set(function (payload, ack) {
    Q.Safecloud.Drops.put(chunks, payload.options, function (err, result) {
        ack && ack(err ? { error: err.message } : null, result);
    });
}, 'Q.Safecloud.Jets.onDropPut');
```

This means application code can add its own handlers to these events without
removing the built-in wiring:

```js
// Application-level monitoring:
Q.Safecloud.Jets.onDropSlashed.set(function (payload) {
    console.warn('Drop slashed, reason:', payload.reason);
}, 'myApp.slashMonitor');
```

**Node.js: `Q.makeEventEmitter(Safe)`**

On the server side, `node/Safecloud/.js` calls `Q.makeEventEmitter(Safe)` to give
the `Safe` object standard `emit` / `on` / `once` / `off` methods. This is
Q's thin wrapper over Node's `EventEmitter`.

```js
// Listening to Jet-level events in application code:
Safe.on('dropRegister', function (drop) {
    console.log('New Drop:', drop.dropId, drop.storage.GB + ' GB');
});

Safe.on('dropSync', function (drop, changes) {
    // changes: Array<{ key: cid, before: value|null, after: value|null }>
    // Re-route chunks that disappeared from the Drop's Prolly tree
    var disappeared = changes.filter(function (c) { return c.after === null; });
    disappeared.forEach(function (c) { replicateChunk(c.key); });
});
```

---

### 18.6 `Q.Socket` — socket.io wrapper

`Q.Socket` wraps a socket.io client connection with Q conventions. It is
the transport layer for all browser↔Jet communication.

```js
// Connect to a namespace on a server:
Q.Socket.connect(namespace, url, function (err, qs) {
    // qs.socket — the raw socket.io socket
    // qs.socket.emit(event, payload, ackCallback)
    // qs.socket.on(event, handler)
});
```

**Where used in Safecloud:**

`Jets.js` calls `Q.Socket.connect('/Safecloud/', url, ...)` to open the `/Safecloud/`
namespace. All subsequent socket events (`Safecloud/chunk/put`, `Safecloud/drop/register`,
etc.) are emitted and received on `qs.socket`.

Key design decisions:
- **One shared socket** — both `Q.Safecloud.Client` (uploader/downloader) and
  `Q.Safecloud.Drops` (storage provider) share the same `/Safecloud/` namespace connection
  managed by `Q.Safecloud.Jets`. There is no separate socket for each role.
- **Queue before connect** — `_withSocket(fn)` buffers calls made before the
  socket is ready, then drains the queue on connect.
- **Drop identity is stable** — `_dropId()` is derived from `Q.clientId()` and
  stored in `sessionStorage`, so a reconnecting tab presents the same `dropId`
  and the Jet server restores its record rather than creating a new Drop.

`Q.Socket.reconnect(ns, url, options)` is a static helper added by `Jets.js`
for general-purpose reconnect-with-backoff logic. It is not specific to Safe.

---

### 18.7 `Q.Data` — cryptographic and data primitives (complete reference)

All methods return `Q.Promise` and also accept an optional callback as the last
argument. Browser implementations use SubtleCrypto. Node.js uses `crypto` built-in.

#### Encoding / decoding helpers (synchronous)

```js
Q.Data.toBase64(bytes)         → String         // Uint8Array → base64
Q.Data.fromBase64(str)         → Uint8Array      // base64 → Uint8Array
Q.Data.toHex(bytes)            → String          // Uint8Array → lowercase hex
Q.Data.fromHex(str)            → Uint8Array      // hex → Uint8Array
Q.Data.toUint8Array(v)         → Uint8Array      // coerce ArrayBuffer/etc → Uint8Array
```

#### Hash / KDF

```js
Q.Data.digest(algorithm, payload)
// algorithm: 'SHA-256' | 'SHA-384' | 'SHA-512'
// payload: Uint8Array | ArrayBuffer | String (strings are UTF-8 encoded)
// → Promise<Uint8Array>

Q.Data.hkdf(ikm, salt, info, length)
// ikm:    Uint8Array   input key material
// salt:   Uint8Array
// info:   String       context label
// length: Number       output bytes (default 32)
// → Promise<Uint8Array>

Q.Data.derive(seed, label, options)
// seed:            Uint8Array | ArrayBuffer  (MUST be binary — not a string)
// label:           String                   (HKDF info / domain label — must be unique)
// options.size:    Number                   (output bytes, default 32)
// options.context: String                   (salt = SHA-256(context), default "")
// → Promise<Uint8Array>
```

#### Symmetric encryption (AES-256-GCM)

```js
Q.Data.importKey(keyBytes, algo)
// keyBytes: Uint8Array (32 bytes for AES-256)
// algo:     { name, length, usages } (default: AES-GCM 256 encrypt/decrypt)
// → Promise<CryptoKey>

Q.Data.generateKey(algo)
// algo: { name, namedCurve, hash } (default: ECDSA P-256 SHA-256)
// → Promise<{ publicKey: base64, privateKey: base64, algorithm }>

Q.Data.encrypt(key, plaintext, options)
// key:               CryptoKey (AES-GCM)
// plaintext:         Uint8Array
// options.iv:        Uint8Array | base64 String  — REQUIRED for convergent encryption
// options.additional: Uint8Array                 — AAD (authenticated but not encrypted)
// → Promise<{ iv: base64, ciphertext: base64, tag: base64 }>

Q.Data.decrypt(key, ivBase64, ciphertextBase64, options)
// key:               CryptoKey (AES-GCM)
// ivBase64:          base64 String (12 bytes)
// ciphertextBase64:  base64 String (ciphertext WITHOUT tag)
// options.tag:       base64 String (16-byte GCM auth tag — appended before decryption)
// options.additional: Uint8Array   — must match AAD used at encrypt time
// → Promise<Uint8Array>
```

#### Signing (ECDSA, general — not OCP-specific)

```js
Q.Data.sign(data, privateKeyPKCS8Strings, algo)
// data:                     String (UTF-8 encoded before signing)
// privateKeyPKCS8Strings:   Array<base64 PKCS8>
// algo:                     { name, namedCurve, hash } (default ECDSA P-256 SHA-256)
// → Promise<Array<ArrayBuffer>>   (one per key — convert with Q.Data.toBase64)

Q.Data.verify(data, publicKeyRawStrings, signatures, algo)
// data:                  String
// publicKeyRawStrings:   Array<base64 raw public key>
// signatures:            Array<ArrayBuffer | base64 String>
// → Promise<Array<Boolean>>   (one per key)
```

#### Canonicalisation

```js
Q.Data.canonicalize(object)
// RFC 8785 / JCS — keys sorted recursively, stable number serialisation
// NaN and Infinity throw
// → String (synchronous)
```

#### Compression

```js
Q.Data.compress(data, callback, options)
// data:             String | Object (Objects are JSON-stringified)
// options.algorithm: 'gzip' | 'deflate' (default: 'gzip')
// → Promise<ArrayBuffer>

Q.Data.decompress(buffer, callback, options)
// buffer: ArrayBuffer
// → Promise<String>
```

#### Merkle tree

```js
Q.Data.Merkle.build(leaves, callback)
// leaves: Array<Uint8Array | String>  — strings UTF-8 encoded
// → Promise<String>    hex root

Q.Data.Merkle.proof(leaves, index, callback)
// → Promise<{ proof: Array<{hex:String, side:'left'|'right'}>, rootHex: String }>

Q.Data.Merkle.verify(leaf, proof, rootHex, callback)
// leaf:    Uint8Array | String
// proof:   Array<{hex, side}>
// → Promise<Boolean>
```

Domain separation: leaves = `SHA-256(0x00 || bytes)`, internal = `SHA-256(0x01 || left || right)`.

#### Prolly tree

```js
Q.Data.Prolly.build(entries, store, callback)
// entries: Array<{ key: String, value: String }>  — sorted by key internally
// store:   { get(hash)→Promise, put(hash,node)→Promise } | null (defaults to in-memory)
// → Promise<String>   hex root hash

Q.Data.Prolly.get(rootHash, key, store, callback)
// → Promise<String | null>

Q.Data.Prolly.set(rootHash, key, value, store, callback)
// → Promise<String>   new root hash

Q.Data.Prolly.delete(rootHash, key, store, callback)
// → Promise<String | null>   new root hash (null = empty tree)

Q.Data.Prolly.diff(rootHashA, rootHashB, store, callback)
// → Promise<Array<{ key: String, before: String|null, after: String|null }>>
```

Boundary detection: a key is a chunk boundary when `SHA-256(key)[0] < 16`
(branching factor 16, ~16 keys per leaf node). Node identity = `SHA-256(JSON(node))`.

#### Bloom filter

```js
Q.Data.Bloom.create(n, p, callback)
// n: expected elements, p: false positive rate (default 0.01)
// → Promise<BloomFilter>

Q.Data.Bloom.fromElements(elements, p, callback)
// elements: Array<String>  (all SHA-256 calls run in parallel)
// → Promise<BloomFilter>

Q.Data.Bloom.fromBytes(uint8array, callback)
// → Promise<BloomFilter>

Q.Data.Bloom.fromBase64(base64, callback)
// → Promise<BloomFilter>

// BloomFilter instance:
filter.add(element)                   → Promise        (mutates filter)
filter.has(element)                   → Promise<Boolean>
filter.hasMany(elements)              → Promise<Array<Boolean>>
filter.merge(otherFilter)             → Promise        (in-place OR of bit arrays)
filter.falsePositiveRate()            → Number
filter.elementCount()                 → Number
filter.toBytes()                      → Uint8Array
filter.toBase64()                     → String
```

Hashing: Kirsch-Mitzenmacher double hashing — two SHA-256 calls (prefixed `0x00` and
`0x01`) → k positions via `h_i(x) = (h1 + i·h2) mod m`.

---

### 18.8 `Q.Crypto` — typed signing and delegation (complete reference)

All methods return `Q.Promise`. All secrets must be `Uint8Array`.

```js
Q.Crypto.internalKeypair(options)
// options.secret: Uint8Array
// options.format: 'ES256' | 'EIP712'
// → Promise<{ format, curve, hashAlg, privateKey, publicKey, [address] }>
//   ES256:  privateKey = HKDF-SHA256(secret, "q.crypto.p256.private-key", 32)
//   EIP712: privateKey = keccak256("q.crypto.k256.private-key" || secret) mod n

Q.Crypto.sign(options)
// options.secret:      Uint8Array
// options.format:      'ES256' | 'EIP712'
// options.message:     Object
// options.types:       Object     (EIP-712 type defs, also used for ES256 payload)
// options.primaryType: String
// options.domain:      Object     (optional)
// → Promise<{ format, curve, hashAlg, domain, primaryType, digest, signature,
//             signatureHex, publicKey, [address] }>
// ES256:  signature = DER-encoded ECDSA over SHA-256(canonical JSON)
// EIP712: signature = 65-byte r||s||v over EIP-712 struct hash

Q.Crypto.verify(options)
// options.format:      'ES256' | 'EIP712'
// options.domain, types, primaryType, message: same as sign
// options.signature:   Uint8Array | String
// options.publicKey:   Uint8Array     (ES256 required)
// options.address:     String         (EIP712 — expected "0x..." address)
// options.recovered:   Object         (optional — .address written here on EIP712)
// → Promise<Boolean>

Q.Crypto.delegate(options)
// options.rootSecret: Uint8Array
// options.label:      String     (e.g. "safecloud.read.content")
// options.context:    String     (JSON-encoded scope, stored in statement)
// options.format:     'ES256' | 'EIP712'
// → Promise<{ label, context, secret: Uint8Array, statement: Object, proof: Object }>
//   Derives childSecret = Q.Data.derive(rootSecret, "q.crypto.delegate." + label)
//   Signs { parent, label, issuedTime, context, secretHash } with rootSecret

Q.Crypto.verifyDelegated(options)
// options.format:          'ES256' | 'EIP712'
// options.statement:       Object
// options.signature:       Uint8Array | String
// options.derivedSecret:   Uint8Array
// options.parentPublicKey: Uint8Array  (ES256)
// options.domain:          Object      (EIP712)
// options.recovered:       Object      (optional)
// → Promise<Boolean>
// Checks: secretHash matches, signature is valid, signer = declared parent
```

---

### 18.9 `Q.Crypto.OpenClaim` — OCP claim signing and verification

OpenClaim (OCP) is the **claim envelope format** used for authorisation and
payment in Safecloud. It is distinct from `Q.Crypto.sign` — the signing payload
is the whole claim (with `sig` stripped), not a typed-data wrapper.

**Critical difference from `Q.Crypto.sign`:**

| | `Q.Crypto.sign` | `Q.Crypto.OpenClaim.sign` |
|---|---|---|
| Payload | `{domain, primaryType, types, message}` | The claim object itself (sig stripped) |
| Signature format | **DER** (ES256) or r\|\|s\|\|v (EIP712) | **Raw r\|\|s 64 bytes** (IEEE P1363) |
| Used for | `delegate()` capability proofs | OCP claim envelopes sent to Jets/Drops |

Never mix these two signing paths.

```js
Q.Crypto.OpenClaim.canonicalize(claim)
// Strips sig field, applies Q.Data.canonicalize (RFC 8785)
// → Promise<String>   canonical JSON

Q.Crypto.OpenClaim.sign(claim, secret, existing)
// claim:    Object         OCP claim payload
// secret:   Uint8Array     signing secret
// existing: { keys, signatures }  for adding to an existing multisig claim
// Derives ES256 keypair, appends "data:key/es256;base64,<SPKI>" to key[]
// Signs SHA-256(canonical) with noble p256 → raw r||s (not DER)
// → Promise<Object>   claim with key[] and sig[] populated

Q.Crypto.OpenClaim.verify(claim, policy)
// claim:   OCP claim with key[] and sig[]
// policy:  null = at least 1 valid | Number N = at least N | { mode:'all' } = all keys
//          | { minValid: N }
// ES256 keys verified via SubtleCrypto with raw r||s (IEEE P1363)
// EIP712 keys delegate to Q.Crypto.OpenClaim.EVM.verify
// → Promise<Boolean>

Q.Crypto.OpenClaim.resolve(keyStr)
// Resolves a key URI to a parsed key object, cached 60s
// 'data:key/es256;base64,...' → { fmt: 'ES256', value: Uint8Array (SPKI DER) }
// 'data:key/eip712,0x...'    → { fmt: 'EIP712', value: '0x...' }
// 'https://...'              → fetch + follow fragment path → { fmt, value }
// → Promise<{ fmt, value } | Array | null>
```

---

### 18.10 `Q.Crypto.OpenClaim.EVM` — EIP-712 payment and authorisation claims

Used for payment flows where the payer is an Ethereum wallet. The verifying
contract is Intercoin's payment gateway on the configured chain.

```js
Q.Crypto.OpenClaim.EVM.hashTypedData(claim)
// Auto-detects Payment (has payer+token+line) vs Authorization (has authority+subject)
// → Promise<{ digest: Uint8Array(32), payload: { domain, primaryType, types, value } }>

Q.Crypto.OpenClaim.EVM.sign(claim, secret, existing)
// Builds typed payload, calls Q.Crypto.sign({format:'EIP712',...})
// Stores derived Ethereum address as "data:key/eip712,<address>" in key[]
// Signature = 65-byte r||s||v
// → Promise<Object>   claim with key[] and sig[] populated

Q.Crypto.OpenClaim.EVM.verify(claim, signature, expectedAddress, recovered)
// signature: Uint8Array | hex String | base64 String  (65-byte r||s||v)
// expectedAddress: "0x..." | undefined
// recovered: optional Object — recovered.address written here
// → Promise<Boolean>
```

**Payment claim fields:**

```js
{
  ocp:        1,
  payer:      "0x...",           // who pays (recovered from EIP-712 sig)
  token:      "0x...",           // ERC-20 token address (or zero address for native)
  recipients: ["0x...", ...],    // Drop operator addresses to pay
  max:        BigInt | Number,   // max tokens authorised on this line
  line:       BigInt | Number,   // monotonic trustline ID — ever-increasing nonce
  nbf:        Number,            // not-before Unix timestamp
  exp:        Number,            // expiry Unix timestamp
  chainId:    Number,
  contract:   "0x...",           // verifyingContract on-chain
  key:        ["data:key/eip712,0x..."],
  sig:        ["<base64 65-byte r||s||v>"]
}
```

**Authorization claim fields:**

```js
{
  ocp:         1,
  authority:   "0x...",          // who grants the permission
  subject:     "0x...",          // who receives it
  actors:      ["0x...", ...],   // optional actor whitelist
  roles:       ["admin", ...],
  actions:     ["read", ...],
  constraints: [{ key, op, value }, ...],
  contexts:    [{ type, value }, ...],
  nbf:         Number,
  exp:         Number,
  chainId:     Number,
  contract:    "0x...",
  key:         ["data:key/eip712,0x..."],
  sig:         ["<base64 65-byte r||s||v>"]
}
```

---

## 19. Payment Verification Flow (Jets and Drops)

A Jet or Drop receiving a request with payment claims should:

1. **Verify the OCP claim signature** — `Q.Crypto.OpenClaim.EVM.verify(claim, sig, payer)`
2. **Check expiry** — `claim.exp > Date.now() / 1000`
3. **Check the trustline is monotonically increasing** — the `(payer, line)` pair
   must have a `max` greater than the last seen value. Use a local cache.
4. **Check on-chain balance** — query the ERC-20 contract to confirm the payer
   has sufficient balance and allowance on the `contract` address.
5. **Accept the work** and update the cached `(payer, line) → max` value.

### Trustline cache (Jets / Node.js)

```js
// In-memory cache: Map<"payer:line", maxSeen>
var _lineCache = {};

function verifyPayment(claim, callback) {
    Q.Crypto.OpenClaim.EVM.verify(claim, claim.sig[0], claim.payer)
    .then(function (valid) {
        if (!valid) throw new Error('Invalid payment signature');

        var now = Math.floor(Date.now() / 1000);
        if (claim.exp && claim.exp < now) throw new Error('Payment claim expired');
        if (claim.nbf && claim.nbf > now) throw new Error('Payment claim not yet valid');

        var lineKey = claim.payer + ':' + claim.line;
        var prevMax = _lineCache[lineKey] || 0;
        if (Number(claim.max) <= prevMax) throw new Error('Stale payment claim (max not increasing)');

        // Check on-chain balance before accepting
        return checkOnChainBalance(claim);
    })
    .then(function (sufficient) {
        if (!sufficient) throw new Error('Insufficient on-chain balance');
        _lineCache[claim.payer + ':' + claim.line] = Number(claim.max);
        callback(null, true);
    })
    .catch(callback);
}
```

### On-chain balance check

The Jet (Node.js) or a PHP gateway can verify the payer's balance and allowance:

```js
// Minimal ethers-free balance check via JSON-RPC:
function checkOnChainBalance(claim) {
    // ERC-20 balanceOf(address) selector = 0x70a08231
    var data = '0x70a08231' + claim.payer.replace(/^0x/i, '').padStart(64, '0');
    return fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            jsonrpc: '2.0', id: 1,
            method: 'eth_call',
            params: [{ to: claim.token, data: data }, 'latest']
        })
    })
    .then(function (r) { return r.json(); })
    .then(function (json) {
        var balance = BigInt(json.result || '0x0');
        return balance >= BigInt(claim.max);
    });
}
```

### Authorisation verification flow (Jets)

For OCP ES256 access-authorization claims (the delegation proofs from
`Cloud.grant()`):

```js
function verifyAuthorization(capability, requestedChunks) {
    // capability.read is the delegation proof from Cloud.grant()
    var proof = capability.read;
    if (!proof || !proof.statement) return Promise.resolve(false);

    // 1. Check the context encodes a range covering all requested chunks
    var ctx;
    try { ctx = JSON.parse(proof.statement.context); } catch (e) { return Promise.resolve(false); }
    if (ctx.rootCid !== manifest.rootCid) return Promise.resolve(false);
    for (var i = 0; i < requestedChunks.length; i++) {
        if (requestedChunks[i] < ctx.start || requestedChunks[i] >= ctx.end) {
            return Promise.resolve(false);
        }
    }

    // 2. Check expiry
    var now = Math.floor(Date.now() / 1000);
    if (ctx.exp && ctx.exp < now) return Promise.resolve(false);

    // 3. Verify the delegation signature
    // proof.publicKey is the parent's ES256 public key
    return Q.Crypto.verifyDelegated({
        format:          'ES256',
        statement:       proof.statement,
        signature:       proof.signature,
        derivedSecret:   Q.Data.fromBase64(capability.secret),
        parentPublicKey: Q.Data.fromBase64(proof.publicKey)
    });
}
```

### Where payment verification actually runs (1.0.0-beta.1)

- **Jet (server), Cloud→Jet tokens** — `_checkPayments` in
  `classes/Safecloud/Jets.js`: Safebux-only token/chain allow-list, `nbf/exp`
  window, `recipientsHash` must include this Jet, EIP-712 signature recovery
  (`Q.Crypto.OpenClaim.EVM.verify` when available, else
  `ethers.verifyTypedData`), then `lineAvailable` on OpenClaiming as the
  definitive pre-flight. Unsigned tokens pass only when
  `Safecloud.requirePayment` is `false`.
- **Drop (browser), Jet→Drop tokens** — `Drops.get()` pre-screens the Jet's
  funds on-chain before serving; `Drops.claimPayments()` skips unsigned
  tokens at claim time. Monotonic per-`(payer,line)` accounting is enforced
  on-chain by OpenClaiming itself at `paymentsExecute`.
- **Jet mesh** — `safecloud.jet.hello` delegations are EIP-712-verified and
  bound to the sender's Noise static key (`classes/Safecloud/Router.js`);
  unverified CoC gossip is recorded but never changes routing state.
```

### Caching strategy

Both Jets and Drops should cache verified claims for their `exp` duration to
avoid re-running signature verification on every chunk request:

```js
// Cache key: canonical JSON of the claim (without sig)
// Cache value: { valid: Boolean, exp: Number (Unix timestamp) }
var _claimCache = {};

function verifyWithCache(claim) {
    var key = Q.Data.canonicalize(Object.assign({}, claim, { sig: undefined }));
    var cached = _claimCache[key];
    var now = Math.floor(Date.now() / 1000);
    if (cached && cached.exp > now) return Q.Promise.resolve(cached.valid);

    return Q.Crypto.OpenClaim.verify(claim).then(function (valid) {
        _claimCache[key] = { valid: valid, exp: claim.exp || (now + 3600) };
        return valid;
    });
}
```

## 20. Embedding the player (`embed.html`)

`web/embed.html` is an iframe-embeddable player page. It contains the
`Safecloud/video` tool (the Q/video drop-in with the `safecloud` adapter —
`web/js/Q/video.js`) and uses Safecloud end to end: capability from
IndexedDB → `Client.stream()` → service-worker HLS → chunk requests follow
play/pause/seek/buffer → each request auto-signs micropayment tokens.

### End-to-end flow

1. **Publisher stores content** on the demo page (or via `Client.store()`).
   The demo shows two things: a share link and an embed snippet.
2. **Embed snippet** is an `<iframe>` pointing at
   `{{baseUrl}}/Q/plugins/Safecloud/embed.html?rootCid=…` with the key
   material in the **URL fragment**: `#rootKey=…&m=<base64url manifest>`.
   Fragments are never sent to any server.
3. **First load inside the iframe**: embed.html parses the fragment,
   saves `{manifest, capability}` into the iframe origin's IndexedDB
   (`Client.saveCapability`), and strips the fragment via
   `history.replaceState`. From this moment the keys exist **only in
   IndexedDB of that origin** — the local pristine environment.
4. **Every later load** (and every service-worker restart — the SW
   lazy-restores sessions from the same IndexedDB) streams with nothing
   but `?rootCid=…` in the URL. Keys never re-enter URLs, postMessage,
   or network requests.
5. **Playback**: the video tool activates videojs with no source, calls
   `Client.stream(…, { setSrc: false, path: 'sw' })`, and hands the
   synthetic `https://safecloud-hls.local/...` URL to videojs VHS as
   `application/x-mpegURL`. The service worker intercepts VHS's requests,
   decrypts per-segment, and serves Range responses. The prefetch loop
   follows the playhead; `onPlay`/`onPause`/`onSeek` drive
   `handle.resume()/pause()/seek()` so chunks are fetched exactly as the
   player plays, pauses, seeks and buffers.
6. **Micropayments**: `Client.init({interactive:false})` silently
   re-derives the payer key if a WebAuthn credential exists; otherwise
   requests go unsigned (accepted only when `requirePayment:false`).
   Parents can trigger the interactive ceremony with the
   `safecloud.enablePayments` message (requires the
   `publickey-credentials-get` iframe permission below).

### Iframe snippet

```html
<iframe src="https://app.example.com/Q/plugins/Safecloud/embed.html?rootCid=CID#rootKey=KEY&m=MANIFEST_B64URL"
        allow="autoplay; encrypted-media; publickey-credentials-get *"
        width="640" height="360" frameborder="0"></iframe>
```

Requirements on the serving app: the Safecloud plugin installed, and
`web/js/Safecloud/.htaccess` (or nginx equivalent) sending
`Service-Worker-Allowed: /` so the streaming SW can register at scope `/`.
`embed.html` loads `../Q/js/Q.js`, `../Users/js/Users.js`,
`../Streams/js/Streams.js` and `js/Safecloud.js` relative to the plugin
web directory, and calls `Q.init({})` when server-injected config is
absent — verify this static-boot path against your app build.

### postMessage API

| direction | message | notes |
|---|---|---|
| → iframe | `{type:'safecloud.play'}` | |
| → iframe | `{type:'safecloud.pause'}` | |
| → iframe | `{type:'safecloud.seek', seconds}` | |
| → iframe | `{type:'safecloud.enablePayments'}` | interactive WebAuthn |
| ← iframe | `{type:'safecloud.event', event:'ready'\|'play'\|'pause'\|'timeupdate'\|'ended'\|'error'\|'payments', …}` | includes `rootCid`; `seconds` where relevant |

Pass `?parentOrigin=https://parent.example` to restrict the bridge.

### Why an iframe

The iframe origin is the trust boundary: it holds the keys (IndexedDB is
origin-isolated), runs the honest player code, and signs the payment
tokens. Served from a SafeBox-attested origin, "the player runs honest
code" becomes verifiable rather than assumed — which is exactly the
property the incentive design below leans on.

## 21. Micropayments end to end, and the incentive design

For attacks on the micropayment and incentive model (watermark replay, token withholding, split manipulation), see [Attacks.md](Attacks.md) sections 5–7.

### Configuration

Server (`local/app.json` or plugin config): `Safecloud.jet.privateKey`
(claim/relay gas), `Safecloud.jet.address`, `Safecloud.safebux.address`,
`Safecloud.safebux.perChunkWei`, `Safecloud.requirePayment`. The Jet
publishes all browser-relevant values over the `Safecloud/jet/info`
socket event, fetched automatically on connect — the browser needs no
PHP-exposed config.

Browser: `Q.Safecloud.Client.init()` establishes the payer identity —
WebAuthn PRF label `safecloud.cloud.session` → `internalKeypair(…,
'EIP712')` → `Q.Safecloud.Jets.cloudEvmPrivateKey`. Distinct from the
Drop's label, so one browser has separate payer and earner identities.
After init, every `Jets.get()` auto-signs EIP-712 Payment tokens; ethers
(v6, vendored at `web/js/ethers/`, 516 KB) lazy-loads only when signing
or on-chain reads are actually configured.

### The token is the enforcement primitive

`paymentsExecute` on OpenClaiming takes the signed payment struct plus a
call-time `recipients` array that must hash to the **signed**
`recipientsHash`, and pays `recipient ∈ recipients`. Whoever signs the
token therefore decides, irrevocably, who can ever be paid from it.

**Verified against OpenClaiming.sol** (the canonical rail): EIP-712 domain
name is `OpenClaiming`, version `1`; the signed struct is exactly
`Payment(payer, token, recipientsHash, max, line, nbf, exp, contract)` —
the signed `contract` field is validated `== address(this)` by the rail
(a wallet-visible deployment binding on top of `verifyingContract`).
`recipientsHash` carries either `keccak256(abi.encode(address[]))` (plain
payments) or `keccak256(abi.encode(Policy))` (enforced splits with
fractions, dynamic payee, and custody hooks) — same signed field, two
non-colliding encodings. Funding is `transferFrom(payer → recipient)`, so
payers must approve the rail once (deploy Safebux with EIP-2612 permit to
keep fresh WebAuthn payers gasless). Execution is permissionless;
contracts are valid recipients; `PaymentsExecuted` indexes the recipient,
giving authors a free on-chain discovery feed. `lines[payer][line].spent`
is CUMULATIVE and every claim's `max` is checked against it — claims are
**watermark channel vouchers**, not independent budgets: only the latest
(highest-max) claim per (payer, line) matters. Line 0 is always open
(gasless payers live there); lines ≥ 1 require the payer to call
`lineOpen()` once.

**Dual-token watermark design (v1).** When a manifest carries
`revenue.incomeContract`, each request advances the viewer's line-0
watermark by the request price and signs two claims at the SAME new
ceiling:

- **Infra token** — `recipientsHash = keccak(abi.encode([jetEVM]))`,
  settleable only by this Jet; the envelope's `amount` carries the
  request's infra share.
- **Author token** — `recipientsHash =
  keccak(abi.encode([incomeContract]))`, same watermark; envelope
  `amount` = the creator share (default 9000 bp / 90%, overridable by
  `revenue.split.creator`). Settled after the infra share, it covers
  exactly the remainder up to the watermark.

**Ground truth & analysis.** The deployed rail's verbatim source lives at
`references/OpenClaiming.sol`; every signing/verifying site in this plugin is
byte-compatible with it (proven by `test/recipientsHash.test.js`).
`references/OCP_soundness.md` games out why v1 payments is sound (a payment
authorized to the wrong party only harms the authorizer — OCP has no borrowable
authority of its own, so it cannot be a confused deputy) and where a
third-party-enforcement protocol like Safecloud needed more than a bare
recipient set (composition — fractions, co-payees, atomic multi-party
settlement). The canonical rail solves this by overloading `recipientsHash`:
the same signed field carries `keccak256(abi.encode(Policy))` for enforced
splits with fractions, a constrained dynamic payee, and per-payee custody
hooks — retiring the caller-side splitter. (`references/OCP_v2_design.md`
records the earlier "policyHash field" design this superseded.)

**Economic model.** Two modes, same infrastructure:

- **Consumption** (video streaming, paid content): viewer pays. Creator keeps
  **90%** of the per-chunk price (`SPLIT_CREATOR_BP = 9000`). Infrastructure
  earns **10%**: ~3% Jet (routing, payment verification), ~5% Drop (storage,
  bandwidth), ~2% protocol treasury. Active when manifest carries
  `revenue.incomeContract` or `revenue.creatorAddress`.
- **Storage** (Safebox backup, encrypted archives): the owner IS the customer
  and pays infra to hold their data. No creator royalty — 100% to infra.
  Active when manifest lacks revenue metadata.

Drops and Jets earn from both revenue streams on the same hardware. Content
delivery is the upside; storage is the base load. Jets cannot cherry-pick
lucrative content because chunks are encrypted and content-indistinguishable —
the only decision is "does this payment cover my cost?" Manifest
`revenue.split` overrides per-channel (authors/publishers can adjust).

**Jet→Drop channels.** Lines live on the *payer*: the Jet calls
`lineOpen(jet, uint160(dropEVM), 0)` once at drop registration
(`_openDropLine`, fire-and-forget), then signs per-drop cumulative
watermark tokens on that line. Transient Drops with fresh browser
addresses register **nothing** on-chain — they hold claims and settle
permissionlessly whenever they choose (`claimPayments` groups by
channel, keeps the newest claim, and settles `lineAvailable`).

The Jet relays author tokens on-chain fire-and-forget
(`_relayAuthorTokens`: verify signature → `paymentsExecute` with
`recipient = incomeContract`), and honest players additionally retain
each author token in IndexedDB (`Safecloud.Client/authorTokens`) so
author-side tooling can collect out-of-band.

**What this buys:** infrastructure that colludes can **withhold** the
author's share (drop the token, never relay), but can never **redirect**
it — the recipient set is inside the viewer's signature, and
`test/recipientsHash.test.js` proves tampering breaks recovery. What it
cannot buy: viewers who already hold decryption capability can always
collude with infrastructure to watch without signing anything. That is
the analog hole; the countermeasure is not cryptography but making the
honest path the default artifact (embed.html, attested origins) and
grants that are per-grantee and expiring.

### IncomeContract's role

The author generates a **fresh address** (anonymous going backward),
deploys/owns an IncomeContract instance with `token = Safebux`, and
publishes its address in the manifest's revenue metadata (integrity-bound
via the meta fork to the rootCid). `paymentsExecute` pays straight into
the contract's balance; lockups/gradual release are the author's choice.
One instance per author is fine; per-content instances work too.
Integration note to verify against the deployed contract: `claim()` for a
self-managed recipient pays out the `locked` amount — confirm that
semantic matches the intended "claim what the schedule has released".

The Jet-balance royalty transfer (`_payCreatorRoyalty`) remains as a
fallback for requests that arrive without author tokens (e.g. free mode).

**Deferred (deliberately):** a well-known-URL registry where viewers or
jets post author tokens. It is detection, not prevention — the
recipientsHash already prevents redirection, and withholding is
measurable on-chain (authors see which payer lines produce income). If it
returns, it returns as a reputation feed, not an enforcement layer.

---

## 22. Keychains — identity key management

A keychain is a single-writer hash-chained log stored as a SafecloudDB track at `keychain/{pubkey-fingerprint}`. It is the identity primitive: every user, device, organization, and delegate has a keychain. Keychains reuse the same bidirectional hash-chain epoch protocol documented in [EpochProtocol.md](EpochProtocol.md) — adding a device key is joining an epoch, rotating a key is an epoch transition, revoking a key is excluding a participant from the next epoch. The forward/backward chain math guarantees that after a key rotation the old key cannot derive the new epoch's secrets.

### 22.1 Keychain entry structure

Each entry is a key lifecycle operation, signed by the keychain owner and hash-chained via `prevHash`:

```json
{
  "op":        "rotate | add | revoke",
  "keyType":   "signing | encryption | threshold-share",
  "key":       "base64...",
  "prevHash":  "sha256:...",
  "recovery":  "base64...",
  "timestamp": 1697500000,
  "signature": "..."
}
```

Readers verify the chain by walking `prevHash` links back to the genesis entry. Keychain entries are OCP grants — the same `Delegation` typed data structure verified by `Client.js verifyGrant` (§5.4). This means delegation is not a separate mechanism; it is the identity system itself. See [Ecosystem.md §Delegated identity](Ecosystem.md#delegated-identity) for how brands and organizations delegate identity via OCP grants recorded in their keychains.

### 22.2 Fork detection

Because keychains are single-writer, a fork — two entries with the same `prevHash` — means either the writer's signing key was stolen or the writer is equivocating (publishing different histories to different readers). A fork is detectable via gossip: any two readers who compare notes will discover the conflicting entries. No EVM, blockchain, or Safebox is required for fork detection; it is an inherent property of hash chains with gossip.

A fork invalidates the entire keychain from the fork point forward. The cost of forking is total: the forker loses their identity from the fork point onward and must go through the recovery protocol to re-establish a valid keychain. See [Attacks.md](Attacks.md) §10 for the full set of epoch-protocol attacks including keychain forks, and [Ecosystem.md §Fork detection](Ecosystem.md#fork-detection) for the broader discussion.

### 22.3 Recovery protocol

Recovery requires BOTH of two independent thresholds simultaneously:

1. **M-of-N friend attestations** — M out of N pre-designated friends attest that the recovery is legitimate. Friends alone cannot commandeer the account.
2. **A-of-B cold personal keys** — A out of B cold keys (hardware tokens, paper keys, keys in a safe deposit box) sign the recovery request. Cold keys alone cannot recover (preventing a thief who steals the safe deposit box from taking over).

The recovery process:

1. **SOS posted** — an SOS entry is posted to the keychain, signed by any current key (even a compromised one — the point is to start the clock).
2. **72-hour window opens** — the network observes the SOS and begins a waiting period.
3. **Cold key signatures collected** — A-of-B cold keys sign the recovery request.
4. **Friend attestations collected** — M-of-N friends sign attestations confirming the recovery is legitimate.
5. **Both thresholds met** — a new keychain genesis is created. The old keychain is tombstoned from the SOS point forward.
6. **Counter-SOS** — if a competing SOS appears (indicating active key theft, where the attacker is also trying to "recover"), the keychain freezes. Resolution requires cold keys — the attacker is unlikely to have both the compromised online keys AND the cold keys.

Recovery is itself an epoch transition. The new keychain genesis starts a new epoch with new keys. The old epoch's keys remain valid for decrypting historical content but cannot be used for new operations.

### 22.4 Keychains and the broader ecosystem

Keychains unify several things that would otherwise be separate systems:

| Use case | Keychain role | See also |
|---|---|---|
| Device management | Adding/revoking device keys are epoch transitions | [EpochProtocol.md](EpochProtocol.md) |
| Identity delegation | Delegation entries are OCP grants in the keychain | [Ecosystem.md §Delegated identity](Ecosystem.md#delegated-identity) |
| Organizations | Each role is a keychain (hash-chained member list) | [Ecosystem.md §Organizations and DAOs](Ecosystem.md#organizations-and-daos) |
| E2E chat | Chat conversations use the same epoch protocol | [Apps.md §Rooms and E2E encrypted chat](Apps.md), [Flagging.md §E2E chat content safety](Flagging.md) |
| Key escrow governance | Threshold ElGamal key shares live in keychains | [Flagging.md §Threshold ElGamal decryption](Flagging.md) |
| Content moderation | Reputation tied to keychain identity | [Flagging.md](Flagging.md), [Attacks.md](Attacks.md) §11 |

The `Q.Crypto.delegate` primitive (§5.4) is the implementation: it derives a child secret via HKDF and creates a signed OCP grant proving the parent authorized the child. Every delegation chain is verifiable by walking the keychain hash chain back to genesis. See [Ecosystem.md §How the pieces connect](Ecosystem.md#how-the-pieces-connect) for the full picture of how keychains, epochs, delegation, chat, and organizations share code paths through `Q.Crypto.delegate`, HKDF derivation, and OCP grants.

---

## 23. Adaptive Drop Selection for Striped Downloads

When a client fetches a large file, the chunks are spread across multiple Drops. The adaptive selection algorithm picks which Drops to download from, measures their actual throughput, and culls the slow ones — producing a striped download that converges on the fastest available subset without relying on BGP, traceroute, or any network-level inspection (since Drops are browser tabs).

**Full companion document:** [AdaptiveStreamer.md](AdaptiveStreamer.md) covers the algorithm in detail. The summary below captures the essentials.

### 23.1 Probe and rank

The download starts by requesting the first chunk from every candidate Drop simultaneously. Each response is timed; throughput = bytes / elapsed. The fastest responder's chunk enters the download pipeline immediately (no wasted work). Drops are sorted into three tiers relative to the best throughput: **Fast** (≥ 50%), **Marginal** (≥ 10%), **Slow** (< 10% or timed out). Chunks are assigned to Fast-tier Drops in proportion to their throughput. Marginal Drops are on standby for promotion; Slow Drops are removed from the candidate set.

### 23.2 Continuous re-ranking

Every completed chunk fetch updates the Drop's EMA throughput (`alpha = 0.3`, asymmetric — failures decay faster at `0.5×`). A Fast drop whose EMA falls below the marginal threshold is demoted; a Marginal drop that recovers is promoted. This catches a Drop whose wifi silently switches to cellular mid-download.

### 23.3 Drop-side serving policy

Each Drop advertises a `servingPolicy` at registration time (see `Drops/init.js`): `serveWhen` (`'wifi-only'` | `'always'` | `'plugged-only'`), `maxConcurrent`, `minBatteryPct`. The Drop monitors its own connection via the Network Information API (`navigator.connection`) and Battery API. When the connection violates the policy (e.g. wifi → cellular on a `wifi-only` Drop), the Drop sends `Safecloud/drop/pause` to its Jet; Router.js removes it from routing candidates. On recovery, `Safecloud/drop/resume` re-adds it with a reliability penalty (`RELIABILITY_RECONNECT = 0.25`).

### 23.4 Micropayment ramping

Payment for adaptive downloads follows a pay-after-receipt model: an unsigned intent accompanies the request; a signed watermark advance follows only after the chunk is received and Merkle-verified. Each Drop gets its own watermark channel (line 0 for Jet infrastructure, line 1+ per Drop), so a slow Drop is not subsidized by a fast one. The maximum unpaid window ramps as trust builds: 1 chunk (probe) → 3 (ramp-up) → 8 (steady) → 16 (trusted, after 100 zero-failure chunks). See [AdaptiveStreamer.md §6](AdaptiveStreamer.md#6-micropayment-ramping) for the full schedule.

### 23.5 Implementation files

| File | Role |
|------|------|
| `web/js/methods/Safecloud/Client/AdaptiveStreamer.js` | Client-side adaptive drop selector — probing, EMA ranking, tier classification, payment ramping |
| `classes/Safecloud/Router.js` | Jet-side routing — `selectForGet` now accepts `preferDrops`; filters paused Drops; `onDropPause`/`onDropResume` lifecycle hooks |
| `web/js/methods/Safecloud/Drops/init.js` | Drop-side — `servingPolicy` in `dropRegister`; connection/battery monitoring; pause/resume emission |
| `web/js/methods/Safecloud/Client/fetch.js` | `adaptive: true` option delegates to AdaptiveStreamer instead of `Promise.all` |
| `web/js/methods/Safecloud/Client/_prefetchLoop.js` | Video prefetch routes through `AdaptiveStreamer.assignDrop()` |

---

## 24. SafecloudApps — WASM Application Runtime

SafecloudApps are server-side applications deployed as immutable WASM modules stored on Drops. Jets execute them in a bounded sandbox on behalf of authenticated callers. The full execution model — manifest format, host API, receipts, and chains — is in [Apps.md](Apps.md); this section covers the Node.js implementation.

### 24.1 App manifest

A SafecloudApp manifest is a JSON document stored by CID on Drops:

```json
{
  "v": 1,
  "name": "my-app",
  "handlers": {
    "GET /posts/*":   "bafy...posts-reader",
    "POST /posts":    "bafy...posts-writer",
    "on_key_request": "bafy...key-release"
  },
  "contentCid": "bafy..."
}
```

The manifest CID is the app's identity. Handlers map HTTP routes and lifecycle hooks to individual WASM module CIDs. Each WASM CID is fetched from Drops and compiled exactly once (cached 1 hour per process via `_compiledModules`).

### 24.2 `WasmRunner.execute(opts)` → Promise<{ envelope, receipt }>

The main entry point. Loads the handler WASM from Drops, instantiates it with the host API, runs it under fuel and memory limits, and returns a signed envelope with an execution receipt.

```js
opts: {
  appCid:     String,   // CID of the SafecloudApp manifest
  handlerCid: String,   // CID of the specific WASM handler module
  claim:      Object,   // OCP claim from the caller (optional)
  params:     Object,   // request parameters as key-value map
  body:       Buffer,   // raw request body bytes (optional)
  method:     String,   // HTTP method: 'GET' | 'POST' | ...
  path:       String,   // URL path for dynamic route matching
  callDepth:  Number    // current composable-call depth (internal, default 0)
}

// Returns:
{
  envelope: {
    v:          Number,
    inputHash:  String,    // SHA-256 of deterministic (appCid + handlerCid + claim + params + body) input
    output:     Object,    // the handler's respond() payload
    executedAt: Number,    // Unix timestamp ms
    fuelUsed:   Number,
    jetId:      String,
    signature:  String     // Jet's hex signature over inputHash + SHA-256(output)
  },
  receipt: {
    v:           Number,
    appCid:      String,
    handlerCid:  String,
    inputHash:   String,
    outputHash:  String,
    chainHead:   String,   // previous receipt CID (null at genesis)
    executedAt:  Number,
    fuelUsed:    Number,
    memoryBytes: Number,
    jetId:       String,
    receiptCid:  String    // CIDv1 = SHA-256(JSON(receipt))
  }
}
```

### 24.3 Bounded execution

The sandbox is enforced by `classes/Safecloud/Jets/_bounded.js`:

```js
_bounded.runWasm(wasmBytes, hostApi, { fuelLimit, memoryLimit })
// → { output, fuelUsed, memoryBytes }
// Throws with 'fuel limit exceeded' or 'memory limit exceeded' if either cap is hit
```

Default limits: **10 million instructions** of fuel, **16 MiB** of WebAssembly linear memory. Both are configurable via `WasmRunner.init({ fuelLimit, memoryLimit })`. `_bounded.BoundedMap` is also used for the compiled-module cache and manifest cache, with configurable `max` size and `ttlMs` expiry.

### 24.4 Host API (exposed to WASM)

| Host function | Description |
|---|---|
| `safedb_get(track, key)` | Read a value from a SafecloudDB track |
| `safedb_range(track, gte, lte)` | Range scan on a track, returns iterator |
| `safedb_put(track, key, value)` | Write a value (mutations tracked for receipt) |
| `safedb_delete(track, key)` | Delete a key |
| `request_claim()` | Caller's OCP claim (or null) |
| `request_params()` | Request parameters as key-value map |
| `request_body()` | Raw body bytes |
| `now()` | Current Unix time in milliseconds |
| `random_seed()` | 32-byte cryptographic random seed |
| `respond(envelope)` | Emit response — ends execution |
| `call(handlerCid, input)` | Invoke another handler composably (max depth: 8) |

### 24.5 Receipt chaining (SafecloudChain)

Every handler execution appends a receipt to the app's chain — a hash-chained log stored as a SafecloudDB track. Receipts commit to `inputHash`, `outputHash`, the previous receipt CID (`chainHead`), fuel and memory used, and the Jet's identity and signature. Given any receipt CID, any party can verify the full execution history of an app.

### 24.6 Route dispatch

`WasmRunner.dispatch(appCid, request)` resolves a `method + path` to the matching handler CID using the manifest's `handlers` map, then calls `execute()`. Route matching is longest-prefix with `*` wildcards (`GET /posts/*` matches `GET /posts/123`). Lifecycle hooks (e.g. `on_key_request`) are dispatched by hook name rather than HTTP route.

---

## 25. TEE Attestation — Safebox chaperone verification

Safecloud 3.0 adds a pure Node.js attestation library for verifying Trusted Execution Environment documents. It covers all six major cloud TEE providers, is network-free for most providers (Nitro needs no external call at all), and ships with pinned root certificates for every provider.

### 25.1 Providers

| Provider key | TEE type | Document format | Root-cert strategy |
|---|---|---|---|
| `nitro` | AWS Nitro Enclaves | CBOR COSE_Sign1 | Pinned in `TrustStore` |
| `gcp` | Google Cloud Confidential VMs | JWT (RS256 / ES384) | Fetched JWKS via `AttestationFetcher` |
| `azure` | Azure Confidential VMs | JWT (RS256) | Pinned root CA or fetched JWKS |
| `oci` | OCI Confidential Instances | JWT | Fetched JWKS |
| `sev_snp` | AMD SEV-SNP | Binary measurement report | Fetched VCEK cert from AMD KDS |
| `tdx` | Intel TDX | DCAP report | Fetched Intel SGX/TDX root CA |

### 25.2 Quick start

```js
var Attestation = require('./classes/Safecloud/Attestation');

var store    = new Attestation.TrustStore();     // loads pinned root certs
var verifier = new Attestation.Verifier(store);
var fetcher  = new Attestation.Fetcher(store);

// Nitro — no network call needed: the document embeds its own cert chain
var result = await verifier.verify('nitro', docBuffer, {
    trustedRoot: store.nitroRoot
});

// GCP — fetch JWKS first, then verify
var jwks   = await fetcher.fetchGCPJwks();
var result = await verifier.verify('gcp', jwtString, { jwks });

console.log(result.valid, result.scannerCID, result.provider);
```

### 25.3 `Attestation.Verifier`

`verifier.verify(provider, document, options)` → Promise\<result\>

```js
result: {
  valid:      Boolean,
  provider:   String,     // 'nitro' | 'gcp' | 'azure' | 'oci' | 'sev_snp' | 'tdx'
  scannerCID: String,     // the WASM CID the TEE reports as running
  claims:     Object,     // provider-specific raw attestation claims
  error:      String      // present only when valid === false
}
```

### 25.4 `Attestation.Fetcher`

Handles the network calls needed for JWKS-based providers. Each fetch method is independent; use only the ones your deployment needs.

```js
var fetcher = new Attestation.Fetcher(store);

await fetcher.fetchGCPJwks()           // Google attestation JWKS endpoint
await fetcher.fetchAzureJwks()         // Azure attestation JWKS endpoint
await fetcher.fetchOCIJwks()           // OCI attestation JWKS endpoint
await fetcher.fetchSEVSNPVcek(params)  // AMD VCEK cert from KDS, keyed by chip/tcb
await fetcher.fetchTDXRootCA()         // Intel TDX / SGX root CA
```

### 25.5 `Attestation.Policy`

Declares what a Safecloud room requires from a Safebox before admitting it:

```js
var policy = new Attestation.Policy({
    scannerCID:  'bafybeig...',          // required — WASM CID the Safebox must run
    providers:   ['nitro', 'gcp'],       // accepted TEE providers (default: all six)
    allowDebug:  false,                  // reject debug-mode enclaves (default)

    // Post-quantum layer (Safecloud 3.1 — see §26):
    requirePQClaim: true,
    pqTrustedKey:   'data:key/ml-dsa-65;base64,...'
});

// Synchronous when requirePQClaim is false:
var { pass, reason } = policy.evaluate(result);

// Async (returns Promise) when requirePQClaim is true:
var { pass, reason } = await policy.evaluate(result, { pqClaim: claim });
```

Serialise and restore for room state or epoch protocol storage:

```js
var json     = policy.toJSON();           // plain object, omits requirePQClaim when false
var restored = Attestation.Policy.fromJSON(json);
```

### 25.6 `Attestation.TrustStore`

Loads pinned root certificates for every provider at construction time. No network call, no operator setup — the roots ship with the library.

### 25.7 Provider utilities and internal codecs

```js
Attestation.providers.Nitro    // CBOR/COSE_Sign1 parser, cert chain validator
Attestation.providers.GCP      // JWT verifier (RS256 / ES384)
Attestation.providers.Azure    // JWT verifier (RS256)
Attestation.providers.OCI      // JWT verifier
Attestation.providers.SEV_SNP  // AMD binary report parser, VCEK verifier
Attestation.providers.TDX      // Intel DCAP report parser

Attestation.util.cbor          // zero-dep CBOR decoder
Attestation.util.jwt           // JWT header/payload decode + sig verification
Attestation.util.certchain     // X.509 cert chain validation
Attestation.util.cose          // COSE_Sign1 verification
```

### 25.8 Test coverage

71 tests across all six providers. Each provider suite covers: valid document (happy path), invalid hardware signature, tampered `scannerCID` claim, expired certificate, and debug-mode rejection. Policy tests cover provider allow-list enforcement and `toJSON`/`fromJSON` round-trip. Run with:

```bash
node tests/run_all.js
```

---

## 26. Post-quantum scanner authorization (PQClaim)

Safecloud 3.1 adds `PQClaim` — an ML-DSA-65 (FIPS 204 / CRYSTALS-Dilithium) scanner-authorization claim. It layers quantum-resistant authorization on top of TEE attestation.

### 26.1 Why PQ matters here

TEE attestation documents are signed with ECDSA (ES256/ES384) or RSA (RS256) by cloud providers. Both schemes are broken in polynomial time by Shor's algorithm on a sufficiently large quantum computer. The provider signatures cannot be changed — they are issued by AWS, GCP, Azure, etc. The PQClaim operates at the application layer above that, answering "who authorized this scanner WASM?" with an ML-DSA-65 signature that is quantum-resistant. The chunk encryption layer (HKDF-SHA-256 for key derivation, AES-256-GCM for encryption) provides ~128-bit post-quantum security via Grover's algorithm and needs no changes.

### 26.2 Claim format

```js
{
  v:           1,
  action:      'approve-scanner',
  scannerCID:  'bafybeig...',                           // WASM CID being authorized
  issued:      '2026-10-28T12:00:00.000Z',              // ISO 8601 issuance time
  expires:     '2026-11-27T12:00:00.000Z',              // ISO 8601 expiry (default: 30 days)
  pqPublicKey: 'data:key/ml-dsa-65;base64,<1952 bytes>',
  pqSig:       '<3309 bytes as base64>'                 // over canonical bytes (all fields except pqSig, keys sorted)
}
```

The canonical bytes are the UTF-8 encoding of the JSON object with all fields **except `pqSig`**, keys sorted lexicographically (`action`, `expires`, `issued`, `pqPublicKey`, `scannerCID`, `v`).

### 26.3 `PQClaim.sign(opts)` → Promise\<claim\>

```js
var Attestation = require('./classes/Safecloud/Attestation');
var PQClaim = Attestation.PQClaim;

var claim = await PQClaim.sign({
    scannerCID:  'bafybeig...',
    pqPublicKey: 'data:key/ml-dsa-65;base64,...',   // issuer's public key URI
    pqSecretKey: secretKeyBytes,                     // 4032-byte ML-DSA-65 secret key (Uint8Array)
    ttlSeconds:  30 * 24 * 3600                      // optional (default: 30 days)
});
```

### 26.4 `PQClaim.verify(claim, opts)` → Promise\<{ valid, error? }\>

```js
var result = await PQClaim.verify(claim, {
    scannerCID: 'bafybeig...',                          // must match claim.scannerCID
    trustedKey: 'data:key/ml-dsa-65;base64,...',        // optional: pin the issuer key
    now:        new Date()                              // optional: clock override for tests
});
// result.valid: Boolean
// result.error: String (present when valid === false)
```

Checks performed in order: schema (`v === 1`, `action === 'approve-scanner'`), not-yet-issued, not expired, `scannerCID` match, `trustedKey` match (if provided), ML-DSA-65 signature valid.

### 26.5 Generating an ML-DSA-65 keypair

```js
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { randomBytes } from 'crypto';

var seed      = randomBytes(32);
var keypair   = ml_dsa65.keygen(seed);
// keypair.publicKey: Uint8Array(1952)
// keypair.secretKey: Uint8Array(4032)

var pqPublicKey = 'data:key/ml-dsa-65;base64,' + Buffer.from(keypair.publicKey).toString('base64');
```

Key and signature sizes: **1952-byte** public key, **4032-byte** secret key, **3309-byte** signature, **32-byte** seed.

### 26.6 Wiring into `AttestationPolicy`

```js
var policy = new Attestation.Policy({
    scannerCID:     'bafybeig...',
    requirePQClaim: true,
    pqTrustedKey:   'data:key/ml-dsa-65;base64,...'   // omit to accept any valid ML-DSA-65 signature
});

// evaluate() returns a Promise when requirePQClaim is set:
var { pass, reason } = await policy.evaluate(attestationResult, { pqClaim: claim });
```

When `requirePQClaim` is false (the default), `evaluate()` runs synchronously and requires no `pqClaim` argument — existing callers are unaffected if they always `await`. `toJSON()` omits `requirePQClaim` and `pqTrustedKey` when PQ is not required; `fromJSON()` round-trips them correctly.

### 26.7 Dependency

`@noble/post-quantum ^0.7.1` is ESM-only and is listed in `dependencies`. `PQClaim.js` lazy-imports it on first use (`await import(...)`) and caches the module reference, so the ESM cost is paid once per process.

### 26.8 Test coverage

16 tests in `tests/pq_claim.test.js`: sign/verify round-trip, wrong scannerCID, tampered scannerCID (sig fails), expired claim, future-issued claim, wrong trusted key, correct trusted key, bit-flipped signature, plus five `AttestationPolicy` integration scenarios including `toJSON`/`fromJSON` round-trip.

---

## 27. Persistent SafecloudDB (Safecloud 3.2)

Prior to 3.2 the SafecloudDB track store (`_trackStore`) was a pure in-memory `BoundedMap`. Every Jet restart wiped all application state, making persistent apps impossible.

Safecloud 3.2 adds durable track checkpoints with zero-WAL semantics: because WASM handler execution is deterministic and atomic, the last committed state root is sufficient to resume after a crash. No write-ahead log or redo journal is needed.

### 27.1 Checkpoint model

After each successful handler execution, `WasmRunner` collects the set of tracks mutated by `stateChanges`, then for each track:

1. **Serializes** all key→value pairs from `_trackStore`/`_trackIndices` into a JSON checkpoint blob:
   ```json
   { "v": 1, "appCid": "bafy…", "track": "posts",
     "rootCid": "bafy…", "seq": 42, "jetId": "jet-abc123",
     "checkpointedAt": 1730000000,
     "entries": [{ "key": "post/001", "value": "<base64>" }, …] }
   ```
2. **Content-addresses** the blob (SHA-256 → `bafy…` CID — same scheme as all Safecloud content).
3. **Writes** the blob to Drops via `Safecloud/drop/put` (fire-and-forget — does not block the HTTP response).
4. **Updates** the local checkpoint index file (default `~/.safecloud-checkpoints.json`) with `"appCid/track" → checkpointCid`.
5. **Gossips** the new root to peer Jets (§27.2).

### 27.2 Root CID gossip

After a checkpoint is durably stored, `WasmRunner._emitRootUpdate` broadcasts a `safedb:root-update` message over the existing `/Safecloud/cloud` socket.io namespace:

```js
{
  appCid:        "bafy…",
  track:         "posts",
  rootCid:       "bafy…",
  checkpointCid: "bafy…",   // CID of the checkpoint blob on Drops
  seq:           42,
  jetId:         "jet-abc123"
}
```

Receiving Jets filter out their own echoes (`payload.jetId === WasmRunner._jetId`), then call `WasmRunner.applyRootUpdate(msg)`:

- If the local `seq` for that `appCid/track` is already `>= msg.seq`, the message is silently dropped (monotone anti-entropy guard).
- Otherwise, the checkpoint blob is fetched from Drops by CID, deserialized, and replayed into `_trackStore`. The local checkpoint index is updated so restart recovery picks up the new CID.

This gives Jets eventual consistency on all app tracks with sub-second propagation under normal conditions.

### 27.3 Restart recovery

On startup, after `WasmRunner.init()`, Jets call `WasmRunner.restoreCheckpoints(indexPath)`:

1. Reads `~/.safecloud-checkpoints.json` (path configurable via `Safecloud.wasm.checkpointIndexPath`).
2. For each `"appCid/track" → checkpointCid` entry, fetches the blob from Drops and replays it.
3. Returns a `Promise` — Jets start serving immediately; restoration completes in the background. Handlers that execute before restoration finishes start from empty state and will checkpoint their first write.

### 27.4 Receipt track

The receipt chain (`receipts/<appCid>`) is a regular SafecloudDB track and is checkpointed identically, so the full execution history survives restarts.

### 27.5 Configuration

| Config key | Default | Description |
|---|---|---|
| `Safecloud.wasm.checkpointIndexPath` | `~/.safecloud-checkpoints.json` | Local checkpoint CID index file |

---

## 28. Jet HTTP file serving and hosting (Safecloud 3.2)

Every Jet is now a full HTTP/HTTPS origin: it serves the Safecloud embed player and any web assets in `web/`, and can be the public endpoint for both.  Jet operators choose one of three deployment patterns depending on their infrastructure.

### 28.1 Static route

```js
app.use('/Safecloud/player', express.static(path.join(__dirname, '../../web'), {
    maxAge: '1h', etag: true
}));
```

Files served under `/Safecloud/player/`:

| Path | Description |
|---|---|
| `embed.html` | Self-contained iframe embed player (dark theme, passphrase modal, split-entropy fetch, MediaSource video) |
| `player.js` | Player logic — chunk fetch, fragment fetch, MSE playback |
| `css/` | Companion stylesheets |
| `js/` | Companion scripts |
| `drop-dashboard.html` | Drop operator dashboard |
| `onboard-*.html` | Onboarding wizards for Drops, Jets, and viewers |

### 28.2 Embedding content

Any content with a Prolly tree root CID can be embedded in a webpage with a single `<iframe>`:

```html
<iframe
  src="https://<jet-host>/Safecloud/player/embed.html?rootCid=bafy…&jetUrl=https://<jet-host>"
  allow="encrypted-media"
  style="border:none; width:100%; aspect-ratio:16/9;">
</iframe>
```

The embed player:
1. Decodes the passphrase from the URL fragment (split-entropy: user half in `#` + server fragment fetched from `/safecloud/fragment`).
2. Fetches chunks from the Jet (`/Safecloud/cloud/chunk/:cid`) using x402 micropayment headers.
3. Streams decrypted segments into a `MediaSource`-backed `<video>` element.

### 28.3 Package registry

Because SafecloudApps are WASM modules stored by CID on Drops, a Jet doubles as a decentralized package registry: publish a manifest CID, and any Jet can instantiate the app. The `/Safecloud/player` static route completes the stack — authors can publish front-end assets alongside their WASM handlers and serve them directly from the same Jet.

### 28.4 Hosting a Jet — three patterns

#### Pattern A: Jet as its own HTTPS server (no reverse proxy)

The Jet's Express app can terminate TLS directly.  Configure in `Q.Config` (typically `~/safecloud.json` or `Safecloud/config`):

```json
{
  "Safecloud": {
    "jets": {
      "listen": {
        "port": 443,
        "tls": {
          "cert": "/etc/letsencrypt/live/jet.example.com/fullchain.pem",
          "key":  "/etc/letsencrypt/live/jet.example.com/privkey.pem"
        }
      }
    }
  }
}
```

Jets.js passes `tls` options directly to `https.createServer()`, so any cert/key pair works — Let's Encrypt, a self-signed cert for development, or a cert issued by your CA.

**Automatic cert renewal with `greenlock-express` or `acme-client`**

For a zero-touch ACME setup the operator can install `greenlock-express` and point it at the Jet's Express app:

```js
// In a Jets wrapper (e.g. safecloud-jet-server.js)
const greenlock = require('greenlock-express').init({
    packageRoot: __dirname,
    configDir:   './greenlock.d',
    maintainerEmail: 'ops@example.com',
    cluster: false
});
greenlock.serve(require('./classes/Safecloud/Jets').expressApp());
```

Greenlock handles ACME HTTP-01 (or DNS-01) challenges, cert issuance, and renewal automatically.  No nginx or certbot cron needed.  The Jet must be reachable on port 80 for HTTP-01 challenges, or a DNS API plugin must be configured for DNS-01.

A lighter alternative is `acme-client` called directly at startup:

```js
const acme      = require('acme-client');
const fs        = require('fs');
const accountKey = fs.readFileSync('./acme-account.key');
const client = new acme.Client({
    directoryUrl: acme.directory.letsencrypt.production,
    accountKey
});
// ... obtain cert, write to disk, restart TLS server or use SNICallback
```

Both approaches are well-suited to single-Jet deployments or small clusters where each Jet manages its own domain.

#### Pattern B: nginx reverse proxy in front of the Jet

For operators who already run nginx (e.g., on a shared server or for load balancing multiple Jets), let nginx handle TLS and proxy to the Jet's plain HTTP port (default `3000`):

```nginx
# /etc/nginx/sites-enabled/jet.example.com

server {
    listen 80;
    server_name jet.example.com;
    # Redirect all HTTP to HTTPS
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name jet.example.com;

    ssl_certificate     /etc/letsencrypt/live/jet.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/jet.example.com/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_ciphers         HIGH:!aNULL:!MD5;

    # Pass all traffic to the Jet
    location / {
        proxy_pass         http://127.0.0.1:3000;
        proxy_http_version 1.1;

        # WebSocket upgrade (socket.io uses long-polling + upgrade)
        proxy_set_header Upgrade    $http_upgrade;
        proxy_set_header Connection "upgrade";

        # Forwarded-for headers so the Jet sees the real client IP
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Larger body limit for WASM upload / chunk put
        client_max_body_size 64m;

        # Long timeouts for streaming / long-poll
        proxy_read_timeout  300s;
        proxy_send_timeout  300s;
    }
}
```

Then configure `certbot` for renewal:

```bash
certbot --nginx -d jet.example.com
# Adds renewal hook automatically; verify with:
certbot renew --dry-run
```

In this pattern the Jet's config omits `tls` entirely (it listens on plain HTTP):

```json
{
  "Safecloud": {
    "jets": {
      "listen": { "port": 3000 }
    }
  }
}
```

**Multiple Jets behind nginx (load-balancing / failover)**

nginx can round-robin across multiple Jets on the same machine or across machines:

```nginx
upstream safecloud_jets {
    least_conn;
    server 127.0.0.1:3000;
    server 127.0.0.1:3001;
    server 10.0.0.5:3000 backup;
}

server {
    ...
    location / {
        proxy_pass http://safecloud_jets;
        # sticky sessions needed for socket.io long-poll:
        # ip_hash;  ← or use cookie-based sticky with nginx-plus
    }
}
```

> **Socket.io note**: long-poll transport requires sticky sessions (same backend for the lifetime of a polling connection).  Use `ip_hash` or configure socket.io to prefer WebSocket transport (`transports: ['websocket']`) to avoid stickiness requirements.

#### Pattern C: DNS pointing directly to the Jet

For the simplest single-Jet setup, point a DNS A record at the server running the Jet, and use Pattern A (TLS in the Jet) or Pattern B (nginx on the same host):

```
; DNS zone for example.com
jet.example.com.   300  IN  A     203.0.113.42
```

For redundancy across multiple Jet operators (each running their own public IP), use round-robin A records or a GeoDNS service:

```
; Multiple Jets — any can serve requests
safecloud.example.com.  300  IN  A  203.0.113.42
safecloud.example.com.  300  IN  A  198.51.100.7
safecloud.example.com.  300  IN  A  192.0.2.99
```

Safecloud's content-addressed chunk store means any Jet can serve any CID — there is no session state that ties a viewer to a particular Jet.  DNS round-robin works well for chunk delivery; for the socket.io control plane, clients connect to any Jet and the Jet's gossip layer keeps SafecloudDB tracks in sync.

**CNAME for managed/CDN setups**

If the Jet is behind a CDN or managed proxy that provides its own hostname:

```
jet.example.com.  300  IN  CNAME  myjet.cdn-provider.net.
```

Set `X-Forwarded-Proto: https` in the CDN/proxy config so the Jet knows clients are connecting over TLS.

### 28.5 Port and firewall checklist

| Port | Purpose | Required? |
|---|---|---|
| `80/tcp` | HTTP (redirect to HTTPS; ACME HTTP-01 challenge) | Yes for ACME HTTP-01 |
| `443/tcp` | HTTPS (nginx or direct TLS) | Yes for public access |
| `3000/tcp` (or configured) | Jet plain HTTP (localhost only in proxy setups) | Internal only |

In the nginx pattern, the Jet's port should be firewalled from public access (only nginx reaches it):

```bash
# Allow nginx to reach Jet (loopback — no rule needed)
# Block direct access from the internet:
ufw deny in 3000
```

### 28.6 Configuration reference

All Jet HTTP/TLS settings live under the `Safecloud.jets.listen` config key:

```json
{
  "Safecloud": {
    "jets": {
      "listen": {
        "port": 443,
        "tls": {
          "cert":    "/path/to/fullchain.pem",
          "key":     "/path/to/privkey.pem",
          "ca":      "/path/to/chain.pem",
          "dhparam": "/path/to/dhparam.pem"
        }
      },
      "wasm": {
        "checkpointIndexPath": "/var/lib/safecloud/checkpoints.json"
      }
    }
  }
}
```

`tls` fields map 1:1 to Node.js `https.createServer()` options.  Omit `tls` entirely when the Jet is behind a TLS-terminating proxy.

---

## Testing

```bash
npm run test:everything
```

Runs all unit, integration, and on-chain tests (no browser needed). **2,638 tests, 0 failures** across all modules.

**Core Safecloud (~425 tests)**
- Cryptographic key derivation, signing, and verification across Node, browser-algorithm reproductions, and real Solidity contracts
- The watermark payment model: partial micropayment accumulation, replay prevention, expired/insufficient/tamper rejection, nonce-collision recovery
- Bloom filter convergence, Prolly tree synchronization, EMA-based Drop reliability demotion
- Policy settlement (90/10 creator/infra split enforced on-chain in a single transaction)
- Bounded-map eviction and CID-index persistence across restarts

**TEE Attestation — `tests/attestation/` (71 tests)**
- Per-provider happy path (valid document, correct scannerCID extracted) for all six providers: Nitro, GCP, Azure, OCI, SEV-SNP, TDX
- Invalid hardware signature rejection for each provider
- Tampered `scannerCID` claim detection
- Expired certificate / token rejection
- Debug-mode enclave rejection (`allowDebug: false`)
- `AttestationPolicy` provider allow-list enforcement and `toJSON`/`fromJSON` round-trip

**PQClaim — `tests/pq_claim.test.js` (16 tests)**
- `PQClaim.sign()` / `PQClaim.verify()` round-trip
- Wrong `scannerCID` rejection
- Tampered `scannerCID` after signing (signature mismatch)
- Expired claim, future-issued claim
- Wrong `trustedKey`, correct `trustedKey`
- Bit-flipped `pqSig` bytes
- `AttestationPolicy` integration: with/without `requirePQClaim`, wrong CID, wrong trusted key, TEE failure still fails even with valid PQ claim
- `toJSON`/`fromJSON` round-trip preserving `requirePQClaim` and `pqTrustedKey`; omitted when false

**4.3 Protocol modules (593 tests)**

| Module | Tests | Covers |
|--------|-------|--------|
| HashChain | 52 | Bidirectional hash chains, forward/backward derivation, per-message HKDF, epoch key rotation |
| CIDStore | 43 | Content-addressed storage, memory/filesystem/drops backends, capability-gated read tokens |
| DocTree | 56 | CID-addressed document/folder trees, Merkle diff, snapshot/load round-trip |
| PeerTransport | 44 | CID-verified chunk fetch, peer-first with server fallback, Yjs relay, awareness |
| GroupEpoch | 75 | Epoch creation/transition, owner/quorum/DAO governance, member add/remove |
| DropTier | 43 | Tier classification, OCP storage commitments, tier transitions |
| SpotCheck | 52 | HMAC challenge/verify, graduated slashing, bond depletion, reputation reset |
| RestoreRequest | 33 | Urgent retrieval, 5-min deadlines, tier cascade, timeout handling |
| AntiEclipse | 36 | Transitive hash consistency, eclipse attack detection |
| StorageMarket | 40 | Drop selection by price/latency/reputation, cold migration |
| CryptoAgility | 85 | Scheme dispatch (Ed25519, ECDH-P256, ML-DSA-65, ML-KEM-768, SPHINCS+), hybrid sign/verify/encapsulate |
| OperatorNotify | 34 | Multi-channel push notifications, throttling, severity routing |

**4.4 Container Registry (83 tests)**
- OCI v2 API endpoints, blob upload/download, manifest push/pull, tag management
- Digest verification, CDC chunking, sub-layer deduplication
- Access control (401 + WWW-Authenticate), stats, 1MB large-layer round-trip

**4.5 Licensed Network (183 tests)**

| Module | Tests | Covers |
|--------|-------|--------|
| JetLicense | 100 | OCP-envelope license claims (iss/sub/nbf/exp/stm), issuance/verification/revocation, signature checks, time-bound nesting, feature flags, handshake protocol |
| NetworkBootstrap | 50 | Bootstrap list, directory caching, region preference, embed URL generation, XSS escaping, serialize/restore |
| DropRegistrar | 66 | Browser/server Drop registration, challenge-response, token issuance/verification/renewal, capacity limits, heartbeat, pruning |
| EpochBeacon | 105 | RANDAO commit/reveal lifecycle, multi-Jet finalization, tampered reveal rejection, non-participant exclusion, epoch proof generation/verification, 5-node full lifecycle |
| KeyGovernance | 86 | Supermajority calculation, admin add/remove proposals, probation enforcement/expiry, transition blocking for probationary admins, threshold auto-adjustment, 2-admin edge cases |

Run individual suites:

```bash
node tests/attestation/run_all.js      # 71 TEE attestation tests
node tests/pq_claim.test.js            # 16 PQClaim tests
node tests/jet_module.test.js          # 10 Jets.js integration tests
node tests/safedb_checkpoint.test.js   # 17 WasmRunner checkpoint/gossip tests
node tests/hashchain.test.js           # 52 HashChain tests
node tests/crypto_agility.test.js      # 85 CryptoAgility tests
node tests/container_registry.test.js  # 83 Container Registry tests
node tests/jet_license.test.js         # 67 JetLicense tests
node tests/network_bootstrap.test.js   # 50 NetworkBootstrap tests
node tests/drop_registrar.test.js      # 66 DropRegistrar tests
node tests/epoch_beacon.test.js        # 105 EpochBeacon tests
node tests/key_governance.test.js      # 86 KeyGovernance tests
```

A separate headless-browser E2E suite (`qbix-e2e-tests/`) runs against real
Chromium via Playwright:

```bash
./run-all.sh    # in the E2E directory
```

- Real Qbix crypto modules executing in the browser, cross-verified against
  Node
- The real `sw.js` Service Worker decrypting encrypted segments
- Encrypted multi-track video playback with live track switching through
  MediaSource
- Socket.io Jet↔Drop chunk transfer (the Jet only ever holds ciphertext)
- WebRTC peer-to-peer streaming through the SW decrypt path into MSE
  playback
- IndexedDB schema validation (all 5 stores, indexes, token dedup, redeemed
  lifecycle)

Requires: Playwright with Chromium, ffmpeg, openssl.

---

## 29. Author upload pipeline — one-click publish (Safecloud 3.3)

Safecloud 3.3 adds a complete browser-side author pipeline. Authors drag a
file into a dashboard, fill in optional metadata, and click **Publish** — the
file arrives on the Drop network content-addressed, and the author receives
an `<iframe>` embed snippet to paste anywhere.

No server-side author tooling is required. The Jet proxies chunks to its
connected Drops. Authors can be anyone with access to a Jet URL.

### 29.1 Author dashboard (`/Safecloud/player/author.html`)

Served at the same static path as the embed player. Open it in a browser:

```
https://<your-jet-host>/Safecloud/player/author.html
```

Features:

- **Drag-and-drop file selection** — any format, any size (chunks are
  streamed in 256 KB pieces).
- **Metadata fields** — title, description, comma-separated tags. All
  optional; the manifest carries them.
- **AES-256-GCM encryption** — checkbox enables per-upload encryption. A
  fresh 256-bit key is generated in the browser via `SubtleCrypto`. The key
  is split: the first half travels in the share URL fragment (never sent to
  the server), the second half is POSTed to the Jet for storage. Sharing the
  full URL (query + fragment) with a viewer gives them both halves.
- **Live upload progress** — chunk progress bar, phase labels (chunking →
  uploading → done).
- **Root CID + embed snippet** — displayed on completion with one-click copy
  buttons.
- **Storage price estimate** — queries `GET /Safecloud/drop/price` before
  upload and shows the estimated cost (usually 0 on operator-subsidised Jets).

### 29.2 `safecloud-upload.js` — standalone browser library

```html
<script src="/Safecloud/player/safecloud-upload.js"></script>
```

```javascript
const up = new SafecloudUpload({ jetUrl: 'https://jet.example.com' });

up.on('progress', ({ phase, pct }) => {
  console.log(phase, pct + '%');
  // phases: 'chunking', 'encrypting', 'uploading', 'done'
});

const { rootCid, embedUrl, urlFragment } = await up.upload(file, {
  title:       'My Podcast',
  description: 'Episode 42',
  tags:        ['music', 'podcast'],
  price:       '0',       // wei per chunk view ('0' = free)
  encrypt:     false      // true = AES-256-GCM split-key
});

console.log('Root CID:', rootCid);
console.log('Embed URL:', embedUrl);
// For encrypted uploads, embedUrl already includes #key=<userHalf>
```

No Q.js or Qbix framework dependency. Works in any modern browser with the
Web Crypto API (`SubtleCrypto`).

**CID scheme** (matches Jet / WasmRunner):
```
cid = 'bafy' + SHA-256(chunk_bytes).hex().slice(0, 52)
```

### 29.3 Jet HTTP endpoints

#### `POST /Safecloud/author/upload`

Receives a batch of content-addressed chunks from the browser and proxies
them to a connected Drop.

```
POST https://<jet>/Safecloud/author/upload
Content-Type: application/json

{
  "chunks": [
    { "cid": "bafy…", "data": "<base64 bytes>" },
    …
  ],
  "fragment": {                     // optional — encrypted uploads only
    "rootCid": "bafy…",
    "value":   "<hex key half>"
  }
}

→ 200 { "uploaded": <N> }
→ 503 { "error": "No Drops available" }
```

CORS enabled (`Access-Control-Allow-Origin: *`). Jet body limit raised to
8 MB (covers ~20 × 256 KB base64-encoded chunks per request).

#### `GET /Safecloud/drop/price?bytes=N`

Returns the storage cost estimate for an N-byte upload.

```
→ 200 {
    "pricePerByte":  "0",
    "bytes":         1048576,
    "estimatedWei":  "0",
    "estimatedEth":  "0.00000000",
    "currency":      "wei",
    "free":          true
  }
```

Configurable via `Safecloud.author.uploadPricePerByte` (defaults to `'0'`).
CORS enabled.

#### `POST /safecloud/fragment`

HTTP counterpart to the socket.io `Safecloud/content/registerFragment` event.
Browser-only upload clients (no socket connection) use this to register the
server-side entropy half for encrypted uploads.

```
POST https://<jet>/safecloud/fragment
Content-Type: application/json

{ "rootCid": "bafy…", "fragment": "<hex key half>" }

→ 200 { "registered": true }
```

The existing `GET /safecloud/fragment?rootCid=…` endpoint retrieves the
fragment for the player (rate-limited to 3 requests per IP per CID per hour,
unchanged from 3.2).

### 29.4 Manifest format

The manifest is itself a content-addressed JSON blob (treated as a chunk).
Its CID is the **root CID** that identifies the upload everywhere.

```json
{
  "v":           1,
  "type":        "safecloud-content",
  "title":       "My Podcast",
  "description": "Episode 42",
  "tags":        ["music", "podcast"],
  "mimeType":    "audio/mpeg",
  "size":        12345678,
  "chunkSize":   262144,
  "chunks":      ["bafy…", "bafy…", "…"],
  "encrypted":   false,
  "price":       "0",
  "createdAt":   1700000000
}
```

### 29.5 Sharing encrypted content

When the author enables encryption, `safecloud-upload.js` produces an embed
URL of the form:

```
https://<jet>/Safecloud/player/embed.html
    ?rootCid=bafy…
    &jetUrl=https%3A%2F%2Fjet.example.com
    &sf=1
    #key=<first-32-hex-chars-of-AES-key>
```

The `sf=1` query param tells the player to fetch the server-held second half
from `GET /safecloud/fragment?rootCid=…`. The two halves reconstruct the
full 256-bit key. The URL fragment is never sent to the server by the HTTP
spec, so only the viewer who holds the full URL can decrypt.

> **Important:** save the share URL immediately after upload. If the URL
> fragment (`#key=…`) is lost the content cannot be decrypted — the Jet
> holds only the second half.

### 29.6 Embed player improvements (3.3)

The embed player (`embed.html` + `player.js`) received the following polish:

- **Loading spinner** — a CSS `@keyframes` spinner appears during all loading
  phases (initialising, connecting, fetching, buffering). It disappears when
  video begins playing.
- **Buffering state** — a `waiting` / `playing` event pair shows/hides a
  "Buffering…" overlay during network stalls.
- **Descriptive error messages** — errors now include actionable text (e.g.
  "No content specified — add ?rootCid=bafy… to the URL", "Share the full
  URL including the #… fragment").
- **Mobile layout** — larger spinner and readable status text at viewport
  widths below 480 px via a `@media` query.
- **Status helper functions** — `setLoading(msg)` and `setError(msg)` reduce
  repetition; `setStatus('')` hides the overlay cleanly.

## 30. Licensed Network & Bootstrap (Safecloud 4.5)

Safecloud 4.5 adds network membership licensing, bootstrap discovery, and Drop registration tokens. The official Safecloud network is a permissioned mesh: Jets must hold a valid license, Drops must register with a licensed Jet, and clients verify the Jet's license before connecting.

### 30.1 Jet licensing

**JetLicense** (`classes/Safecloud/JetLicense.js`) — Every Jet on the network holds a license: a signed OCP-style claim issued by the network authority. For the public network, Safebots is the authority. Self-hosted deployments can designate their own authority. Three license types: `attested` (the Safebox TEE attestation receipt is the license), `registered` (self-hosted Jet registered with the authority, free), `enterprise` (contractual SLA). Licenses carry capacity limits (`maxDrops`, `maxStorageGB`), feature flags, network binding, and an expiry. Clients verify the license during the connection handshake against a pinned authority public key. Revocation uses signed claims propagated through the JetSwarm.

### 30.2 Network bootstrap

**NetworkBootstrap** (`classes/Safecloud/NetworkBootstrap.js`) — Clients ship with a hardcoded bootstrap list of Safebots-operated Jet addresses. On startup, the client connects to the first reachable bootstrap Jet, receives the current Jet directory, and caches it. Three network modes: `public` (official network), `private` (self-hosted, single Jet only), `hybrid` (self-hosted Jet joined to the public swarm via license). The embed player loads from a Safebots-hosted URL — every `<iframe>` embed on every website routes viewers through the official network by default.

### 30.3 Epoch beacon (Sybil resistance)

**EpochBeacon** (`classes/Safecloud/EpochBeacon.js`) — RANDAO commit/reveal randomness beacon for JetSwarm Mode 2. Each epoch runs in three phases: COMMIT (each Jet commits `H = SHA-256(secret)`), REVEAL (each Jet reveals its secret, peers verify against the commitment), FINALIZE (epoch randomness = XOR of all verified reveals). Each Jet's DHT position for the epoch becomes `SHA-256(noisePublicKey ∥ epochRandomness ∥ networkId)` — unpredictable in advance, so an attacker cannot pre-select keys that cluster around a target position. Jets that commit but don't reveal are excluded from the XOR and marked as non-participants. An epoch proof bundles the commitments, reveals, and computed randomness so any peer can verify a Jet's claimed DHT position.

### 30.4 Gradual key addition

**GroupEpoch QuorumGovernance** (`classes/Safecloud/GroupEpoch.js`) — Adding or removing admin keys from a quorum now requires a supermajority (⅔ of existing admins, rounded up). New admins enter a probation period (configurable, default 7 days) during which they can participate in non-sensitive operations (signing add proposals) but cannot request epoch transitions, sign epoch transitions, propose admin removals, or approve admin removals. After probation expires they become full participants. Removing an admin requires supermajority of full (non-probationary) admins, excluding the target from both the count and the vote. The transition threshold auto-adjusts downward if a removal would leave it higher than the remaining admin count.

### 30.5 Drop registration

**DropRegistrar** (`classes/Safecloud/DropRegistrar.js`) — Browser Drops are implicitly registered by origin: they're tabs open on the Jet's domain, and their IndexedDB storage is scoped to that origin. Server Drops (remote processes on EC2 or home servers) register via a challenge-response handshake: the Jet issues a signed registration token that the Drop presents on reconnect and that other licensed Jets verify for cross-Jet replication. The registrar enforces the Jet's license capacity limits and prunes Drops that miss heartbeats.

### 30.6 Trust hierarchy

The chain: Safebots licenses Jets → Jets authenticate Drops → Clients verify Jet licenses. A fork has all the source code but starts with no license, no bootstrap entry, no Drops, no content, and no embed URLs on any website. The licensed swarm ignores unattested Jets, and official clients refuse to connect to them.

---

## 31. Protocol Layer and Storage Market (Safecloud 4.3)

Safecloud 4.3 adds twelve modules across three areas: a content-addressed protocol layer, a storage market with economic incentives, and cryptographic agility for post-quantum migration.

### 30.1 Content-addressed protocol

**HashChain** (`classes/Safecloud/HashChain.js`) — Bidirectional hash-chain key derivation from the [patent](https://patents.google.com/patent/US20250055369A1). Forward chain `F[i+1] = SHA-256(F[i])` for forward secrecy; backward chain `B[i] = SHA-256(B[i+1])` for backward secrecy. Per-message key: `HKDF(salt=conversationId, IKM=F[k]||B[k], info="msg-key-v1"||k||senderId)`. Adding or removing a member within an epoch is O(1) — the new member receives only the current forward seed and the backward seed for the remaining window.

**CIDStore** (`classes/Safecloud/CIDStore.js`) — Content-addressed storage with pluggable backends (memory, filesystem, Drops). Chunks are addressed by CIDv1 (SHA-256 multihash, dag-cbor codec). Read access is gated by OCP capability tokens. The filesystem backend stores chunks under a two-level hex prefix directory structure; the Drops backend encrypts before writing.

**DocTree** (`classes/Safecloud/DocTree.js`) — CID-addressed document and folder trees. Each node stores its children's CIDs; the tree root CID is a Merkle commitment over the entire file hierarchy. `diff(oldRoot, newRoot)` descends only where CIDs differ, returning the minimal set of changed paths. `snapshot()` serializes a tree to a flat CID map; `load()` reconstructs it.

**PeerTransport** (`classes/Safecloud/PeerTransport.js`) — Integration with Q.PeerMesh for peer-to-peer chunk distribution. Fetch strategy: request by CID from connected peers first; fall back to the Jet server if no peer has it within a timeout. Chunks are verified against their CID on receipt. Also relays Yjs document updates and awareness state across the mesh.

**GroupEpoch** (`classes/Safecloud/GroupEpoch.js`) — Governance-based epoch management. Three governance models: `owner` (single-signer transitions), `quorum` (M-of-N threshold), `dao` (on-chain vote). An epoch transition rotates the HashChain seeds and re-derives all forward keys. Member add/remove within an epoch reuses the current seeds; a governance change forces a new epoch.

### 30.2 Storage market

**DropTier** (`classes/Safecloud/DropTier.js`) — Classifies Drops into tiers: `local` (browser-tab IndexedDB, free, ephemeral), `online` (always-on server, priced per GB-month), `detachable` (cold archive, retrieval fees). Each tier's storage commitment is an OCP claim with stated capacity, uptime, and latency bounds.

**SpotCheck** (`classes/Safecloud/SpotCheck.js`) — Proof-of-storage verification via random HMAC challenges. The Jet sends a `(CID, nonce)` pair; the Drop responds with `HMAC(nonce, chunkBytes)`. Graduated slashing on failure: first miss is a warning, second slashes 1% of the Drop's bond, third slashes 5%, and so on. Bond depletion marks the Drop as `unreliable` and migrates its chunks.

**RestoreRequest** (`classes/Safecloud/RestoreRequest.js`) — Urgent chunk retrieval from cold storage. A restore request has a 5-minute deadline; if the primary Drop misses it, the request cascades to the next-closest replica, then to archival tiers. Tracks request state, retries, and timeout escalation.

**AntiEclipse** (`classes/Safecloud/AntiEclipse.js`) — Transitive hash consistency checks to detect eclipse attacks. When a Jet receives a chunk, it verifies the CID locally and cross-checks with at least one other Jet's view of the same CID. Disagreement triggers a consistency alert and quarantines the chunk until resolved.

**StorageMarket** (`classes/Safecloud/StorageMarket.js`) — Drop selection algorithm combining price, latency, and reputation scores. For new data, selects the cheapest Drops that meet the latency and reliability thresholds. For cold data migration, moves chunks from expensive or unreliable Drops to cheaper ones, subject to minimum replication count.

**OperatorNotify** (`classes/Safecloud/OperatorNotify.js`) — Multi-channel push notifications for Drop operators: webhook, email, and push endpoints. Notifications cover storage warnings (capacity near limit), slashing events, missed spot-checks, and restore request deadlines. Configurable throttling and severity-based routing.

### 30.3 Cryptographic agility

**CryptoAgility** (`classes/Safecloud/CryptoAgility.js`) — Scheme dispatch layer for migrating to post-quantum algorithms without breaking existing data. Supported schemes: Ed25519 (current default for signatures), ECDH-P256 (key agreement), ML-DSA-65 (FIPS 204 post-quantum signatures), ML-KEM-768 (FIPS 203 post-quantum key encapsulation), SPHINCS+-SHA2-128s (hash-based stateless signatures). Hybrid mode signs or encapsulates with both a classical and a post-quantum scheme; verification accepts either until the migration deadline, after which only post-quantum is accepted.

---

## 32. Encrypted Container Registry (Safecloud 4.4)

`docs/container-registry.md`

Store and distribute Docker/OCI images with end-to-end encryption. The binary exposes a standard OCI Distribution Spec v2 registry API at `/v2/` — `docker push` and `docker pull` work without special client tooling. Layers are content-chunked via CDC, encrypted with AES-256-GCM using HKDF-derived keys, and stored on the Drop mesh. Manifests are stored as Streams messages with full tag version history.

Access control uses the same SharedFolder key delegation as file sync: share a repository by delegating the folder key, revoke access by rotating it. Public images (opt-in, no encryption) support standard Docker pull from any client.

Sub-layer deduplication via CDC means shared base layers across images deduplicate at the chunk level. Offline pull serves layers from the encrypted chunk cache without network. PeerTransport distributes layers peer-to-peer after the first pull in a mesh.

```bash
# Local mode
docker login localhost:PORT
docker push localhost:PORT/myapp:latest
docker pull localhost:PORT/myapp:latest

# Remote mode (EC2 / cloud server)
docker login drops.example.com
docker push drops.example.com/team/myapp:v1.2

# Safecloud CLI shorthand
safecloud image push myapp:latest
safecloud image pull myapp:latest
safecloud image list
safecloud image history myapp
```

## 33. ACID Transactions & Row-Level Locking (Safecloud 4.6)

The MySQL-protocol database server (`classes/Safecloud/DB/MySQLServer.js`) now provides real ACID transaction support and row-level locking. Any MySQL client — PHP (PDO, mysqli), Python, Ruby, WordPress, any ORM — gets correct transactional behavior without code changes.

### 33.1 Transactions

BEGIN, COMMIT, ROLLBACK, and SAVEPOINT pass through to the Engine's WAL-based transaction system. Each TCP connection gets independent transaction state via per-connection savepoints. Auto-rollback on disconnect prevents leaked uncommitted state. Implicit commit on a second BEGIN matches MySQL behavior.

### 33.2 Savepoints

Nested savepoints with correct partial rollback. Rolling back to an outer savepoint discards all inner savepoints and their mutations. The Engine maintains an undo-log snapshot stack and truncates the WAL buffer to the savepoint's position on rollback.

### 33.3 Row-level locking

`LockManager.js` provides synchronous lock-or-fail row-level locking at primary-key granularity. `SELECT ... FOR UPDATE` acquires exclusive (X) locks on matched rows. `SELECT ... FOR SHARE` and `LOCK IN SHARE MODE` acquire shared (S) locks. INSERT, UPDATE, and DELETE implicitly acquire X locks on target rows. S+S is compatible (concurrent readers allowed); all other combinations return MySQL error 1205. Locks release on COMMIT, ROLLBACK, or disconnect. Savepoint-aware: rolling back to a savepoint releases locks acquired after it.

```php
// Connection 1: lock row for update
$c1->exec("BEGIN");
$c1->query("SELECT * FROM accounts WHERE id = 42 FOR UPDATE");

// Connection 2: blocked
$c2->exec("BEGIN");
$c2->exec("UPDATE accounts SET balance = 0 WHERE id = 42");
// → PDOException: error 1205

// Connection 1 commits, lock releases
$c1->exec("COMMIT");
// Connection 2 can now proceed
```

### 33.4 MySQL dialect translation

`MySQLToSQLite.js` extracts `FOR UPDATE`, `FOR SHARE`, and `LOCK IN SHARE MODE` as lock-mode metadata rather than stripping them. The lock mode propagates through the query handler to the Engine, which acquires the appropriate locks on matched rows before returning results.

## 34. Priority Contracts (Safecloud 4.6)

`classes/Safecloud/PriorityContract.js`

Storage capacity reservation system for Jets. Orgs bid for guaranteed storage capacity using a pseudonymous identity that the Jet cannot link to the org's public key or domain.

### 34.1 Priority ID

Orgs derive `priorityId = SHA-256(orgSecret ∥ "storage-priority" ∥ networkId)`. This is a one-way hash — the Jet sees a consistent pseudonym across the org's Drops but cannot reverse it. Different networks produce different IDs for the same org. Drops present a priority proof (`{ priorityId, signature }`) at registration; the Jet verifies it and tags the drop record for the Router.

### 34.2 Sealed-bid auctions

Orgs submit sealed bids: `hash = SHA-256(priorityId ∥ amount ∥ nonce)` with requested capacity and duration (7, 30, or 90 days). After the auction window, orgs reveal the preimage. The Jet accepts bids up to its available capacity, highest first. Winners get active contracts; losers are rejected.

For self-hosted mode or manual grants, `PriorityContract.grant()` creates a contract directly without an auction.

### 34.3 Capacity reservation model

Reservations are guarantees, not partitions. All data — priority and non-priority — shares the same physical storage on every Drop. Non-priority data can temporarily occupy reserved space. When a prioritized org stores data and a Drop is full, the Jet evicts non-priority data to make room. The reservation guarantees the org's data can grow up to `capacityGB` across the Jet's Drops.

Eviction order (most evictable first): non-priority data (global pool) → expired contracts → lowest-bid active contracts → highest-bid active contracts.

The Jet tracks per-priorityId usage, remaining reservation bytes, and unreserved capacity available to the global pool. When Drops go offline and total capacity drops, the unreserved pool shrinks first; reservations hold.

### 34.4 Drops are none the wiser

Drops store encrypted chunks keyed by CID. They do not see which org the data belongs to, whether it has priority, or what the eviction order is. The Jet makes all priority decisions and tells the Drop what to store or delete. The priorityId appears only on the Jet (in PriorityContract and DropRegistrar); the Drop's own code never sees it.
