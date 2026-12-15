# SafeScript in Safecloud 5

For a new application start with [SafeScript InterActivities](docs/activities.md), [publication and deployment](docs/applications.md) and [the runnable examples](docs/examples.md). These use reusable types, a content-addressed package, phase-specific authority, isolated jobs, signed journals, asynchronous events and explicit execution admission. Use [the compute guide](docs/compute-payments.md) for paid Activity calls and [provider trust](docs/provider-trust.md) for private deployments.

## Earlier Jet HTTP handlers

The following compatibility guide describes the earlier public Jet handler pilot. Its manifest, resource grants and payment hooks belong to that API. A legacy handler requires deliberate porting to participate in Activity replay, recovery and sponsorship.

[SafeScript](https://github.com/SafeScript/safescript) is a capability-oriented computational subset of JavaScript. It supports declarative capability headers, auto-awaited calls, resource guards, and debugging. Safecloud 5.0 removes arbitrary application WASM and standardizes on `.safe` handlers. Internal WASM libraries or content scanners are not affected.

## Execution roles

- **🌧️ Client:** authorized local computation over private data. Existing private data operations stay on the Client.
- **🛩️ Jet:** public application requests and public state. Never inject a user decryption key or private SafeDB capability. This guide covers the older public handler format.
- **💧 Drop:** encrypted storage and retrieval. App compute is not enabled on browser Drops.
- **Safebox:** future always-online authorized private execution host. A common SafeScript format is intended; do not assume the Jet runner is a confidential execution host.

## Manifest v2 (breaking)

```json
{
  "v": 2,
  "engine": "safescript",
  "name": "public-counter",
  "handlers": {
    "POST /increment": "sha256:<64 lowercase hex characters>",
    "GET /status": "sha256:<64 lowercase hex characters>"
  }
}
```

A CID in this pilot is the full SHA-256 digest of the exact UTF-8 object bytes, not the old shortened `bafy...` encoding. Every manifest and handler is verified against its CID before use. App objects are operator-provisioned under `local/apps/objects/<hex>`, and app state lives in `local/apps/state/<hex>.json`. These are public application objects, not user encrypted files. This is not yet a portable Drop-backed multi-Jet database. Do not run concurrent Jet processes writing the same app state directory.

```javascript
/**
 * @safescript 2.1
 * @env jet
 * @needs publicStore: PublicStore
 */
var n = publicStore.get("count") || 0;
publicStore.put("count", n + 1);
return { count: n + 1 };
```

The fixed capability vocabulary is `request: Request` (body(), params()), `publicStore: PublicStore` (get, put, delete), and `context: Context` (now returns a logical revision). Only explicitly declared capabilities are supplied. Unknown types and DOM, networking, keys and filesystem capabilities are rejected. App state is public. The follow-up adds a narrow OCP v1 signed invocation gate for approved handlers, with an operator-configured signer allowlist and replay state committed alongside the app state. This is not private storage or full delegated authorization. No raw caller claims are passed into the worker. See [App compute and authorization](docs/app-compute.md).

## Install an example

```sh
npm ci
npm run build:runtime
node examples/safescript/install.js local/apps
```

Merge the emitted config fragment into `local/app.json`. It explicitly approves the manifest and its public-write route. Start the Jet. Use `POST /Safecloud/app/<appCID>/increment` and `GET /Safecloud/app/<appCID>/status`; the response is a JSON `SafecloudEnvelope`. The same registered app is available via existing `Safecloud/app/execute`, `Safecloud/app/route`, `Safecloud/app/register` and `Safecloud/app/chain` Socket.IO events. A request to an unapproved app fails. No HTTP app publishing endpoint installs code automatically.

## Isolation and state

Node worker threads provide separate V8 isolates. Each invocation creates a VM context inside its isolate. JSON strings, not host objects or callbacks, are passed into the context. SafeScript handles language-level constraints; the host supplies only fixed local public-state facades. The outer host enforces a wall deadline, per-isolate heap limits, a global concurrency cap, request/output/state size limits and per-app serialization. It validates the returned JSON, commits state and receipt together by temp-file/fsync/rename, and discards the snapshot on errors. Receipts are signed with the Jet's EVM wallet using `signMessage` on the canonical JSON of the unsigned receipt. The receipt CID is SHA-256 of those unsigned bytes. Retains 128 recent receipts. A signed receipt is a claim by the Jet, not hardware attestation or proof of correct execution. Full deterministic replay (including all safe builtins), remote durability, concurrent multi-Jet writes, full delegated OCP and settlement are not established.

Worker/VM isolation does not replace an OS sandbox. Permissionless app uploads must remain disabled. Before expanding to untrusted multi-tenant workloads, use separate restricted processes or containers with no filesystem/network access and enforce CPU/RSS limits outside V8. Q.Sandbox/Q.Proxy may provide the common message-based capability transport for Clients, Drops and Safeboxes in future; the Jet candidate uses snapshot facades and does not need live host RPC. See the upstream [SafeScript repository](https://github.com/SafeScript/safescript) for authoring syntax and test suites.
