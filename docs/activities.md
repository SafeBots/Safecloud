# SafeScript InterActivities

[Counter](../examples/activities/counter/) and [market](../examples/activities/market/) contain the exact SafeScript handlers used by the application suites. Install the pinned sources with `npm run deps:bootstrap` if your checkout lacks them. With Node from `.node-version`, run `npm ci`, `npm run build:runtime` and `npm run build:intercloud`. PHP 8.1+ is required for conformance checks.

```sh
npm run test:activities
npm run build:native
npm run test:activities:native
npm run bench:activities -- --native
```

## Make an Activity

Each manifest describes reusable types, their starting states and five handler CIDs per method. The manifest CID commits to the version, predecessor and all referenced file hashes. A named instance has independent state, authority and resource grants. This server-side example belongs inside a trusted Client that has already opened a dedicated encrypted database.

```js
const {Host, Policy, Package} = require('./classes/Safecloud/Activities');
const {publicKey} = require('./classes/Safecloud/DB/Signed');
async function add(db, serviceKey, aliceKey) {
  const host = new Host({key: serviceKey});
  try {
    const pack = Package.loadDirectory('examples/activities/counter');
    host.install(pack, pack.cid);
    const policy = host.deploy({
      activity: 'kitchen', type: 'counter', package: pack.cid,
      role: 'client', environment: 'device', trust: 'owner', visibility: 'private',
      grants: {alice: {key: publicKey(aliceKey), methods: ['add'], read: true}}
    }, db, {create: true});
    const request = Policy.request(aliceKey, policy, {
      actor: 'alice', method: 'add', expectedVersion: 0, input: {delta: 3}
    });
    return await host.invoke(request);
  } finally {
    await host.close();
  }
}
```

Use separate Ed25519 keys and keep each user's signer on their device. Signature verification binds the exact deployment, instance, package, actor, method, operation, expected version, input digest, nonce and expiry. The app never receives the key. During the lifetime of the authorization an identical retry returns the original receipt. A competing write at the same expected version fails. After expiration inspect the authorized journal before deciding whether to send another request.

## Execution

| Phase | SafeScript return | Available named snapshots |
|---|---|---|
| WHEN | true or a record of reads. False aborts. | context, input, state and explicitly authorized resources |
| VALIDATE | boolean | context, input, state, reads |
| PROPOSE | `{state: ..., result: ...}` | context, input, state, reads |
| REQUIRE | boolean | context, input, state, reads, proposal |
| Automatic commitment | Intercloud installs the proposed state on a temporary Activity | No application handler |
| EMIT | An array of `{channel, payload}` objects | context, input, post-commit state, reads, proposal |

Include the SafeScript 2.1 header with exact `@needs` declarations. Snapshots are read-only. The profile uses named properties, literals, simple constants, conditionals and integer arithmetic. No mutable input, arbitrary function call, ambient clock, network, key, file, DOM or runtime environment is injected. Logical time is the version. The host restricts source complexity, JSON sizes, worker memory, operation count and deadlines. Execution uses the upstream pinned SafeScript compiler and canonical Intercloud Runtime. Failures at any phase discard the staged Activity. The durable commit is one SafeDB transaction including journal, state, delivered-event identity and outbox.

Child processes have separate heaps and blank environments apart from platform basics and execution flags. Node permissions deny writes, child processes, native add-ons and worker threads. Source workers may read their own module and pinned compiler. Linux adds no-new-privileges, disabled core dumps, no regular file output and a file-descriptor limit. Each job uses a fresh VM context. The scheduler reserves 8 seconds by default for a new process to become ready. The host configures startup (up to 60 seconds) separately from each phase (default 2 seconds, maximum 10). The worker confirms the requested phase budget on startup. Each VM setup and evaluation has up to half this budget. SafeScript has a quarter, or 500 ms by default. After evaluation drains the promise callbacks, the worker reads the completed JSON string from an own data property. No additional script runs to retrieve it. The parent enforces the total across all steps, including the result transfer. The emulator lab requests a 45-second startup and 10-second phases. The same operation count, language and memory limits apply. Treat approved code and the OS isolation boundary as part of the trust model. Use a separate restricted service account and network policy for operators. This profile has no claim of audited hostile-code or hardware isolation.

A Jet serves bounded public state only under explicit admission. Generic Drop execution is denied. Use a Client for private state. An operator can register an encrypted database projection by primary key or a verified content object under a fixed name. The deployment and actor must both authorize the name. Only WHEN receives the materialized records. Authorized executors keep private replay inputs encrypted. Public replay and remote confidential execution have different trust requirements.

## Ordering, replay and recovery

The scheduler allows one outstanding change per Activity. A round-robin queue gives a ready instance one turn before requeuing it. It bounds the total pending jobs and the jobs per instance. A full queue responds with a retryable error. Independent Activities may run concurrently.

The [marketplace](../tests/activities/events-live.cjs) holds one stock unit pending a signed asynchronous debit. Delivery is at least once. The wallet atomically stores an event ID, statement and result with the change. A retry after losing the reply returns the same signed outcome, including after a restart. A timeout leaves the reservation pending. Only an authenticated refusal or authenticated expiry releases it. The sender commits the confirmation or compensation with the corresponding outbox completion. There is no cross-Activity transaction. Keep all participating keys and routes pinned. Outbox operators must continue retrying or investigate a stalled receiver.

`History.replay` needs trusted policy, pinned packages, the authorized journal and an independent latest head. It verifies original OCP authorizations, event binding, executor signatures, chain continuity and input/output roots and recomputes every transition. It never repeats a database query, external request or payment. [The PHP tool](../examples/activities/replay.php) takes an independently approved package, CID and phase trace. It compares phase values using the official PHP implementation. It is a CLI conformance tool for locally reviewed handlers. It does not verify the entire journal on its own.

A real cross-runtime probe found that `{}` became `[]` in PHP, emoji length was 2 in JS and 4 in PHP, and a string containing zero picked opposite branches. Portable handlers reject empty object expressions and outputs, property access to `length` and implicit truthiness in conditions. Avoid coercion, overflow and relying on untested language corners. Require conformance tests for each app. The pinned upstream projects have separate, broader test suites.

For a version upgrade install the next immutable package and send a signed `migrate` request with the exact previous version. A separate migration grant is required. Drain queued events before upgrading. Keep previous versions for replay. [The recovery suite](../tests/activities/recover-live.cjs) binds an encrypted DB checkpoint to the application head, fences the previous writer, verifies the certified pin and replays in an independent process before activating recovered data. Local commits between witnessed checkpoints are provisional under this policy. Witnessing certifies a published checkpoint, without vouching for a hidden computation or storage availability.
