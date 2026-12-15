# Milestone 4: opt-in identity and signed intent pilot

## What is implemented

The standalone Jet has a separate user-identity authority at `/Safecloud/identity`. It is disabled unless `Safecloud.identity.enabled` is explicitly true. It is not the operator login, Drop identity, Intercloud watcher identity, payment identity or existing app-invocation profile. No Streams routes or socket rooms are enabled by this work.

A trusted operator enrolls a stable `userId` and one or more approved ES256 WebAuthn credential IDs and SPKI public keys. A credential ID and key cannot be enrolled twice. The operator can replace a passkey while retaining the same user ID. The browser requests an exact resource and operation scope allowed by the enrollment. A one-use, two-minute server challenge binds that credential, scope and a fresh Ed25519 session public key. The server reuses the existing `JetOperator.verify` WebAuthn assertion verifier (RP hash, origin, challenge, user presence, user verification and ES256 signature) and additionally verifies possession of the session signing key. The browser generates a non-exportable private key with WebCrypto; it is never sent to the server. The token is random, stored as a hash on the Jet, and held in the SDK closure, not localStorage or cookies. The SDK signs intents without additional passkey prompts. Sessions expire, can be logged out, and are invalidated by restart. Configuration changes require restart.

The OCP v1 envelope uses the existing `web/js/ocp.js` canonicalization and Ed25519-over-SHA-256 verification. The SDK signs with a non-exportable CryptoKey instead of exporting a seed to OCP.sign. The two exact profiles are:

- `safecloud:identity:intent`: audience, sessionId, byUserId, publisherId, streamName, operation, SHA-256 of canonical JSON payload, expectedVersion (integer or null), nonce, and the envelope's nbf/exp. The verified session determines the actor. A signed publisherId is not proof of ownership. The original claim is returned unchanged in the receipt.
- `safecloud:identity:delegate`: audience, issuer session and user, delegate session/user/key, exact publisherId/streamName/operation, nonce, nbf/exp. The publisher must issue the grant from a live session with the same scope. The delegate also needs a locally admitted scope. No subdelegation, wildcard, or implicit payment authority. Revoking the grant nonce, issuer logout/expiry or recipient logout/expiry invalidates it.

The server checks expiry, scope, payload commitment and signatures before consuming the nonce. It rechecks active sessions and revocation after asynchronous verification. Replay consumption is synchronous in the single Jet process; live nonce and revocation maps are bounded and fail closed when full. Restart invalidates every prior session and grant. There is no persistent session recovery, multi-process session sharing, or durable mutation replay ledger yet.

**Important:** `/intent` returns `accepted:true, executed:false`. It is a validation-only receipt, not a write, state version check, commit, finality certificate, or proof of host integrity. Future Streams integration must apply actual resource ACLs and check expectedVersion against state; durable writes must atomically consume the signed intent with the commit, and preserve the original signature and authority evidence. The pilot's acceptance must not be treated as permission to bypass that gate.

## Configuration and SDK

Set the following shape in `local/app.json` (example placeholders are not usable credentials). Use a trusted dedicated origin, direct HTTPS, and an independently verified operator enrollment. Do not enable this on an origin that serves untrusted application code. For loopback development only, use `http://localhost:<port>` and `allowLoopbackHttp:true`. Forwarded/proxy headers are rejected; reverse-proxy TLS termination is not supported by this pilot.

```json
{
  "Safecloud": {
    "identity": {
      "enabled": true,
      "origin": "https://identity.example.org",
      "sessionSeconds": 900,
      "users": [{
        "userId": "alice",
        "credentials": [{"id": "BASE64URL_CREDENTIAL_ID", "publicKeySpki": "HEX_ES256_SPKI"}],
        "scopes": [{"publisherId": "alice", "streamName": "chat/main", "operations": ["stream.message"]}]
      }]
    }
  }
}
```

Load `/js/ocp.js`, `/js/identity-protocol.js`, `/js/identity-client.js` on the same trusted origin. The browser SDK exposes `SafecloudIdentity.login(credentialId, scope)`, returning a session handle with `intent`, `submit`, `delegate`, `revokeGrant`, `inspect`, and `logout`. `session` contains the public session descriptor for delegation. The application must obtain the approved credential ID from a trusted enrollment process. There is no public enrollment or recovery UI. The test harness creates real WebAuthn credentials with Chromium virtual authenticators and provisions their public keys in the Jet's local configuration. Real hardware passkeys, cross-device enrollment and public HTTPS are not verified.

```js
const scope = {publisherId: 'alice', streamName: 'chat/main', operations: ['stream.message']};
const identity = await SafecloudIdentity.login(approvedCredentialId, scope);
const payload = {text: 'hello'};
const signed = await identity.intent({publisherId: 'alice', streamName: 'chat/main', operation: 'stream.message', payload, expectedVersion: 3});
const receipt = await identity.submit(signed, payload);
// receipt.executed is false. No message has been stored or delivered.
await identity.logout();
```

## Verification and boundaries

Run `npm run test:identity` or `npm run verify:turn3`. The browser test starts a real standalone Jet, creates two independent browser profiles and ES256 virtual passkeys, restarts with approved public keys, and exercises the actual SDK and HTTP endpoints. The same test runs against the Linux x64 SEA executable. Unit tests cover config rejection and bounded canonicalization. See `verification/turn-3/` for logs.

Qbix Platform is pinned, but its nested Users and Streams gitlinks are not populated in the supplied baseline. The attempted fetch in this turn failed due to GitHub DNS resolution. This pilot reuses existing Safecloud verifiers, not an asserted Qbix Users login integration. Qbix account mapping and native Qbix ACL inheritance remain future work. Intercloud, upstream SafeScript, Safe Server and Safebox source are unchanged. No UI changed in this turn; no screenshots are required.
