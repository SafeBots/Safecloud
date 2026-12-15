# Licensed Network Protocol (historical design)

> **Safecloud 5 operators** — Start with [the Jet quick start](quickstart-jet.md), [operator access](jet-portal.md), [private groups and public discovery](jet-swarms.md) and [optional managed DNS](jet-registration.md). The historical profile below has different defaults. The 5.0 standalone Jet starts on loopback with public aggregate visibility. Public group participation, website access, managed naming and dashboard privacy are separate choices. [Publisher licenses](quickstart-author.md) concern the use of a work by a website.

Safecloud 4.5 adds a licensing layer to the network. Every Jet must hold a valid license — a signed OCP claim issued by the network authority — before clients will connect to it and Drops will register with it. The license gates network participation without touching encryption or data access. Users still hold their own keys and encrypt their own data. The license controls which Jets are trusted to route chunks and settle payments.

## Trust Hierarchy

The chain of trust has four levels:

```
Safebots (authority)
    │ issues license (OCP claim)
    ▼
   Jet (licensed)
    │ authenticates Drops
    │ presents license to clients
    ▼
  Drops (registered with Jet)
    │ store/serve encrypted chunks
    ▼
 Clients (verify Jet license)
    │ encrypt data, hold keys
```

Safebots is the authority for the public network. A private deployment can designate its own authority by setting a different `authorityKey` in the Jet's config.

## License Types

| Type | Issued by | Use case |
|------|-----------|----------|
| `attested` | Automatic (TEE attestation receipt = license) | Safebox-hosted Jets. The hardware proves the binary is unmodified. |
| `registered` | Safebots, on request (free) | Self-hosted Jets. The operator registers at safecloud.network and receives a signed claim. |
| `enterprise` | Safebots, by contract | High-capacity deployments with SLA, custom limits, and priority support. |

An `attested` license requires no registration. The Jet runs in a Safebox TEE, passes attestation, and the attestation receipt is accepted as a license by the client. This is the strongest trust level — the hardware guarantees the binary matches the official build.

A `registered` license is a signed claim from Safebots. It says: Safebots knows about this Jet, has verified the operator's identity, and permits it to join the network. The Jet runs on the operator's own hardware with no TEE requirement.

## OCP Claim Structure

A license is an OCP-envelope claim following the standard field conventions:

```json
{
  "ocp": 1,
  "type": "SafecloudJetLicense",
  "iss": "a1b2c3d4e5f6...",
  "sub": "d4e5f6a1b2c3...",
  "nbf": 1732924800,
  "exp": 1764460800,
  "stm": {
    "issuedTime": 1732924800,
    "licenseType": "registered",
    "maxDrops": 0,
    "maxStorageGB": 0,
    "networkId": "safecloud-public-v1",
    "features": "container-registry,editors"
  },
  "sig": "7f8e9a0b1c2d..."
}
```

**Envelope fields** (standard OCP):

| Field | Type | Description |
|-------|------|-------------|
| `ocp` | number | Protocol version. Always `1`. |
| `type` | string | Claim type. `"SafecloudJetLicense"` for licenses. |
| `iss` | string | Issuer — the authority's Ed25519 public key (hex). |
| `sub` | string | Subject — the Jet's Ed25519 public key (hex). |
| `nbf` | number | Not-before — Unix timestamp (seconds). The license is not valid before this time. |
| `exp` | number | Expiration — Unix timestamp (seconds). The license is not valid after this time. |
| `sig` | string | Signature over the canonical form of the claim (excluding `sig` itself). |

**Statement fields** (`stm`):

| Field | Type | Description |
|-------|------|-------------|
| `issuedTime` | number | Unix timestamp when the license was created. |
| `licenseType` | string | `"attested"`, `"registered"`, or `"enterprise"`. |
| `maxDrops` | number | Maximum Drops this Jet may register. 0 means unlimited. |
| `maxStorageGB` | number | Maximum total storage across all Drops. 0 means unlimited. |
| `networkId` | string | Network identifier. `"safecloud-public-v1"` for the public network. |
| `features` | string | Comma-separated feature flags (e.g. `"container-registry,editors"`). |

## Verification

When a client connects to a Jet, the Jet presents its license in the socket.io handshake. The client runs these checks:

1. **Type check:** `type` is `"SafecloudJetLicense"` and `ocp` is `1`.
2. **Issuer check:** `iss` matches the authority public key pinned in the client binary.
3. **Signature check:** Verify `sig` over the canonical JSON (all keys sorted recursively, `sig` excluded) using the authority's public key.
4. **Time check:** `nbf <= now <= exp`, with 5 minutes of clock skew tolerance.
5. **Network check:** `stm.networkId` matches the client's configured network.
6. **Revocation check:** The Jet's `sub` is not on the client's revocation list.

If any check fails, the client refuses the connection. The Jet's data-plane operations (chunk routing, payment settlement) are not affected — the license only gates the control plane.

## Network Bootstrap

> The four HTTPS addresses are planned entry points, not UDP DHT bootstrap nodes. The live authenticated directory flow below is a design target; the current standalone Client checks health. See [public network deployment and statistics](public-network.md).

Official Safecloud clients ship with a hardcoded bootstrap list — Safebots-operated Jet addresses across geographic regions:

```
jet1.safecloud.network  (us-east)
jet2.safecloud.network  (eu-west)
jet3.safecloud.network  (ap-southeast)
jet4.safecloud.network  (region not yet specified)
```

The bootstrap flow:

1. Client starts and connects to the first reachable bootstrap Jet.
2. The bootstrap Jet returns the current Jet directory (all licensed Jets in the swarm).
3. The client caches the directory locally (10-minute TTL).
4. On subsequent connections, the client tries cached Jets first, then falls back to the bootstrap list.

Three network modes control which Jets a client connects to:

| Mode | Behavior |
|------|----------|
| `public` | Connect via bootstrap list to the official Safecloud network. Default for official clients. |
| `private` | Connect only to a specified Jet URL. No bootstrap, no directory. For self-hosted deployments. |
| `hybrid` | Self-hosted Jet with a Safebots license, joined to the public swarm. Clients can reach it through the directory. |

## Drop Registration

Drops authenticate with their Jet, not with Safebots. Two mechanisms depending on Drop type:

### Browser Drops

A browser Drop is a tab open on the Jet's domain (e.g. `https://jet.example.com/safecloud/drop`). The browser's same-origin policy is the authentication — the Drop's IndexedDB storage, socket.io connection, and all state are scoped to that origin. No registration token is needed. When the tab closes, the Drop disconnects.

### Server Drops

A server Drop (EC2 instance, home server) registers via challenge-response:

1. Drop connects to the Jet and requests registration.
2. Jet generates a random 32-byte challenge and sends it.
3. Drop signs the challenge with its Ed25519 private key and sends the signature back.
4. Jet verifies the signature against the Drop's public key.
5. Jet issues a registration token: a signed JSON object containing the Drop's ID, the Jet's ID, an issuance timestamp, and a 24-hour expiry.
6. Drop stores the token and presents it on reconnect.

The registration token is scoped to the issuing Jet. Other licensed Jets can verify cross-Jet tokens against the swarm directory to coordinate chunk replication across multiple Jets.

The Jet's license sets capacity limits (`maxDrops`, `maxStorageGB`). The registrar enforces these — once the limit is reached, new Drop registrations are refused until capacity is freed.

## Time Bounds

All time-bound fields use Unix timestamps in seconds, following the OCP convention.

**`nbf` (not-before):** The license is not valid before this time. Enables pre-issued licenses — issue a license today that activates next Monday for staged rollouts or renewal handoffs.

**`exp` (expiration):** The license is not valid after this time. Default duration is one year.

**Child delegation rule:** When a Jet issues a Drop registration token, the token's time bounds must nest within the Jet's license bounds: `token.nbf >= license.nbf` and `token.exp <= license.exp`. A Drop token cannot outlive the license that authorized it.

## Revocation

The authority can revoke a license by issuing a signed revocation claim:

```json
{
  "ocp": 1,
  "type": "SafecloudLicenseRevocation",
  "iss": "a1b2c3d4e5f6...",
  "sub": "d4e5f6a1b2c3...",
  "nbf": 1733011200,
  "stm": {
    "issuedTime": 1732924800,
    "reason": "terms violation"
  },
  "sig": "e4f5a6b7c8d9..."
}
```

The revocation's `nbf` field enables deferred revocation — set it 24 hours in the future to give the operator time to migrate before being cut off.

Revocations propagate through the JetSwarm. When a Jet receives a revocation claim, it verifies the signature against the authority key and adds the revoked `sub` to its local revocation list. Clients that connect to the revoked Jet after the `nbf` time will see the license fail verification.

## Embed Player

When an author publishes content and embeds it on their website, the `<iframe>` loads from a Safebots-controlled embed URL:

```html
<iframe src="https://embed.safecloud.network/player/QmAbCdEf..."
        width="640" height="360" allowfullscreen></iframe>
```

The embed player connects to the public Safecloud network via the bootstrap list. Every website with a Safecloud embed routes its visitors through the official network. A fork cannot redirect existing embeds — the URL is a Safebots domain.

The `NetworkBootstrap.embedUrl(cid)` and `NetworkBootstrap.embedSnippet(cid)` methods generate these URLs and iframe snippets. Authors get the snippet from the author control panel after publishing.

## What a Fork Gets

A fork of the Safecloud source code gets a fully functional storage system: encrypted chunking, CID addressing, Drop storage, Jet routing, payment settlement, collaborative editing, container registry. All the code, all the tests.

A fork does not get: a Safebots-issued license (clients won't connect), an entry in the bootstrap list (clients can't find the fork's Jets), existing embed URLs (websites point to Safebots' domain), Drop reputation history (starts at zero), Safebux liquidity (the fork's token has no market), or the content already stored on the public network.

A fork can strip the license check from the client source and distribute a modified binary. Users of that binary connect to unverified Jets with no attestation, no revocation capability, and no network accountability. Organizations evaluating storage infrastructure weigh this the same way they weigh running unlicensed software — the technical capability exists, but the operational risk is higher than using the licensed network.

## When to Use Which Mode

**Private:** Personal backups, internal team file sync, air-gapped deployments, development and testing. No license needed. No network dependency.

**Hybrid (registered):** Self-hosted Jet that participates in the public network. Your infrastructure, your control, with the benefit of the public Drop pool and content discoverability. Free license.

**Public (attested):** Safebox-hosted Jets operated by Safebots or licensed partners. The highest trust level — TEE attestation proves the binary is unmodified. Used for the bootstrap Jets and for operators who want maximum credibility with clients.

**Enterprise:** High-capacity deployments with contractual SLA, custom limits, priority support, and dedicated onboarding. Contact sales@safebots.ai.
