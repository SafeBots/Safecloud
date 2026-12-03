# Archive Format

## .safecloud v2

A `.safecloud` file is a single packed archive containing encrypted chunks, a tree descriptor, and a footer. The format is designed so that a subtree can be extracted by reading one contiguous byte range.

```
┌───────────────────────────────────────────┐
│  Plaintext preamble (human-readable)     │
│  "This is an encrypted Safecloud         │
│   archive. Install Safecloud from        │
│   https://github.com/Safebots/Safecloud  │
│   to open it."                           │
│  ─────────────────────────────────────── │
├───────────────────────────────────────────┤
│  Chunks (depth-first order)              │
│  ┌──────────┬──────────┬──────────┐      │
│  │ chunk 0  │ chunk 1  │ chunk 2  │ ...  │
│  └──────────┴──────────┴──────────┘      │
├───────────────────────────────────────────┤
│  Tree descriptor (JSON, zlib-compressed) │
│  Cleartext or encrypted (per archive)    │
├───────────────────────────────────────────┤
│  Footer (32 bytes)                       │
│  ┌────────────┬─────────────┐            │
│  │ treeOffset │ treeSize    │            │
│  │ (uint48)   │ (uint48)    │            │
│  ├────────────┼─────────────┤            │
│  │ chunkCount │ version     │            │
│  │ (uint32)   │ (uint16)    │            │
│  ├────────────┴─────────────┤            │
│  │ magic: "SFCL" (4 bytes)  │            │
│  └──────────────────────────┘            │
└───────────────────────────────────────────┘
```

The binary reads the archive from the end: seek to the last 32 bytes, verify the "SFCL" magic, read treeOffset and treeSize, then read the tree descriptor. The plaintext preamble at the start is skipped — it exists so that a user who double-clicks the file without Safecloud installed sees a readable message in a text editor or via `cat`.

## Tree descriptor

The tree descriptor is a JSON structure compressed with zlib. Each node represents a directory or file in the archive:

```json
{
  "name": "models/",
  "cid": "sha256hex",
  "size": 12345678,
  "chunkCount": 42,
  "offset": 0,
  "length": 12345678,
  "children": [
    {
      "name": "checkpoint.bin",
      "cid": "sha256hex",
      "size": 5000000,
      "chunks": [
        { "cid": "abc123", "offset": 0, "size": 65536 },
        { "cid": "def456", "offset": 65536, "size": 65536 }
      ]
    }
  ]
}
```

Directory nodes have `children`. File nodes have `chunks` with per-chunk CID, offset within the archive, and size. Chunks are written in depth-first order, so extracting a subtree reads one contiguous byte range: `[node.offset, node.offset + node.length)`.

For encrypted archives, the tree descriptor is itself encrypted with the manifest key (derived from HKDF). For public archives, it is cleartext.

## Volume markers

Each volume (attached drive, USB stick, NAS mount) can carry a hidden `.safecloud-volume` file at its root. This is a JSON manifest listing archives on that drive:

```json
{
  "version": 1,
  "volumeId": "550e8400-e29b-41d4-a716-446655440000",
  "archives": [
    {
      "path": "SafecloudBackup/documents.safecloud",
      "name": "Documents Backup",
      "keyFingerprint": "a3f7c912",
      "folders": ["~/Documents"],
      "lastSync": "2026-11-22T14:26:00Z",
      "sizeBytes": 13421772800
    }
  ],
  "drop": {
    "ownFilesFirst": true,
    "serveSafebux": false,
    "detachable": true
  }
}
```

The `.safecloud-volume` file is hidden (dotfile on Unix, system-flagged on Windows). The VolumeWatcher monitors for volume mount events and reads this file when a new volume appears. The `detachable` flag distinguishes USB drives (plugged in occasionally) from permanently attached volumes. Detachable volumes never take OCP commitments.

The visible `*.safecloud` files on the volume are the actual encrypted archives. They are double-clickable (see file association below).

## File association

The Safecloud binary registers `.safecloud` as a file type on each platform:

**macOS.** `Info.plist` declares a `com.safebots.safecloud` UTI under `UTImportedTypeDeclarations` and associates it via `CFBundleDocumentTypes`. Double-clicking a `.safecloud` file sends an `open-file` event to the Electron app.

**Windows.** The installer writes `HKEY_CLASSES_ROOT\.safecloud` with the binary path as the handler. The `electron-builder` config in `desktop/package.json` handles this registration automatically during install.

**Linux.** A `.desktop` file declares `MimeType=application/x-safecloud`. The `xdg-mime` command registers the association. The `electron-builder` config generates the `.desktop` file for `.deb` and AppImage builds.

## Archive operations

**Create.** Write the plaintext preamble, then an empty tree descriptor and footer. The archive starts empty and grows as chunks are added.

**Merge.** Read the tree descriptors of two archives. Walk both trees, writing chunks to the output archive. Chunks with the same CID (identical encrypted data) are written once — deduplication by CID.

**Slice.** Find the subtree node in the tree descriptor by CID. Read the contiguous chunk range `[node.offset, node.offset + node.length)`. Write a new archive with just that subtree.

**Prune.** Given a set of CIDs to keep (from a versioning retention policy), walk the tree and mark referenced chunks. Unreferenced chunks are removed. The archive may have gaps afterward.

**Compact.** Rewrite the archive without gaps. Read all chunks in depth-first order, write them contiguously to a new file, rebuild the tree descriptor with new offsets, write the footer, and replace the original.

**Verify.** Walk the tree descriptor. For each chunk, read its bytes, compute SHA-256, and compare against the stored CID. Report any mismatches.

**Stats.** Parse the tree descriptor and compute: total size, chunk count, file count, directory count, tree depth, and dedup ratio (unique CIDs / total chunk references).

**Diff.** Compare two archives by their tree descriptors. Report CIDs present in A but not B, and vice versa. Useful for identifying what changed between two archive versions.

## CLI reference

```
safecloud-archive create <path> --name "Name" --folders ~/Documents
safecloud-archive open <path>
safecloud-archive stats <path>
safecloud-archive verify <path>
safecloud-archive merge <pathA> <pathB> --out <dest>
safecloud-archive slice <path> --subtree <cid> --out <dest>
safecloud-archive prune <path> --keep-versions 5
safecloud-archive compact <path>
safecloud-archive volume list
safecloud-archive volume info <volumeId>
```
