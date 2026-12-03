# Drop Tiers

## Three tiers

Drops (storage nodes in the Safecloud mesh) operate in one of three tiers. The tier determines the Drop's availability commitment, staking requirements, and penalty exposure.

| Tier | Description | SLA | Staking | Slashing |
|---|---|---|---|---|
| **Local** | Your own machine or attached volume, serving your own data. | None | None | None |
| **Online** | A Drop that claims permanent availability via an OCP commitment. Serves other users' data for Safebux. | 99%+ uptime | Safebux bond proportional to committed storage | Gradual: spot check failures increment a counter, repeated failures slash a fraction of the bond |
| **Detachable** | A Drop on a removable volume (USB drive, external HDD), explicitly not guaranteed to be online. | None | None | Earns Safebux only while online. Never penalized for being offline. |

## Local tier

A Local Drop is the user's own machine storing their own encrypted chunks. No availability guarantee, no staking, no slashing. The simplest configuration: the Safecloud binary runs, it stores chunks in `~/.safecloud/drops/` or on an attached volume, and it serves them to the user's other devices.

Local Drops can serve other users' data opportunistically (a friend's shared folder, for instance) but make no commitment to do so. If the machine goes offline, requesters try other Drops.

## Online tier (4.3)

An Online Drop posts an OCP (Open Claiming Protocol) commitment declaring: "I will store up to X GB of data and respond to chunk requests with 99%+ uptime for Y months." The commitment is backed by a Safebux bond proportional to the committed storage.

Online Drops earn Safebux for serving chunks. The rate is set by the storage market (see below). The bond is at risk: if the Drop fails spot checks or restore requests, portions of the bond are slashed.

## Detachable tier

A Detachable Drop is a removable volume that the user plugs in when convenient. It earns Safebux while connected and online. When the volume is unplugged, the Drop goes offline and stops earning. It is never slashed for being offline because it made no availability commitment.

The `.safecloud-volume` marker at the volume root has `"detachable": true`. The VolumeWatcher registers the Drop when the volume is mounted and deregisters it on unmount.

## Spot checks (4.3)

Jets periodically challenge random CIDs on each Online Drop. The protocol:

1. Jet selects a random CID from the Drop's committed set.
2. Jet sends a challenge containing the CID and a fresh nonce.
3. The Drop has 60 seconds to return `HMAC(chunk, nonce)`.
4. Jet verifies the HMAC. If it matches, the spot check passes.

The HMAC-with-nonce design proves the Drop still holds the actual chunk data, not just the CID. Without the nonce, a Drop could cache HMAC results. With it, the Drop must read the chunk and compute the HMAC fresh.

Failure consequences for Online Drops:

- 1st failure: warning logged, no slash
- 2nd failure within 1 hour: 1% of bond slashed, notification sent to the Drop operator
- 3rd failure within 1 hour: 5% of bond slashed, Drop marked "degraded" in the registry
- Continued failures: 5% per failure, compounding. Drop marked "unreliable" after 20% total slashed.
- Recovery: 24 hours of clean spot checks resets the failure counter to zero

The gradual ramp avoids punishing transient network issues while ensuring a genuinely offline Drop faces escalating penalties.

## Restore requests (4.3)

A restore request is more urgent than a spot check. When a user needs data:

1. Client sends a restore request to the Jet, specifying the CIDs needed.
2. Jet routes the request to the primary Drop(s) holding those CIDs.
3. The Drop has 5 minutes to respond with the chunks.
4. If the Drop fails: 10% of bond slashed immediately (larger penalty than a spot check). Push notification sent to the operator's registered devices.
5. Jet tries secondary Drops (replication factor). If all primary Drops for a CID are offline, the Jet cascades to all known replicas.
6. If no Drop responds within 1 hour: the full bond for those CIDs is slashed. Final notification to the operator.

The user sees "Restoring — waiting for a storage node to come online" with a progress bar showing which Drops have responded and which are pending.

## Anti-eclipse (4.3, requires Intercloud)

A malicious Jet could falsely report that a Drop failed a spot check, causing undeserved slashing. The Intercloud anti-eclipse mechanism prevents this. Each Jet includes a hash of what it heard from other Jets about a Drop's status. A single Jet claiming failure while other Jets report the Drop as healthy produces an inconsistent transitive hash. The false report is detected, and the malicious Jet is penalized instead.

This is the same transitive hash incorporation mechanism described in the Intercloud paper for preventing eclipse attacks on the consensus layer. Applying it to spot checks extends the protection to the storage market.

## Storage market (4.3)

Online Drops post their available capacity and price-per-GB-month in their OCP claim. Clients pick Drops by price, latency, geographic distance, and reputation (spot check pass rate). No auction mechanism — a sorted list. Competition in cheaper regions pushes prices toward marginal cost.

For cold storage (old backups the user rarely accesses), the agent migrates older manifest versions to cheaper Drops automatically. Recent versions stay on fast, well-staked Drops. The user does not manage tiers. The agent optimizes cost based on access frequency and the versioning retention policy.
