# Groups, nicknames and the sharing spectrum

Safecloud uses one storage and encryption layer for everything. The difference between a private backup and a published dataset is who holds the decryption key. Every folder sits somewhere on this spectrum:

| Mode | Audience | Encryption | Payment |
|------|----------|-----------|---------|
| **Backup** | You | Full (your key) | You pay Drops |
| **Sync** | Your devices | Full (shared device key) | You pay Drops |
| **Collaborate** | Invited participants | Epoch key (deniable) | Owner, shared fund, or participants |
| **Community** | Paying members | Rotating community key | Membership in Safebux (recurring) |
| **Publish** | Anyone | None or licensed | Per-item or free; author pays Drops from revenue |

A folder can move along the spectrum. You back up a project, sync it to your phone, share it with collaborators as a group, gate it behind a paid community membership, then publish the finished work openly. The underlying CIDs stay the same — only the access scope changes.

## Community

A Community is a gated content library between Collaborate and Publish. The author creates a community manifest signed with their pseudonymous Ed25519 key and sets a membership price in Safebux. Membership can also be free (price = 0).

Members join by signing an OCP payment claim for the first billing period. The author distributes a rotating community key to anyone with a valid membership token. Content published to the community is encrypted to this key. When the key rotates (on the billing cycle), lapsed members lose access to new content. Files and documents already cached locally during active membership remain readable. Video is the exception: players stream chunks to page memory and discard them when the session ends, so video content requires active membership each time it is watched. This aligns with the existing PayPerMinute model where viewers pay per minute of streamed playback.

The author sets a discount (0% to 100%) on individual items within the community. At 100%, everything is included with membership. At 0%, membership grants access to browse and purchase items at full price — a warehouse-club model.

Community manifests are gossiped across Jets alongside public manifests. The author builds a pseudonymous reputation tied to their signing key: same key signs all publications, so followers track the author's output over time without knowing their real identity.

### Content manifest

Published and community content shares the same manifest format:

```json
{
  "type": "safecloud:manifest",
  "title": "Dataset name",
  "category": "dataset",
  "tags": ["genomics", "open-access"],
  "author": "ed25519:a3f2c8...",
  "version": 1,
  "files": [
    { "path": "data.csv", "cid": "abc123", "size": 548000000 },
    { "path": "README.md", "cid": "def456", "size": 1200 }
  ],
  "license": "cc-by-4.0",
  "community": null,
  "price": 0,
  "published": 1735624800
}
```

For community content, `community` holds the community ID and `price` is the per-item price (after membership discount). The manifest is signed with OCP as a `safecloud:content-manifest` claim.

## Groups

A group is a chat channel attached to a shared folder. Creating a group is the same as setting up a synced folder, except the other end is another person's client instead of your own second device.

### Folder structure

```
~/Safecloud/groups/
  <group-title>-<unix-seconds>/
    .safecloud/
      group.json         ← id, roles, epoch, retention settings
      members.json       ← participant list with nicknames
    chat/                ← message DAG (ChatPrimitives)
    files/
      attachments/       ← files shared in chat
    docs/                ← Yjs collaborative documents
```

The creation timestamp in the folder name avoids collisions across participants. If the group is renamed, only the part before the timestamp changes. All participants receive the rename as an encrypted control message and rename their local folder.

### Roles (Telegram model)

Groups use a two-tier hierarchy enforced by ephemeral session keys:

| Role | Invite | Remove | Rename | Set retention | Promote/Demote |
|------|--------|--------|--------|---------------|----------------|
| **Owner** | ✓ | Anyone | ✓ | ✓ | ✓ |
| **Admin** | ✓ | Members | ✓ | ✓ | — |
| **Member** | — | — | — | — | — |

The owner is the person who created the group. They hold the root key that derived the shared secret. Admins are promoted by the owner. Members can chat, upload files, edit shared documents, set their own nickname, and leave.

Role changes are signed control messages on the encrypted channel. Each client validates that the sender has the required role. A client that sends unauthorized role changes is ignored by other clients.

### Payment and storage

Group storage uses the same CID payment mechanism as any other Safecloud content. Drops don't know a CID belongs to a group — they see encrypted chunks with someone paying to keep them pinned.

The owner can fund the group's storage through the existing `StoragePool.sol` contract, allocating Safebux to the group's CIDs. Participants can contribute to the same pool. Without payment, free-tier storage rules apply and content can be evicted.

## Contacts

Safecloud already backs up the user's entire computer, including files far more sensitive than a contact list. The OS contacts are just another backed-up resource. The desktop client reads them (with the user's permission) and displays them in the invite flow.

### macOS

The desktop client reads contacts via the Contacts framework or directly from `~/Library/Application Support/AddressBook/`. macOS prompts for Contacts access on first use. The backed-up copy in the user's encrypted Safecloud archive is also available.

### Windows

The desktop client reads contacts via the Windows Contacts API (WinRT `Windows.ApplicationModel.Contacts`). On older Windows versions, the client reads from `%LOCALAPPDATA%\Microsoft\Windows\Contacts\` (`.contact` XML files). The backed-up copy is also available.

### Browser

The browser client has no OS contact access. It shows the user's Safecloud contact list (the synced encrypted archive) and a text field for manual entry.

## Invite flow

1. The client shows the user's contacts (OS + Safecloud contact list, deduplicated). The user picks one or more contacts, or types a phone number or email.

2. For each invitee, the client generates a one-time pairing link and a HashChain bootstrap package encrypted to the recipient's public key.

3. The client opens the native messaging app with the invite link pre-filled:

   **Phone**: `sms:+15551234567?body=Join%20my%20Safecloud%20group%3A%20https%3A...` — opens Messages on iOS/macOS, the default SMS app on Android, Phone Link on Windows.

   **Email**: `mailto:alice@example.com?subject=Safecloud%20group&body=...` — opens the default mail client.

   **Mobile**: `navigator.share()` where available, with `sms:` and `mailto:` as fallbacks.

   **Neither**: copies the link to clipboard with a toast.

   The `sms:` and `mailto:` schemes are handled natively on every platform. No AppleScript or platform-specific scripting.

4. The first time the user invites a contact, the client asks for a **nickname** to share with the group. The text field is pre-filled with the contact's `givenName` and selected (`input.select()`) so the user can accept it or type over it. Names like "Sally" tend to stay. Names like "Mom" get changed.

5. The nickname is broadcast over the E2E encrypted channel. The contact's full name stays in the inviter's private contact list.

## Nickname mechanics

### What each participant sees

| Participant | What they see for the invitee |
|---|---|
| Inviter | The nickname they chose at invite time |
| The invitee | The nickname (they can override it) |
| Other participants | The nickname as broadcast, or "User N" if no label arrived |

Each participant can override any nickname locally. Local overrides are not broadcast.

### Conflict resolution

Multiple people can label the same participant. Display priority:

1. The participant's own confirmed label (they saw it and accepted or changed it)
2. The inviter's label (the person who generated the invite link)
3. Any other participant's label (first received)
4. "User N" (auto-assigned by join order)

### Per-group scope

Nicknames exist only within one group. The participant ID is derived from their ephemeral session key, which changes with every session. The same person in two groups has two different session key hashes. Only the inviter's client links them via the contact record.

### Returning participants

When a known contact joins a new group, the client recognizes them by their pairing key and suggests the same nickname from last time. The user confirms or changes it.

## Chat protocol (GroupChat API)

The chat is a pluggable protocol. The reference client is the Groups tab in the Safecloud console. Any client (CLI, IRC bridge, bot) can implement against the same API.

### Encryption

Messages are encrypted with per-message keys derived from bidirectional hash chains (`HashChain.js`):

- Forward chain: `F[i+1] = SHA-256(F[i])` — forward secrecy
- Backward chain: `B[i] = SHA-256(B[i+1])` — backward secrecy
- Per-message key: `HKDF(F[k] || B[k], conversationId, senderId)`

### Ephemeral session keys

Each participant generates a fresh Ed25519 keypair when they join a session. They announce the public key over the encrypted channel. Messages are signed with the session key, giving live attribution without persistent identity.

After the session ends, the signing key is discarded. After an epoch rotation (triggered by removing a participant), the old epoch's forward seed is published, making old ciphertexts forgeable by anyone — the same deniability property as OTR's key reveal.

### Message format

Messages use `ChatPrimitives.messageEnvelope()` with DAG threading (each message references its parent CIDs). No `senderHint` field is needed — the session key maps to the participant's nickname.

### Attachments

Files shared in chat are stored in the group's `files/attachments/` folder. Each attachment has a type classification (image, audio, video, document, archive, code) that determines how the client renders it:

- **Images**: inline preview, click to view fullscreen
- **Audio**: inline player with controls
- **Video**: thumbnail with play overlay, click for fullscreen playback
- **Other files**: file-type icon + name chip, click to open

Each participant has a global attachment size limit (default: no limit). Attachments that exceed the recipient's limit show a placeholder. Tapping the placeholder asks the user to confirm and pulls the file on demand from a neighbor.

### Retention policy

The owner or an admin can set a retention period. Messages and attachments older than N days are deleted from every participant's client. The minimum is 24 hours — the owner cannot suddenly delete everyone's data.

Setting `retentionDays: 0` (the default) keeps everything forever.

Retention changes are broadcast as system messages — JSON control messages that clients render as banners or push notifications.

### System messages

System messages are structured JSON notifications sent over the encrypted channel. Types include: `retention-changed`, `participant-joined`, `participant-left`, `epoch-rotated`, `group-renamed`. Clients render these as centered banners in the chat stream and can surface them as push notifications.

## Contact records

Each contact in the user's encrypted Safecloud archive:

```json
{
  "label": "Sally Chen",
  "givenName": "Sally",
  "pairingKeys": ["sha256(key1)", "sha256(key2)"],
  "phone": "+15551234567",
  "email": "sally@example.com",
  "lastInvited": 1735600000,
  "lastNickname": "Sally",
  "notes": "Acme Corp, legal team"
}
```

The `pairingKeys` array lets the client recognize when the same contact pairs again from a new device. Contacts imported from the OS are merged by phone number and email. The encrypted archive is the canonical store.

## Deniability

A screenshot of a group session shows nicknames next to messages. It does not reveal who assigned each nickname. The inviter could have typed it, the participant could have typed it, or any other participant could have set it. The client does not record nickname provenance.

Chat messages are signed with ephemeral session keys, not persistent identity keys. After the session, the signing keys are destroyed. After an epoch rotation, the old epoch key is published. At that point, anyone could construct a valid ciphertext for any old message, and anyone could forge a signature under the revealed session key. The transcript is internally consistent (the DAG is intact) but externally unprovable.

In a two-party chat, deniability follows from the shared MAC key: either party could have constructed any message. In an N-party group, deniability follows from the shared epoch key (any holder could have produced any ciphertext) combined with ephemeral session keys (the signing key is gone after the session and revealed after epoch rotation).

The remaining exposure: during a live session, N-1 participants could collude to attribute a statement to the Nth person based on their memory. This is witness testimony, not cryptographic proof — equivalent to any in-person conversation.

## Implementation notes

The Yjs awareness channel carries the participant's cursor position and label:

```json
{
  "cursor": { "anchor": 42, "head": 42 },
  "selection": null,
  "label": "Sally"
}
```

The `label` field is optional. When absent, the client displays "User N." The Jet's WebSocket relay passes awareness updates as opaque encrypted blobs. The Jet never sees plaintext, group names, participant names, or nicknames.
