# Build a browser application

[Daybook](../web/room/index.html) is a complete two-user example. It has no custom application server. A local Jet serves static HTML, the passkey identity API, and the signed Streams API. Its [launcher](../examples/room/start.cjs) initializes a fresh SafeDB directory and enrolls public credentials offline. Room data is visible to this explicitly trusted Jet. For private data use the separate encrypted Client example below.

## Run Daybook on Linux

Use Node 22.21.1 with the pinned sources and `npm ci`, `npm ci --prefix upstream/intercloud`, `npm run build:runtime` and `npm run build:intercloud`. Choose an unused loopback port, a new private directory and two separate browser profiles on the same machine. Use a browser supporting WebAuthn, WebCrypto Ed25519, IndexedDB and Web Locks.

```sh
room_home="$HOME/.local/share/safecloud-daybook"
node examples/room/start.cjs "$room_home" 7731
```

1. Open the **full link** from the launcher in both profiles. The fragment pins the public Streams signing key. Use only the link from your own installation. Select Alice in one browser, Bob in the other, and choose **Create a passkey** in each. The two downloaded JSON files contain public enrollment information. Check the file and account names before adding credentials. Never accept a stranger's enrollment for an existing identity.
2. Stop the launcher with Ctrl+C. Restart it with the paths to the two files. The launcher refuses to replace an existing account or reuse one key.

```sh
node examples/room/start.cjs "$room_home" 7731 "$HOME/Downloads/alice.json" "$HOME/Downloads/bob.json"
```

3. Refresh Alice's page and sign in. The first login creates the private-by-default room. Choose **Manage access**, allow Bob to edit and chat, then sign in on Bob's page. Later starts need only the same directory and port. On a Jet restart sign in again. Reopen the same browser profile to recover its unsent edits.
4. Change the note or exchange a message. Disconnect a profile after loading the room, edit, reconnect, and compare both texts. Test read-only and removal through **Manage access**. Removing a grant blocks new data and writes. It cannot recall copies already received.

`npm run test:daybook` exercises the full UI including creation and download of two virtual passkeys' public enrollment files. `npm run test:sdk` and `npm run test:room` cover the API and offline paths. The `:native` variants launch the packaged Jet.

## Streams API

Load `js/ocp.js`, `js/identity-protocol.js`, `js/identity-client.js`, `socket.io.js` and `js/safecloud-sdk.js` in order from the trusted Jet origin. On localhost use the exact configured hostname and port. Passkeys require a secure context. Public proxy deployments are outside the tested loopback profile.

```js
const scope = {
  publisherId: 'alice',
  streamName: 'projects/morning',
  operations: ['stream.read', 'stream.subscribe', 'stream.message']
}
const room = await SafecloudSDK.login({credentialId, scope, receiptKey})
const stream = await room.read()
const live = await room.watch(messages => {
  for (const m of messages) renderText(m.byUserId, m.content)
})
await room.post({type: 'Streams/chat/message', content: 'Meet at ten?'})
const page = await room.query({limit: 8, byUserId: 'bob'})
const next = await room.query({cursor: page.cursor, limit: 8})
live.stop()
await room.logout()
```

The publishing principal is `publisherId`. The namespace-local resource is `streamName`. The authenticated author is `byUserId` and can differ from the publisher. A successful passkey challenge binds a non-exportable, short-lived browser signing key to the enrolled user, exact scope and origin. Mutations automatically sign the intended operation, actor, resource, payload digest, audience, nonce, expected version and expiry. Sessions are held in memory. Replace them after expiry or Jet restart. Keep unrelated apps off this origin since same-origin script can act during a live session.

* `room.create({type,title})` defaults to closed ACLs. `room.update(changes, version)` and `room.setAccess(rule, version)` require explicit compare-and-set versions. `room.access()` reads policy for managers. A session scope and an ACL are both required. An optional `room.delegate(targetSession,'stream.message',{seconds:30})` grant binds a delegate and cannot increase ACL permissions. Pass it to `room.post(message,{grant})`. The SDK limits the signed intent to the earliest of the requested expiry, the actor's session expiry and the grant expiry. The low-level `session.intent({...operation,grant})` API needs that same grant before signing. Submitting an existing signature never changes its expiry. `room.revokeGrant(grant)` revokes it.
* `room.watch(onBatch, {onStatus, onError, onEphemeral, onFinal})` joins and subscribes, then retrieves and verifies contiguous history. On reconnect it continues from the verified cursor. `live.stop()` stops this listener. Use `room.leave(version)` to leave the durable subscription. `live.ephemeral({typing:true})` is a best-effort live signal. A socket event alone cannot establish finality. See [witness proofs](stream-proofs.md).
* `query` checks at most 32 records per page. Optional `type` and `byUserId` filters run after verification. Follow `more` and the returned cursor even when a page matches zero rows. Each message contains the original signed intent and optional delegation. `SafecloudSDK.verifyMessage(message, room.resource, previousCursor)` checks the signature of the original session key and the pinned Jet receipt, payload, resource, author and hash chain. The identity/ACL authority remains trusted for the binding from session to person. A cursor anchors already observed history. It cannot detect withholding of a newer head.

### Collaborative text

Load `js/room-yjs.generated.js` and `js/room-client.js` after the SDK. The build produces the browser library from the same pinned Yjs version as the server. Use a stream of type `Safecloud/room`. Open with `await SafecloudRoom.open(room, {onText, onMessage, onStatus, onError})`. The result supports `setText`, `getText`, `send`, `flush`, `pending` and `close`. Notes converge using Yjs. Chat sends require connectivity.

The server validates the scoped text-only update format, dependencies, size and digest. Updates are capped at 6,000 bytes, documents at 32,768 UTF-16 code units and history at 512 updates per room. This small-room profile replays updates on admission. The browser retains up to 128 pending edits under a non-exportable AES-GCM key in IndexedDB. Reconnect verifies signed history first and submits still-missing edits with fresh authorization. Applications should expose unsent edits on authorization failure. Clearing site data discards them. The offline path applies to an already open room and unsent drafts across a fresh authorized login. A new sign-in requires the Jet.

## Private Client documents, objects and Activities

Only a separately approved private Client app can receive these vault grants. Try [Tally](applications.md) with a new directory and explicit approval. The bundled app uses `/_safe/socket.io.js`, `/_safe/client.js` and `/_safe/sdk.js` on its isolated site. In an active app the caller uses the following API.

```sh
demo=$(mktemp -d)
appctl() { node bin/client.js app "$1" --dir "$demo/app" --key-file "$demo/owner" "${@:2}"; }
appctl init --source examples/activities/counter --activity kitchen --type counter --actor alice --methods add --collections notes --objects yes
appctl open --actor alice --vault write
```

```js
const app = await SafecloudSDK.connectApp()
const notes = app.db.collection('notes')
const prior = await notes.get('friday')
await notes.set('friday', {title: 'Print proofs'}, prior.revision)
const page = await notes.list({after: '', limit: 8})
const file = await app.storage.put(new TextEncoder().encode('Sample'))
const bytes = await app.storage.get(file.cid)
const current = await app.read()
await app.invoke('add', {delta: 1}, current.version)
app.close()
```

Use Bash for `appctl`. Grant `--vault read` for read-only access or omit the option for no document or object access. The owner chooses collection names and object access at initialization. The grant is scoped to one actor, deployment, package and device. Private data is never delegated to the Jet. `app.db.commit([{collection,id,value,expected}, …])` commits up to eight version-checked writes atomically. Missing rows start at revision zero. Deleting with `remove(id, revision)` preserves a revision tombstone. The list cursor is the last ID. Each collection has 128 slots including tombstones and documents of at most 8 KiB. Each actor has up to 64 immutable objects of 32 KiB each, with explicit `storage.remove(cid)`. The browser verifies the digest on upload and download. These signed routes provide neither arbitrary SQL nor unrestricted filesystem access.
