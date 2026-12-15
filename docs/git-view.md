# Read-Only Git View

> **5.0 status** · `npm run test:formats` verifies a materialized two-commit pack with the Git CLI, including UTF-8 paths, directory sorting, `index-pack --strict`, `fsck` and reading a file at HEAD. The network helper and remote backup transport below are design and integration notes. A remotely backed Git clone is outside this verification.

## What it does

Safecloud 4.2 adds a read-only git materialization layer that lets any git client browse backup history. The existing `git-remote-safecloud` helper already supports `git push` and `git fetch` over the Drop mesh. The git view adds the ability to construct git objects on demand from the IPLD manifest, so the user can run `git log`, `git diff`, and `git show` against their backup history without storing git objects natively.

## Object mapping

| IPLD concept | Git object | Materialized from |
|---|---|---|
| Streams message | Commit | `{ordinal, timestamp, deviceId, manifestCid, parentOrdinal}` — ordinal becomes the commit hash seed, timestamp becomes the author date, the previous ordinal's commit is the parent |
| Directory node | Tree | `{name, cid, children}` — each child becomes a tree entry (blob for files, tree for directories) |
| File leaf | Blob | Chunks fetched from Drops, decrypted, concatenated — the blob is the reassembled plaintext file |

## How it works

A `git clone safecloud://folder-id` or `git log safecloud://folder-id` triggers the `git-remote-safecloud` remote helper. The helper:

1. Lists Streams messages for the folder. Each message with type `Safecloud/sync/update` becomes a commit. Messages are ordered by ordinal — the commit graph is linear (each commit has one parent: the previous ordinal).
2. For each commit, materializes the tree by walking the IPLD manifest referenced by the message's manifest CID. Directory nodes become git tree objects. File nodes become git blob objects.
3. Blob content is fetched on demand. When git requests a blob (file content), the helper fetches the file's chunks from the Drops, decrypts them with the HKDF-derived chunk keys, concatenates the plaintext, and serves it as a git blob.
4. Everything is served through the git transfer protocol. The helper responds to `list`, `fetch`, and `capabilities` commands.

No `.git` directory is stored on the Drops. Git objects are computed at read time from the IPLD tree and discarded after transfer. The only persistent storage is the Streams log (which exists regardless of the git view) and the encrypted chunks on the Drops.

## Use cases

```bash
# Browse the full version timeline of a folder
git log safecloud://docs

# See what changed in a file over the last 5 versions
git diff HEAD~5..HEAD -- report.pdf

# Extract an old version of a file
git show HEAD~10:contracts/nda.docx > old-nda.docx

# See which files changed in each version and by how much
git log --stat

# Check out a specific version into a working directory
git checkout HEAD~20 -- important-spreadsheet.xlsx
```

## Binary files

Git clients display binary diffs as "Binary files differ," which is fine for browsing history. For actual content, `git show` extracts the decrypted file. The blob is the reassembled, decrypted plaintext — the CDC chunk boundaries are invisible to git.

Git's own delta compression during transfer is redundant here. The data is already deduplicated at the chunk level by content-defined chunking. The remote helper can skip git's pack negotiation and serve raw objects, since the network cost is dominated by chunk fetches from the Drops, not by the git protocol overhead.

## Strictly read-only

The git view is read-only. `git push safecloud://folder-id` is rejected by the remote helper. Writes go through the sync agent, which handles CDC chunking, encryption, manifest building, and Streams message posting. The git interface is for exploring and extracting, not for modifying the backup.

This avoids the complexity of mapping git commits back to Streams messages and IPLD manifests. A git commit does not carry enough information to reconstruct the encrypted chunk layout (CDC boundaries depend on file content, encryption depends on HKDF keys). The sync agent is the only writer.

## Authentication

The remote helper authenticates using the same identity root key as the rest of Safecloud. It reads the cached key from the OS Keychain or Safecloud Keychain. If the key is not cached (the user has not authenticated in this session), the helper prompts for the Safecloud Keychain passphrase via the git credential helper protocol.

For sensitive folders (password-protected), the helper prompts for the password via the same credential mechanism. The password is used to derive the folder's HKDF keys and decrypt the manifest and chunks.
