# Recovery

## Shamir secret sharing

At setup time, the identity root key is split into N shares using Shamir's Secret Sharing over GF(256). Any K shares reconstruct the original key. The default configuration is 2-of-3: three shares are generated, any two reconstruct the identity root key.

Each share is 33 bytes: 1 byte for the share index (1–255) and 32 bytes for the share value. The share is encoded as a QR code containing approximately 250 bytes of data (the share plus a version byte, a checksum, and a human-readable label like "Safecloud Recovery Share 2 of 3").

## QR code generation

The Console's recovery setup flow uses the Qbix Platform's QR code library:

- **Generation:** `Q/js/qrcode/qrcode.js` — zero-dependency generator that renders to a canvas element. The Console renders each share as a QR code, displays it on screen, and offers a Print button. The printed sheet includes the QR code, the share label ("Share 2 of 3"), and instructions ("Scan this code with the Safecloud app to recover your identity").
- **Scanning:** `Q/scanQR` tool — wraps `html5-qrcode` for camera-based QR scanning. The Console's recovery flow opens the scanner, reads shares one at a time, and shows progress ("Share 1 of 2 scanned. Scan 1 more to authenticate.").

## Physical placement

The user prints three QR codes and stores them in separate physical locations. The locations should be:

- Accessible to the user but not to a single adversary (different buildings, different cities)
- Durable (laminated paper, stored in a sealed envelope, away from heat and moisture)
- Memorable (the user must remember where they are years later)

The user must not store all shares together, photograph them on their phone, or save them digitally. The point of physical shares is that they survive total digital loss — all devices stolen, cloud accounts locked, passwords forgotten. If the shares are stored digitally, they offer no advantage over the Safecloud Keychain passphrase.

## Recovery flow

When all devices are lost:

1. Install Safecloud on a new machine (download from GitHub, run the binary).
2. Select "Recover existing account" in the setup flow.
3. The Console opens the QR scanner.
4. Scan K shares (default: 2). The scanner shows progress after each scan.
5. The identity root key is reconstructed from the shares using Lagrange interpolation.
6. The identity master chunk is fetched from the Drops and decrypted.
7. Regular data is accessible. Folder list loads. Sync begins.
8. For sensitive data: enter the password at the prompt. `HKDF(identityRootKey, password)` decrypts the sensitive master chunk.

The user should generate new Shamir shares after recovery (the old shares still reconstruct the same key, so anyone who finds one later has a valid share). The Console prompts for this after successful recovery.

## Password change after recovery

If the user suspects their password was compromised along with their devices, they should change it immediately after recovery:

1. Authenticate with the reconstructed identity root key.
2. Enter the old password to decrypt the sensitive master chunk.
3. Enter a new password. The sensitive master chunk is re-encrypted with `HKDF(identityRootKey, newPassword)` and uploaded to a new CID. The old CID is deleted.

If the user has forgotten the password entirely, the sensitive data protected by that password is irrecoverable. The identity root key alone cannot access it. This is by design: the password is the authorization gate, and there is no backdoor.

## Cloud recovery blob

As an alternative to Shamir QR shares, the user can opt into a cloud recovery blob. This is the identity root key encrypted with a recovery passphrase (Argon2id, same parameters as the Safecloud Keychain) and stored on a trusted third-party service (the user's email provider, a password manager, or a separate cloud storage account). The recovery passphrase should be different from the Safecloud Keychain passphrase.

The cloud recovery blob is less secure than Shamir shares (it concentrates the secret in one place, protected only by a passphrase) but more convenient for users who are unlikely to maintain physical QR codes for years.

## What cannot be recovered

- **Sensitive data whose password is forgotten.** The password is the authorization key. No amount of authentication can bypass it.
- **Data on a Drop that has gone offline.** Recovery reconstructs the identity root key, not the data itself. If the Drops holding the chunks are offline, the data is unavailable until they return (or until 4.3's spot-check enforcement and replication guarantees are in place).
- **Shares that are destroyed.** If fewer than K shares survive, the identity root key cannot be reconstructed from shares. The user needs the Safecloud Keychain passphrase or an OS Keychain on a device that is still accessible.
