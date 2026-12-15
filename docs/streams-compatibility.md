# Which parts of Qbix Streams run on a Jet?

**A standalone Safecloud 5 Jet supports the core message log and a signed subscription API. It cannot replace an unchanged Qbix Streams installation.** The original [Tier 1 code](../classes/Safecloud/Streams.js#L1-L39) called the subset an append-only log, subscriptions and notifications. The [current Jet](../bin/jet.js#L254-L258) can mount [Secure Streams](../classes/Safecloud/Streams/SecureService.js) on a trusted loopback listener with identity enabled. The older standalone SQLite listener is inactive. A Platform app can continue to use the actual PHP and Node.js plugins.

## Choose an interface

| Application | Use today | Boundary |
|---|---|---|
| Existing Platform site with Q.Streams, roles, message hooks and notifications | Qbix Streams with its PHP and Node.js services | Keep its subscription and notification state together. Installing Safecloud as another plugin does not translate calls from Q.Streams. |
| Standalone private application on a trusted Client or Jet | [Signed browser SDK](browser-sdk.md) | Pin the service receipt key and enroll each user. The service authenticates reads and requires signed durable mutations. This is an opt-in, scoped service. |
| Editors using the Yjs document path | [Opt-in provider example](../examples/editors/README.md) | Connect a Y.Doc to the signed SDK with explicit encryption and decryption hooks. The example has message size and key-management limits. It does not replace Office operations, cursors or lock handling. |
| A Stream requiring independent evidence of history | [SafeDB and the Intercloud bridge](stream-proofs.md) | Voters see commitments. Clients must check certificates, openings and freshness. Ordering and permission to publish are separate decisions. |

## What is missing for Tier 1 compatibility?

The [PHP operation table](streams-php.md) and [Node.js and browser table](streams-node.md) compare Qbix with both Jet implementations and link to the relevant source. They use the pinned Streams revision `70b2a3278eb30116d71e87550dbccc19953661da` and compare the reviewed methods with [the public revision](https://github.com/Qbix/Streams/tree/f398d3eec7f26f44240563a9e70e242b92f9581e).

| Behavior | Signed Jet today | Remaining work for Q.Streams |
|---|---|---|
| Stream metadata and authorization | Exact publisher and name, versioned edits, read/write/admin levels, individual grants and bounded inheritance | Translate field selection and slot requests. Define the supported role, template, contact, inheritance and closed-stream rules. |
| Message history | Ordered arrays, at most 32 rows per request, signed receipts, contiguous cursor verification and local type/author filtering | Add ordinal and min/max ranges, ordering, aliases, totals, extras and ordinal-keyed slots without breaking verified history. |
| Posting | Scoped actor, exact operation, signed payload and expected version. A committed post increments the message count. | Preserve per-type allowlists and validation hooks. Specify how transforms, rejection, auto-subscription and system events affect signed ordinals. |
| Membership | Joining for live delivery creates a durable subscription. A user can stop a socket and retain it. A signed leave removes it. | Model observer, participant, subscriber and channel preferences separately. Return the expected participant object. |
| Live delivery | `/streams-v1` socket for one scoped subscription, `Streams/message` hints, history replay, transient `Streams/ephemeral`, optional `Streams/final` | Support `/Q` observe, neglect and check, Q post fields and extras, audience selection and deduplication. |
| Notifications | Connected readers receive updates. Reconnecting readers repair gaps from history. | Use Platform handlers or implement filtered, consented offline channels with retries and delivery accounting. |
| Key and identity | The caller pins the receipt public key independently. Session identity determines `byUserId`. | Keep the signed boundary. Clients using anonymous headers, a caller-provided author or an unpinned `/epoch` assumption require migration. |

### Reproduce the boundary

Build the [browser runtime and Jet](../BUILDING.md), install Playwright Chromium and run the following from the repository root.

```sh
node tests/roadmap/streams-tier1.cjs
node tests/roadmap/streams-tier1.cjs --native
node examples/editors/trial.cjs
```

The [two-browser test](../tests/roadmap/streams-tier1.cjs) creates a private stream, grants Bob access, and posts one message. At this point the Stream version is 3 and the message ordinal is 1. Posting alone leaves Bob unsubscribed. Two signed subscriptions advance the version to 5 while the count remains 1. A transient cursor changes neither number. The test restarts the Jet, resumes from a verified cursor, checks both pages, and confirms that leaving ends delivery without deleting read access.

The same test prints the results of old read formats sent without a session to both HTTP prefixes. In this profile, an ordinal, min/max or `ascending` request returned 400 during input validation. A well-formed private page without a session returned 401. The old epoch endpoint returned 404. The [Editors trial](../examples/editors/trial.cjs) also exercises the actual older provider and its unsigned append. These are local compatibility checks. End-to-end behavior of an installed Platform with its database and notification providers requires a separate test.

## Decide who enforces the rules

A familiar deployment uses a trusted Jet for access, per-operation policy, ordering and rules over content it can read. If the Jet serves JavaScript as well, users trust that code with any plaintext opened there. Sensitive applications should obtain a trusted Client independently. A [Safebox](provider-trust.md) can bind key release to approved measured code and a particular session if its attestation, configuration, freshness and rollback checks pass. Live Nitro acceptance remains open. A workload that receives only ciphertext can still validate visible roles, sizes and signatures.

A [witnessed Stream](stream-proofs.md) adds an independently verifiable history. Each configured Stream binds to one Activity. The two-phase certificate uses more than two thirds of the eligible roster in each phase. With four voters, three must prepare and three confirm. Conflicting final histories for one pinned Activity and slot are excluded under the protocol's honest-quorum, durable voting and roster-transition assumptions. A provisional update can still stall. A server can omit data or offer an old valid prefix. A client needs a trusted genesis, a recent independent tip and access to the underlying messages.

### Proposed policy for private publishing and explicit branches

These are design choices for an application. The current service has no general fork endpoint or configurable M-of-N policy engine.

1. Keep drafts interactive. Use Yjs to converge on edits. Use separate documents or subdocuments and keys for sections with different readers. Cryptographic delegation derives secrets from the parent and **label**. [The Q implementation](https://github.com/Qbix/Platform/blob/2157bd4e302d4f5864be14d34e553b96f43e867f/platform/plugins/Q/web/js/methods/Q/Crypto/delegate.js#L53-L131) signs `context` separately. Varying context alone does not derive a new secret. Separate document, section and key epoch in the key tree. Rotate keys for future updates when membership changes.
2. Require approval for decisions such as publishing or changing roles. Each authorized reader validates the content and rules within their scope. For example, require a finance signature for the budget, a legal signature for terms, then two of three named publishers for release. A signer who cannot see a section can attest to a commitment or the required endorsements. They cannot validate its hidden words.
3. Bind each signature to an unambiguous decision including the Activity, parent certified head, proposed transition, content commitment, policy version, operation, scope and key epoch. Verify distinct authorized signers and the required thresholds. The [example](../examples/editors/round.js) demonstrates two signers for one limited text rule. A simple two-of-three rule alone cannot prevent conflicting decisions if the one overlapping signer approves both. Track previous decisions durably and require finality on the common history.
4. To create an explicit branch, authorize a parent event containing the certified base, a unique child Activity ID, initial state commitment, child policy and initial roster. Finalize the event on the parent, then anchor the child's genesis to its proof. Give the child separate keys. Readers keep the parent's identity and history unless they deliberately follow the child. Do not silently replace the parent's trust anchor.

This split keeps synchronous edits responsive while publication can wait for the required human approvals and an independent ordering certificate.
