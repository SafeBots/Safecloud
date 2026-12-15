# Turn 2: Intercloud lifecycle (roadmap milestone 3)

This is an explicitly enabled, public-only interoperability pilot. It is not an application execution or BFT service. It runs the pinned canonical `Activity`, `Action`, `Watcher`, `Crypto` and `Hash` implementation; Safecloud owns the HTTP transport, configuration, lifecycle and strict verification adapter. No upstream repository was modified.

## Enable two independent Jets

1. On each Jet, add `"intercloud": {"enabled": true, "peers": []}` under `Safecloud` in its `local/app.json`. Restart. `GET /intercloud` reports the actual running/disabled/error state, public key, identity, boot identifier, verified and accepted counts and peer freshness. The seed is created in `local/intercloud-pilot.seed` with mode 0600 on POSIX. Keep this service seed private; never distribute it or reuse a user key.
2. Obtain each peer's `publicKey` through an independently authenticated operator channel. The status endpoint is not a trust root. Configure the other Jet with `"peers": [{"url": "https://peer.example", "publicKey": "<3904 lowercase hex characters>"}]`. Loopback HTTP is accepted for development only. Restart to apply the pin. `intervalMs` defaults to 5000, bounded to 1000–60000.
3. Check `/intercloud` on both Jets. The peer must show recent verified observations. A signed observation binds the fixed public Activity head and state hash, sender, audience, random challenge and receiver boot identifier. A fresh response is verified against the configured public key, not the advertised key. The receiver accepts only configured peer keys and rejects duplicate challenges within the boot and freshness window. Old-boot requests are rejected after restart. Counters are process-lifetime, not durable evidence.

The public probe has a fixed canonical Activity and one fixed public genesis Action. It intentionally accepts no arbitrary Activity, payload, state, or private commitments. It demonstrates liveness and actual signature verification, not business-rule validity, data availability, freshness of an application head, or finality. ML-DSA-65 is used for this isolated profile because the pinned ES256 implementation has a known prehash interoperability issue. This is not a change to existing OCP or user authentication. No automatic rewards or penalties.

## Desktop Client and browser Drop

In the desktop Client's data directory, create `intercloud-peers.json` with `{"enabled":true,"peers":[{"url":"https://peer.example","publicKey":"<independently verified pin>"}]}`. Restart the Client. Its authenticated local Network section reports verified observations and can open the verified peer's separate `/Drop` origin. The desktop Client verifies only; it does not create a watcher key or accept public connections. The pilot verifies the peer's statement, not the integrity of JavaScript served by the peer. Only use trusted browser origins.

The existing desktop Drop is the separate browser Drop, not a native background Drop daemon. After normal PRF Drop registration, a pilot-enabled Jet displays an optional Intercloud section. Prepare a temporary watcher, give its **public** key to the operator, and paste the independently obtained Jet public key. The operator adds `{"publicKey":"<browser key>"}` to the Jet's peers and restarts. Start observations; the browser retries after storage registration reconnects. Stop observations to stop polling. Reloading or closing the tab discards the ephemeral watcher identity; enrollment must be repeated. The watcher key is separate from the Drop passkey and is held in JavaScript memory, not a hardware-backed/non-exportable key. Do not treat this as stable user identity or remote execution integrity.

## Limits and next gates

- Disabled by default; static allowlist, bounded JSON and one concurrent signing operation; no dynamic membership, discovery, quorum, certificates, gossip, durable evidence, or slashing. Temporary overload can return 429/503 and retry. Public GET challenge is a public read-only probe; it does not authorize a caller. The peer status is informational, not proof.
- No private application data enters the pilot. Later milestones must implement a general commitment-only adapter, verified evidence and real application integration before accepting private workloads.
- Same-host independent process and real browser tests only; public HTTPS, multi-host, real hardware passkeys, native background Drop, signing and production-scale resource isolation remain unverified.
- Milestone 4: stable user identities, passkey/session binding, OCP delegation, replay/revocation and signed operation intent. Do not use pilot service keys for user identity. Keep standalone Streams disabled until milestone 7.
