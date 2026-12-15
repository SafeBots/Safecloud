# Milestone 6: authenticated epoch certificates (engineering Turn 8)

**Status:** controlled, scoped certificate pilot. It implements the milestone 6 acceptance gate, not permissionless consensus or a production release. No upstream source changed. It does not authorize a Streams mutation, certify private computation, prove storage availability, settle a payment or penalize a watcher.

## Trust and protocol

The portable `Certificates` namespace in `classes/Safecloud/Intercloud/index.mjs` (source `finality.mjs`) uses the canonical pinned Intercloud Crypto/Hash primitives (ML-DSA-65, canonical JSON, SHA-256) and the milestone 5 canonical commitments-only Activity projection. It does not trust the upstream `FinalityTracker` colour or the simulated VRF. Each Activity has an independently distributed trust anchor: `{activity, authorityKey, authorKey, genesisHash}`. The exact signed genesis hash must be pinned out of band, not learned from an arbitrary Jet. `authorKey` authorizes only the signed opaque projection records. `authorityKey` is the explicit membership/entropy authority, distinct from the application author and watcher keys. An operator must provision independent members; a DNS name, telemetry report, payment, or observed peer does not confer membership.

1. The authority issues an exact signed roster with opaque Activity ID, epoch, previous roster digest, activation slot, previous finalized proposal digest, sorted unique ML-DSA member IDs/public keys and a fresh 256-bit cryptographic seed. `issueRoster` draws the seed from canonical `Crypto.generateSecret` after validating the supplied membership. A deterministic domain-separated hash order of the authenticated seed and members is independently reproducible. This is trusted-authority randomness, not a decentralized unbiased beacon, a VRF proof, Sybil resistance or a leader-election protocol. The authority could bias or withhold the seed; membership/entropy governance is a deployment trust assumption. No committee sampling reduces the quorum denominator: every listed member counts.
2. The next proposal binds the Activity, current roster digest, epoch, globally increasing slot, previous finalized proposal digest and either an exact author-signed opaque commitment record or an authority-signed next roster. A record must extend the canonical Activity projection (sequence, previous head, author signature); a roster transition must bind this exact old roster and slot/head. Transitions consume the same slot as a competing record would, without resetting the Activity's projection or sequence.
3. Each prepare vote binds the full proposal digest, slot, previous head, roster, epoch, signer and phase. A prepare certificate contains sorted, distinct, individually verified current members, strictly more than two thirds of the **entire** roster. For `n` members the threshold is `floor(2*n/3)+1`, including when `n` is divisible by three. Never count claimed IDs, received messages, an ejected subset, or duplicate signatures.
4. Each confirm vote binds the same proposal and the exact verified prepare certificate digest. A final certificate requires a second strict quorum of valid distinct member signatures. Confirming without one's own prepare vote is allowed only after validating the full prepare certificate and durably locking the same proposal. An honest watcher never votes for a different proposal at that slot. No timeout, epoch number, restart or coordinator request unlocks a pending slot.
5. An independent verifier starts from the pinned genesis and checks every certificate in sequence. The previous head is the proposal digest, not the digest of a particular quorum proof; two independently valid proofs for the same proposal have the same head. A new roster becomes active only after the previous roster certifies its transition. A new watcher catches up from the same genesis; removed members cannot vote in the new epoch. A valid certificate for a different proposal can resolve a losing minority lock; no unsigned status or coordinator claim can do so.

### Safety argument and limits

For a fixed roster of size `n`, any two strict quorums of size `q` intersect in at least `2q-n` members. If fewer than `n/3` roster members are Byzantine, that intersection contains an honest member. Honest members persist a single proposal lock per Activity slot before releasing either signature. Two different certified proposals at the same slot would require that honest member to violate its lock. By induction from the identical pinned genesis, the first divergent slot would be certified by the same old roster, including if one proposal is an epoch transition. This prevents conflicting finalized histories under these assumptions, even if an authority signs two competing next rosters. It is not a formal machine-checked proof. The tests exercise one Byzantine double-voter in a four-member roster and both overlapping and disjoint membership changes.

Safety assumes unforgeable signatures, collision-resistant hashing, the same independently trusted anchor, fewer than one-third Byzantine members in every certified roster, and honest signing keys/stores not cloned, rolled back, reset or compromised. A compromised authority can admit a roster violating the fault bound. SQLite WAL with synchronous FULL and a transaction before releasing a vote provides crash durability; it is not rollback-resistant hardware or a proof of physical disk durability. No automatic view change or timeout unlock: a split vote can stall indefinitely. The coordinator can retry the same proposal/prepare proof; it cannot force a different proposal. Real decentralized randomness, permissionless membership, safe liveness/view-change protocol, public authenticated transport, scale, external audit and rollback-resistant key custody are later production gates (milestones 18/21/25/31). Do not deploy this pilot as a general public BFT service.

## Host implementation

- `finality-store.js`: one pre-provisioned `local/finality-<activity hex>.sqlite` per Activity. SQLite `BEGIN IMMEDIATE`, WAL, FULL sync; independent Activities have separate locks and histories. The database binds the exact anchor and watcher identity, replays and reverifies the entire bounded certificate chain and any pending signed lock at startup. A missing, mismatched or corrupt store fails closed. Never reinitialize an existing identity after loss; recover the original non-rolled-back store or replace the key through a certified transition. Keep seed, database, WAL and coordinator journal protected; do not copy a live SQLite database without a proper consistent backup. No automatic recovery from a stale backup.
- `finality-service.js`: `Safecloud.intercloud.finality.enabled: true` opt-in, explicit loopback listener (`127.0.0.1` or `::1`), maximum eight configured Activities, 4–16 members each, 64 total slots per Activity including epoch transitions, 512 KiB message cap, bounded per-scope rate and concurrent work. `local/intercloud-finality.seed` is a separate private watcher key. `local/intercloud-finality-control.token` is a 32-byte random control secret, not a member identity or user grant. Never proxy these routes through public Jet ingress. Mutations require `Authorization: Bearer <hex token>` and reject browser Origin and forwarded headers. All certificate and roster verification still occurs; possession of a token is not a signing or finality shortcut. No automatic activation from the public probe, DNS registrar or telemetry.
- `finality-coordinator.js`: explicit pinned loopback endpoints, distinct watcher IDs, bounded responses, no redirects, verify every vote and its expected signer. SQLite journal binds the exact anchor/proposal before requesting votes; persists the selected prepare certificate before requesting confirmations and the final certificate before returning it. Retrying after insufficient quorum uses the same journal and exact prepare. Delivery is a separate step; acknowledgement counts are not finality. Do not delete the journal to try a different proposal. Catch-up relays verified certificates in order. No automatic discovery, view change or application side effects.
- `bin/finality-admin.js`: offline key/roster/store provisioning and controlled coordinator CLI. It is source tooling, not a separate network runtime. Native Jet includes the same service; browser/Node CJS/ESM bundles include the portable verifier, not private store/CLI.

### Configure a controlled test deployment

Use Node 22 and the pinned dependencies. Create an independent private runtime directory for each watcher; never reuse a seed between live watchers. Run these commands from the Safecloud source root (example local directories, not production addresses):

```sh
node bin/finality-admin.js key /secure/authority.seed > authority-public.json
node bin/finality-admin.js key /secure/jet-a/local/intercloud-finality.seed > jet-a-public.json
# Repeat for at least four independent watchers; author key is separately held by executor.
node bin/finality-admin.js roster /secure/authority.seed genesis-input.json > genesis.json
```

`genesis-input.json` has exactly `activity` (from `Commitments.newActivityId()`), `epoch:0`, `previousRoster:null`, `activationSlot:0`, `previousHead:null`, `members` (array of watcher public-key hex strings). `Certificates.hash(genesis)` is the pinned genesis hash. Distribute the same anchor and signed genesis independently to each watcher. Merge into its `local/app.json` without overwriting unrelated settings:

```json
{
  "Safecloud": {
    "node": {"host":"127.0.0.1","port":9091},
    "intercloud": {
      "finality": {
        "enabled":true,
        "activities":[{"anchor":"REPLACE WITH ANCHOR OBJECT","genesis":"REPLACE WITH SIGNED ROSTER OBJECT"}]
      }
    }
  }
}
```

The strings above are placeholders, not valid configuration. Anchor fields and signed roster must be actual JSON objects. Give each watcher a distinct port/runtime directory. Initialize **once**, offline, then start:

```sh
node bin/finality-admin.js init /secure/jet-a
SAFECLOUD_DIR=/secure/jet-a node bin/jet.js
```

For the Linux SEA Jet use the same provisioned runtime directory. `GET /intercloud/finality` reports service state; `GET /intercloud/finality/:activity` reports verified slot, epoch, roster, canonical projection head, signer membership and pending lock. `GET /intercloud/finality/:activity/certificates/:slot` retrieves the stored certificate. These public commitment metadata routes are still local-only in the pilot. `/intercloud` remains the separate fixed public-probe status and does not imply finality.

For a record, the authorized executor uses `Commitments.commitJSON`, retains the opening, and signs the exact commitment record with `createAuthor`. Construct `Certificates.proposal(verifiedStatus,'record',record)` (or `'epoch'` with a signed next roster). For a next roster, use `epoch = current.epoch+1`, `previousRoster = current.rosterHash`, `activationSlot = current.slot+1`, `previousHead = current.previous`, and the new member keys. The authority's signature alone does not activate it.

The coordinator input JSON contains `anchor`, `genesis`, `history` (all previously verified certificates), `proposal`, and `peers` (array of `{id,url,tokenFile}`; loopback HTTP origins and protected local copies of each watcher's control token file). Use a distinct journal file for each Activity slot. No seeds or token bytes in input JSON or logs.

```sh
node bin/finality-admin.js prepare coordinator-input.json slot-1.sqlite > prepare.json
node bin/finality-admin.js certify coordinator-input.json slot-1.sqlite > final.json
# For delivery, use input JSON with anchor/genesis/history/peers and certificate from final.json.
node bin/finality-admin.js relay relay-input.json
```

`prepare` is optional; `certify` performs both phases and returns `{prepare,certificate}`. If a phase lacks quorum, the command exits nonzero. Retry with the same proposal and journal; never manufacture votes or skip an epoch transition. `relay` returns individual delivery booleans. Use `Certificates.verifyChain(anchor,genesis,certificates)` independently in Node or Chromium. Only commitments and signatures cross the watcher boundary; the verifier does not learn the private opening or validate hidden business rules.

## Verification

`npm run test:finality` runs unit tests, rebuilds portable bundles and exercises five independent source Jets plus real Chromium. `SAFECLOUD_NATIVE=1 SAFECLOUD_FINALITY_BROWSER=1 node tests/roadmap/finality-live.cjs` runs the same lifecycle against built native Jets. The lifecycle includes withheld-message partitions, actual SIGKILL/restart after each signing phase, one Byzantine fixture key double-voting, rejected competing roster, new member catch-up, removed member rejection, durable coordinator retry, CLI provisioning/roster/prepare/certify/relay, Node CJS/ESM and browser verification, and missing-store refusal. See `verification/turn-8/report.md` for executed results, not just test definitions.
