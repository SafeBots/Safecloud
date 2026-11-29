# Security Model

## Two layers

Safecloud separates authentication (who are you) from authorization (what sensitive data can you access). Authentication produces an identity root key. Authorization requires a password that combines with the identity root key via HKDF to unlock specific datasets. Neither layer works alone for sensitive data.

Regular (non-sensitive) data requires only authentication. The identity root key decrypts the identity master chunk, which contains the folder list, device list, settings, and manifest CIDs for regular data. Files in regular folders sync without any password prompt.

Sensitive data requires both. `HKDF(identityRootKey, password)` produces a derived key that addresses and decrypts a sensitive master chunk on the Drops. Each password maps to a different HKDF output, a different CID, and a different dataset. The system supports N passwords for N independent sensitive datasets.

## HKDF key tree

All encryption keys derive from the identity root key through a hierarchical HKDF tree. No keys are stored on the server.

```
identityRootKey
  │
  ├─ HKDF(identityRootKey, "Safecloud/sync")
  │   = syncRoot
  │
  ├─ HKDF(syncRoot, "folder/" + folderId)
  │   = folderKey
  │   │
  │   ├─ HKDF(folderKey, "file/" + relativePath)
  │   │   = fileKey
  │   │   │
  │   │   └─ HKDF(fileKey, "chunk/" + chunkIndex)
  │   │       = chunkKey + chunkIV (first 32 bytes = key, next 12 bytes = IV)
  │   │
  │   └─ HKDF(folderKey, "manifest")
  │       = manifestKey + manifestIV
  │
  └─ HKDF(syncRoot, "device/" + deviceId)
      = deviceKey (authenticates this device to Jets)
```

The tree is deterministic. Anyone holding a folderKey can derive every file and chunk key under that folder without contacting a server. This makes HKDF delegation efficient: delegate one key, the recipient derives all descendants locally.

## Encryption

Every chunk is encrypted with AES-256-GCM using the chunk-specific key and IV derived from HKDF. GCM provides authenticated encryption: tampering with ciphertext or the authentication tag causes decryption to fail. The IV is unique per chunk because it derives from the file path and chunk index through HKDF.

The manifest (tree descriptor) for each folder is encrypted with the folder's manifest key. The manifest contains file names, sizes, modification times, and chunk CIDs. An attacker with access to the Drops sees encrypted chunks and an encrypted manifest. Without the folderKey, they cannot read file names, directory structure, or file contents.

Chunk CIDs are SHA-256 hashes of the encrypted chunk data. CIDs are visible to Drop operators. Since each user's HKDF tree produces different encryption keys, the same plaintext file encrypted by two users produces different ciphertext and different CIDs.

## What the provider sees

A Drop operator (or anyone with access to the storage layer) can observe:

- Encrypted chunk blobs and their CIDs
- Chunk sizes (mitigated by padding to fixed size classes: 32KB, 64KB, 128KB, 256KB, 512KB, 1MB)
- Timing of uploads and downloads
- The number of chunks stored by a user
- Which CIDs are requested together (access patterns)

A Drop operator cannot:

- Read file contents, file names, or directory structure
- Determine which plaintext file a chunk belongs to
- Confirm whether a user stores a specific file (CIDs differ per user)
- Distinguish one user's data from another's by content
- Modify chunks without detection (GCM authentication tag)

A Jet operator (coordination layer) can additionally observe:

- Streams messages (encrypted content, cleartext metadata like message type and ordinal)
- Which users share a folder (participant lists on Streams)
- Timing and frequency of sync operations

A Jet operator cannot decrypt Streams message content (manifests are encrypted with the folderKey before posting).

## Threat model

**Malicious Drop operator.** Can withhold chunks (denial of service) but cannot read or forge them. Spot checks in 4.3 detect withholding. Chunk padding limits size-based inference. The operator cannot correlate chunks to files without the manifest key.

**Compromised Jet.** Can see sync metadata (who syncs when, folder participant lists) but not file contents or names. Can attempt to serve stale manifests (the client verifies manifest CIDs against the Streams log). Cannot forge Streams messages (messages are signed by the posting device's key).

**Stolen device.** If the identity root key is cached in the OS Keychain and the device is unlocked, the attacker gets access to regular data. Sensitive data remains protected by the password. The user should revoke the device from another authenticated device (re-encrypts the identity master chunk without the stolen device's cached key). If the device is locked (Face ID / Touch ID required), the identity root key is inaccessible without biometric authentication.

**Compromised identity root key (without password).** The attacker can decrypt regular data and see folder/device lists. Sensitive datasets remain encrypted. The attacker cannot enumerate how many sensitive datasets exist because each password produces a different CID and there is no index of CIDs.

**Both identity root key and one password compromised.** The attacker can decrypt one sensitive dataset. Other sensitive datasets remain protected by their passwords. The attacker cannot determine whether other passwords or datasets exist.

**Key rotation.** When a participant is removed from a shared folder, the folderKey is rotated. New files use the new key. Old files remain readable with the old key (all remaining participants already had it). The removed participant retains the old folderKey but loses Streams access, so they stop receiving new manifests. Data uploaded after the rekey is inaccessible to them.
