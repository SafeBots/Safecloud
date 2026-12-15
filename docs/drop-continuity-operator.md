# Authorize a Drop to recover through another Jet address

A Jet can use several HTTPS addresses for the same service. To let a browser Drop at `https://first.example.org` work with `https://second.example.net`, the operator can publish a **one-way authorization**. Each address serves its own browser origin. The source Drop verifies a fresh signature from the same Jet it previously trusted.

This option is off by default. It grants no operator, payment, account or private swarm privileges. The Jet signs a short statement about the two addresses. Only a browser with access to the original storage can use the saved chunks. A statement alone cannot restore evicted data.

Follow [the browser steps](drop-continuity.md) to save the original interface, test direct recovery or copy to a second Drop.

## Before changing DNS

1. Keep the original hostname under your control. Keep valid TLS on both names. Point them at the same Jet, preserving the original Host header and any nonstandard port.
2. Review which addresses to list. The recovery list is public, even on a Jet that hides usage statistics. Check control of each one independently. An operator passkey, an advertised domain, or a `safecloud.network` lease alone grants no recovery permission.
3. Configure the signing policy below. Back up the signing identity privately. At the original address, prepare the browser for recovery while the original service and data are available.
4. Test the alternate address with a small file and a separate backup. Confirm that recovery works in the intended browser profile and check the inventory. Allow time for approved copies to finish before removing a working endpoint.

A same-origin DNS move is simpler. If the HTTPS scheme, host and port stay identical and the browser keeps its site data, the same local inventory can be reopened after the move. A different port, hostname or browser profile has separate storage.

## Configure a standalone Jet

Add `dropContinuity` under `Safecloud` in the Jet's `local/app.json`. This example allows an original site to recover through one alternative. Use your own exact, lowercase HTTPS origins with no trailing slash, credentials, query, fragment or path. Include the port only when it differs from 443. Use DNS names. IP literals and wildcards are unsupported.

```json
{
  "Safecloud": {
    "dropContinuity": {
      "enabled": true,
      "origins": ["https://first.example.org", "https://second.example.net"],
      "transfers": [
        {"from": "https://first.example.org", "to": "https://second.example.net"}
      ]
    }
  }
}
```

Restart the Jet after changing the application configuration. The names in `origins` can receive notices. Adding a name there does not grant transfers. Each item in `transfers` names a source that holds a browser inventory and a destination permitted to assist it. The reverse direction requires another approval. A policy with `"transfers": []` advertises no transfer routes. It can list prospective active origins.

Use direct Jet TLS or a trusted TLS proxy on the same computer. With a proxy, bind the Jet to loopback, set `"allowLoopbackTlsProxy": true` inside `dropContinuity` and restrict access to the backend listener. Terminate TLS, validate the incoming hostname, preserve the exact public Host including its port, and replace all client forwarding headers with trusted values including `X-Forwarded-Proto: https`. Keep this setting off on untrusted shared hosts. Serve WebSocket upgrades if clients use them. Other Jet services have their own transport and access controls.

For reconnection from the original site's cached page, check that the Jet's `Safecloud.cors.allowedOrigins` list allows the exact original HTTPS origin to use the status endpoint and storage socket. Keep this list narrow. The signed policy does not override normal Jet access settings. The proof endpoint uses a separate policy for credential-free requests. A chunk copy started inside the destination page uses its own connection.

## Change transfers while the Jet runs

For live changes, choose a separate owner-controlled file. In `app.json` replace the previous `dropContinuity` block with the configuration below. Keep the TLS proxy option there if needed.

```json
{
  "Safecloud": {
    "dropContinuity": {
      "enabled": true,
      "policyFile": true
    }
  }
}
```

Before starting, put `drop-continuity.json` beside `app.json`. A custom `--config` location also changes the directory used for this policy and the signing key. Use strict JSON. The example assumes the original service has gone offline but the owner still controls its domain.

```json
{
  "origins": ["https://second.example.net"],
  "retiredSources": ["https://first.example.org"],
  "transfers": [
    {"from": "https://first.example.org", "to": "https://second.example.net"}
  ]
}
```

A `retiredSources` entry can serve only as the source of a listed transfer. It cannot receive a notice or act as the destination. Remove every approval involving a name before losing control of it. A new controller could serve code with access to that origin's remaining browser storage. A service worker and a prior key pin cannot protect against a takeover of the original site.

List at most 16 distinct sites across both arrays and 64 distinct transfers. To change the policy, write an entirely new, protected file in the same directory and atomically rename it over the old one. The Jet reads it on each request. A missing, malformed or unsafe policy after startup stops issuance until repaired. Invalid configuration at startup stops launch. Removing a route blocks new proofs immediately. Already issued proofs can remain valid for up to 60 seconds. Prior copies remain wherever they were saved.

## Protect the signing identity

The Jet generates a dedicated Ed25519 key in `drop-continuity-key.json` beside the application configuration on first use. A browser that already trusts a key should refuse a different one. All addresses for the same recovery service must reach the same signing authority. Prefer one protected signer behind all the addresses. If moving the server, preserve its state and restore the original signing file from a private backup **before** starting the replacement. A missing file causes creation of a new identity. An invalid file stops startup.

- Keep the key on the server. Keep its directory outside web roots, repositories and build outputs. Exclude backups from published downloads and restrict access to the service account.
- On POSIX systems use mode `0700` for the directory and `0600` for the key and policy. The Jet rejects files with multiple links or symbolic links. The file owner must be the service account or root. The key must be private and the policy must exclude group and other write access. On Windows restrict the directory and files with account ACLs.
- Plan rotations while the original site is reachable. Pause transfers, let existing proofs expire, and re-establish trust explicitly after independently checking the new public key. There is no automatic rollover from an old pin to a new key. If a key is lost or compromised, stop relying on it and use trusted backups.

## Signed responses

Both routes require an active HTTPS address. Each request needs a fresh random 32-byte challenge encoded as 64 lowercase hexadecimal characters. Use simple GET requests with credentials omitted and redirects disabled. No login cookie is needed.

| Request | Signed meaning |
|---|---|
| `GET /Drop/continuity/notice?nonce=…` | This site has approved inbound `sources`, outbound `targets` and a list of active `origins`. Read it on the current site. |
| `GET /Drop/continuity/proof?from=…&nonce=…` | The given source may use this destination for `drop-recovery`. URL-encode the exact `from` origin. Request the proof at the destination. |

A response contains exactly `payload`, `publicKey` and `signature`. Verify Ed25519 over the UTF-8 bytes of the **original payload string** under the previously pinned public key. The wire key and signature are raw bytes encoded as lowercase hex. Parse the string as JSON and verify `v` equals 1, `kind` is `safecloud.drop.notice` or `safecloud.drop.proof` as expected, the nonce matches the outstanding single-use challenge, and `origin` is the exact expected responding site. Check `issuedAt` and `expiresAt` in UTC milliseconds and the 60-second lifetime. A proof also binds `from` and `scope`. Never accept a new key solely because it accompanied a signature.

The proof endpoint additionally permits a cross-origin read from that exact approved source. It provides no wildcard or credentialed CORS access. When exchanging messages, bind the receiving window, exact sender origin, direction, challenge, expiry and user approval. Authorization does not establish browser storage access, funding, decryption rights or the contents of a database.

| HTTP response | Check |
|---|---|
| 400 | Challenge length, exact parameter list and request format |
| 403 | Requesting origin and the specific direction of the transfer |
| 404 | Enabled setting, TLS, exact Host and port, active site list |
| 405 | GET is the supported method |
| 503 | Repair the live policy file and its permissions |

## Repeat the server checks

With Node.js 22, installed dependencies and OpenSSL, run the first command from the checkout. The second command uses a locally built Jet executable on a POSIX host.

```sh
node --test tests/roadmap/drop-continuity.test.cjs
SAFECLOUD_NATIVE=1 node --test tests/roadmap/drop-continuity.test.cjs
```

These tests run a loopback HTTPS Jet with temporary names, certificates and signing keys. They exercise the signed routes, a live policy update, revocation, a retired source, restarts and permission checks. Browser storage access, partitioning, service worker retention and copying of individual chunks require browser tests.
