# Safecloud release notes

## 5.6.0 — Multi-Drop parallel streaming, StoragePool, distribution docs

**Multi-Drop parallel pipeline** (`AdaptiveStreamer.js`): BitTorrent-style interleaved chunk fetching from multiple Drops simultaneously. Sliding window of `pipelineDepth` (default 6) chunks in flight, out-of-order reassembly buffer, stall detection with automatic re-assignment, backpressure when consumer is slow.

**Distribution documentation** (`docs/distribution.md`): Full write-path and read-path allocation strategy. Weighted random Drop selection (stake × reliability × √storage), Bloom filter dedup, priority boosts, relay fallback to peer Jets, request coalescing, continuous re-ranking by EMA throughput.

**StoragePool smart contract** (`local-evm/contracts/StoragePool.sol`): Multi-sponsor storage funding — multiple parties deposit Safebux to fund storage of specific content. Drops claim via ECDSA-signed OCP claims with spot-check proof-of-storage verification.

**Identity exchange** (`docs/identity-exchange.md`): Profile exchange using Qbix Streams types (Streams/user/profile, icon, firstName, etc.) over E2E encrypted Yjs awareness + chat channel.

**Storage pools and CID aliases** (`docs/storage-pools.md`): Data-derived CID aliases (sha256-whole, ipfs-cid, blake3, git-blob) for cross-system deduplication.

**External node references** (`docs/external-nodes.md`): Lazy CID references in archive tree descriptors. `externalChildren: "cid"` for on-demand branch loading — map tile quadtrees, large dataset indexing.

**Terraform for 5 cloud providers**: AWS, Azure, GCP, Oracle Cloud (Always Free tier), Alibaba Cloud — each with main.tf, startup script, and tfvars example.

**Operator guide** (`docs/operator-guide.md`): Step-by-step production deployment: registrar, bootstrap Jets, server-side Drops on EC2, on-chain settlement, Safebux redemption.

## 5.5.0 — Safebox architecture, auto-TLS, OCP registrar

**Safebox documentation** (`docs/Safebox.md`): Comprehensive architecture document covering the progression from browser Drop to full Safebox tenant. Describes auto-TLS integration (built-in ACME, eliminating nginx/Caddy), OCP-based registrar protocol for automatic domain names, archive-backed Drops on server volumes, Safebux on-chain settlement, async SafeScript workflows, trusted AI in attested enclaves, and the unified operator panel.

**Auto-TLS design**: The Jet handles TLS termination directly using Node's `tls.createServer` with SNI callback and built-in ACME HTTP-01 provisioning. No external reverse proxy required.

**OCP registrar protocol**: Jet registration uses OpenClaiming Protocol claim chains for auditable domain name assignment. The Jet signs a registration claim, the registrar counter-signs after verifying reachability, and the claim chain is independently verifiable.

**Archive-backed Drops**: Persistent Drops backed by Safecloud archive files on disk instead of IndexedDB. Autodiscover attached volumes, survive reboots, no domain-handoff needed (addressed by content hash, not browser origin).

**Version bump**: 5.4.0 → 5.5.0.

## 5.4.0 — Intercloud security hardening, 462-test E2E suite, Economics proofs

**Supermajority threshold fix (CRITICAL):** The BFT quorum threshold in `Finality.js` was `Math.ceil(2n/3)`, which is unsafe when swarm size is divisible by 3 — two non-overlapping sets of size `ceil(2×36/3) = 24` could both reach threshold, violating BFT safety. Fixed to `Math.floor(2n/3) + 1`, matching the production `finality.mjs` and the Lean proof.

**VRF upgrade:** The swarm assignment VRF was a plain hash simulation (`Hash.hash({seed, watcherId})`), which is deterministic but not unpredictable — an epoch initiator could grind seeds to bias swarm assignment. Upgraded to HMAC-SHA256 keyed VRF with proof generation and verification. Backward-compatible `compute()` API preserved for contexts where the seed comes from the distributed beacon.

**FinalityTracker persistence:** FinalityTracker was in-memory only — a node restart cleared all attestation history, allowing restart-based equivocation without detection. Added `serialize()` / `deserialize()` methods with version 2 format.

**KnowledgeChain signature verification:** `incorporateKnowledge()` now accepts an optional `getPublicKey` resolver and verifies the cryptographic signature on incoming answers before incorporating them. Backward-compatible.

**Cryptographic randomness:** Transaction ID generation in `Fee.js` and epoch seed generation in `Epoch.js` now use `crypto.getRandomValues()` instead of `Date.now() + Math.random()`.

**New Lean proofs (Economics.lean):** UBI issuance bounds and monotonicity, bonding curve non-negativity and rate preservation, strengthened supermajority overlap for `floor(2n/3)+1`, INTER balance as implicit stake, List of Liars append-only property, signed receipt liability.

**462 scenario tests in 20 files across 8 categories:** consensus (finality, persistence, epoch handoff, quorum), attacks (double spend, malicious swarm, eclipse, netsplit, restart equivocation), economics (exchange rates, minting/burning), coins (green/yellow/red, dot product), rails (rate limits, capacity), rules (public SafeScript, private hash-only), recovery (shuffle, knowledge verification), swarms (VRF assignment, handoff).

**CI fixes:** `release-assets.cjs` source archive name derived from `package.json` version instead of hardcoded. Workflow uses `npm install` instead of `npm ci` for intercloud (no lockfile). Conditional qbix-platform submodule init. MSVC setup for Windows native module builds.


## 5.0.0 beta

This release builds on the reconstructed source at `a1fe765`. See the [milestone register](Safecloud-5.0-roadmap.md), verification report (`verification/5.0-update/report.md` in the full archive) and [deployment gates](TODO.md) for the tested scope. Historical checkpoint notes remain in Git.

### Jet and author update

- Start with a public aggregate dashboard on the local Jet listener. Choose **Manage Jet** on the host to hide graphs, approve alternate domains, authorize remote operators or review reservations. A first visitor has no operator privileges. Both visibility modes offer **Launch a Drop**.
- Keep an alternate address with its own passkey. Optional vault linking protects a single data key separately for each approved credential. Browser Drop inventories remain local to their own origin and profile.
- Use **Authors** to sign a license for an exact HTTPS origin, content root and UTC interval. Approve segments against daily playback and Safebux limits. Publishers integrate redemption with the author service. Approving a cost moves no funds.
- Reserve space on eligible browser Drops. The operator reviews competing requests together. Encrypted writes use their allocation before ordinary data when space runs short. Save the recovery receipt and password separately. Keep the original as availability depends on connected Drops.
- Choose the public group or configure independent private discovery and approved peers. A second Jet can request an eligible encrypted piece from its holder with explicit sharing. A lookup does not create a replica. The [operator guides](docs/README.md) cover the boundaries.

### Verification for this update

The measured run (`verification/5.0-update/report.md` in the full archive) includes 210 Safecloud commands and a separate 26-command SafeDB run. The additional coverage includes operator enrollment, linked account recovery, audio and segmented video playback under daily allowances, encrypted dataset range reads, protected file transfer, and separate public and private Jet groups. See the first attempts (`verification/5.0-update/attempts.json` in the full archive) and [known limitations](TODO.md) before rollout. The GitHub workflow includes the operator tests on Linux x64. The cloud results leave native Mac and Windows, hosted Actions, signing and fresh attestation as separate checks.

### What you can try

- Launch a local Client in your browser on macOS, Windows or Linux. Back up selected files with password-based encryption. Open Tally or Pocket, review the grant and verify the signed journal. The optional Jet and storage-only Drop start from **Network**. A new Client stays local until you request a network check.
- Enroll two browser profiles in [Daybook](docs/browser-sdk.md) to exchange signed messages and edit a Yjs document offline. Reconnect to merge changes. Stream permissions apply to HTTP, sockets and catch-up.
- Run the [example applications](docs/examples.md) for ticket reservations, a verified package registry, a synthetic dataset, private databases, a PHP order with an encrypted S3 receipt, scheduled operations and paid requests.
- Read [the developer portal](docs/developer-portal.md) offline or on a local Jet. It includes integration paths, role and provider diagrams, supported capabilities, trust assumptions and copyable commands.

### Data and verification

- [SafeDB](docs/safedb-v2.md) now supports per-connection MVCC, crash recovery, paged and compressed columns, bounded caches, catalog and index migration, additional DDL, pruning and streaming plans. The Client scopes database switching, keys, budgets, grants and MySQL wire accounts. Encrypted Prolly snapshots, sharing and writer epochs support independent restore with certified fencing.
- The Mac bundle requires macOS 13 or later to match the two Jet libraries. The Linux Jet requires glibc 2.33 or later and libstdc++ with CXXABI_1.3.13.
- The Windows launcher now resolves its adjacent Client when the install path contains an apostrophe. The hosted workflow checks both the portable GUI and the installed Start menu shortcut. The Mac packager reads the version from the project directory without inserting a path into JavaScript.
- Stopping a desktop app also closes unused browser connections. App controls show when a command is in progress and become available again on completion.
- The [browser SDK](docs/browser-sdk.md) caps delegated requests at the owner's grant expiry even when the actor signed in later. An overlong, already signed request is still rejected.
- The [standalone cryptography helper](classes/Safecloud/CryptoAgility.js) now uses the locked library's current ML-DSA, ML-KEM and SLH-DSA interfaces. Its legacy `sphincs-sha2-256f` label selects FIPS 205 SLH-DSA-SHA2-256f. Pre-standard signatures are outside this profile.
- The legacy Streams database suite now uses the bundled access levels. [Additional storage tests](docs/verification.md#additional-local-storage-checks) exercise real rclone and AWS SDK operations against isolated local data.
- Standalone Streams preserve original author intent through [SafeDB storage and independent proof verification](docs/stream-proofs.md). Witnesses receive hiding commitments. Choose local provisional notifications or wait for a certificate. SafeDB and Streams can repair missed certificate delivery when retrying a locked record after a partition.
- The pinned Intercloud runtime operates through generic ports. The controlled profile covers durable peer evidence, endorsement, strict quorum, sealed recovery and sequential certified beacon rotations. A trusted genesis and independently authenticated current heads remain essential.
- [SafeScript Activities](docs/activities.md) have content-addressed types, phase-limited resources, isolated worker processes, per-instance queues and atomic state, journal and outbox commits. Authenticated asynchronous work supports redelivery and compensation. Cross-runtime checks restrict the portable subset. Public package publication and operator admission are separate operations.
- [External effects](docs/effects.md) record scheduled requests and signed replies for offline replay. [Compute payment](docs/compute-payments.md) and [watcher accounting](docs/watcher-accounting.md) verify contract receipts, per-user quotas and shared funding limits on a local EVM.
- [Provider policy](docs/provider-trust.md) binds the trusted head and one-use key delivery to mutual TLS sessions. A Linux helper requests Nitro evidence inside the measured workload. Tests cover key confirmation, rejection of virtual device evidence and an archived AWS signature. A fresh attested Safecloud deployment remains unverified.

### Compatibility and migration

1. Preserve the complete old data directories and keys before upgrading. Stop writers and take a consistent snapshot. Follow the [offline Streams migration](docs/safedb-v2.md#current-controlled-streams-migration-operation). Verify the result before switching backends. Old signed bytes must retain their original ordering. Do not silently repair an unverifiable record.
2. Keep private SQL and S3 listeners on a trusted Client. Use separate short-lived scoped credentials. The MySQL endpoint supports a tested dialect subset. Unsupported operations can fail. Validate your schema, tools and recovery on disposable copies.
3. Legacy arbitrary application WASM is retired. See [SafeScript](SafeScript.md) for the earlier Jet-only HTTP handler format. Use [application packages](docs/applications.md) and a separately approved deployment for new Activity code. Package upgrades require an explicit migration.
4. Jet defaults to loopback. An invalid supplied configuration or incomplete TLS configuration stops startup. Review [server options](docs/install.md) and [managed registration](docs/jet-registration.md) before deployment. Browser database contents and passkeys depend on the exact origin.
5. Older Git, IPFS, OCI, Drop and storage paths have regression coverage. Changes include ordered Git references, preservation of OCI manifest bytes, authorization and metering transaction fixes and current cryptographic library imports.

### Distribution

The [release workflow](.github/workflows/release.yml) builds native desktop packages and headless Jets on five targets. It checks a self-contained source checkout, the asset inventory and hashes before a tag can publish a prerelease. [Publisher signing](docs/release-signing.md) requires the owner's credentials. Verify the platform matrix (`verification/5.0-update/report.md` in the full archive) before distributing binaries. No public infrastructure, customer data, live signing identity or public funds were used for these tests.

## Earlier releases

The following historical entries describe their original versions. Their counts do not apply to the 5.0 runs.

## 4.8 — Duress Protection, Permissions, Documentation Portal

Adds plausible-deniability keychain (v2 format with 4 fixed-size slots), cross-platform permissions detection, and a 30-page built-in documentation portal.

**DuressKeychain.js:** Keychain v2 format stores up to 4 identity root keys in fixed-size encrypted slots. Unused slots are random noise, indistinguishable from encrypted data. The attacker sees 4 slots in every Safecloud keychain because that's the format — they can't tell which are real. Data lives on remote Drops, so there are no local volume sizes to compare (stronger than VeraCrypt hidden volumes). 45 unit tests.

**Permissions.js:** Cross-platform permissions detection. macOS: probes ~/Library/Mail, Messages, Safari for Full Disk Access detection, with deep-link URL to System Settings. Windows: checks SeBackupPrivilege and admin status. Linux: checks capabilities via getpcaps. Protection status bar in Sync tab shows percentage with Selected/Profile/Full System mode selector.

**Agent.js _fullScan() fix:** `fs.existsSync()` returns false for both deleted AND permission-denied files. Fixed by using `fs.accessSync()` with error classification: EACCES → permission_denied, EBUSY → file_locked, EIO/ENXIO/ESTALE → volume_disconnected, ENOENT → deleted. Inaccessible paths tracked in a set; children never treated as deleted.

**safecloud-agent.js:** Added `permissions`, `install`, `--mode`, and `duress` subcommands. Service installation generates launchd plist (macOS), sc create (Windows), or systemd unit with capabilities (Linux).

**Documentation portal:** 30 HTML pages at web/console/docs/, served from the Help tab in the control panel. Covers all features, security, infrastructure, CLI, and troubleshooting. Contextual "? Help" links in every tab.

## 4.7 — Mirror Registry, Digest Pinning & Governance Gates

Extends the container registry (4.4) with pull-through mirroring, digest enforcement, and governance-gated pulls for Safebox Infrastructure integration.

**Mirror mode:** `ContainerRegistry` accepts an `upstream` URL. On a pull miss, it fetches the manifest and layers from the upstream registry (DockerHub, GHCR, or any OCI-compliant registry), encrypts them via the existing CDC + HKDF + AES-256-GCM pipeline, stores them on the Drop mesh, and serves locally going forward. First pull touches the upstream; every subsequent pull comes from encrypted local/mesh storage. DockerHub token auth and CDN redirects handled transparently.

**Digest enforcement:** `requireDigest: true` rejects tag-only pulls with a 400, requiring `@sha256:...` on every pull. Combined with the governance verifier, this ensures a Safebox only runs images that were explicitly approved by digest.

**Governance verifier:** `governanceVerifier(repoName, digest) → bool` callback. Integrates with the Infrastructure repo's M-of-N proposal system. Pulls are refused with 403 unless the org has approved that specific image digest through a governance vote.

**Lazy layer fetch:** Mirrored layers are fetched on demand. The manifest is served immediately (so `docker pull` starts), and each layer blob is fetched from upstream on first `GET`, encrypted, stored, then served. Duplicate fetches are coalesced via per-digest locks.

**Existing features (4.4–4.6) unchanged:** OCI v2 API, CDC deduplication, encrypted layer storage, SharedFolder access control, tag version history, offline pull from cache, P2P distribution, MySQL wire protocol with ACID transactions.

## 2.0 — Foundation

The initial documentation release. Establishes the core architecture: encrypted chunk storage on Drops, routing through Jets, HLS video streaming via service worker, micropayments via ERC-20 tokens with EIP-712 signatures, identity via hash-chained keychains with dual-threshold recovery.

**Core docs:** README.md (storage primitives, key hierarchy, OCP, micropayments — 9,900 words), Apps.md (SafecloudApps WASM execution model, handlers, triggers, outbound endpoints — 5,100 words), Attacks.md (threat model — 8,000 words), Ecosystem.md (keychains, organizations, how layers unify — 4,800 words), Flagging.md (content moderation, reputation, threshold escrow — 6,000 words), LLM.md (coding primer — 1,000 words), Protocol.md (wire protocol), Trading.md (trading and mailbox primitives), Qbix.md/QbixPHP.md (platform integration).

**Code:** Client.js (store, fetch, grant, reshare, HLS streaming), service worker for HLS, Jet routing, Drop storage, demo pages, vendored ethers v6.17.0, payment signing and verification, test suite.

## 2.1 — SafecloudApps expansion

Major expansion of the SafecloudApps documentation.

**Apps.md** grew from 5,100 to 7,900 words (+2,800). New coverage: SafecloudDB tracks with per-track HKDF encryption, handler lifecycle and fuel metering, SafecloudChain (hash-chained receipts for deterministic replay), trigger system (cron-based and event-based), outbound endpoints (declared HTTP calls with schema validation and rate limits), rooms and E2E encrypted chat (epoch-based key management, room handlers, offline delivery), attack vectors table.

## 2.2 — Epoch protocol and expanded threat model

**New file: EpochProtocol.md** (3,200 words). Standalone implementation reference for the bidirectional hash-chain epoch protocol: forward chain for forward secrecy, backward chain for post-compromise security, epoch transitions, scope table (chat, keychains, organizations, camera feeds, recovery).

**Attacks.md** grew from 8,000 to 11,500 words (+3,500). Expanded threat model covering SafecloudApp-specific attack vectors: malicious WASM, Jet execution lies, chain tampering, resource exhaustion, trigger abuse, outbound endpoint abuse, epoch key compromise, garbage escrow, modified chat clients.

## 2.3 — Content safety deepening

**Flagging.md** grew from 6,000 to 7,800 words (+1,800). Expanded coverage of the three-layer content safety model: client-side WASM scanning (proof-of-scan, whitelisted classifier CIDs), Safebox chaperone scanning (attestation-gated admission, scoped grants, retrospective scanning, periodic re-attestation), E2E chat content safety (bilateral scanning, batched chaperone delivery, severity-tiered deniability, per-message key escrow under threshold ElGamal).

## 2.4 — README consolidation

**README.md** grew from 9,900 to 11,000 words (+1,100). Consolidated and clarified the core protocol documentation: storage primitives, key hierarchy, OCP delegation, micropayment flows, Jet-to-Jet authentication, Drop lifecycle.

## 2.5 — LLM primer expansion

**LLM.md** grew from 1,000 to 2,000 words (+1,000). Expanded the coding primer with additional API surface coverage, common mistakes table, and cross-references to companion docs.

## 2.6 — Adaptive streaming

**New file: AdaptiveStreamer.md** — design document for adaptive Drop selection during striped downloads: parallel probing, EMA-based throughput tracking, tier classification (Fast/Marginal/Slow), Drop-side serving policy (`serveWhen`, battery/connection monitoring, pause/resume), micropayment ramping (unsigned intent → signed settlement, per-drop watermark channels).

**New code: AdaptiveStreamer.js** — client-side implementation of the adaptive streaming algorithm. Test suite in `tests/adaptive_streamer.test.js`.

**LLM.md** grew by 280 words. New section 18 covering AdaptiveStreamer API and Drop-side serving policy.

**README.md** grew by 480 words. Integration of adaptive streaming into the main protocol documentation.

Minor wording updates across Apps.md, Attacks.md, Ecosystem.md, EpochProtocol.md, Flagging.md (each ~10 words).

## 2.7 — Flagging and moderation expansion

**Flagging.md** grew from 7,800 to 10,700 words (+2,900). Major expansion of the content moderation framework: detailed reputation mechanics, stake-based flagging, jury selection algorithms, anti-griefing measures, corroboration requirements, shadowban gradient.

**LLM.md** grew by 120 words. Updated content safety section cross-references.

## 2.8 — Unified architecture

The conceptual release. Introduces the unifying three-layer model and revises the chat architecture for metadata protection.

**New file: Architecture.md** (~3,500 words). Documents the unified architecture: **Safecloud = pull** (content-addressed encrypted storage, retrieval by CID), **Intercloud = push** (event propagation along rails, watchers, epochs), **Safebox = trust** (attested TEE compute, push notification gateway, confidential workloads). The three layers form a loop: content enters Safecloud → events propagate through Intercloud → safebots in Safeboxes process → curated notifications push to users → users pull content by CID, decrypt in player.

Also covers: three-tier WASM (Jet-side, client-side, Safebox) with host API tables, tree API replacing flat KV, WAL + checkpoint to Drops, revised chat model, SafecloudApp deployment, and comparisons to Cloudflare Workers, Pear/Hyperswarm, and Signal.

## 2.9 — TreeStore, Attestation, PeerMesh

TreeStore (Prolly trees, Merkle proofs, Bloom filters), Attestation (Nitro, SEV-SNP, TDX, GCP, Azure, OCI with post-quantum OCP claims), and PeerMesh (WebRTC mesh over Streams signaling).

## 3.0–3.8 — Infrastructure, Admin, Server hardening

Admin auth and control panel, server security hardening, Streams node engine integration, HTTP route handlers, collab editing, OCP spec page, tokenomics page, datasets page.

---

## 4.1 — Package Hash Registry + CLI

Adds the package hash registry and the `safecloud` CLI that ships on every Safebox.

**Registry classes** (`classes/Safecloud/Registry/`):
- `PackageEntry.js` — data model and validation for package versions. Schema covers source (git/apt/docker/npm), build info (toolchain, flags, reproducibility), and target triples. Each entry is an OCP claim signed by a publisher key.
- `HashRegistry.js` — append-only registry backed by TreeStore. Two immutable trees: packages tree (keyed `{name}/{version}/{target}`) and signatures tree (keyed by auditor pubkey). Hash index for reverse lookup by SHA-256. Verification status is derived at read time by counting co-signatures against `signatureThreshold`.
- `RegistrySync.js` — replication between Jets via Streams messages. Each Jet maintains a local replica; publishes and signatures propagate as `Safecloud/registry/publish` and `Safecloud/registry/sign` messages.

**CLI** (`bin/safecloud`):
- `safecloud registry publish` — publish a package entry with Ed25519 signature.
- `safecloud registry verify <name>@<version>` — check hash, co-signatures, threshold.
- `safecloud registry sign <name>@<version>` — auditor co-signs an entry.
- `safecloud registry list` — list all packages, with verified/pending status.
- `safecloud model pull <name>` — download a model via the Jet chunk API, with archive subtree range for large models.
- `safecloud attest verify <host>` — fetch a Safebox's TEE attestation report and verify it against the existing Attestation.Verifier.

**Attestation endpoint** — Jets.js gains `GET /Safecloud/attestation` returning the TEE quote and image manifest hash.

**Test suite:** 196 tests across registry, CLI, and attestation. All passing.

---

## 4.2 — Encrypted File Sync, Backup, Archives, Console, Editors Integration

The largest release. Adds folder sync and backup (Syncthing-equivalent with end-to-end encryption), archive storage on removable volumes, a full-featured Console file browser, desktop launcher (no Electron), remote server mode, and deep integration with the Editors plugin.

### Sync engine (`classes/Safecloud/Backup/`)

Ten modules implementing the sync pipeline:

- **CDC.js** — content-defined chunking with Buzhash rolling hash. 48-byte window, ~64KB average chunks, 32KB–1MB bounds. Chunks padded to size classes (32K/64K/128K/256K/512K/1M) before encryption to prevent size-based inference.
- **Index.js** — SQLite-backed file index tracking path, CID, mtime, size, version, chunks, and `editorManaged` flag for Editors integration.
- **Manifest.js** — IPLD-compatible Merkle DAG builder. Zlib-compressed tree descriptors with file attributes (including `yjsSnapshot` for Editors version snapshots). Efficient version diffing by CID comparison at each tree level.
- **Sync.js** — bidirectional sync engine. Four folder types (Sync/Publish/Mirror/Backup). Conflict resolution by ordinal (lower wins, loser becomes `.sync-conflict` file). Editor-managed files bypass conflict detection (Yjs CRDT handles merging).
- **SharedFolder.js** — HKDF key hierarchy for shared folders. `deriveKey`, `deriveChunkKey`, `deriveManifestKey`, `encrypt`, `decrypt`. Delegation via `Q.Crypto.HKDF.delegate()` with asymmetric key wrapping. Key rotation on participant removal.
- **Agent.js** — filesystem watcher → changeQueue → CDC split → encrypt → upload → Streams post. Receives remote changes via Streams socket.io push.
- **Versioning.js** — three strategies (Simple/Staggered/Continuous) plus None. Prunes old manifests from the Streams log.
- **Restore.js** — browse and restore any version by ordinal. Fetches manifests from Streams, decrypts via SharedFolder.
- **GitView.js** + `git-remote-safecloud` — maps Streams messages to git commits. `git clone safecloud://folderId` works as a standard git remote.
- **ChangeQueue.js**, **Watcher/** (macOS FSEvents, Windows ReadDirectoryChanges, Linux inotify) — platform-specific filesystem watchers feeding the sync pipeline.

### Archive storage (`classes/Safecloud/Archive/`)

- **Manager.js** — open, create, verify, list, delete `.safecloud` archives. Magic bytes (`SAFECLOUD\x00`), version 2 format, plaintext preamble, zlib-compressed manifest, footer with offsets.
- **Volume.js** — represents a storage volume (USB drive, EBS, internal disk). Reads/writes volume markers (`.safecloud-volume` files).
- **VolumeWatcher.js** — detects volume attach/detach events. Scans for archives on newly attached volumes.

### Key management (`classes/Safecloud/Keys/`)

- **Identity.js** — identity root key from OS Keychain (macOS/Windows/Linux), Safecloud Keychain, or Shamir reconstruction.
- **Keychain.js** — AES-256-GCM encrypted keychain file, passphrase-protected via Argon2id.
- **MasterChunk.js** — HKDF derivation of sensitive master chunk keys from identity root key + password.
- **DeviceCache.js** — per-device credential caching with configurable auto-lock timeout.
- **Recovery.js** — Shamir K-of-N secret sharing with QR code generation/scanning.
- **SafeBoxDelegate.js** — delegation of key material to SafeBox TEEs via attestation-verified handoff.

### Desktop launcher (`desktop/`)

No Electron. A Node.js binary starts an HTTP server on a random localhost port and opens the default browser.

- **launcher.js** — HTTP server, page-token CSRF protection, API routes, static file serving with token injection.
- **auth.js** — server-side auth state manager. Identity root key lives in binary memory (Buffer, zeroed on lock). Two-layer auth: Layer 1 = authentication (OS Keychain / passphrase / Shamir), Layer 2 = authorization (HKDF password → master chunk key). Auto-lock timer, session shared across all browser tabs.
- **remote.js** — internet-facing server mode for cloud deployments (AWS EC2, etc.). Binds 0.0.0.0, optional TLS, WebAuthn authentication (not OS Keychain), bearer token sessions (not page-token CSRF), first-access ownership model, CLI `--reset-owner`, per-IP rate limiting, CORS headers.
- **file-association.js** — `.safecloud` file type registration (macOS UTI, Windows registry, Linux .desktop).
- **tray.js** — lightweight system tray with graceful degradation.
- **onlyoffice.js** — local OnlyOffice Document Server management. Docker container lifecycle, editor config generation, callback handling, temp file management. Falls back to browser-based editors (TipTap/Univer/CodeMirror) when Docker is unavailable.

### Console file browser (`web/console/`)

- **file-browser.html** — ~2,350 lines. Grid/list views, two-criteria sort (Kind+Name with mutual exclusion), volume-first breadcrumbs with press-hold dropdown via Q.Pointer, lightbox with format selector and Canvas-based download, checkerboard behind transparent images, pdf.js preview, text editor with syntax highlighting, audio/video inline players, version diff overlay (unified/split text diffs, image slider/side-by-side/onion-skin/pixel-diff), context menu, keyboard shortcuts, search, drag-drop, Platform PNG icons with SVG badge fallback, i18n with RTL support, page-token CSRF on all API calls. Dark mode via CSS custom properties. Mobile two-row toolbar.
- **control-panel.html** — Safecloud Console control panel. ⛅️ branding with sky-to-space gradient backgrounds, glass-morphism cards. Six tabs: Overview (sync status, stats grid, activity feed), Files, Sync (folder management, bandwidth, scheduling), Archives (create/open/verify/compact), Devices (linked devices, status), Settings (general, bandwidth, versioning, encryption, advanced, auto-lock). Full i18n via Q_Text. Responsive mobile layout.
- **drop-panel.html** — Drop node dashboard variant for the Console.

### Drop dashboard (`web/drop-dashboard.html`)

Rebuilt with ⛅️ branding. Identity card, 4-stat grid with emoji icons and explanation text, claim section with progress bar, Volumes & Archives section (create archive), activity log with color-coded events, full settings panel (storage limit, bandwidth, retention, Jet connection). Full i18n via Q_Text. Responsive 2×2 grid on mobile.

### Editors integration (`classes/Safecloud/Editors/`)

Ten integration tasks wiring the Editors plugin into Safecloud's key management, CDC pipeline, archive storage, and Console:

1. **Conflict bypass** — `editorManaged` flag in Sync.js and Index.js. Files managed by Yjs skip conflict detection.
2. **SafecloudCrypto.js** — creates `encryptUpdate`/`decryptUpdate` callbacks for the Yjs provider from a SharedFolder instance. Per-update HKDF-derived chunk keys with monotonic counter.
3. **AccessGate.js** — maps Streams readLevel (none/see/content/edit/admin) × delegation presence to UI capabilities. `uiState()` derives button labels (Edit vs Request Access, Manage Access).
4. **SafecloudAwareness.js** — encrypts cursor positions, selections, and typing indicators with a session key derived from the folder key. Deterministic 15-color palette from userId hash. Listener system, stale participant pruning.
5. **VersionBridge.js** — links DocStore Yjs snapshots to Safecloud manifest versions. `onSnapshot()` stores snapshot CID as a file attribute. `openVersion()` reconstructs content from snapshot or chunks.
6. **SafecloudSave.js** — save-through-CDC pipeline. Auto-save with change detection (SHA-256 hash comparison). Flush batching with configurable interval for Yjs delta rate limiting.
7. **OfflineQueue.js** — buffers Yjs updates while offline. Merges all pending updates into one on reconnect via `mergeUpdates()`. Pluggable storage backend (MemoryStorage for testing, IndexedDB for browser, SQLite for binary).
8. **ArchiveAdapter.js** — opens and saves files from `.safecloud` archives. Format detection for 50+ extensions across 12 categories. Round-trip verified.
9. **FormatConverter.js** — 11 conversion paths with inline implementations (no external dependencies). md↔html, md/html→docx (WordprocessingML XML), csv↔xlsx (SpreadsheetML XML), text→pdf (PDF 1.4), json→text.

### i18n

`text/Safecloud/content/en.json` — 200+ strings across 14 sections (drop, upload, video, demo, sync, device, restore, archive, keys, browser, settings, console, dropDashboard, errors).

### Documentation

9 markdown files in `docs/`: security-model.md, key-management.md, coercion-resistance.md, recovery.md, sync-protocol.md, archive-format.md, mobile-sync.md, drop-tiers.md, git-view.md.

### Test suite

**1,516 tests, 0 failures** across 32 test files:
- `tests/backup/` — 9 files, 276 tests
- `tests/archive/` — 4 files, 183 tests
- `tests/keys/` — 6 files, 191 tests
- `tests/editors/` — 11 files, 746 tests
- `tests/desktop/` — 1 file, 58 tests
- `tests/console/` — 1 file, 62 tests (Playwright DOM/rendering/contrast/dark-mode)

---

## 4.3 — P2P Mesh, Storage Market, Crypto Agility

Completes the protocol layer with 12 new standalone modules.

**Protocol (from PLAN.md):** HashChain.js (bidirectional hash-chain key derivation matching the patent — forward/backward secrecy, sparse storage, bootstrap for late joiners), CIDStore.js (content-addressed store with memory/filesystem/drops backends and capability-gated read tokens), DocTree.js (CID-addressed document/folder trees with Merkle diff and snapshot/load), PeerTransport.js (Q.PeerMesh integration — CID-verified chunk fetch with server fallback, Yjs update relay, awareness broadcast), GroupEpoch.js (governance-based epoch management — O(1) member add/remove within epochs, O(N) transition on governance change, owner/quorum/DAO models).

**Storage market:** DropTier.js (local/online/detachable classification with OCP commitments and bond requirements), SpotCheck.js (HMAC challenge/verify with graduated slashing — 1% → 5% → compounding, 24-hour recovery reset), RestoreRequest.js (urgent retrieval with 5-minute deadline, 10% immediate slash, cascade to replica Drops), AntiEclipse.js (transitive hash consistency via majority-vote dissenter detection — prevents malicious Jets from false-reporting Drop failures), StorageMarket.js (Drop selection by price/latency/reputation, cold storage migration, cost estimation), OperatorNotify.js (push notifications for spot check failures, restore requests, bond slashes, expiring commitments).

**Crypto agility:** CryptoAgility.js — scheme dispatch layer for Ed25519, ECDH-P256, ML-DSA-65, ML-KEM-768, and SPHINCS+. Hybrid sign/verify/encapsulate/decapsulate for gradual post-quantum migration. Key URI parsing and formatting. Graceful degradation when PQ libraries are absent.

593 new tests (2,019 total across all modules), 0 failures.

---

## 4.6 — ACID Transactions, Row-Level Locking & Priority Contracts

Adds real ACID transaction support to the MySQL-protocol database server, row-level locking with shared and exclusive modes, and a priority contract system for storage capacity reservations.

**ACID Transactions (Engine.js, MySQLServer.js):** BEGIN, COMMIT, ROLLBACK, and SAVEPOINT now pass through to the Engine instead of being silently accepted as no-ops. Each MySQL TCP connection gets its own savepoint scope (`_conn_N`), so concurrent connections have independent transaction state. Auto-rollback on disconnect cleans up uncommitted transactions. Implicit commit on a second BEGIN matches MySQL behavior. LOCK TABLES maps to a savepoint-based transaction; UNLOCK TABLES releases it.

**Savepoints (Engine.js):** Full savepoint stack with undo-log snapshots. `savepoint(name)`, `releaseSavepoint(name)`, `rollbackToSavepoint(name)` correctly handle nested savepoints — rolling back an outer savepoint also discards inner savepoints and their mutations. WAL buffer is truncated to the savepoint's position on rollback. SQL-level `SAVEPOINT`, `RELEASE SAVEPOINT`, and `ROLLBACK TO SAVEPOINT` are parsed and dispatched in `execute()`.

**Row-Level Locking (LockManager.js, Engine.js, MySQLServer.js):** Synchronous lock-or-fail row-level locking at primary-key granularity. Two lock modes: shared (S) for `SELECT ... FOR SHARE` / `LOCK IN SHARE MODE`, exclusive (X) for `SELECT ... FOR UPDATE` and implicit write locks on INSERT, UPDATE, DELETE. S+S is compatible (concurrent readers), all other combinations conflict and throw MySQL error 1205 (Lock wait timeout). S-to-X upgrade when the connection is the sole shared holder. Locks are tracked per connection and released on COMMIT, ROLLBACK, or disconnect. Savepoint-aware: rolling back to a savepoint releases locks acquired after it.

**MySQLToSQLite.js:** `FOR UPDATE`, `FOR SHARE`, and `LOCK IN SHARE MODE` are parsed out as metadata (`{ sql, lockMode }`) instead of silently stripped. The lock mode propagates through `translate()` to the query handler, which sets it on the Engine before execution.

**PriorityContract.js:** Storage capacity reservation system for Safecloud Jets. Orgs derive a pseudonymous `priorityId = SHA-256(orgSecret ∥ "storage-priority" ∥ networkId)` that is unlinkable to their public identity. Sealed-bid auctions (commit/reveal) or direct grants create priority contracts that reserve capacity from the Jet's aggregate drop pool. Reservations are guarantees, not partitions — non-priority data can temporarily use reserved space but gets evicted first when the reservation holder needs room. Eviction order: unprioritized (global pool) → expired contracts → lowest-bid active contracts → highest-bid active contracts. Capacity accounting tracks usage per priorityId, remaining reservation bytes, and unreserved capacity available to the global pool. Drops present a priority proof (`{ priorityId, signature }`) at registration; the Jet verifies it and tags the drop record for the Router.

**Router.js integration:** Drops with active priority contracts receive a weighted routing boost proportional to their bid amount. `selectForPut` checks whether a prioritized org's reservation ceiling has been reached before routing.

**DropRegistrar.js integration:** Both `registerBrowser` and `registerServer` accept an optional `priorityProof` parameter. When present and verified against an active contract, the drop record is tagged with `_priorityId` for the Router.

**Test suite:** 76 PriorityContract + 11 row-locking + 12 savepoint + 19 PHP ACID + 11 PHP locking = 129 new tests, 0 failures.

**Total test count:** 2,638 tests across all Safecloud modules (2,509 from 4.5 + 129 new).

**Welcome Panel (WelcomePanel.js):** Root route `/` redirects to `/Safecloud/`, which serves an onboarding hub page. Blue-sky-to-space gradient background with the ⛅ branding. Shows Jet status (online, drops connected, storage used, uptime), links to all panels (admin, author, file browser, drop, player), and a Getting Started wizard that tracks setup progress (admin token, drop connection, first content upload). JSON status API at `/Safecloud/api/status`.

**Editor Sandbox (Editors plugin v1.1.0):** All editor engines (OnlyOffice, Univer, Fabric.js, CodeMirror) now run inside sandboxed iframes with postMessage-only communication. Untrusted editor code never touches the host page's DOM, cookies, or JS context. Two sandbox modes: opaque origin (default, `sandbox="allow-scripts"` without `allow-same-origin`) and separate origin (configured via `Editors.sandbox.origin` or `Editors.sandbox.port`). `bin/jet.js` starts a second HTTP listener when `Editors.sandbox.port` is configured, serving editor assets from a different origin. New files: `web/sandbox/bridge.html` (sandboxed iframe page), `web/js/sandbox/host.js` (`Q.Editors.Sandbox` class). Sandbox options follow the `Q.extend(serverConfig, instanceOptions)` pattern. Auto-grow resize monitoring via ResizeObserver + setInterval fallback. Clipboard works via `allow="clipboard-read; clipboard-write"` on the iframe. `onlyoffice-integration.js` and other editor libraries removed from host-side script loading (now loaded only inside the bridge).

---

## 4.5 — Licensed Network, Epoch Proofs & Key Governance

Adds network membership licensing, bootstrap discovery, Drop registration tokens, a RANDAO epoch beacon for Sybil-resistant peering, and gradual key addition with supermajority governance.

**JetLicense.js:** License issuance, verification, and revocation for Jet network membership. Licenses are OCP-envelope claims (`ocp`, `iss`, `sub`, `nbf`, `exp`, `stm`, `sig`) signed by a network authority. Three license types: `attested` (Safebox TEE attestation receipt serves as the license), `registered` (self-hosted, free), `enterprise` (contractual SLA). Clients verify the Jet's license during the connection handshake against a pinned authority public key. Revocation via signed claims with optional deferred `nbf` (grace period). Time-bound nesting enforced: child delegation's `nbf`/`exp` must nest within parent's.

**NetworkBootstrap.js:** Network discovery with hardcoded bootstrap list, Jet directory caching, and embed player URL generation. Three network modes: `public` (official Safecloud network via bootstrap Jets), `private` (self-hosted, single Jet), `hybrid` (self-hosted Jet joined to the public swarm). Embed player URLs route through the official network.

**DropRegistrar.js:** Drop registration and authentication. Browser Drops are origin-bound. Server Drops register via challenge-response tokens. Capacity enforcement from the Jet's license limits. Heartbeat tracking and stale-Drop pruning.

**EpochBeacon.js:** RANDAO commit/reveal randomness beacon for JetSwarm Mode 2 Sybil resistance. Each epoch: Jets commit `H = SHA-256(secret)`, then reveal the secret. Epoch randomness = XOR of all verified reveals. Each Jet's DHT position rotates: `SHA-256(noiseKey ∥ epochRandomness ∥ networkId)`. Epoch proofs are verifiable by any peer. Jets that commit but don't reveal are excluded and marked as non-participants.

**GroupEpoch.js — gradual key addition:** QuorumGovernance now requires supermajority (⅔ rounded up) to add or remove admin keys. New admins enter a configurable probation period (default 7 days) during which they cannot count toward threshold for sensitive operations (epoch transitions, admin removal). After probation they become full participants. Removing an admin requires supermajority of full admins excluding the target. Threshold auto-adjusts if it exceeds admin count after removal.

**Network modes (JetSwarm):** Mode 0 (open, no license, no epoch proofs — self-hosted default), Mode 1 (licensed, permissioned — public network launch), Mode 2 (epoch-secured, attested — requires RANDAO epoch proofs for peering, Mode 1 Jets silently dropped).

**Trust hierarchy:** Safebots → licenses Jets → Jets authenticate Drops → Clients verify Jet license. Epoch proofs add Sybil resistance at the DHT layer. Gradual key addition prevents compromised admins from rapidly stacking governance quorums.

**Docs:** `docs/selfhosted.md` (deployment guide), `docs/licensed-network.md` (protocol spec). Updated control panel with Network tab. New author dashboard (`web/console/author-panel.html`).

**Test suite:** 407 tests (100 JetLicense + 50 NetworkBootstrap + 66 DropRegistrar + 105 EpochBeacon + 86 KeyGovernance), 0 failures.

**Total test count:** 2,509 tests across all Safecloud modules (2,102 from 4.4 + 407 new).

---

## 4.4 — Encrypted Container Registry

Adds an OCI Distribution Spec v2 container registry backed by Safecloud's encrypted storage. Docker and Podman push/pull images to the Safecloud binary — layers are CDC-chunked, encrypted with AES-256-GCM, and stored on the Drop mesh. No special client tooling needed.

**ContainerRegistry.js:** Full OCI v2 HTTP API (`/v2/` routes): catalog listing, tag management, manifest push/pull, chunked blob uploads with digest verification, streaming blob downloads with decryption. Layers go through the CDC → encrypt → CIDStore pipeline. Manifests stored alongside version history. Auth delegates to the binary's existing page-token (local) or bearer-token (remote) mechanism.

**Properties:** Encrypted at rest (Drop operators see only ciphertext), sub-layer deduplication via CDC (shared base layers deduplicate at the chunk level, not just the layer level), access control via SharedFolder key delegation (revoke = rotate key), offline pull from encrypted chunk cache, full tag version history via Streams ordinals.

**CLI:** `docker push/pull localhost:PORT/name:tag` works with standard Docker login. `safecloud image push/pull/list/history` as a shorthand.

**Docs:** `docs/container-registry.md` — architecture, push/pull flows, layer encryption, dedup model, access control, CLI usage.

**Test suite:** 83 tests, 0 failures. Covers OCI v2 API endpoints, blob upload/download, manifest push/pull, tag management, digest verification, deduplication, access control (401 + WWW-Authenticate), stats, 1MB large-layer round-trip, and route parsing.

**CI fixes:** Added `package-lock.json` (was in `.gitignore`; `setup-node@v4` with `cache: npm` requires it). Replaced inline esbuild CLI command with `build/bundle.js` using an esbuild plugin (`build/esbuild-q-plugin.js`) that resolves `Q` and `Q/*` to vendored classes at bundle time — the previous `--external:Q` approach broke in SEA binaries where `embedderRequire` bypasses `Module._load`. Added `--version` flag to `jet.js` for the CI smoke test. Pinned Windows runner to `windows-2022` (`windows-latest` ships VS 2025/v18, which `node-gyp` does not recognize for `better-sqlite3` native compilation). Dropped `macos-x64` target (`macos-13` Intel runners are unavailable).

**Total test count:** 2,102 tests across all Safecloud modules (2,019 from 4.3 + 83 new).
