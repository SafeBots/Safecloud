# Key Management

## Identity root key

The identity root key is the single secret that gates access to a user's Safecloud data. It is 256 bits, generated once during initial setup, and never transmitted in plaintext. Three sources can produce it:

**OS Keychain.** On macOS and iOS, the key is stored in Keychain Services backed by the Secure Enclave. On Windows, it goes into Credential Manager with TPM 2.0 protection. On Android, Android Keystore (StrongBox when available). Unlocking requires the platform biometric: Face ID, Touch ID, Windows Hello, or the device PIN. This is the default for daily use on a primary device.

**Safecloud Keychain.** A cross-platform encrypted keychain file at `~/.safecloud/keychain.enc`. The identity root key is encrypted with a master passphrase using Argon2id (256MB memory, 4 iterations, 32-byte salt). Works on Linux, BSD, and any OS without hardware key storage. The Console has a Keychain tab for managing passphrase, cached devices, and Shamir shares.

**Shamir K-of-N QR shares.** The identity root key is split into N shares using Shamir's Secret Sharing. Any K shares reconstruct it. Default configuration is 2-of-3. Each share is encoded as a QR code (approximately 250 bytes of data) and printed for physical storage. See `recovery.md` for the full recovery flow.

## Master chunk protocol

The identity master chunk is an encrypted blob stored on the Drops at a CID derived from the user's identity. It contains:

```json
{
  "masterKey": "<256-bit key, hex>",
  "manifestCid": "<CID of the root manifest>",
  "folders": [ { "id": "...", "label": "...", "type": "sync" } ],
  "devices": [ { "id": "...", "name": "...", "platform": "macos" } ],
  "settings": { "versioning": "staggered", "bandwidth": {} }
}
```

Authentication (identity root key alone) decrypts this chunk. Regular data — the folders, their manifests, their files — is accessible from here. No password needed.

Sensitive master chunks work the same way but are addressed and encrypted by `HKDF(identityRootKey, password)`. Each password produces a different derived key, a different CID, and a different chunk. The sensitive master chunk contains its own manifest CID, folder list, and metadata for the sensitive dataset protected by that password.

## Password change

Changing a password does not re-encrypt the underlying data. The sensitive master chunk is an envelope:

1. Decrypt the sensitive master chunk with `HKDF(identityRootKey, oldPassword)`.
2. Re-encrypt the same payload with `HKDF(identityRootKey, newPassword)`.
3. Upload the re-encrypted chunk to its new CID (derived from the new HKDF output).
4. Delete the old CID from the Drops.

The sensitive manifest and all file/chunk keys inside it remain unchanged. Only the envelope key changes. This makes password changes fast regardless of dataset size.

If the identity root key itself is rotated (after a Shamir recovery with new shares, for instance), all master chunks — both identity and sensitive — must be re-encrypted with the new root key. This is a heavier operation but happens rarely.

## Device caching

After authentication, the identity root key is cached in platform-native secure storage so the user does not re-authenticate on every sync cycle:

| Platform | Storage | Unlock mechanism |
|---|---|---|
| macOS | Keychain Services, Secure Enclave | Touch ID or system password |
| iOS | Keychain, Secure Enclave | Face ID or Touch ID |
| Windows | Credential Manager + TPM 2.0 | Windows Hello |
| Android | Android Keystore (StrongBox if available) | Biometrics or PIN |
| Linux / BSD | Safecloud Keychain file | Master passphrase |

The Console's Lock button clears the cached key, requiring re-authentication. Auto-lock timeout is configurable (default: 1 hour of inactivity). Locking does not stop sync of regular data if the agent is running — it prevents access to sensitive datasets until re-authentication.

## Cross-device provisioning

Setting up Safecloud on a new device:

1. Authenticate on the new device using any of the three sources (OS Keychain is not available on a fresh device, so use Safecloud Keychain passphrase or scan K Shamir QR shares).
2. Identity root key is now available. The identity master chunk decrypts. Folder list loads. Regular data syncs.
3. For sensitive data: enter the password. `HKDF(identityRootKey, password)` produces the sensitive master chunk key. Sensitive data syncs.
4. Alternative: an existing device can delegate the identity root key to the new device via `Q.Crypto.HKDF.delegate(rootKey, newDevicePublicKey)`. This posts a `Safecloud/provision` Streams message. The new device unwraps it with its private key and caches the result. No re-authentication needed on the new device.

After provisioning, the new device's public key is added to the device list in the identity master chunk.

## Revoking a device

From any authenticated device, the user can revoke another device:

1. Remove the revoked device's entry from the device list.
2. Re-encrypt the identity master chunk and upload to a new CID.
3. The revoked device's cached identity root key still works until the cache expires or is cleared, but it no longer receives new Streams messages (Streams ACL revoked).
4. For higher security: rotate the identity root key entirely. Generate a new one, re-encrypt all master chunks, re-delegate to remaining devices. The revoked device's cached key is now useless.

## SafeBox delegation

For server-side operations (serving encrypted chunks to requesters while the user is offline), keys can be temporarily delegated to a SafeBox running inside a TEE enclave:

1. Authenticate and optionally enter a password (if delegating sensitive data access).
2. The SafeBox presents its attestation report, signed by the TEE hardware (AWS Nitro, AMD SEV-SNP, Intel TDX, etc.).
3. Verify the attestation against the expected code hash (published in the Safecloud GitHub repo, auditable by anyone).
4. Call `Q.Crypto.HKDF.delegate(key, safeboxPublicKey)` with an expiry (default: 24 hours).
5. The SafeBox holds the delegated key inside the enclave memory. The host operator — even with root access to the machine — cannot extract it from the enclave.
6. After expiry, the delegated key is invalid. The user must re-authorize to extend.

The existing `classes/Safecloud/Attestation/` module handles attestation verification for Nitro, GCP Confidential Computing, Azure Confidential VMs, SEV-SNP, TDX, and OCI.
