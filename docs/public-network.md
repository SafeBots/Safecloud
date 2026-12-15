# Public Jets, Drops and network statistics

For storage distribution, private group setup, direct addresses and outage behavior, start with [How Jets find each other and serve files](jet-swarms.md).

## Two different kinds of bootstrap

The four planned **HTTPS entry points** are `https://jet1.safecloud.network`, `https://jet2.safecloud.network`, `https://jet3.safecloud.network`, and `https://jet4.safecloud.network`. Safebots (or its delegated DNS administrator) must create these DNS records, deploy the Jets, and obtain valid TLS certificates. The Client tries these addresses for health/discovery. They are not a list of all Jets and are not automatically DHT bootstrap servers. DNS, live availability and the proposed deployment have not been verified here.

**Hyperswarm and HyperDHT** provide opt-in UDP discovery and encrypted peer connections. A topic identifies a group. The DHT helps Jets find peers. It holds no list of every file. Jets can retrieve explicitly shared free ciphertext by address in one hop. Signed public directory discovery, optional aggregate reporting and the authenticated Router have distinct protocols. The desktop Client can check bootstrap health and verify a separately configured signed directory. Neither a listing nor a healthy peer guarantees file availability. See [the distribution guide](jet-swarms.md) for the exact transfer and admission rules.

## Give your Jet a stable browser origin

**Optional managed names** are available with a deployed trusted registrar. The current first-level form is `silver-otter-8f2c41a9d0-jet.safecloud.network`. Older PowerDNS installations can use the delegated zone `jet.safecloud.network`. See [Jet registration and DNS](jet-registration.md).

1. Choose a hostname under a domain you control, e.g. `jet.example.com`. The domain owner manages the DNS provider. No permission from Safebots is needed to create a DNS record on your own domain. Only the administrator of `safecloud.network` can assign names under that domain.
2. Create an A record to the Jet host's public IPv4 address; add AAAA only if IPv6 actually works. If the service is behind a reverse proxy, point DNS at that proxy. A CNAME to an existing provider hostname is another option. Use a stable name: changing scheme/hostname/port changes browser origin and IndexedDB access.
3. Serve HTTPS with a trusted certificate for the exact hostname. Forward HTTP and WebSocket upgrade traffic to the Jet's HTTP listener if using a reverse proxy (see the hosting examples in [Jet deployment](install.md)). Restrict the origin listener to the proxy or loopback. The experimental user identity service has stricter direct-TLS requirements and does not trust forwarded headers; follow `docs/implementation/turn-3-identity.md` if enabling it. Do not expose local Client/admin or private key custody routes.
4. Start the source Jet using Node 22 and installed pinned dependencies; see `docs/install.md`. Verify `https://jet.example.com/Safecloud/api/status` and `https://jet.example.com/Drop` in a browser. A public HTTPS origin (or localhost for development) is required for WebAuthn/PRF and secure browser storage. Ordinary remote HTTP is not sufficient.
5. Share `https://jet.example.com/Drop` directly. The Drop connects to the Jet serving that page; its IndexedDB and passkey RP are scoped to that origin. The same browser on a different Jet origin may create a separate storage pool/registration. A Drop is not a DHT node. Closing the tab stops live service; browser quota and eviction can change capacity. Public admission remains future work; the managed-name directory cache is an opt-in pilot, not yet integrated into Client routing.

## Public statistics participation

Opt-in public telemetry is independent of experimental file routing. This is the source Jet configuration (merge into `local/app.json`; do not replace existing credentials):

```json
{
  "Safecloud": {
    "network": { "mode": "public", "networkId": "safecloud-public-v1" },
    "swarm": { "enabled": false, "networkId": "safecloud:jet:v1" },
    "networkStats": { "enabled": true }
  }
}
```

An independent public participant can use `hybrid` instead. This is not a license or attestation grant. Only explicit public/hybrid mode, the official network IDs and opt-in telemetry enable the public stats topic. Private, custom-network and local-Client configurations never create the telemetry service. Keep `swarm.enabled` false until the data plane has passed its own release gates. The statistics pilot uses Hyperswarm's normal DHT bootstrap by default. It is not a crawler of arbitrary HTTPS URLs.

If operating your own **UDP DHT bootstrap** infrastructure, run a HyperDHT bootstrapper on a reachable public IP, e.g. from the installed source checkout:

```sh
node node_modules/hyperdht/bin.js --bootstrap --host YOUR_PUBLIC_IP --port 49737
```

This is a separate process from the HTTPS Jet. The host must be able to bind the selected address and receive UDP on that port. Configure firewall/NAT and DNS accordingly; an HTTP-only CDN proxy does not forward DHT UDP. If using the same hostname, DNS must resolve to the UDP host directly; otherwise use separate DNS-only DHT names. The CLI's `--host` is an address, not an HTTPS URL. The four HTTPS names alone do not create a DHT. Configure every participant with the same reachable DHT bootstrap set; mixing separate isolated DHTs will not magically connect them. Example only after the UDP services exist:

```json
{
  "Safecloud": {
    "networkStats": {
      "enabled": true,
      "bootstrap": [
        { "host": "dht1.safecloud.network", "port": 49737 },
        { "host": "dht2.safecloud.network", "port": 49737 },
        { "host": "dht3.safecloud.network", "port": 49737 },
        { "host": "dht4.safecloud.network", "port": 49737 }
      ]
    }
  }
}
```

These DHT names are examples. Use only infrastructure your group has deployed and tested. `networkStats.port` selects the local UDP port for the statistics process. Storage discovery uses a separate `swarm.bootstrap` list. Private groups must supply their own private addresses. Public discovery requires no managed domain.

## Data model and limits

- Every 30 seconds a participating Jet signs a bounded aggregate with a persistent Ed25519 reporter key under `local/network-stats/seed` (mode 0600). Back it up privately; do not copy it to multiple active instances. The public topic is separate from file routing and Intercloud finality. No raw account IDs, Drop IDs, IPs, CIDs, filenames or payloads in reports. Reports are not proof of storage, attestation, or settlement.
- Peer gossip uses signed, deduplicated latest-per-reporter/per-UTC-day reports, bounded batches, 30-day history and a 15-minute current freshness window. All participating Jets serve `GET /Safecloud/api/network-stats` with the same schema and their own partial view. History persists locally and is reverified on restart. Partitions may show different views; reconnect exchanges reports. Pilot cap 128 distinct reporter keys and 32 live peers per Jet. No consensus, global lock, automatic slashing or reward.
- `current.jets`: fresh reporting keys, not all DHT nodes. `drops`: currently connected browser/server Drop registrations as reported by Jets; excludes synthetic local backend. A device using multiple origins may count more than once. `capacityMiB`, `usedMiB`, `availableMiB`: offered minus reported used, clamped and rounded down to MiB; convert to decimal GB with `MiB * 1048576 / 1e9`. Not a measurement of physical free disk or audited proof of capacity. An offline Drop disappears on subsequent reports.
- `clientAccounts`: sum of locally distinct active authenticated user accounts from the identity service; `null` if none of the reporting Jets supports that measurement. `clientReportingJets` gives coverage. `uniqueClients` is explicitly null until a network-wide identity/deduplication policy exists. Anonymous browsers, private users and local desktop-only users are not measured. Do not count socket IDs, IP addresses, Drop IDs or session keys as people. `averageAvailableMiBPerAccount` is available capacity divided by observed accounts, only when all reporting Jets provide the account metric and denominator is positive. It is not actual mean usage per person.
- Future global unique-user metric: use a common verified identity namespace and a privacy-reviewed, mergeable cardinality sketch of epoch-scoped pseudonymous identifiers (or privacy-preserving aggregate issuance). No raw identity gossip, no cross-site fingerprinting, no claim of exact people. Track coverage and sketch error. This is blocked on cross-Jet identity enrollment/authorization and privacy review.
- Signatures authenticate a key, not the operator's truthfulness or uniqueness. Open membership is susceptible to false/self-reported capacity and duplicate operators. The bounded pilot is not Sybil-resistant; admission, quotas, larger-scale anti-entropy and independently verified metrics remain future gates. Do not use this data for payments or security decisions.
- The front page and `datasets.html` query the four fixed HTTPS entry points with a short timeout and select one fresh view (largest coverage, then freshest); they never add the views. If no fresh observation is available, hide the entire statistics section. Historical graphs use actual daily snapshots, not interpolated or invented observations. Private islands may add substantially more storage and users than the public view shows.

## Public dataset catalog

`datasets.html` describes planned open-weight model shards and hashes, public IPFS CIDs, Docker Hub/OCI digests, and public Git repositories/commits. Publish only permitted redistributable content. Each record should contain source URL, immutable revision, artifact byte length, SHA-256, format-specific content ID, license, retrieval time, and actual verified availability. Models should include tokenizer/config/model card and per-shard manifest; OCI records should include platform manifest and layer digests; Git records should include commit/tree/submodule revisions; IPFS records should preserve CID codec and multihash. A hash is not a malware scan or availability proof. No ingestion, inventory, public mirror or deployment is claimed yet. The page links to the related Safebots dataset initiative.
