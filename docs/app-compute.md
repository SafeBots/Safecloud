# Jet handler pilot

Use [Activity compute payments](compute-payments.md) and [Activity deployment](applications.md) for new applications, including sponsored operation. The notes here document the earlier Jet-only handler API.

## Status of this development snapshot

Implemented: signed invocation gate for explicitly configured, already operator-approved Jet handlers, a host-internal signed fixed-price quote API, and integer cumulative-watermark arithmetic. The standalone unit tests exercise real Ed25519 OCP signatures and budget arithmetic. The real pinned SafeScript runtime is unavailable in the development container; the new integration gate is included but did not run successfully. Paid handlers fail closed. No blockchain calls, real billing, permissionless execution, remote private operations or new network capabilities are enabled by these changes.

## Authorization is independent of payment

For the narrow Jet pilot, the operator can configure an approved app as follows (replace the illustrative CID/key):

```json
{
  "publicWrite": false,
  "writeHandlers": ["POST /update"],
  "authorizedHandlers": {
    "POST /update": ["<64 lowercase hex Ed25519 public key>"]
  },
  "computePrices": {"POST /paid": "1000000"}
}
```

This is a policy entry under `Safecloud.apps.allowedApps[appCid]`. A handler in `authorizedHandlers` requires a valid signed invocation even if publicWrite is true. Only handlers in writeHandlers can mutate state. The resulting state is still PUBLIC. Access-controlled execution does not imply encrypted or confidential state. Unknown apps still require approval. The existing public receipt-chain API remains public.

The new invocation profile reuses the repository's bundled `web/js/ocp.js` OCP v1 Ed25519 verifier (single hex signature; not the EIP-712 payment profile or a full delegated OCP v2 implementation). `ocp=1`, `iss=data:key/ed25519;hex,<public key>`, `sub=safecloud:app:invoke`, integer `nbf`, `exp` with a maximum lifetime of 300 seconds. `stm` contains exactly `appCid`, `handler`, `handlerCid`, `inputHash`, `jetId`, `nonce` (32 lowercase hex characters). The `inputHash` is SHA-256 of the runner's canonical JSON `{body,params}` after normalizing its request body; transport encodings must reproduce the same input. Sign via the existing OCP implementation; its top-level canonicalization is not the same as the runner's recursively sorted canonical JSON. Send the claim in the existing socket `claim` field or as unpadded base64url JSON in `X-Safecloud-Invocation` for HTTP. The host checks the configured signer and the exact scope before calling SafeScript. It never passes a raw claim or private key into the isolate.

The `(issuer,nonce)` replay commitment is persisted with the successful state update and receipt; failed invocations do not consume the nonce. Replay tracking is bounded to 256 live entries per app and fails closed on saturation. This assumes a single authoritative writer, a trustworthy host clock and durable storage, not globally coordinated replay protection. A retry after an accepted commit is rejected; result retrieval/idempotent retry is future work. Do not use this as a financial transaction or private-data system.

## Compute pricing: same rail as retrieval

The current retrieval system uses OCP Role B EIP-712 `Payment` envelopes and `OpenClaiming.paymentsExecute()`. The payer signs a cumulative `stm.max` watermark for a recipient hash and a line. The contract tracks `lines[payer][line].spent`; the recipient can redeem eligible remaining capacity in batches. The Safebux ERC-20 is unchanged. Compute should be another service paid over this rail, not a separate token or blockchain transaction per invocation.

Use a dedicated, explicitly budget-capped nonzero line per payer/Jet/token/chain/contract relationship. Never share it across unrelated payment streams: the contract's spent counter is keyed by payer and line, not by token or recipient. `max=0` and uncapped lines are not acceptable for metered compute. Explicitly opening a capped line still does not escrow funds: the payer must maintain balance and allowance. A signed payment token alone is not guaranteed settlement, particularly if other lines consume the same balance. Where a hard funding guarantee is needed, add an actual funded escrow or pay in advance. Fail closed on missing or unavailable payment validation, rather than inheriting the retrieval check's RPC-unavailable fallback.

### Initial pricing

Prefer a fixed tariff per successfully accepted bounded invocation, with the Jet advertising limits. No billing by app-reported CPU time or self-reported operations. The existing SafeScript guard and worker wall deadline are execution constraints, not a verified meter. A later schedule can offer larger compute classes and add measured CPU/RSS, storage reads/writes, egress and explicitly priced API calls, with measurements taken outside the app. Public deterministic read-only results can be cacheable if their code/input/state-root match; side-effecting calls must not be cached as if they were reads.

`SafeScriptRunner.quoteByName(appCid, handler, opts)` returns a signed quote with exact handler CID, input hash, Jet identity, runtime revision, fixed integer `priceWei`, expiration, nonce and configured execution limits. The quote is a host-internal API, not yet an HTTP/x402 endpoint or a funded reservation. For positive prices it explicitly says settlement is `unavailable`, and the execution path rejects the handler rather than charging or giving it away. Free existing handlers behave as before. A quote is not an authorization or proof of performance.

### Intended execution flow (not yet wired)

1. Client discovers eligible compute providers, obtains a signed quote, chooses the provider, and verifies the quote and app version. Sponsor may pay for a user, just like sponsored video retrieval. The caller's invocation grant is separate from the payer's payment authority.
2. Payer opens a capped line and checks real balance, allowance, chain, rail, recipient, line cap and current spent. Client keeps the highest watermark it has ever signed and tracks outstanding accepted jobs durably. Jet enforces per-payer resource admission and a small unpaid exposure window. Reservations on either end are bookkeeping, not on-chain escrow.
3. Jet runs a bounded handler and returns result plus signed receipt. Bind a paid receipt to the quote CID, unique request ID, payer/channel, price, code/input/output commitments and state transition. The app cannot set its own price or ask for unrestricted funds.
4. For an accepted read-only result, payer advances the watermark by the quoted price and sends an EIP-712 payment. `ComputePayments.advance` implements only the integer arithmetic, not signature verification, persistence, acceptance, deduplication or settlement. The live integration must validate the quote and receipt, persist acceptance idempotently, and reject stale/conflicting quotes. No payment is issued for a rejected result in this model. A provider may require a capped prepaid budget instead, particularly for expensive jobs or untrusted callers.
5. Jet retains the highest valid payable watermark per exact dedicated line and redeems only the outstanding difference from confirmed spent, batch-settling via the existing rail. Recheck funds and actual chain state. Do not sum watermarks. Claims must be final and consistent across restart, retries and concurrent requests. No fake earnings from quoted amounts.

Illustration: price 10 base units, confirmed spent 20, prior signed max 50, capped budget 90. Accept one invocation: sign max=60, total outstanding=40. If Jet settles all 40, spent=60; next accepted job advances max to 70. Never reset max to spent or increment twice for the same invocation. For paid mutations, implement a durable prepare/commit protocol and define who pays for committed changes before enabling them. A signed result does not by itself prove computation correctness or fair exchange; user replay, independent corroboration or attested execution can improve assurance. Failed or timed-out jobs need a quoted cancellation policy; initial success-only pricing leaves their cost with the provider. Payment cannot override a failed policy check.

## Implementation roadmap for portable SafeScript applications

| Stage | Capability | Required design and release gate |
|---|---|---|
| 1 | OCP invocation policy and compute quotes | Narrow approved Jet gate (this snapshot); test actual runtime, transport and restart; add full delegated authorization, revocation, durable acceptance and paid settlement separately. |
| 2 | Distributed SafeDB | Expose scoped table/query/transaction capabilities, not unrestricted host database access. Store encrypted private records only via authorized Clients/Safeboxes. Commit signed roots and immutable snapshots to Safecloud; use a designated writer per state namespace with epoch fencing, compare-and-swap version checks, verified checkpoints and explicit recovery. Drops store blobs, not authoritative mutable DB state. Multi-Jet concurrent writes require agreement or application-specific conflict handling, not mere gossip. |
| 3 | Client apps | Same content-addressed manifest, separate private capability adapter, user consent and per-app local scope, isolated execution and key handles. No private key material in scripts; no access to all local files. Verify app identity, data grant, results and revocation; test browser and native Client paths. |
| 4 | Safebox apps | Attested adapter executing the same manifest in an authorized environment. Verify measurement, freshness, provider identity and policy before releasing scoped data access. Bind receipt to execution identity and policy; test attestation, key release and failure cases. |
| 5 | External services | Expose named provider/operation capabilities, explicitly granted and bounded by destination, operation, payload and cost. Use trusted host adapters with approved service endpoints, no arbitrary shell, raw network or secrets in scripts. Keep API calls and external mutations out of deterministic replay; journal approved responses and use idempotency controls for side effects. |
| 6 | Permissionless publication/deployment | Anyone can submit content-addressed app manifests subject to quotas and policy; publishing bytes never implies execution permission. Public execution needs independent OS-enforced containment, resource admission, capability verification, audit, moderation and economic abuse controls. The current worker/VM alone does not meet that bar. |

Retain SafeScript as the authoring language across roles. The environment-specific capability adapter determines what the same app can access. Public Jets remain key-free with public state only. Private compute is local or on explicitly authorized, verified confidential hosts. A public payment never entitles a caller to private data or unrestricted compute.
