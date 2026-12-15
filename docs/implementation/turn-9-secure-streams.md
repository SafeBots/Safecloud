# Turn 9 — secure standalone Streams (milestone 7)

This is the opt-in, single-process Streams authorization gate, not a production multi-tenant service or the final SafeDB adapter. Existing standalone storage and Drop behavior is unchanged by default. The old `Streams.js` router is not mounted: it accepts caller-asserted identity and exposes broader operations that have not passed the new authorization gate. Shared `Streams/Levels.js` retains the numeric Qbix access vocabulary; the new `Streams/SecureService.js` and `Streams/SecureStore.js` provide a deliberately narrow secure implementation of the standalone API. No external repository is modified.

## Enable on a dedicated trusted origin

Use a loopback Jet and the existing manually enrolled passkeys from [Turn 3](turn-3-identity.md). The exact origin must match the WebAuthn RP and browser origin. Example fragment of `local/app.json` (replace the placeholder credential with an actual ES256 passkey enrollment; this is not a complete enrollment):

```json
{
  "Safecloud": {
    "node": {"host":"127.0.0.1","port":9091},
    "identity": {
      "enabled":true,"origin":"http://localhost:9091","allowLoopbackHttp":true,
      "users":[{"userId":"alice","credentials":[{"id":"ACTUAL_CREDENTIAL_ID","publicKeySpki":"ACTUAL_ES256_SPKI_HEX"}],"scopes":[{"publisherId":"alice","streamName":"chat/main","operations":["stream.create","stream.read","stream.update","stream.access","stream.message","stream.subscribe","stream.unsubscribe","stream.ephemeral"]}]}]
    },
    "secureStreams":{"enabled":true,"allowAnonymousRead":false}
  }
}
```

Both identity and secure Streams must be enabled. Streams refuses non-loopback listeners. Direct HTTPS is supported by the shared origin check but the acceptance tests use loopback HTTP with Chromium's secure-context exception. Do not proxy this pilot through Cloudflare, expose it to arbitrary remote apps, or enable the legacy router. Exact Origin and Host are required for writes and socket handshake; GET may omit Origin for non-browser or same-origin reads. Forwarded headers are rejected. Bearer credentials are not accepted from cookies, query parameters or caller identity fields. The same origin must be trusted; malicious same-origin JS can act as the user. Keep this pilot separate from untrusted Jet/app content.

## Authorization and storage

- `publisherId` is the publishing principal, `streamName` the namespace-local name, `byUserId` the verified session actor. Only the publisher may create a stream or change its public/inheritance policy. Session scope must match the exact resource and operation. `stream.read` and `stream.ephemeral` are explicit new scope operations. A valid OCP delegation is optional additional evidence for an ACL-authorized mutation; it never overrides the ACL. The old `/Safecloud/identity/intent` remains validation-only and still requires an owner delegation for non-owner validation.
- Every durable mutation uses the original OCP intent and exact payload hash, audience, session, actor, operation, nonce, expiry and expected version. Creation expects `null`; subsequent mutations expect the current integer version. Every successful mutation, including subscription/ACL changes, advances version. `Identity.execute` verifies signatures and live grant/session state, then calls a trusted synchronous executor. The store checks ACL and expected version inside `BEGIN IMMEDIATE`, writes state and unique `(sessionId,nonce)` journal row together, and commits. Failed transactions do not consume the nonce in memory. The journal retains original signed intent, payload, optional delegation and effective authority at commit. Never accept a validation receipt from a client as authority. Restart invalidates sessions; journal survives.
- Read content >=23, extra attributes >=25, message history >=35; post requires read messages and write >=20, subscribe requires read messages and write >=10, ephemeral send additionally requires write >=16, content edit requires write >=30, ACL management requires admin >=30. Only the owner can change public defaults/inheritance or remove a direct ACL row; managers may grant bounded read/write to other non-admin users, never grant admin or alter their own authority. Public admin is zero. Public write defaults apply only to authenticated scoped sessions. A zero direct row explicitly denies; `{ofUserId,remove:true}` removes a direct row and restores other policy. Direct decisions override public and inherited levels; capped inherited direct decisions override public defaults. Multiple inherited direct decisions intersect conservatively. Same-owner inheritance only, max 4 parents, 8 levels and 64 visits; prospective graph validated including descendants. Revoking a parent re-evaluates children. Anonymous access requires both explicit service opt-in and sufficient direct public read level; anonymous access has no write/admin/inheritance/subscriptions. Public data is public even if a particular authenticated user is denied.
- Socket.IO `/streams-v1` namespace uses WebSocket and bearer in handshake auth, exact Origin/Host, session `stream.read` + `stream.subscribe` scope, existing durable subscription and current ACL. No arbitrary room joins. Per-delivery recheck of session and ACL; mutation sweeps all sockets, periodic 500ms sweep handles logout/expiry. Ephemeral payload is <=4KiB canonical JSON, no actor/resource supplied by caller, non-persistent, send and receive independently checked. Notification delivery is best-effort/volatile; pull history by ordinal after reconnect. Already delivered bytes cannot be revoked. Subscription persists across session renewal but never overrides current ACL. Unsubscribe requires an existing subscription and signed expected version.
- SQLite `node:sqlite` WAL/FULL, private `local/secure-streams-v1/streams.sqlite` directory 0700 and DB 0600, separate from the legacy DB. Tables preserve core names/fields (`streams_stream`, `streams_message`, `streams_access`, `streams_subscription`) plus `streams_intent` and `meta`. No silent legacy migration. 256 streams, 8192 total journal entries, 32 messages per pull, 64KiB JSON body, 128 connected Streams sockets, 20 ephemeral sends/sec/socket, 96 HTTP requests/sec/service. Pilot stops accepting new mutations at journal capacity; no unsafe pruning. One process owns sessions and notifications; do not share the DB among multiple Jet processes. No raw SQL API. Milestone 8 will replace the persistence port with SafeDB, add schema/index/migration and compatibility tests.
- A separate persistent Ed25519 receipt key is stored in the private DB. `hash = SHA256(UTF8('safecloud:streams:message:v1:' + canonical(fields)))` where fields are the returned message excluding `hash` and `sig`; `sig` signs the 32 digest bytes. `prev_hash` links the preceding message digest; ordinal is per stream. The read response supplies `publicKeyHex` and `signatureProfile`. This is not the legacy delimiter-based JetKey wire signature, not an Intercloud certificate, and not proof of hidden business-rule validity. Pin the Jet receipt key independently if using it for verification. No automatic database rollback detection or encryption at rest; the Jet operator can see these application messages. Use authorized Client encryption for private data when required. Milestone 9 bridges signed intents to opaque commitments and finality; no plaintext is sent to Intercloud by this service.

## HTTP and SDK

All supported routes are under `/Streams` and `/action.php/Streams`. Responses use `{slots,timestamp}`. JSON mutations use `{intent,payload,grant}` (`grant:null` by default). `POST /stream` create; `PATCH /stream` update; `POST /message`, `/subscribe`, `/unsubscribe`, `/access`. Reads: `POST /read/stream`, `/read/messages`, `/read/access`; GET aliases `/stream`, `/messages`, `/message` (range), `/access`. Reads require `publisherId,streamName`; ranges also require integer `after,limit` (GET decimal strings). No arbitrary query, relations, participant enumeration, invite, role/label ACL, admin panel, legacy succession or epoch route in this gate.

Create payload: `{type,title,content,attributes,readLevel,writeLevel,adminLevel,inheritAccess}`. Update payload: `{title,content,attributes}` or `{readLevel,writeLevel,adminLevel,inheritAccess}`. Inheritance entries are `[publisherId,streamName,[readCap,writeCap,adminCap]]`. Access payload: `{ofUserId,readLevel,writeLevel,adminLevel}` or owner-only `{ofUserId,remove:true}`. Message payload: `{type,content,instructions}` (strings). Subscribe/unsubscribe: `{}`. Strict schemas reject extra fields. Application text is untrusted; render as text, not HTML.

Load `/js/ocp.js`, `/js/identity-protocol.js`, `/js/identity-client.js`, `/js/socket.io.min.js` on the trusted origin. Example with an already enrolled credential and scope:

```js
const session = await SafecloudIdentity.login(credentialId, scope);
const {stream} = await session.streams.read();
const joined = await session.streams.mutate('stream.subscribe', {}, stream.version);
const socket = session.streams.connect();
socket.on('Streams/message', m => console.log(m.byUserId, m.content));
socket.on('Streams/ephemeral', m => console.log(m.payload));
const posted = await session.streams.mutate('stream.message', {
  type: 'Streams/text', content: 'Hello', instructions: ''
}, joined.version);
const {messages} = await session.streams.messages(0, 32);
```

Concurrent changes can yield 409; reread and create a new signed intent for a deliberate retry. Do not blindly re-sign after a lost response; pull history first. The SDK can also `intent(...)` then `streams.execute(intent,payload,grant)` to preserve an exact signed request. No automatic reconnect/retry or full Q.Streams SDK parity yet.

## Upstream review and differences

The pinned Qbix Streams commit `70b2a3278eb30116d71e87550dbccc19953661da` was inspected through GitHub's file API: [numeric access levels and calculateAccess](https://github.com/Qbix/Streams/blob/70b2a3278eb30116d71e87550dbccc19953661da/classes/Streams.php#L96), [inheritAccess](https://github.com/Qbix/Streams/blob/70b2a3278eb30116d71e87550dbccc19953661da/classes/Streams/Stream.php#L1924). The pilot retains the numeric vocabulary and direct-source precedence; it deliberately restricts same-owner inheritance and intersects multiple inherited direct decisions rather than PHP's order-dependent first-direct behavior. Upstream also supports workspace publishers, labels, roles, permissions, invitations, closure and more. Those are not implemented here. The pinned Users and Streams nested Git submodule clone still failed with GitHub DNS resolution; static file inspection is not a full checkout or executable PHP/JS parity test. No upstream changes.

## Verification

`npm run test:secure-streams` runs store tests and actual two-profile Chromium WebAuthn/Socket.IO tests against an independent source Jet. `SAFECLOUD_NATIVE=1 node tests/roadmap/streams-browser.cjs` runs the same browser suite against the rebuilt Linux SEA. `npm run verify:turn9 -- --native` runs the selected regression suite and native build; set `SAFECLOUD_BUILD_NODE` to a Node 22 SEA-compatible executable. See `verification/turn-9/report.md` and `results.json` for actual outcomes. No production public deployment, hardware authenticator, cross-host transport, multi-process sessions, full Qbix parity, SafeDB migration, attestation, settlement, or release signing is claimed.
