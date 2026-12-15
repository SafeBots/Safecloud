# Use Editors with signed Safecloud 5 Streams

[Safecloud5YjsProvider.js](Safecloud5YjsProvider.js) connects a browser `Y.Doc` to an encrypted, dedicated Stream. Its optional binding supports the pinned Qbix Editors document tool. It leaves the stock provider untouched. [A separate example](round.js) demonstrates how two editors might approve one document state under a shared rule.

## Connect a document

1. Set up the trusted loopback Jet with identity, Secure Streams and SafeDB. Follow the [browser SDK guide](../../docs/browser-sdk.md#streams-api) to enroll passkeys, pin the Jet receipt key and sign in. Use the same publisher and stream name in each session. A writer needs `stream.read`, `stream.subscribe` and `stream.message`. A reader needs `stream.read`.
2. The publisher creates a **dedicated** Stream once with `await room.create({type:'Safecloud/docs/document', title:'Review'})`. Give each editor read level 35 and write level 20. Use write level 0 for readers. Creation and access changes need the corresponding publisher permissions. Keep public metadata such as the title nonsensitive.
3. On the trusted host page load the SDK dependencies, `js/room-yjs.generated.js` and your copy of `Safecloud5YjsProvider.js`. The example file is separate from the Jet's default web assets. Give authorized readers and writers the same application-provisioned, non-exportable AES-256-GCM document key with encrypt and decrypt usages. Never put a key in a URL, public script or Stream.
4. Connect before editing. For a signed-in SDK session named `room` and a `CryptoKey` named `key`, a minimal integration looks like this.

```js
const doc = new Y.Doc()
const provider = new Safecloud5YjsProvider(doc, {
  room, ...Safecloud5YjsProvider.aesGcm(key)
})
provider.on('error', error => console.error('Document stopped', error))
provider.on('unconfirmed', () => console.warn('Save has no signed receipt yet'))
provider.connect()
await provider.ready
doc.getText('notes').insert(0, 'A private line')
await provider.flush()
```

For the [pinned Editors host](https://github.com/Qbix/Editors/blob/8d3b5aa788894961370c35ef55c36d4f27810930/web/js/tools/document.js#L245-L286), use a dedicated page without the old provider script. Bind the signed room once, then call the existing tool. This is an alternative to constructing the provider directly.

```js
const readOnly = tool.state.readOnly === true
window.SafecloudYjsProvider = Safecloud5YjsProvider.forRoom(room, {readOnly})
tool.connectStream({
  jetUrl: location.origin,
  publisherId: room.resource.publisherId,
  streamName: room.resource.streamName,
  ...Safecloud5YjsProvider.aesGcm(key)
})
const provider = tool.provider()
provider.on('error', error => console.error('Document stopped', error))
await provider.ready
const doc = provider.ydoc
```

Use one bound room per page, or construct providers directly for multiple documents. Connect your editor engine to the host `Y.Doc`. The provider does not translate OnlyOffice operations, attach a sandbox or expose cursors and awareness. A read-only host must also disable editing in the UI.

## Delivery and limits

- `connect()` returns the provider. Await `ready` for initial verified history. `on('synced', fn)` fires after catch-up and subsequent verified batches. `off` removes a handler. Use `sync()` to fetch missing history on demand. A writer uses `room.watch` with a verified cursor. Explicit `readOnly:true` uses authenticated `room.query` every 15 seconds and never subscribes or posts.
- Local changes batch briefly. `pending` counts queued updates. `flush()` waits for signed append receipts or matching verified history. `on('confirmed', fn)` receives the ordinal and hash. A receipt records local acceptance. Intercloud finality requires a separate proof. When several callers flush the same edit, they share one attempt. A missing receipt rejects each waiting call and emits one `unconfirmed` event. A later explicit flush rechecks signed history without resending the edit. Preserve the draft until the application can resolve the missing confirmation.
- `disconnect()` pauses transport and retains the in-memory queue. Reconnect with `connect()` and await the new `ready`. After a Jet restart or expired session, sign in again and attach a fresh `Y.Doc` to replay confirmed history. Flush before `destroy()` or tool teardown. Destroying the provider, destroying the document or closing the page discards unsent drafts.
- Permission denial, a malformed record or an invalid encryption hook stops the provider. A local Yjs transaction may already have changed the document when an error occurs. Disable editing, preserve any local work separately and reopen a fresh copy. There is no automatic change of mode or credentials.
- Both hooks receive a `Uint8Array` and an immutable context binding the profile, document, Jet audience, receipt key, author and random update ID. The built-in hooks authenticate that context and return a 12-byte nonce, ciphertext and 16-byte tag. The provider verifies a local encryption round trip before posting. Applications supplying custom hooks are responsible for their cryptographic behavior.
- The wire type is `Safecloud/docs/yjs-encrypted/v1` with a Base64 envelope in `content` and the update ID in `instructions`. Each Yjs update must fit 6,116 bytes before encryption. The queue holds at most 128 entries. No plaintext mode or legacy CID conversion is provided.

## Run the compatibility trial

Use a complete Safecloud 5 checkout with Node.js 22.21.1 and the dependencies in [BUILDING.md](../../BUILDING.md). From the repository root, prepare a fresh checkout as follows. Skip any build steps already completed for this revision.

```sh
npm ci
npm ci --prefix upstream/intercloud
npm run deps:verify
npm run build:runtime
npm run build:intercloud
npx --no-install playwright install chromium
node examples/editors/trial.cjs
```

For a packaged Linux Jet, follow the [native build instructions](../../BUILDING.md), then run `node examples/editors/trial.cjs --native`. A separate optional fixture exercises the actual pinned document tool's `connectStream`, `provider` and `teardown` methods with a small Q.Tool registration shim. Point to an existing checkout of Editors revision `8d3b5aa788894961370c35ef55c36d4f27810930`.

```sh
node examples/editors/trial.cjs --editors-tool=/path/to/Editors/web/js/tools/document.js
```

No external account, public Jet, wallet, Platform installation or Office assets are required. The two tests start disposable loopback Jets. Each uses two Chromium profiles with virtual passkeys. Expect 15 `PASS` lines and exit status zero. Node 22 can print an experimental SQLite warning.

**The [policy trial](trial.cjs)** checks the stock provider files against the pinned version. Its incompatible history request returns HTTP 400, the unsigned append returns HTTP 401 and the Stream stays empty. The two browsers then use separate Ed25519 keys, a shared document key and a common policy. Each may insert 1–24 uppercase letters. Both reject a signed encrypted lowercase edit, replay accepted edits in reverse order and require two distinct signatures on the same checkpoint. A conflicting proposal halts approval. The Jet rejects another write after an access change.

**The [provider trial](provider-live.cjs)** checks encrypted live edits, independent insertions, Y.Text deletion, Y.Map updates, no echo, network interruption, response loss, Jet restart, two pages of signed history, invalid hooks, wrong keys and read-only enforcement. The controller supplies an ephemeral document key. A production app must distribute keys over an independently authenticated channel and decide which code, author identities and changes to trust. See [Editors integration and trust](../../docs/editors-integration.md).
