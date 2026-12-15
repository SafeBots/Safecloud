# Safecloud Files

Use **Files** in the desktop Client, `files.html` on the Safecloud website or `/Backup` on a compatible Jet. The three interfaces share the same encrypted archive reader and writer. The standalone website needs its `archive/` directory. A Jet also serves `/Safecloud/backup`.

## Make a backup

1. Use a trusted HTTPS site or localhost. A remote HTTP page cannot safely run WebCrypto, WebAuthn or the file pickers. The page you load can read the files you select. Run the desktop Client or your own copy of the site if you want control of that code.
2. Select **Choose files**, **Choose folder** or **Video**. Check the list. Only items you select are included. Video uses the same parallel encryption path as other files. A backup never issues a license or publishes a video.
3. Choose a destination and an unlock method. Once saved, reopen the archive and restore a file before removing any other copies.

| Destination | What to keep |
| --- | --- |
| This computer | The desktop Client writes under its private `backups/` folder. |
| A detected volume | The Client checks free space, writes a temporary file under `Safecloud/` and publishes a new version after flushing it. **Drives** scans again after you connect a disk. |
| File or USB drive | Choose a file with the browser picker. On browsers without writable handles, move the downloaded `.safecloud` file to your drive. The browser cannot enumerate disks. |
| Jet | Confirm the address of a Jet you trust. Choose **Check space**. Free storage can disappear at any time. Save the downloaded `.safecloud-link.json` and your unlock method separately. A signed checkout receipt and the link file serve different purposes. |

The desktop service looks for `.safecloud` files in its backup directory, at the top of attached drives and in their `Safecloud/` directories. It checks mounted directories under `/Volumes` on macOS, `/media`, `/run/media` and `/mnt` on Linux, and drive letters C through Z other than the system drive on Windows. Some mount points can be network drives. The picker is available for other locations. The desktop API uses opaque IDs and cannot be asked to write to a path supplied by a remote page.

## Keys and account access

* **Password** makes a portable volume. A person with both the archive and this password can open it. A network copy also needs its private link or equivalent receipt information. For a quick guest demo there is no Jet account.
* **This browser on this device** saves a non-extractable key in the browser's IndexedDB on the current origin. No password is needed. A different browser, profile, site or port cannot use the key. Clearing site data, private browsing or losing the device can make recovery impossible. Keep a second portable copy.
* **Passkey for this site** uses WebAuthn with user verification and the PRF extension on a supported named HTTPS origin or localhost. The passkey protects a random volume factor in your browser. This option by itself does not sign you in to a Jet account. Use the same hostname and passkey to restore.
* **Jet account passkey** appears only on approved HTTPS origins with the account vault enabled. Enroll a public record on the Jet's App account page. The operator authorizes your credential and stream access. Create a vault there or explicitly link another approved domain while you still have access. In Files, use **Jet account** with that account ID, stream and public record. The Jet verifies the passkey and authorizes a session. The PRF-unlocked vault seals a separate random factor for the volume. Another linked passkey can recover that factor on the second domain. The first visitor cannot become an operator. See [Jet domains](jet-portal.md).
* With either passkey option, select **Require a volume password too** for an additional secret. The password alone cannot recover the protected volume key. Either lost factor can prevent recovery. A Jet with just ciphertext has no password reset for these volumes.

The Jet storage transport is capability-based. It can return encrypted pages by content address. Account protection is enforced when the client unlocks the encrypted volume. A link contains the Jet address, an outer encryption key, opaque IDs, length and page addresses. Treat the link as private, even with additional volume protection. A Jet can observe network addresses, ciphertext sizes and timing. Keep an independent encrypted archive as well as a link.

## Browse, restore and sync

Choose **Open archive**, then **Choose archive**, **Open Jet link** or **Open for editing**. Confirm a trusted Jet yourself before reading a link. A Jet page only contacts its own origin. A different hostname still needs access to the stored pages. Linking passkeys cannot recover evicted data or move origin-bound browser storage.

Open a volume to navigate folders. Select a file to restore, replace, rename or edit UTF-8 text up to 1 MiB. Other versions remain intact when you save a new file. After **Open for editing**, browsers with writable handles can replace the selected file on explicit confirmation. A replacement carries over other supported volumes as ciphertext, preserving their passwords. When saving a separate copy, use **Include the other encrypted volumes** to carry them along. **Combine selected** collects volumes from multiple archives without asking for the other passwords. The earlier `.scbackup` reader remains in the desktop Client for recovery.

**Sync folder** compares the open folder with one you choose, including nested contents. Review imports, restores and conflicts before applying them. Missing entries never trigger deletion. Conflicting versions start at **Skip**. Writing back to the folder requires explicit access and confirmation. Save the archive after importing changes. This is an interactive operation, so keep the tab open. Without writable folder support, import using the folder input and restore individual downloads. Use the separate [desktop agent](../bin/safecloud-agent.js) for unattended jobs.

## Archive structure

The client writes SFCL v2, the same container handled by `classes/Safecloud/Archive/Manager.js`. Top-level encrypted volumes can be merged or sliced. Each is an independent depth-first tree of directories and files. The structural index uses opaque names. A small authenticated manifest holds the real names, dates and file-key seed. Local files expose the rough tree shape and piece sizes. Network transport encrypts this structure too.

Every new version uses fresh key material. Files use HKDF-derived keys and independently authenticated AES-256-GCM pieces of up to 1 MiB. The additional data includes volume, file, piece number and size. The authenticated volume index binds the ordered ciphertext identifiers and lengths. Verification permits offsets to change on repacking. A password is stretched with PBKDF2-SHA256, a random salt and 600,000 iterations. A second factor, when selected, is required for key derivation.

Two to six WebCrypto jobs may run concurrently. The writer commits in file order and limits outstanding work. Restore requests only the needed ranges. The file picker and desktop paths stream to disk. Some browsers use a staged encrypted file or a Blob download. They remain subject to disk, memory and browser limits. Each volume supports up to 100,000 entries including directories. The uncompressed archive index is bounded to 64 MiB. Combine up to 128 volumes. Split very large trees into separate archives. The 32 MiB ceiling of legacy desktop snapshots and of the separate manually approved single-file Authors tool does not apply here.

## Configure a Jet

The standard public demo accepts guest uploads. On a private network or a local-only Jet set `archiveDemo.enabled` explicitly. Existing grant-only or payment-gated subtrees stay protected and disable this public transfer endpoint. Set `enabled` to false to offer local files only. The following example shows the public defaults with an explicit website allowlist.

```json
{
  "Safecloud": {
    "archiveDemo": {
      "enabled": true,
      "origins": ["https://safecloud.tech"],
      "freeBytes": 134217728,
      "windowSeconds": 86400,
      "freeSeconds": 3600,
      "cacheBytes": 268435456,
      "freeBackend": "auto"
    }
  }
}
```

Also allow the website in the Jet's normal CORS policy. Configure the reverse proxy for the `/Safecloud/api/archives/` POST and OPTIONS endpoints, preserving the host. The default allowance is 128 MiB per observed client address over 24 hours, with in-memory counters. Clients sharing an address or proxy may share the allowance. A restart resets the counters and clears the Jet cache. An upload holds the conservative estimate and charges actual accepted ciphertext bytes, including page overhead. A partial upload may consume part of the allowance. A demo link never guarantees retention.

`auto` uses connected Drops when they advertise room, otherwise the bounded Jet memory cache. `jet` uses only that cache and `drops` requires participating Drops. The cache evicts old pages when full or after the configured lifetime. Ordinary Drop copies can be evicted under pressure, including to make room for reservations. They have no guaranteed deletion date. A browser or operator can disconnect. Every archive transfer uses sealed 256 KiB pages, each with a random IV, tag and verified content address. The protocol currently allows up to 128 GiB per network archive subject to the Jet's smaller limits. Upload tickets last at most one hour.

## Optional Safebux checkout

Enable [reservations](reservations.md), connect reservation-capable browser Drops and configure a real checkout provider before offering paid storage. The demo has no built-in payment processor. It never asks for a wallet key. The Jet only offers checkout if configured and if adequate capacity is online. Disable the free tier with `freeBytes: 0` if necessary.

Under `Safecloud.archiveDemo.checkout` supply `enabled: true`, an HTTPS `url`, the settlement service's Ed25519 public key as a 64-character lowercase hex `signer`, `days` from 1 to 365, and an integer decimal string `weiPerGiBDay`. One Safebux equals 10^18 base units here. `maxBytes` defaults to 32 GiB. The integer quote rounds up the encrypted estimate times the rate and duration, divided by 2^30. Network overhead is included.

1. The browser requests `info` and, after user review, `quote`. The checkout URL receives `jetId`, `quoteId`, `bytes`, `days`, `currency`, `amountWei` and `expires`. Quotes expire after 15 minutes and are bound to the issuing Jet process and requesting address.
2. The provider must independently check the order and settle it before issuing a JSON envelope compatible with `classes/Safecloud/DB/Signed.js`. The subject is `safecloud:storage-payment:v1`. The statement contains exactly the first six fields above, preserving numeric bytes and days and the decimal string amount. Use a fresh validity interval starting at or after quote creation. Only the configured settlement signer can issue a valid envelope. Keep its private key off the website and Jet.
3. Import that receipt in Files. The Jet checks the signature, terms, quote and current online capacity, then allocates the reviewed grant and consumes the quote. It cannot use the same receipt twice. A signature confirms the configured provider's approval. The Jet does not independently verify a blockchain transaction or distribute infrastructure fees.
4. After every page is acknowledged, keep the separate **Jet link**. A reservation protects one copy of each uploaded page during the term while those Drops honor their grants. It does not guarantee uptime. Expiry ends priority. Recovery, reimbursement or reissue after an interrupted paid upload requires the operator or provider. Avoid operating a checkout without that process.

## Local checks

On a configured source checkout run `npm run test:archives`, `npm run test:browser:client` and `node tests/roadmap/jet-origins.cjs`. After `npm run build:native` run `npm run test:archives:native`. These use disposable client profiles, storage, test settlement signatures and virtual WebAuthn authenticators.
