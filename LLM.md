# Engineering guide for Safecloud 5.3

Read [README](README.md), the [32 gates](Safecloud-5.0-roadmap.md), verification evidence (`verification/5.0-update/report.md` in the full archive) and [open items](TODO.md) first. The tested scope is a controlled beta. `REFERENCE.md` describes older generations of storage and Qbix APIs. A scoped standalone service can diverge from an older plugin example.

## 5.1–5.3 additions

| Module | What it does | Tests |
|---|---|---|
| `Tus.js`, `TusIngest.js` | Dependency-free tus 1.0.0 resumable upload server and Safecloud ingest hook | `test:tus` |
| `EncryptParallel.js`, `EncryptWorker.js` | Tree-parallel AES-256-GCM encryption via worker_threads; deterministic re-encryption for tus resume | `test:encrypt` |
| `SyncEngine.js` | Rsync-style sync: Merkle tree walk, CID list negotiation, bloom filter negotiation | `test:sync` |
| `StreamingUploader.js` | Pipelined encrypt-and-upload with pluggable ChunkSink (TusSink, ArchiveSink, MemorySink) | `test:stream` |
| `ServerDrop.js` | Filesystem-backed Drop for cloud VMs; wraps Storage/Filesystem.js with stats, earnings, state persistence | `test:drop` |
| `DropAdmin.js` | Admin panel (token auth): dashboard, volumes, config, Safebux earnings | `test:drop` |
| `VolumeDiscovery.js` | Discovers attached block volumes (EBS, GCP PD, Azure MD) on Linux/BSD via lsblk/df | `test:drop` |
| `RawCID.js` | Standalone CIDv1 base32lower computation extracted from Drops.js | — |
| `bin/setup-drop.js` | One-command Jet+Drop setup: volume discovery, storage init, admin token, start | `test:drop` |

The streaming pipeline (5.2) is transport-agnostic. The same `StreamingUploader.create()` call drives uploads to Jets over tus, writes to local .safecloud archives on any mounted volume, and archive-to-archive sync. The pipeline asks the target which CIDs it has and skips them: no re-encryption, no re-transfer.

The server Drop (5.3) lets anyone with a Linux VM and attached storage earn Safebux by running `node bin/setup-drop.js --earn`. The Drop uses `Storage/Filesystem.js` (the same backend `Drops.initStorage()` accepts), tracks chunk-level stats and spot-check pass rates, and persists state across restarts. The admin panel at `/drop-admin/` is token-authenticated and shows storage utilization, earnings, volume info, and tier configuration.

## Source and builds

- Develop from a Git clone with the pinned top-level submodules or the custom source ZIP. Check `git status --short` and `npm run deps:verify`. Use the version in `.node-version`, `npm ci` and `npm ci --prefix upstream/intercloud`. See [BUILDING.md](BUILDING.md).
- Keep the four gitlinks and [upstream lock](upstreams.lock.json) together. Canonical Intercloud, both SafeScript implementations and Qbix come from independent repositories. Changes here belong in Safecloud adapters. The parent archive includes a separate historical reconstruction inventory.
- Edit source templates under `build/portal` for the public site and developer pages. Run `npm run build:docs` and review the HTML diff. Use `npm run build:runtime` and `npm run build:intercloud` for generated browser code. A stale native binary does not exercise a source change. Rebuild with `npm run build:native` before testing a package.
- The [full verifier](scripts/verify-5.cjs) lists its suites with `npm run verify:5 -- --list --native --interop --image --kernels`. Results and screenshots belong in private temporary directories until reviewed. The [reproduction guide](docs/verification.md) distinguishes host programs, browser sessions, isolated kernels and upstream suites.

## Working on the operator and author interfaces

Read [Jet roles](docs/jet-portal.md), [origin enrollment](docs/account-continuity.md), [domain licenses](docs/quickstart-author.md), [reservations](docs/reservations.md) and [group membership](docs/jet-swarms.md) before changing how the public and local interfaces interact. These are separate policies. Test a visitor, a remote operator and the launcher owner. Keep spending approvals separate from payment proofs. Exercise the constrained browser quota, the underlying Drop acknowledgments and recovery of the actual bytes.

Run `npm run test:operators` and, after rebuilding, `npm run test:operators:native`. A start page needs to work on a phone and on a desktop. Preserve both first-level managed names under `safecloud.network` and self-hosted HTTPS entry points. Keep `safecloud.tech` for the public website. The standalone website kit and desktop packages are separate delivery items.

## Code paths

| Area | Entry points | Useful checks |
|---|---|---|
| Client | `bin/client.js`, `desktop/client-runtime.js`, `web/desktop` | `test:desktop`, `test:desktop-apps`, `test:browser:client` |
| Jet and storage | `bin/jet.js`, `bin/db-drop.js`, `classes/Safecloud/Jets` | `test:listener`, `test:5`, `test:integration`, `test:formats` |
| SafeDB | `classes/Safecloud/DB` including `Engine`, `Session`, `DBServer`, `DatabaseManager` and `DBReplicator` | `test:safedb-v2`, `test:client-mysql`, `test:db-replication` |
| Identity and Streams | `classes/Safecloud/Streams/SecureService.js`, `SafeDBStore.js`, `Bridge.js`, `web/js/safecloud-sdk.js` | `test:identity`, `test:streams-safedb`, `test:stream-proofs` |
| Finality and evidence | `classes/Safecloud/Intercloud`, `bin/watcher-report.js` | `tests/roadmap`, `test:kernels`, `test:watchers` |
| SafeScript Activities | `classes/Safecloud/Activities`, `examples/activities` | `test:activities`, `test:applications`, `test:compute`, `market` |
| Applications | `web/room`, `web/registry`, `web/js/activity-client.js` and `examples` | `test:sdk`, `test:daybook`, `test:room`, `test:registry`, `test:checkout` |
| Uploads and sync | `classes/Safecloud/Tus`, `TusIngest`, `EncryptParallel`, `SyncEngine`, `StreamingUploader` | `test:tus`, `test:encrypt`, `test:sync`, `test:stream` |
| Server Drop | `classes/Safecloud/ServerDrop`, `DropAdmin`, `VolumeDiscovery`, `bin/setup-drop.js` | `test:drop` |
| Distribution | `build/desktop`, `scripts/build-native.cjs`, `scripts/package-source.py` and `.github/workflows/release.yml` | `test:release`, `test:image`, [desktop package tests](BUILDING.md#native-desktop-and-server-packages) |

Commands in the last column are npm script names, apart from paths and linked instructions. Check `package.json` for native variants and the exact entry points.

## Invariants

1. Keep browser origins, loopback roles and directories distinct. Never pass Client secrets to Jet or Drop. A fresh desktop stays local. A second launch must verify the first process before opening a private link. Never put the link in test evidence.
2. Separate a Stream's publisher, namespace and authenticated actor. Preserve the original OCP bytes. Enforce policy on reads, writes, subscriptions, live delivery and reconnect. Revocation applies while a witness quorum is unavailable.
3. Persist database changes and their catalogs through the existing WAL. Each connection owns its transactional view. Preserve page identities and key scope through schema changes. Replay, checkpointing and collection must respect outstanding readers. Use [the migration operation](docs/safedb-v2.md#current-controlled-streams-migration-operation) for existing Streams data.
4. Admission pins the application, roles, resources, authority and trust. Private state stays with an authorized Client. No role gets arbitrary scripting, a filesystem or signing keys from an app manifest. Preserve the portable SafeScript profile and record any new JavaScript or PHP divergence.
5. Keep local state and queued events in one transaction. Expect redelivery after a lost reply. Cross-Activity workflows need durable deduplication and compensation. Replay consumes journaled inputs and outputs.
6. Send only opaque commitments to independent witnesses. Verify the roster, exact quorum, locked decisions and latest trusted checkpoint before promotion. Do not infer freshness from an old valid certificate. [Provider trust](docs/provider-trust.md) is a separate requirement.
7. Treat payment, authorization and validity separately. Use an isolated development chain for tests. Never count an unverified transfer or infer income from a participation rate. Keep release and operator keys out of the checkout and logs.

## Releases

The source ZIP contains a relocatable Git checkout, upstream source and the release evidence. It excludes installed modules, generated binaries and local runtime state. Build native packages independently on each target. See [the signing guide](docs/release-signing.md) for provenance, Apple, Windows and Linux. Keep the release in beta until the [operator checks](TODO.md) appropriate to the deployment have passed.
