# Identity exchange for Safecloud collaborators

Collaborators in Safecloud see each other's cursors and edits through Yjs, but have no way to exchange names, avatars, or other profile information. This spec describes how the existing Qbix Streams types carry identity between collaborators in an E2E encrypted, serverless way.

## Qbix stream types for identity

The Qbix Platform (github.com/Qbix/Streams) already defines stream types for every piece of user identity. Safecloud uses these types directly — no new types are invented.

| Stream name | Type | Content |
|---|---|---|
| `Streams/user/profile` | `Streams/user/profile` | Aggregate profile record |
| `Streams/user/icon` | `Streams/image` | Avatar/icon image (CID of the encrypted image in Safecloud) |
| `Streams/user/firstName` | `Streams/text/name` | First name |
| `Streams/user/lastName` | `Streams/text/name` | Last name |
| `Streams/user/username` | `Streams/text/name` | Display name / handle |
| `Streams/user/status` | `Streams/text/small` | Status message |
| `Streams/user/presence` | `Streams/enum/presence` | Online/away/offline |
| `Streams/user/xid/web3` | `Streams/xid/web3` | EVM address |
| `Streams/user/description` | `Streams/text/small` | Bio |
| `Streams/contacts` | `Streams/resource` | Contact list |

These streams are published by each user. The publisher is the user's Qbix userId. The stream name follows the Qbix convention: `Streams/user/firstName` is published at `{userId}/Streams/user/firstName`.

## How it works in Safecloud

In Safecloud's "serverless" mode, there is no central Qbix server managing streams. Instead, the Streams protocol runs over the same E2E encrypted channel used for Yjs document sync. The Jet relays encrypted messages but cannot read them.

### Establishing identity in a collaboration session

1. **User opens a shared document.** The collab editor connects to the Jet via WebSocket and joins the Yjs room for that document.

2. **Yjs awareness carries the user's public key.** When the user joins, their Yjs awareness state includes their Ed25519 public key (the same key used for signing OCP claims and chat messages).

3. **Stream subscription.** Each participant subscribes to the other participants' profile streams. The subscription request is an encrypted Streams message sent over the Yjs WebSocket channel — the Jet relays it to the target participant.

4. **Profile stream delivery.** The publishing participant's client responds with their profile stream contents: name, avatar CID, status, presence. These are standard Qbix Streams messages, encrypted with the shared document key (which all collaborators already have).

5. **Yjs awareness update.** Once a participant receives another's profile streams, they update their local Yjs awareness state with the display name and avatar. Cursors now show names and icons.

6. **Live updates.** When a participant changes their name or avatar, the stream update propagates to all subscribers through the same channel. Cursors update in real time.

### What the Jet sees

Nothing. The Jet relays encrypted WebSocket messages. The stream contents (name, avatar, status) are encrypted with the document's shared key. The Jet knows that two clients are connected to the same Yjs room and are exchanging messages, but cannot read the messages or the identity information.

### What if participants are offline?

Profile streams can be cached by the Jet as encrypted blobs (ordinary Safecloud chunks). When a new participant joins and an existing one is offline, the Jet serves the cached encrypted profile stream. The new participant decrypts it with the shared key and sees the offline participant's name and avatar.

This uses the same mechanism as chat message history — the Jet stores encrypted messages and replays them to new participants.

## Avatar storage

Avatars are stored as Safecloud archives. The `Streams/user/icon` stream's content field contains the CID of the encrypted avatar image. When a participant receives another's icon stream, they fetch the avatar by CID from the same Jet (or any Jet/Drop that has it).

The avatar is a standard Safecloud chunk — encrypted, content-addressed, deduplicated. If two users have the same avatar image, it stores once.

## Connecting Safecloud identity to Qbix Platform identity

When the Qbix Platform is available (the user is on a Qbix-powered site), the Safecloud identity streams are the same streams the Platform manages. No translation is needed — `Streams/user/firstName` on the Platform is `Streams/user/firstName` on Safecloud.

When the Qbix Platform is not available (pure Safecloud, no server), the client manages these streams locally. The user's profile is stored in their Safecloud archive alongside their documents and keys.

## Places integration

For location-aware collaboration (seeing where collaborators are, organizing by geography), Safecloud uses the stream types from github.com/Qbix/Places:

| Stream type | Use |
|---|---|
| `Places/location` | A collaborator's current location (opt-in, E2E encrypted) |
| `Places/area` | A geographic area for organizing content or Drops |
| `Places/nearby` | Nearby participants in a collaboration |

These are relevant for use cases like community-local Drops (a neighborhood storage pool) or location-aware file sharing.

## Chat as identity exchange channel

The E2E encrypted chat system (`ChatPrimitives.js`) uses bidirectional hash chains for forward secrecy and deniability. Chat is already the channel collaborators use to communicate. Profile exchange is a standard chat message type:

```json
{
  "type": "Streams/user/profile",
  "content": {
    "firstName": "Alice",
    "icon": "bafy...avatar-cid",
    "status": "Editing chapter 3",
    "presence": "online",
    "xid/web3": "0xAlice..."
  }
}
```

This is a regular Streams message with type `Streams/user/profile`. The chat system delivers it like any other message. Recipients update their local awareness state.

The profile message is sent once when joining a collaboration session, and again whenever the profile changes. It is not sent on every keystroke — only on explicit profile updates.
