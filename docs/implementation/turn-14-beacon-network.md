# Turn 14 — scheduled Jet beacon and durable gossip (6D.4 controlled gate)

## Scope

Turn 13's replicated additive sharing construction now runs inside independent Jet processes. This is a controlled, single-context, loopback-only service, not a permissionless or automatically rotating production beacon. It preserves the existing certificate/recovery and secure Streams profiles. The old entropy authority is still used by the live finality verifier until the next gate. No upstream code changes.

## Protocol

1. Provision each custodian with its exact independently pinned context, ML-DSA seed and ML-KEM key using the existing private custody CLI. Each context binds network, target epoch, previous seed, freeze/reveal deadlines, fault bounds, eligible dealers, custodians and watcher snapshot. New stores also have a 32-byte private control token and durable manifest-input and gossip tables. Older CLI stores remain usable by the CLI; they are not silently upgraded into network signers.
2. A dealer constructs signed component commitments and recipient-specific ML-KEM-1024/AES-256-GCM encrypted packets using `ReplicatedBeacon.deal`. Deliver each packet to its intended custodian's authorized loopback endpoint before freeze. The custodian checks the signed deal, exact context and recipient, decrypts and verifies every assigned component, then durably commits the encrypted packet and signed receipt before returning it. No plaintext opening is included in public knowledge.
3. Custodians poll explicitly configured loopback peers every 500 ms (one poll in flight, bounded 1.5 s fetch timeout, up to nine peers, no redirects, 8 MiB response limit). The relayed receipt, proposal, vote and reveal objects are individually authenticated by the existing ML-DSA-65 signatures. The HTTP connection itself is not a mutually authenticated PQ transport; URLs are discovery hints, not identity or authority. Invalid objects or a wrong context do not change local knowledge. Receipt deduplication is by dealer and custodian; a faulty dealer can fail qualification. Successful exact-artifact verification is cached in a bounded context-local 512-entry cache, and unchanged peer snapshots are skipped. No unbounded gossip or private packet relay.
4. The lowest sorted custodian ID is the fixed manifest coordinator. During the final 20 seconds before the pinned freeze deadline, it chooses its known qualified deals (strict custody quorum per deal, more than the configured faulty-dealer bound) in canonical dealer order and signs one manifest. The coordinator's signed vote plus entries is the proposal. Other custodians verify the qualification proofs and coordinator signature, persist one manifest vote, and gossip it. Equivalent receipt/vote subsets do not change the manifest root. There is no view change, timeout unlock, or alternate coordinator. A missing or equivocating coordinator can stall; an honest coordinator cannot choose a manifest after seeing honest reveals under the timing/secrecy assumptions.
5. A strict quorum of distinct manifest votes forms a certificate. No honest custody store signs a new vote at or after freeze. After the pinned reveal time, the service automatically releases signed component openings for qualified deals held locally, using the durable certified-root lock. A valid early opening received from a peer is not accepted or relayed by an honest service before its local deadline. A Byzantine holder can still disclose its own components early; secrecy relies on the lifetime compromise bound. No missing contribution is silently omitted. The portable verifier derives a seed only when every mandatory component has a valid opening. The seed is independent of the valid reconstruction subset.
6. Public knowledge is persisted in SQLite WAL/FULL before serving it; private custody and manifest vote are committed first. The original signed vote and its entries are stored atomically, so a restart can reconstruct a coordinator proposal or re-gossip a follower vote even if it died between signing and gossip persistence. A restart revalidates retained public artifacts, reconstructs the seed and resumes polling. Missing, wrong or legacy network stores fail closed; no automatic signing key or database recreation. One service per custody directory; do not run the CLI as a concurrent writer. Key/store rollback, cloning, operator compromise, time manipulation and secure erasure remain outside this pilot's guarantees.

## Operation

Node 22+ source and the Linux x64 SEA Jet support the service. The CLI remains a source provisioning tool. Create the context and keys offline, distribute its digest independently, and initialize each Jet's private directory (0700) once:

```sh
node bin/beacon-custody.js init "$SAFECLOUD_DIR/local/beacon-$CONTEXT_DIGEST" /private/context-and-keys.json
```

The private input is the same `{context,seed,kem}` hex-key JSON as Turn 13, mode 0600. Do not log it or copy private custody into a release. Configure `local/app.json` with the existing Jet settings plus:

```json
{
  "Safecloud": {
    "node": {"host":"127.0.0.1","port":9091},
    "intercloud": {
      "beacon": {
        "enabled":true,
        "context":"<128 lowercase hex characters: ReplicatedBeacon.context(context).id>",
        "peers":["http://127.0.0.1:9092","http://127.0.0.1:9093"]
      }
    }
  }
}
```

Default is disabled. Explicit loopback HTTP only; exact Host, no browser Origin or forwarded metadata. Routes are mounted before legacy CORS. Do not reverse-proxy these endpoints to the public internet. The dealer submits `{deal,packet}` as JSON to `POST /intercloud/beacon/<context>/deal` with a Bearer token read from the intended custodian's private `control.token` file (32 bytes, hex encoded). The token is a local control credential, not a participant identity. The signed deal and encrypted packet still undergo independent verification. Control is rate-limited and serialized; retry a busy response before freeze. Do not put tokens in URLs, logs, or shell history.

- `GET /intercloud/beacon`: state, pinned context, epoch, custodian ID, receipt/vote/reveal counts and reconstructed seed (null until available).
- `GET /intercloud/beacon/<context>/knowledge`: bounded signed public artifacts only; no packets, keys, or early reveals.
- `GET /intercloud/beacon/<context>/transcript`: context, certificate, public reveals and seed after successful reconstruction; 409 otherwise. Independently pin the expected context digest, call `ReplicatedBeacon.derive`, compare the seed, then call `assignment` with the independently selected Activity and swarm-size policy. Do not trust the status field alone.

## Safety and next gate

The previous replicated-sharing bounds still apply (4–10 custodians, explicit lifetime fault and churn bounds, fixed manifest). The test uses 7 custodians, f=1, h=1, q=5; two are absent during qualification, one of the five signers is lost after certification. This is not the originally proposed 35/12 scheme. The network profile adds availability of the coordinator and enough connected voters before freeze, bounded clock skew and timely delivery. A signed transcript does not prove wall-clock release. A local clock rollback or a maliciously chosen context remains a production concern. A stalled epoch must not fall back to a selectively chosen seed. No proactive resharing or automated future-context certification.

**Next (6D.5):** authenticate one future context per network/epoch through a genesis-bound recovery/checkpoint chain, pin the swarm-size policy, bind a verified transcript and exact assignment to new roster and recovery-seal verification, reject authority-only entropy in the new profile, and test an actual old-to-new Activity handoff with no entropy-authority seed. Resolve the two-epoch commitment pipeline (the current context's `previousSeed` must be known at provisioning, so it cannot yet commit to an unknown immediate predecessor), independent committee selection, coordinator liveness, long-running churn, proactive resharing and public/multi-host transport before production. Then resume milestone 8 SafeDB Streams persistence and milestone 9 the signed commitment bridge. Keep the original 7/32 count; 6D is a supplemental gate, not a new original milestone.

## Reproduction

`npm run test:beacon-network` runs the source network test with real deadlines, five independent Jet processes in a directed multi-hop topology, an invalid-peer fixture, signed custody/manifest/reveal verification, SIGKILL/restart, permanent loss, missing-store rejection and independent Chromium assignment. After building native binaries, `SAFECLOUD_NATIVE=1 node tests/roadmap/beacon-network.cjs` exercises the same service in native Jets. `npm run verify:turn14 -- --native` runs the selected regressions; set `SAFECLOUD_BUILD_NODE` to the bundled Node 22 binary for the SEA build. Actual results are in `verification/turn-14/report.md`.
