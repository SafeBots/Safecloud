# Safecloud 5.0 managed Jet names — deployment pilot

**Pilot status** · First-level Cloudflare naming and the legacy PowerDNS mode pass local source and packaged tests using provider API fixtures. A separate [ACME lab](verification.md#interoperability-and-certificate-renewal) exercises Caddy HTTP-01 issuance, renewal and WebSockets with a private test authority. The public Cloudflare zone, DNS propagation, real edge promotion, live certificate renewal and operational failover still require a deployment.

See [Jet swarms and outage behavior](jet-swarms.md) for private groups, alternate addresses, independent DNS and the limits of peer retrieval.

## Architecture

- `jet1.safecloud.network` through `jet4.safecloud.network` are the planned HTTPS bootstrap Jets. They can cache and serve the same signed directory. The UDP HyperDHT bootstrap infrastructure is separate.
- `registrar.safecloud.network` is a proposed **trusted** direct-TLS registrar origin. The registrar has one authoritative writer, a private Ed25519 signing key, SQLite WAL registry, permanent name reservations and a scoped Cloudflare DNS API token (default) or authenticated loopback PowerDNS API. It does not proxy application data. It is not a recursive resolver.
- New Cloudflare-managed Jets use first-level names such as `silver-otter-8f2c41a9d0-jet.safecloud.network`. The random suffix prevents collisions; each name is permanently bound to a registration key. Cloudflare Universal SSL normally covers first-level names on a full-zone setup; verify certificate status in the actual account. The origin holds its own TLS key. Never share a wildcard private key. Legacy PowerDNS names under `jet.safecloud.network` are preserved, not renamed or recycled.
- A separate registration identity is used; do not reuse user/passkey, payment, watcher, or statistics keys. The directory is not an authorization, license, attestation, storage, or payment certificate.

## 1. Default Cloudflare DNS setup (Safebots administrator)

1. Use the existing full `safecloud.network` zone in Cloudflare. Verify Universal SSL is active and covers `*.safecloud.network`. No paid deeper wildcard or per-Jet edge certificate is needed for these first-level names. Set **Full (strict)**, not Flexible or Full without verification. Review any per-host origin/SSL rules, caching, redirects, WAF and WebSocket settings; the registrar checks the zone SSL setting but cannot prove every account rule.
2. Create a DNS-only record for `registrar.safecloud.network` pointing to the registrar's public IP. It must accept direct TLS and see the actual source IP. Do not orange-cloud the registrar. The four bootstrap Jet names and UDP DHT bootstrap remain independent.
3. Create a token scoped only to the `safecloud.network` zone with DNS Write, Zone Read and Zone Settings Read. Store it in the registrar service's private environment as `SAFECLOUD_CLOUDFLARE_TOKEN`. Never give this token to a Jet. The registrar checks the zone name, exact first-level generated names, exact A record ownership comment, and refuses foreign/ambiguous records. The token itself may have broader zone-level DNS permissions; isolate and protect the service accordingly.
4. For a new name, the registrar creates a **DNS-only** A record (60-second TTL) after signed HTTP proof. Caddy obtains an ordinary per-host ACME certificate while the name points directly to the Jet. After a verified direct origin TLS handshake, signed proof and status, the registrar sets `proxied:true` (automatic TTL), checks the public DNS answer is not the origin IP, and verifies a fresh signed proof and status over HTTPS at that answer. Only then does the active lease appear in the signed directory. DNS propagation can take multiple retries. On IP change the same name returns to DNS-only pending state and repeats the checks. Renewal checks origin and edge again; failed checks do not extend the lease.
5. Caddy uses ACME HTTP-01 for managed first-level names (TLS-ALPN challenge disabled because Cloudflare terminates edge TLS). Ensure `/.well-known/acme-challenge/` is not blocked, cached or rewritten by Cloudflare and that HTTP-01 renewal works through the proxy. Caddy owns the private key and renewal. Do not use a shared Origin CA wildcard private key. Automated Cloudflare Origin CA CSR issuance and Cloudflare Tunnel are **not** implemented; ACME is the default automatic origin certificate path. An origin-only Cloudflare CA certificate is not accepted by the default direct public-trust verifier.

Cloudflare API reference: [DNS record creation](https://developers.cloudflare.com/api/dns/records/methods/create/), [Full (strict)](https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/full-strict/), [Universal SSL limitations](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/). The local test uses an API contract fixture and two actual TLS proxy hops, not a live Cloudflare account.

### Alternative: legacy delegated PowerDNS

Use a dedicated authoritative PowerDNS zone and normal primary/secondary replication. Do not expose the PowerDNS API or enable recursive service. The parent `safecloud.network` administrator must delegate the child zone:

| Parent record | Type | Value (example, not provisioned) |
|---|---|---|
| jet.safecloud.network. | NS | ns1.safecloud.network. |
| jet.safecloud.network. | NS | ns2.safecloud.network. |
| jet.safecloud.network. | NS | ns3.safecloud.network. |
| jet.safecloud.network. | NS | ns4.safecloud.network. |

Create reachable A/AAAA records for the nameservers in the parent zone. In the child zone configure the matching SOA and NS records. Configure one PowerDNS primary and geographically independent secondaries, authenticated AXFR/IXFR and NOTIFY (TSIG and restricted peer addresses); use the installed PowerDNS version's administration tooling. Permit UDP and TCP 53 on authoritative hosts. Enable DNSSEC and publish the parent DS only after testing signing/rollover/secondary propagation. Do not delegate the entire parent zone to the registrar. No shared wildcard TLS key or wildcard A record.

The implementation uses the PowerDNS authoritative REST API (`/api/v1/servers/localhost/zones/jet.safecloud.network.`). Configure its webserver/API on `127.0.0.1` only, a private API key, and the dedicated zone. The registrar owns only exact A RRsets it creates, marked with the registration public key in the RRset comment. It refuses foreign or conflicting RRsets. Do not edit these records out of band. Set the PowerDNS SOA edit/API serial policy so each change increments the serial and notifies secondaries; verify it on the installed version. A record TTL is 60 seconds. The service does not implement DNS wire protocol, transfers or DNSSEC itself. The legacy PowerDNS backend remains supported; do not switch an existing registry to the first-level namespace. Use a separate registry directory and pin for the new namespace; the old registrar must keep its old names and keys. No browser origin migration is automatic.

### Registrar service

Install the pinned Safecloud source dependencies and Node 22. PowerDNS is required only for the legacy backend. Provision a publicly trusted certificate for the registrar itself, separate from the Jet namespace. Use a private service account and private data directory:

```sh
install -d -m 700 /var/lib/safecloud-registrar
export SAFECLOUD_REGISTRAR_DIR=/var/lib/safecloud-registrar
node bin/registrar.js --print-key
```

Record the printed public key and distribute it through a trusted channel (e.g. signed release configuration). Never publish `seed` or the API key. Put the following in `$SAFECLOUD_REGISTRAR_DIR/config.json`, with actual TLS file paths, zone ID and approved Jet public keys (default Cloudflare):

```json
{
  "host": "0.0.0.0",
  "port": 443,
  "dnsBackend": "cloudflare",
  "cloudflareZoneId": "REPLACE_WITH_32_HEX_ZONE_ID",
  "allowedJetKeys": [],
  "tlsKey": "/private/registrar/tls-key.pem",
  "tlsCert": "/private/registrar/fullchain.pem"
}
```

Supply `SAFECLOUD_CLOUDFLARE_TOKEN` through a private service environment/credential file, not source or shell history. For legacy mode set `dnsBackend: "powerdns"`, `powerdnsUrl: "http://127.0.0.1:8081"`, and `SAFECLOUD_POWERDNS_KEY` instead. The CLI defaults to a controlled pilot: an empty `allowedJetKeys` denies new claims, activations and renewals. Obtain the Jet registration public key from its local seed (see below), add it to the allowlist and restart the registrar. `allowOpenRegistration: true` explicitly bypasses this gate; do not enable it before the public release gates pass. Start `npm run registrar` under the dedicated account; use a restricted bind-port capability or service manager, not a root application process. Direct TLS is required: source IPv4 is taken from the TCP socket, not forwarded headers. Do not put this registrar behind an HTTP CDN, reverse proxy or shared egress proxy. The service accepts only observed public IPv4 addresses and probes fixed ports 80/443 and fixed Safecloud paths. It does not accept an arbitrary URL or target supplied by a registering Jet. Apply ingress rate limits and outbound network policy; do not allow access to private or management networks. Do not enable open public registration until abuse controls and independent security review are complete.

The `writer.lock` prevents concurrent writers sharing the same data directory. Back up `seed` and the SQLite database consistently (including WAL or SQLite backup API). Never run two active primaries with copied state. After an unclean shutdown, verify the old process is dead and reconcile the authoritative zone before removing the stale lock and restarting. Secondary DNS servers replicate the zone, not the registrar database. A failover procedure, durable multi-host writer fencing, distributed registrar authority and key rotation are later gates. If the registrar is unavailable, existing DNS can continue resolving; signed directory views expire and the DHT remains independent.

## 2. Jet operator: automatic name, operator-managed HTTPS

Use a machine with a public IPv4 address and inbound TCP 80/443. The public egress address observed by the registrar must be the same address that accepts inbound connections. Port forwarding may work if both conditions hold. IPv6-only, carrier-grade NAT and reverse tunnels are not supported by this pilot. Cloudflare proxies the registered name after activation; direct origin 80/443 must remain reachable by the registrar for proof and ACME. Keep the Jet origin on loopback. Install Caddy separately, with a dedicated unprivileged account allowed to bind 80/443. Run the Jet and Caddy under the same restricted account (or explicitly arrange read access to the generated config). Do not give the Jet root privileges or allow it to modify a privileged proxy's config. Use a stable loopback port.

Merge into `local/app.json` (replace the placeholder pin and URL with the actual deployed registrar's values):

```json
{
  "Safecloud": {
    "node": { "host": "127.0.0.1", "port": 8080 },
    "ui": { "mode": "jet" },
    "network": { "mode": "public", "networkId": "safecloud-public-v1" },
    "swarm": { "enabled": false, "networkId": "safecloud:jet:v1" },
    "jetRegistration": {
      "enabled": true,
      "registrarUrl": "https://registrar.safecloud.network",
      "registrarKey": "REPLACE_WITH_64_HEX_PUBLIC_KEY"
    },
    "jetDirectory": {
      "enabled": true,
      "registrarUrl": "https://registrar.safecloud.network",
      "registrarKey": "REPLACE_WITH_64_HEX_PUBLIC_KEY"
    }
  }
}
```

Supplying both the registrar URL and its pinned key in `jetRegistration` for the explicit public network requests a name automatically unless `enabled` is false. An unconfigured desktop or standalone Jet does not contact a registrar. Hybrid networks require `enabled: true`. Private networks do not request public names. The marketing website uses `safecloud.tech`. Managed Jet names use `safecloud.network`. A lease never grants operator privileges. See [operator domains](jet-portal.md) and [account continuity](account-continuity.md).

The user identity service expects direct TLS unless the operator explicitly configures a trusted same-host TLS proxy. Keep local Client/admin and key-custody routes disabled. The Jet generates `local/jet-registration/seed` (0600), `state.json`, and `Caddyfile` in a private directory. For controlled enrollment, on the Jet machine use the source checkout to print only its public registration key: `node -e "console.log(require('./classes/Safecloud/Registration/Protocol').identity('/absolute/jet/local/jet-registration').id)"`. Do not copy the seed to the registrar. Back up the seed privately; losing it loses control of the hostname. The native Jet contains the registration agent, but Caddy and the registrar are separate installations.

1. Start `node bin/jet.js` or the native Jet. The initial Caddyfile serves only the signed proof route on HTTP; other HTTP requests receive 404. The agent retries every minute.
2. Review the generated Caddyfile and start Caddy using it, e.g. `caddy run --config /absolute/jet/local/jet-registration/Caddyfile --adapter caddyfile`. For a development pilot, Caddy's `--watch` option can reload changes automatically; validate this with the installed version. For production, use an operator-controlled service and `caddy validate` / `caddy reload` after the name is assigned. Do not run a privileged watcher of untrusted files. No Caddy binary or service installation is bundled.
3. The agent requests a short-lived registrar-signed challenge, signs a separate intent, and answers the registrar's signed HTTP callback only for the currently outstanding challenge. The registrar verifies both signatures and reachability before reserving the hostname and creating the A record. The Jet writes the new hostname to the Caddyfile and logs a **pending** URL. A pending name is not advertised as live.
4. After DNS propagates, Caddy's normal automatic HTTPS mechanism obtains and renews a certificate for that hostname. Reload the generated config if needed. For legacy PowerDNS the registrar requires DNS to resolve to the observed IP. For Cloudflare it verifies direct origin TLS first, promotes the owned record to proxied, and verifies the public HTTPS endpoint as well. Both paths verify the TLS chain and exact hostname with SNI, a fresh signed HTTPS callback and the actual Jet status schema. Only then is the lease **active**. The Jet logs the active `/Drop` URL. This is a minimal protocol-conformance check, not proof of unmodified software.
5. The agent renews before expiry, without changing the hostname. If the IP changes it reclaims the same name through a fresh proof and DNS update, withdraws the old active listing, and reactivates over HTTPS. The operator need not buy a domain. The pending lease is 15 minutes, active lease one hour; the registrar sweeps expired leases every 30 seconds in bounded batches. If DNS withdrawal fails, it retries. DNS caches and provider outages can delay removal; do not treat DNS as a cryptographic liveness proof.

A Jet may instead continue using its own domain and TLS. The directory cache works independently of managed naming. Registration of custom-domain Jets in the signed directory requires a future verified domain-control flow. Private/custom-network/local Client configurations do not create registration keys, send registration traffic, or expose the directory route.

### Retirement and abuse response

A hostname is never recycled, even after expiration or retirement. Temporary offline names can be recovered only by the same registration key. There is no automatic key recovery or ownership transfer. For permanent retirement stop the Jet, then run:

```sh
SAFECLOUD_DIR=/absolute/jet node scripts/retire-jet.cjs https://registrar.safecloud.network REGISTRAR_PUBLIC_KEY --permanently-retire
```

This uses a fresh signed intent and signed receipt. For operator abuse response, stop the registrar and run `node bin/registrar.js --retire JET_PUBLIC_KEY --permanently-retire` with its normal private environment; restart the service afterward. A failed DNS removal leaves a retired tombstone and retries on restart. Do not delete the registry to free names. The pilot limits lifetime reservations (including tombstones) to 512 and rate-limits requests per observed IP and globally; production requires larger capacity, Sybil/abuse policy, moderation/appeal, independent audit, and an incident-response process. An honest protocol handshake cannot establish honest storage or behavior. DNS/CA rate limits and certificate abuse are deployment gates.

## 3. Directory and statistics

Registrar API: `POST /v1/challenge` (`jet`, `action`), `POST /v1/commit` (`challenge`, `sig`), `GET /v1/directory`. All signatures use exact versioned domain-separated canonical arrays. Challenges expire in two minutes, are bound to observed address, registrar key, Jet key and action; committed nonces are consumed durably. Receipts are signed and bound to the challenge. Directory snapshots are signed, bounded, expire in five minutes, and contain only active managed names, public keys, verification times and lease expiry. Consumers must filter expired entries at use time even within a valid snapshot. No private payloads, user IDs, IP inventory or credentials are included. A signature verifies the registrar's statement, not the Jet's integrity.

Each opted-in public/hybrid Jet fetches a snapshot every minute, verifies the configured registrar pin, rejects older snapshots, caches the verified snapshot and serves it at `/Safecloud/api/jet-directory`. It returns 503 without fresh verified data. This is eventually consistent HTTPS replication, not yet DHT gossip. The four bootstrap Jets can enable this cache. It does not feed unverified URLs into routing, auto-connect to peers, or grant file access. DHT gossip of signed directory snapshots and verified custom-domain entries are later work.

`/Safecloud/api/network-stats` now optionally includes `registeredPublicJets` from the verified directory, or `null` if unavailable. This is separate from the number of reporting telemetry keys. Do not add them, infer unique users, or require a managed name to participate in telemetry. The website's existing statistics remain approximate; private islands remain excluded.

### Verify directory snapshots in Clients

The desktop can verify an opted-in directory and package list using [a local configuration](desktop.md). The command line also supports a one-off check with the correct HTTPS origin and a separately authenticated key.

```sh
node bin/client.js app directory --peer "$JET_ORIGIN" --registrar-key "$REGISTRAR_KEY"
```

A trusted browser app can load `js/jet-directory.js` and `js/safecloud-sdk.js` and call
`SafecloudSDK.directory({peer, registrarKey, previous})`. Save the checked result, including its signature and generation time, as `previous` to enforce rollback protection when checking the same registrar again. Use a trustworthy clock and independent storage for this value. The CLI check uses current time only. No user credentials are transmitted and no network membership is inferred. Run `npm run test:directory` or `npm run test:directory:native` for an isolated integration.

## 4. Required public release gates

- First-level tenant names share the registrable domain `safecloud.network`. A PSL entry for the old delegated zone cannot isolate first-level names. Put sensitive trusted applications on a separate registrable domain (e.g. `safecloud.tech` or `safebots.ai` only after their own review); never rely on same-site as same-origin. Audit all services for parent-domain cookies, wildcard CORS/RP IDs, CSRF and sibling origins. The Jet operator session now uses `__Host-safecloud_operator` (Secure, HttpOnly, Path=/, no Domain) and exact Origin/RP; old operator sessions must log in again. Chromium verified sibling Domain cookie behavior locally. This is not a complete audit of other services. Never distribute a wildcard private key. Do not open public registration until this is reviewed.
- Test actual Cloudflare scoped API, Full (strict), DNS-only to proxied promotion, DNS propagation/withdrawal, HTTP-01 renewal, WebSocket and browser Drop over the real edge. For the legacy mode also test actual PowerDNS primary and independent secondary transfers, serial updates, DNSSEC, TTL expiry, crash recovery, DNS API failure and authoritative consistency from external resolvers. Test public reachability, real Caddy/ACME issuance/renewal, certificate rate limits, dynamic IP changes and stale-IP risk. A previous IP holder may still have a valid certificate; DNS lease expiry is not certificate revocation.
- Test abuse controls, probe egress restrictions, namespace exhaustion, Sybil resistance, recovery/retirement, backup/restore, registrar failover and multi-host operation. Test the [explicit owner approval flow](jet-portal.md) with your proxy and physical authenticators. No general-purpose scanner or arbitrary URL probe.
- Verify independent custom-domain registration and directory gossip, then integrate verified directory discovery into automatic routing without treating naming as authorization. Keep experimental cross-Jet data plane off until its own gates pass. NAT reverse tunnels are a separate future transport feature.
- Publish a signed registrar pin and deployment documentation, verify real public DNS/HTTPS and all platform binaries before advertising automatic naming as production-ready.

## Reproduce the local pilot

`npm run test:jet-registration` exercises both provider fixtures, origin-cookie tests, independent source Jet processes and a real Chromium Drop through two local TLS/WebSocket proxy hops. `npm run build:native:dev` followed by `SAFECLOUD_NATIVE=1 SAFECLOUD_CLOUDFLARE_FIXTURE=1 SAFECLOUD_TEST_BROWSER=1 node tests/roadmap/registration-live.cjs` exercises native Linux Jets and Chromium through the local Cloudflare fixture. The local fixture uses a real TLS handshake and a test certificate, a loopback HTTP PowerDNS API fixture, and injected local DNS/address mapping in the test harness only. No public DNS/CA or actual Caddy/PowerDNS installation is claimed. See `verification/turn-7/report.md` and the historical Turn 5 report.
