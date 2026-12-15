# Safecloud 5.0 milestone register

This register follows the 32 gates in the supplied implementation plan. The starting checkpoint was `a1fe765`, a reconstruction with controlled versions of 1–7 and part of 8. The current checkout includes the subsequent implementation, release tools and measured results. Earlier engineering turn numbers in the Git history and `docs/implementation` differ from milestone numbers.

**Scope.** “Verified” below refers to the specified local or isolated environment, with pinned participants and explicit policy where applicable. “Partial” identifies a required external verification that could not be performed here. Each test path links to executable evidence. The [results index](VERIFICATION.md) explains how to reproduce the runs. No gate claims public-network readiness.

## Additional browser and network checks

The feature record lists the observations from the eleven workflows in source and packaged form. These extend the existing milestones.

| Gates | What to try |
|---|---|
| 3, 4, 7, 20, 26 and 28 | [Manage a Jet](docs/jet-portal.md), [enroll a second HTTPS name](docs/account-continuity.md) and open the encrypted account note after a restart. |
| 23, 24 and 29 | [Issue a license](docs/quickstart-author.md) and check the separate daily counters. The [video demo](examples/video/) plays two encrypted segments before the spending cap stops the third. The audio example verifies one-time redemption. Settlement has its own test network. |
| 3, 5, 28, 29 and 31 | [Reserve capacity](docs/reservations.md), upload into a full Drop and [restore through another approved Jet](docs/jet-swarms.md). |
| 8, 29 and 31 | [Read part of a dataset](examples/datasets/) using ML-KEM-768, ML-DSA-65, two Jets and an encrypted Drop. |
| 30 and 32 | Review browser captures, automatic startup and [signing procedures](docs/signing-guide.md). |

## Data and consensus

| # | Gate | Implementation and evidence | Result |
|---|---|---|---|
| 1 | Reproducible baseline | [Inventory](docs/implementation/turn-1-inventory.md), [Git pins](upstreams.lock.json) and dependency results. Both original success and failure counts are reported. | Verified baseline |
| 2 | Canonical Intercloud | [Generic ports](classes/Safecloud/Intercloud/ports.mjs), [CJS, ESM and browser build](build/intercloud.js) and [browser execution](tests/roadmap/browser.cjs). Upstream remains independent. | Verified |
| 3 | Role lifecycle | [Independent Jet, Drop and Client](tests/roadmap/lifecycle.cjs) exercise signed observations, status and restart with opted-in peers. | Verified on a pinned network |
| 4 | Stable identity and intent | [Browser passkeys](tests/roadmap/identity-browser.cjs), [sessions and OCP](tests/roadmap/identity.test.cjs) cover author binding, scopes, key replacement and revocation. | Verified with controlled enrollment |
| 5 | Evidence and private commitments | [Durable evidence](tests/roadmap/reconstructed-evidence.cjs), [commitments](tests/roadmap/commitments-live.cjs) and [peer selection](tests/anti_eclipse.test.js) cover restart, knowledge and disclosure boundaries. | Verified |
| 6 | Scoped finality | [Two phases](tests/roadmap/finality-live.cjs), [endorsement](tests/roadmap/endorsement-live.cjs), [recovery](tests/roadmap/recovery-live.cjs) and [rolling beacon](tests/roadmap/rolling-beacon-live.cjs) cover partition, restart, certified transitions and independent verification. | Verified under pinned roster and recovery assumptions |
| 7 | Standalone Streams | [Browser sessions and sockets](tests/roadmap/streams-browser.cjs) use an authenticated actor, publishing principal and read, write and subscription checks. | Verified on trusted loopback |
| 8 | SafeDB v2 | All [8A–8M workstreams](docs/safedb-v2.md#required-work-order-and-measurable-gates), [SQL, storage and failure tests](tests/safedb/) and [Client guide](docs/client-databases.md). Reuses the SafeDB engine. | Verified within the SQL and storage profile |
| 9 | Stream commitment bridge | [Signed decisions](docs/stream-proofs.md) and [independent proof verification](tests/roadmap/streams-finality.cjs). Only hiding commitments go to the witnesses. Local and certified delivery have different rules. | Verified with four scoped voters |

## Activity execution

| # | Gate | Implementation and evidence | Result |
|---|---|---|---|
| 10 | SafeScript execution | [Phase tests](tests/activities/phases.test.cjs) run five actual handlers around the automatic commitment step, with immutable snapshots and rollback checks. | Verified |
| 11 | Reusable packages | [Content-addressed types](classes/Safecloud/Activities/Package.js) and [independent instances](tests/activities/phases.test.cjs) separate code from state. | Verified |
| 12 | Host capabilities | [Policy](classes/Safecloud/Activities/Policy.js) and [worker boundaries](docs/activities.md#execution) scope named resources by host and phase. Drops have no generic app compute. | Verified for the allowlisted profile |
| 13 | Concurrency | [Scheduler](classes/Safecloud/Activities/Scheduler.js), [conflicts and limits](tests/activities/phases.test.cjs) and [benchmark](tests/activities/bench.cjs) cover multiple instances, per-instance serialization, admission and fairness. | Measured |
| 14 | Durable state and outbox | [SafeDB journal](classes/Safecloud/Activities/Journal.js) and [crash recovery](tests/activities/events-live.cjs) commit state, original authorization, roots and outgoing work together. | Verified |
| 15 | Cross-Activity work | [Reservations](examples/activities/reservation.cjs) and [process tests](tests/activities/events-live.cjs) exercise authenticated delivery, deduplication, delayed replies and release of a failed hold. | Verified |
| 16 | Replay and portability | [Replay](classes/Safecloud/Activities/History.js), [PHP comparison](tests/activities/php.cjs) and [portable language tests](tests/activities/portable.test.cjs) check the approved intersection and reject divergent constructs. | Verified subset, upstream differences recorded |
| 17 | Recovery and fencing | [Certified checkpoints](tests/activities/recover-live.cjs) and [guest recovery](tests/lab/guest.cjs) verify roots, fence a stale writer and replay on a separate Linux kernel. | Verified in the lab |

## Distribution, trust and payment

| # | Gate | Implementation and evidence | Result |
|---|---|---|---|
| 18 | Publication and discovery | [Signed package mirrors](tests/activities/publish-live.cjs) and [registry UI](tests/activities/registry-live.cjs) verify versions and content before separate deployment admission. | Verified |
| 19 | Browser frontend | [Isolated app](docs/applications.md) and [browser checks](tests/activities/browser.cjs) exercise authenticated HTTP, Socket.IO calls and subscriptions. | Verified |
| 20 | Local private execution | [Vault](classes/Safecloud/Activities/Vault.js) and [live applications](tests/desktop/apps-live.cjs) cover explicit grants, queued requests, persistence and revocation. | Verified |
| 21 | Provider trust | [Mutual TLS and one-use key delivery](tests/activities/provider.test.cjs), [Linux NSM transport](tests/lab/nsm.py), [archived AWS signature](tests/activities/nitro-archive.test.cjs) and [deployment requirements](docs/provider-trust.md). Virtual evidence was rejected. No live Nitro Secure Module or approved measured workload was available. | **Partial. Operator path verified, live Safebox blocked** |
| 22 | Scheduled effects | [Private HTTPS service test](tests/activities/effects.test.cjs) checks named operations, authenticated results, recovery and replay without live I/O. | Verified |
| 23 | Capped execution charges | [Contract](references/OpenClaiming.sol), [chain tests](tests/evm/onchain.test.js) and [paid calls](examples/activities/compute.cjs) verify receipts, watermarks and duplicate handling. | Verified on an isolated EVM |
| 24 | Sponsorship | [Funding](classes/Safecloud/Activities/Funding.js) and [multiple users](examples/activities/compute.cjs) exercise dedicated lines, per-user limits, shared caps, retries and restart. | Verified on an isolated EVM |
| 25 | Watcher accounting | [Four voters](tests/roadmap/participation-live.cjs) and [payment categories](docs/watcher-accounting.md) count certified votes and verified receipts. No automatic reward, slashing or stake valuation. | Measured |

## Applications and release

| # | Gate | Implementation and evidence | Result |
|---|---|---|---|
| 26 | Browser SDK | [Passkey and automatic signing](docs/browser-sdk.md), [queries and grants](tests/roadmap/sdk-live.cjs) cover Streams, Activity, private documents and objects. | Verified |
| 27 | Collaboration | [Daybook](web/room/), [live room](tests/roadmap/room-live.cjs) and [responsive browser sessions](tests/roadmap/daybook-ui.cjs) exercise Yjs convergence, reconnect, access policies and chat. | Verified |
| 28 | Desktop roles | [Packaged Client](tests/desktop_packaged_5.js), [private apps](tests/desktop/apps-live.cjs) and [directory checks](tests/desktop/directory-live.cjs) cover scoped grants, verification, optional Jet and storage-only Drop. | Verified on tested hosts |
| 29 | Runnable applications | [Examples and test commands](docs/examples.md) include chat, notes, reservations, registry, signed data, protected SQL, [PHP and S3](tests/safedb/s3-checkout.cjs), effects and paid calls. | Verified |
| 30 | Developer site | [Guides](docs/developer-portal.md), [interactive pages](tests/roadmap/developer-site.cjs) and [public pages](tests/roadmap/network-stats-site.cjs) exercise navigation, examples, metadata, diagrams and responsive layouts. | Verified locally |
| 31 | Faults and measurements | [Full suite](scripts/verify-5.cjs), [two Linux guests](tests/lab/linux.py), [private ACME renewal](tests/lab/acme.cjs) and published evidence. The guests share one physical host. | Measured, with the hardware limit in 21 |
| 32 | Release | [Native workflow](.github/workflows/release.yml), [source packager](scripts/package-source.py), [launch tests](tests/desktop_launch_5.cjs), [signing](docs/release-signing.md) and platform matrix. | **Partial. Hosted runners, native Apple and Microsoft checks and publisher signatures remain external** |

## Boundaries that remain in force

- A network role, an execution environment and a verification policy are independent choices. Any grant must name a resource and be permitted by both the deployment and the actor.
- Preserve the original signed intent. The publisher owns a Stream namespace. The authenticated author can be someone else. Validate identity, expiry, nonce, version and authorization before changing durable state. Recheck access on subscription and delivery.
- Each Activity serializes its own changes. Use authenticated, idempotent events and compensation across Activities. Record the results of external operations. Replaying a journal must never reissue an external effect.
- Intercloud certifies commitments under scoped membership and quorum assumptions. It cannot establish availability, confidentiality, business validity or a fresh head by itself. [Rolling beacon limitations](docs/implementation/turn-16-rolling-beacon.md) and [operator gates](TODO.md) still apply.
- A provider signature identifies a signer. Confidential delegation to an untrusted operator requires verified fresh attestation binding the workload, policy, session, key and trusted checkpoint. A payment cannot confer authority.

The previous roadmap text, reconstruction notes and work order are retained at commit `a1fe765`. [Release notes](RELEASE_NOTES.md) describe the subsequent implementation. The handoff records reproduction and deployment steps.
