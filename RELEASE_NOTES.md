# Safecloud Release Notes

## 5.3.0 — Server Drops, Volume Discovery, Admin Panel, CI Fixes

**Server Drops (ServerDrop.js):** Any Linux or BSD server with attached block storage can now run a filesystem-backed Drop. `ServerDrop` wraps the existing `Storage/Filesystem.js` backend with chunk-level stats tracking, Safebux earnings accounting (from spot-check passes and storage time), and state persistence across restarts. The existing `Drops.initStorage()` interface is unchanged — ServerDrop produces a store object that plugs directly into the Jet's Drop logic.

**One-command setup (bin/setup-drop.js):** `node bin/setup-drop.js --earn` discovers attached volumes (EBS, GCP Persistent Disk, Azure Managed Disk, or any mounted filesystem), picks the largest non-root one, initialises the storage directory, generates an admin token, and starts a Jet with the Drop mounted. `--free` runs a local Jet+Drop for your own website without earning.

**Volume discovery (VolumeDiscovery.js):** Uses `lsblk -J` on Linux to enumerate block devices with their mount points, filesystems, capacities, and removable status. Falls back to `df -k` on BSD or minimal Linux. Excludes root, boot, swap, and virtual filesystems. `bestVolume()` picks the largest non-root volume automatically.

**Drop admin panel (DropAdmin.js):** A token-authenticated Express panel at `/drop-admin/` with a live dashboard (chunks stored, bytes, capacity, utilization, Safebux earned, spot-check history, uptime), volume listing, and tier configuration (online/detachable/local). The admin UI polls stats every 5 seconds and updates in place.

**CI release workflow fix:** The release workflow and `scripts/release-assets.cjs` now derive the source archive name from `package.json` version instead of hardcoding `Safecloud-5.0.zip`. The `upstream/qbix-platform` submodule init is conditional on the submodule being present. The `package.json` version is updated to `5.3.0`.

**Tests:** 51 new assertions in `server_drop.test.js` covering volume discovery, filesystem-backed chunk storage with stats, state persistence and restore, admin panel authentication and API, full Jet+ServerDrop+tus+sync integration with the streaming uploader, archive-to-Drop sync, and earning vs free mode.

## 5.2.0 — Streaming Pipeline, Archive Sync, Chunk-Level Resume

**Streaming pipeline (StreamingUploader.js):** Encryption and upload are now pipelined — the encryption of batch N+1 overlaps with the transfer of batch N. Memory stays at batchSize × chunkSize instead of holding the entire file's ciphertext. The pipeline is transport-agnostic: the same code drives uploads to Jets over tus, writes to local .safecloud archives, writes to USB volumes, and archive-to-archive sync.

**Chunk-level resume:** On retry, the pipeline asks the target which CIDs it already has (via SyncEngine or the archive's on-disk CID index). Chunks the target already has are skipped entirely — no re-encryption, no re-transfer. For a 1,000-chunk file where 950 chunks are already stored, the pipeline encrypts and sends only the 50 missing ones.

**Pluggable sinks (ChunkSink interface):** Any storage target that implements `hasCids`, `putBatch`, and `finalize` works with the pipeline. Four built-in sinks ship in this release: `TusSink` for Jets over tus HTTP, `ArchiveSink` for local .safecloud archive files (including USB-detected volumes), `MemorySink` for testing, and the architecture supports a `DropSink` for direct-to-Drop writes.

**Archive-to-archive sync:** Two .safecloud archives (on different volumes, different drives, local and USB) can be synced by pointing the pipeline at a source CID list and a destination ArchiveSink. The Merkle tree diff identifies which chunks are new and transfers only the delta. An existing archive's CID index is loaded from its SFCL footer on open — no full scan needed.

**Tests:** 42 new assertions in `streaming_uploader.test.js` covering MemorySink pipeline, chunk-level resume (skip what target has), ArchiveSink with SFCL footer verification, resume into existing archives, archive-to-archive sync between volumes, full TusSink Jet integration with real tus and sync/diff endpoints, 500-chunk large-file simulation, deterministic re-encryption, and parallel-vs-sequential correctness.

## 5.1.0 — Resumable Uploads, Parallel Encryption, Sync Engine

**Resumable uploads (tus 1.0.0):** A browser client that encrypts a large file sends its ciphertext as a single tus upload to `/Safecloud/tus`. Connection loss or a page reload continues from the byte where the Jet stopped. `Tus.js` is a dependency-free tus server implementing core protocol, creation, expiration, termination and checksum extensions. `TusIngest.js` reads the staged frames back in two passes — integrity check then batched subtree put — preserving the security boundary: Jets never hold keys, CIDs are computed on ciphertext. Staged uploads survive a Jet restart. A failed ingest keeps the staged bytes and an empty PATCH re-runs it.

**Tree-parallel encryption:** `EncryptParallel.js` derives all leaf keys from the root key using the HKDF tree (Q.Data.derive convention, with ancestor memoisation), then encrypts chunks concurrently across a `worker_threads` pool. Workers receive only their leaf key and IV, never the root key. The parallel output is byte-identical to sequential encryption. Deterministic re-encryption from a saved seed enables tus resume: same file + same seed = same ciphertext bytes at every offset.

**Rsync-style sync:** `SyncEngine.js` lets a client upload only the chunks a Jet doesn't have, using three strategies. Merkle tree walk compares subtree hashes top-down and skips entire matching branches — for 10,000 chunks with 500 changed, the walk compares about 2,000 nodes instead of 10,000. CID list negotiation checks each client CID against the Jet's index. Bloom filter negotiation (Q.Data.Bloom) returns a compact bitfield of what the Jet has, scoped to the client's query. The Jet never enumerates its full inventory.

**Sync/diff endpoint:** `POST /Safecloud/sync/diff` accepts a CID list (and optionally the previous version's CID list for Merkle diff) and returns the missing CIDs. The client then sends only the missing chunks via tus with `syncMode: "partial"` metadata.

**RawCID module:** Extracted the CIDv1 base32lower computation (SHA-256 digest to `b...` string) into a standalone `RawCID.js` module shared by TusIngest, EncryptParallel and test suites.

**Tests:** 87 new assertions across two test files. `encrypt_parallel.test.js` (40) covers tree key derivation for arity 2/3/4, sequential and parallel correctness, deterministic re-encryption, nonce safety, and tus wire format compatibility. `sync_engine.test.js` (47) covers list and bloom negotiation, Merkle tree diff with subtree skipping, end-to-end encrypt-diff-partial-upload, the HTTP sync/diff endpoint, and 10,000-CID scale tests.

## 5.0.0 beta — Activities, Intercloud Finality, Desktop Packaging, SafeDB v2

See the [upstream release notes](https://github.com/Safebots/Safecloud/blob/main/RELEASE_NOTES.md) for the full 5.0 changelog. 548 new files including Activities system, Intercloud finality, desktop packaging, DB v2 modules (PageCodec, BufferPool, DeltaIndex, DatabaseManager, DBServer, DBGrant, DBReplicator, WriterAuthority, WriterLock, Snapshot), Identity/Vault, and Registration system.

## 4.8 — Hybrid PQ Signatures, Intercloud Integration, Duress Protection, Documentation Portal

**Hybrid post-quantum signatures:** Every Streams message now gets two signatures: Ed25519 (64 bytes, classical) and SPHINCS+-SHA2-128s (7,856 bytes, post-quantum). Classical-only verifiers check Ed25519; PQ-aware verifiers check both. A quantum adversary who breaks Ed25519 still cannot forge messages without also breaking SPHINCS+. SPHINCS+ is stateless — no index to manage, no risk of index reuse on consumer devices.

**Hierarchical key tree (KeyTree.js):** Tree-based HKDF derivation from ChatPrimitives labels. Content encryption uses AES-256-GCM with 2048-byte block padding inside the ciphertext envelope for traffic analysis resistance. O(1) subtree abandonment for revocation. Forward hash chain for in-band key distribution. ECIES grant helpers for sharing tree node keys.

**Intercloud integration:** Intercloud watcher runs automatically on every Drop and Jet. Console gains an Intercloud tab showing watcher status, stake, swarm assignments, earnings (ITR/Safebux/bounties), and epoch info. Zero-sum fee model: transaction fees burned, watchers earn from storage. PoC bounty lottery distributes forfeited stakes via RANDAO. IntercloudPanel.js provides the integration layer and API endpoints.

**Previous 4.8 features:**

Adds hybrid PQ signatures (Ed25519 + SPHINCS+-128s) on every Streams message, hierarchical key derivation tree with block-padded encryption, Intercloud watcher integration with panel UI, plausible-deniability keychain (v2 format with 4 fixed-size slots), and a 31-page built-in documentation portal.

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
