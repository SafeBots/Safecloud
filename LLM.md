# Engineering guide for Safecloud 5.7

Read [README](README.md), the [32 gates](Safecloud-5.0-roadmap.md), verification evidence (`verification/5.0-update/report.md` in the full archive) and [open items](TODO.md) first. The tested scope is a controlled beta. `REFERENCE.md` describes older generations of storage and Qbix APIs. A scoped standalone service can diverge from an older plugin example.

## 5.4 additions

| Module | What it does | Tests |
|---|---|---|
| `upstream/intercloud/src/Finality.js` | **CRITICAL FIX:** Supermajority threshold changed from `ceil(2n/3)` to `floor(2n/3)+1`; added `serialize()`/`deserialize()` for persistence | `test:scenarios` |
| `upstream/intercloud/src/Epoch.js` | VRF upgraded from hash simulation to HMAC-SHA256 keyed VRF with proof; crypto randomness for seeds | `test:scenarios` |
| `upstream/intercloud/src/KnowledgeChain.js` | `incorporateKnowledge()` now verifies signatures via optional `getPublicKey` resolver | `test:scenarios` |
| `upstream/intercloud/src/Fee.js` | Transaction IDs use `crypto.getRandomValues()` instead of `Math.random()` | `test:scenarios` |
| `upstream/intercloud/academic/lean4/Intercloud/Economics.lean` | New Lean proofs: UBI bounds, bonding curve, supermajority overlap (strengthened), implicit stake, liar list | — |
| `test/scenarios/` | 462 tests in 20 files across 8 categories: consensus, attacks, economics, coins, rails, rules, recovery, swarms | `npm run test:scenarios` |

## Source and builds

- Develop from a Git clone with the pinned top-level submodules or the custom source ZIP. Check `git status --short` and `npm run deps:verify`. Use the version in `.node-version`, `npm ci` and `npm ci --prefix upstream/intercloud`. See [BUILDING.md](BUILDING.md).
- Keep the four gitlinks and [upstream lock](upstreams.lock.json) together. Canonical Intercloud, both SafeScript implementations and Qbix come from independent repositories. Changes here belong in Safecloud adapters. The parent archive includes a separate historical reconstruction inventory.
- Edit source templates under `build/portal` for the public site and developer pages. Run `npm run build:docs` and review the HTML diff. Use `npm run build:runtime` and `npm run build:intercloud` for generated browser code. A stale native binary does not exercise a source change. Rebuild with `npm run build:native` before testing a package.
- The [full verifier](scripts/verify-5.cjs) lists its suites with `npm run verify:5 -- --list --native --interop --image --kernels`. Results and screenshots belong in private temporary directories until reviewed. The [reproduction guide](docs/verification.md) distinguishes host programs, browser sessions, isolated kernels and upstream suites.

## Working on the operator and author interfaces

Read [Jet roles](docs/jet-portal.md), [origin enrollment](docs/account-continuity.md), [domain licenses](docs/quickstart-author.md), [reservations](docs/reservations.md) and [group membership](docs/jet-swarms.md) before changing how the public and local interfaces interact. These are separate policies. Test a visitor, a remote operator and the launcher owner. Keep spending approvals separate from payment proofs. Exercise the constrained browser quota, the underlying Drop acknowledgments and recovery of the actual bytes.

Run `npm run test:operators` and, after rebuilding, `npm run test:operators:native`. A start page needs to work on a phone and on a desktop. Preserve both first-level managed names under `safecloud.network` and self-hosted HTTPS entry points. Keep `safecloud.tech` for the public website. The standalone website kit and desktop packages are separate delivery items.

## Sharing spectrum

Safecloud uses one storage and encryption layer for everything. The difference between modes is who holds the decryption key:

| Mode | Audience | Encryption | Payment |
|------|----------|-----------|---------|
| Backup | You | Full (your key) | You pay Drops |
| Sync | Your devices | Full (shared device key) | You pay Drops |
| Collaborate | Invited participants | Epoch key (deniable) | Owner, shared fund, or participants |
| Community | Paying members | Rotating community key | Membership in Safebux (recurring) |
| Publish | Anyone | None or licensed | Per-item or free; author pays Drops |

A folder can move along the spectrum. The underlying CIDs stay the same — only the access scope changes. Community sits between Collaborate (small invited group, deniable) and Publish (open manifest). A Community is a gated content library with Safebux membership, rotating community keys on billing cycles, and pseudonymous author reputation tied to signing keys.

## Groups and chat

The `GroupChat` class (`classes/Safecloud/GroupChat.js`) is the pluggable protocol for group collaboration. It integrates `HashChain` (bidirectional key derivation), `ChatPrimitives` (DAG-threaded messages), ephemeral Ed25519 session keys, and Telegram-style Owner/Admin/Member roles.

Key files:
- `classes/Safecloud/GroupChat.js` — protocol class (transport-agnostic API)
- `classes/Safecloud/HashChain.js` — bidirectional hash chains, per-message keys, epoch rotation
- `classes/Safecloud/ChatPrimitives.js` — message envelopes, DAG threading, forward chain
- `docs/identity-exchange.md` — nicknames, contacts, invite flow, deniability analysis

The reference client is the Groups tab in `web/console/control-panel.html`. It renders markdown messages, nicknames with role badges, file attachments (images inline, audio/video playable, others as chips), reply threading, emoji reactions, and system message banners.

Attachments have per-participant size limits (global setting). Oversized attachments show a placeholder; tapping pulls on demand from a neighbor. Retention policy (owner-set, 24-hour minimum) auto-deletes old messages and attachments.

Deniability: messages are encrypted with shared epoch keys (any holder could forge), signed with ephemeral session keys (destroyed after session), and old epoch keys are published after rotation (OTR-style key reveal).

## Code paths

| Area | Entry points | Useful checks |
|---|---|---|
| Client | `bin/client.js`, `desktop/client-runtime.js`, `web/desktop` | `test:desktop`, `test:desktop-apps`, `test:browser:client` |
| Groups and chat | `classes/Safecloud/GroupChat.js`, `HashChain.js`, `ChatPrimitives.js` | `test:hashchain`, `test:streams-safedb` |
| Jet and storage | `bin/jet.js`, `bin/db-drop.js`, `classes/Safecloud/Jets` | `test:listener`, `test:5`, `test:integration`, `test:formats` |
| SafeDB | `classes/Safecloud/DB` including `Engine`, `Session`, `DBServer`, `DatabaseManager` and `DBReplicator` | `test:safedb-v2`, `test:client-mysql`, `test:db-replication` |
| Identity and Streams | `classes/Safecloud/Streams/SecureService.js`, `SafeDBStore.js`, `Bridge.js`, `web/js/safecloud-sdk.js` | `test:identity`, `test:streams-safedb`, `test:stream-proofs` |
| Finality and evidence | `classes/Safecloud/Intercloud`, `bin/watcher-report.js` | `tests/roadmap`, `test:kernels`, `test:watchers` |
| SafeScript Activities | `classes/Safecloud/Activities`, `examples/activities` | `test:activities`, `test:applications`, `test:compute`, `market` |
| Applications | `web/room`, `web/registry`, `web/js/activity-client.js` and `examples` | `test:sdk`, `test:daybook`, `test:room`, `test:registry`, `test:checkout` |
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
