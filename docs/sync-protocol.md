# Sync Protocol

## Folder types

Each synced folder has a type that determines how changes flow between devices. The type is a config flag on the Streams relationship between the device and the folder stream. The underlying Streams message protocol is identical for all types — the agent enforces type semantics locally.

| Type | Direction | Behavior |
|---|---|---|
| **Sync** | Bidirectional | Local changes push to Streams, remote changes apply locally. Both sides are equal. |
| **Publish** | Local → remote only | This device is the authority. Local changes push to Streams. Remote changes from other devices are ignored. |
| **Mirror** | Remote → local only | Remote changes apply locally. Local changes are not pushed. "Revert Local Changes" in the Console undoes any local edits. |
| **Backup** | Remote → local only, versioned | Same as Mirror, but every incoming state is preserved as a version. The full history is browsable by date. |

## Content-defined chunking

Files are split into variable-size chunks using a Buzhash rolling hash. The parameters:

- Window size: 48 bytes
- Average chunk: 64 KB (mask = 0xFFFF, 16 bits)
- Minimum chunk: 32 KB (never split below this)
- Maximum chunk: 1 MB (always split above this)
- Boundary condition: `buzhash(window) & mask === 0`

Inserting a byte at the start of a file shifts only the first chunk boundary. Subsequent boundaries re-synchronize within one average chunk length because the rolling hash forgets input older than the window. Combined with content-addressing (SHA-256 CIDs), modified files share most chunks with their previous version.

Chunks are padded to fixed size classes (32KB, 64KB, 128KB, 256KB, 512KB, 1MB) before encryption. This prevents Drop operators from inferring file type or content from chunk sizes. The padding adds approximately 15% overhead.

## IPLD Merkle DAG manifests

The archive manifest is an IPLD Merkle DAG. Every node — root, directory, file — has a CID computed from its serialized content. The manifest is zlib-compressed and encrypted with the folder's manifest key before upload.

```
Root node  (cid: "bafy...root")
  ├─ docs/           (cid: "bafy...docs")
  │   ├─ report.pdf  (cid: "bafy...rpt")  chunks: [c1, c2]
  │   └─ notes.txt   (cid: "bafy...nts")  chunks: [c3]
  └─ photos/         (cid: "bafy...pho")
      └─ 2024/       (cid: "bafy...24")
          ├─ a.jpg    chunks: [c4]
          └─ b.jpg    chunks: [c5, c6]
```

Directory nodes have children; file nodes have chunk lists. Each CID at every level is independently addressable, which enables efficient version diffing, subtree sharing, and subtree dedup across versions.

## Streams messages

Sync operations produce Streams messages on the folder's stream. Each message has an ordinal (monotonically increasing sequence number), a type, and encrypted content.

The primary message type is `Safecloud/sync/update`:

```json
{
  "type": "Safecloud/sync/update",
  "ordinal": 847,
  "byUserId": "alice",
  "byDeviceId": "dev-macbook",
  "content": "<encrypted manifest CID>",
  "instructions": {
    "op": "add",
    "added": ["docs/report.pdf"],
    "modified": ["readme.md"],
    "removed": [],
    "sizes": { "docs/report.pdf": 1234567 },
    "mtimes": { "docs/report.pdf": 1700000000 }
  }
}
```

Other message types: `Safecloud/sync/delegate` (key delegation), `Safecloud/sync/rekey` (key rotation after participant removal), `Safecloud/provision` (cross-device key provisioning).

## Sync flow

**Local change detected:**

1. FSWatcher fires a change event for a modified file.
2. ChangeQueue debounces the event (30-second default) and batches changes.
3. When the batch fires: read modified files, split with CDC, encrypt each chunk with its HKDF-derived key.
4. Upload encrypted chunks to the Drops via `Jets.put()`. Chunks already present (by CID) are skipped.
5. Build a new IPLD manifest incorporating the changes.
6. Encrypt and upload the manifest.
7. Post a `Safecloud/sync/update` message to the folder's Streams stream with the new manifest CID.
8. Update the local SQLite index.

**Remote change received:**

1. Streams delivers a `Safecloud/sync/update` message via socket.io push.
2. Agent applies folder-type filtering (Mirror/Backup accept; Publish ignores).
3. Fetch and decrypt the manifest from the manifest CID.
4. Diff the remote manifest against the local index to identify added, modified, and removed files.
5. For each changed file: fetch the new chunks from the Drops, decrypt, write to the local folder.
6. Update the local SQLite index.

## Conflict resolution

A conflict occurs when two devices modify the same file and both post `Safecloud/sync/update` messages before either processes the other's message. Detection:

1. Agent receives a remote update message.
2. Checks whether a local update for the same file path was posted with a nearby ordinal.
3. If both messages touch the same path: the lower ordinal wins as the canonical version. The higher-ordinal version is saved as `filename.sync-conflict-<timestamp>-<deviceId>.ext`.
4. A tray notification tells the user about the conflict.

For folders where the Editors plugin is active (documents, spreadsheets), the Yjs CRDT layer merges changes automatically. No conflict file is generated.

## Selective sync

Large folders can be selectively synced. The agent downloads the manifest (file names, sizes, structure) but only fetches chunks for files the user has selected. Unselected files appear as placeholder entries in the Console file browser with a cloud icon. Clicking a placeholder triggers an on-demand fetch.

The selective sync state is stored in the local SQLite index (per-device, not in Streams). Each device can have a different selection for the same folder.

## Ignore patterns

`.safecloud-ignore` files use gitignore syntax, evaluated per directory. The agent ships with a default ignore list (OS junk, dev artifacts, caches, temp files). Users add their own patterns. The agent watches for `.safecloud-ignore` changes and re-evaluates the file set.

Ignored files are excluded from the manifest. They are not uploaded, not synced, and not counted toward storage usage. Removing a pattern and re-scanning causes the previously ignored files to sync as new additions.
