# Coercion Resistance

## The problem

An adversary with physical access to a person — at a border crossing, during an arrest, under duress — can force authentication (hold the phone to their face, demand a passphrase) and then demand access to encrypted data. Standard full-disk encryption fails here because the adversary knows data exists and can verify whether the decryption produced real files or garbage.

## How Safecloud handles it

Safecloud's two-layer model creates deniability at the authorization layer. Authentication (Layer 1) gives the adversary the identity root key and access to regular, non-sensitive data. Sensitive data requires a password (Layer 2) that combines with the identity root key via HKDF. The adversary demands a password. The user provides one.

The password the user provides determines which dataset decrypts. `HKDF(identityRootKey, coercionPassword)` produces one derived key. `HKDF(identityRootKey, realPassword)` produces a different derived key. Each derived key addresses a different CID on the Drops, which decrypts to a different sensitive master chunk, which references a different set of files.

The coercion password reveals a plausible set of sensitive documents — financial records, personal photos, whatever the user placed there as a decoy. The adversary sees authentic encrypted data, properly decrypted, with no indication that other passwords or datasets exist.

## Why the adversary cannot detect additional passwords

Each password produces a different HKDF output, which hashes to a different CID. CIDs on the Drops are opaque identifiers. There is no directory of CIDs per user. The adversary cannot enumerate CIDs to discover how many sensitive master chunks a user has. They cannot distinguish "this user has one password" from "this user has five passwords" by examining the Drops.

The identity master chunk (decrypted by authentication alone) contains the folder list for regular data. It does not reference or count sensitive datasets. The sensitive master chunks are addressed solely by HKDF(identityRootKey, password) and do not appear in any index.

## Cloud only

USB drives and local archives are unsuitable for coercion resistance. An adversary with physical access to a drive can observe:

- The total size of `.safecloud` archive files
- The number of archives on the volume
- Timestamps of archive creation and last modification

If the visible archive size is 50 GB but the user claims they only have 2 GB of sensitive data, the discrepancy is evidence of hidden data. Even with padding, the total volume of encrypted data is observable.

Sensitive data under coercion threat stays on the Drops. The adversary knows the user has a Safecloud account (they authenticated) and can see regular data syncing. They cannot determine how much data is on the Drops, how many sensitive datasets exist, or what CIDs belong to the user versus other users on the same Drop.

## Travel Mode

The Console exposes coercion resistance as Travel Mode. The setup:

1. Create a coercion dataset: add plausible sensitive files under a secondary password.
2. Activate Travel Mode in Console → Settings → Security → Travel Mode.
3. Travel Mode locks the real password from the Console UI. The user cannot accidentally enter it. Only the coercion password is accepted.
4. Regular data continues to sync normally.

At the destination, the user deactivates Travel Mode (requires authenticating with the real password from a trusted network, or scanning a Shamir QR share that was not carried during travel).

Travel Mode is a UI-layer protection. It prevents the user from revealing the real password under pressure by making the Console refuse to accept it. The cryptographic layer does not change — the real password still derives the same CID — but the user cannot demonstrate its existence from the Console while Travel Mode is active.

## Limitations

Coercion resistance protects against an adversary who demands access and accepts what they see. It does not protect against:

- An adversary who knows a specific file exists and demands proof of deletion (the user can claim they never had it, but this is a social argument, not a cryptographic one)
- Prolonged coercion where the adversary detains the user until they produce additional passwords
- An adversary with access to Safecloud's codebase who understands the N-password model and demands all passwords (the user can claim they only have one, which is unfalsifiable)

The design assumes a one-time coercion event (border crossing, device seizure) where the adversary accepts the first dataset produced and moves on. It is not a defense against sustained interrogation.
