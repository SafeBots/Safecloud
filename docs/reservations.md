# Reserve space on a Jet

An approved author or publisher gets storage priority for encrypted bytes on specific browser Drops. A Drop can lend unused space to ordinary uploads. When a holder uses their allocation, a full Drop removes ordinary chunks first. The person running the Drop always controls its storage limit.

For folders and larger files, use [Safecloud Files](browser-archives.md) or visit `/Backup` on an enabled Jet. The single-file Authors form below is a separate manual workflow.

## From a request to a readable file

1. **Jet owner** — Start a [managed Jet](jet-portal.md). Connect a browser Drop at `/Drop` and choose its quota. The desktop Client's **Start Drop** button runs a separate fixed storage trial. Use **Open Jet → Launch a Drop** for the browser inventory.
2. **Jet owner** — In **Manage Jet → Reserved storage**, copy the Jet ID. Send the ID and the Jet's verified HTTPS address to the author or publisher. For a local test, use `http://localhost:PORT` on the same computer. Keep the private manager link to yourself.
3. **Author or publisher** — In **Client → Authors → Request reserved storage**, enter the Jet ID, role, size and duration. Sign and save the request. Share that JSON with the operator. The requested period starts at signing. Grants last at most 365 days.
4. **Jet owner** — Compare the signing identity with the one confirmed by the applicant. Paste a request or an array of requests. Review the proposed bytes, number of Drops and expiry. Select **Approve allocation**. If a Drop disconnected or the capacity changed, review again. Tell each holder the approved size and end date. Approving space does not remove any chunks.
5. **Author or publisher** — Open **Authors → Store or retrieve a file**. Enter the approved Jet address, select the original request and a file up to 32 MiB. The Client selects the latest request automatically when you just signed it. Enter a unique password and choose **Encrypt and store**. Use the same Client author identity that signed the request. **Save receipt** after every part is confirmed. Keep the password and receipt separately. Keep an independent copy of the original file. If you enable peer sharing on the upload, [other Jets in that group](jet-swarms.md) can serve the encrypted pieces while the original Jet and Drop remain online.
6. **Restore** — Enter the Jet address yourself, choose the receipt, enter the file password and select **Verify and download**. The Client checks the ciphertext addresses and authenticates each piece before offering the file for download. A reader needs the receipt and password. The author key is only required for reserved writes. To use a second Jet in the same group, enter its origin and enable the peer lookup checkbox. This discloses the requested ciphertext addresses.
7. **End a grant** — In the local manager, select **End reservation**. New protected writes on that grant stop immediately. Existing chunks return to ordinary status when the connected Drop receives an updated plan on the next write or registration. They can remain readable until evicted. Ending a grant does not recall previously shared files.

## Allocation and eviction

The default pool covers 80% of the advertised ciphertext budget on each eligible, connected browser Drop. A quota of 1 MiB contributes 838,860 bytes. Quotas count the actual encrypted payload, IV and tag, independent of any uploader size hint. IndexedDB indexes, browser metadata and the browser's own storage overhead use additional disk space. The browser can impose a smaller physical quota or clear the entire origin.

Existing grants keep their slices. The Jet divides remaining whole bytes among eligible holders in **one operator review** using max-min fairness. Small requests are filled first. The remainder is divided equally among unsatisfied holders, with indivisible bytes assigned in signing-key order. For requests of 4, 100 and 1,000 bytes against 27 available bytes, the first holder gets 4 and the others get 11 and 12. The operator should review competing requests together. Separate reviews consume remaining capacity in approval order. One active grant per public key and 64 active holders per Jet are supported. The operator verifies identities and admission. A signing key alone does not prove a unique person.

Larger awards are placed first on Drops with the most remaining room. Grants record the identities of their assigned inventories. An offline inventory contributes no online bytes. A returning inventory can resume its place. If the owner lowers the quota, that Drop rebalances assigned slices by the same rule, retains the newest covered chunks and evicts ordinary least-recently-used chunks first. Only an explicit reduction of the owner's physical limit can force removal of still-covered chunks. Expired, ended and excess bytes lose priority. A chunk protected by two grants consumes the physical space once and counts against each holder. Reads and duplicate ordinary writes preserve its protection.

The Jet asks for **one protected copy** of each encrypted part on an assigned inventory. A part must fit fully in an online slice. Capacity can be fragmented. Parts are at most 256 KiB of ciphertext plus a 12-byte IV and a 16-byte authentication tag in the Client. A failed write never silently switches to ordinary storage. Previously accepted parts can remain after an interruption. Use **Retry same file** before leaving the page to resend the same encrypted pieces. A new encryption produces new addresses. A missing Drop or lost browser storage can make the file unavailable even before expiry. Reservations cover priority only. They provide no replication target, financial settlement, permanent hosting or uptime guarantee.

## Configuration and data

The `--manage` launch option creates `jet-reservations.json` beside the Jet configuration. Back up that file and restore it together with the Jet state. Subsequent runs load the ledger without exposing the manager. Use the local manager for approvals. Remote dashboard access never grants that permission. These explicit configuration values are optional.

```json
{
  "Safecloud": {
    "reservations": { "enabled": true, "poolBps": 8000 }
  }
}
```

`poolBps` is a fraction of each Drop in basis points, from 0 to 10,000. Setting `enabled` to false disables protected uploads. End grants before disabling if you want to release them promptly. Browser inventories are scoped to a browser profile and exact origin. A second hostname has a different inventory, even when a person has linked the same account. Distinct currently connected inventories are counted at most once. This pilot relies on participating Drops to advertise capacity honestly and honor acknowledged storage. Local database tracks, the desktop storage trial, object stores and unmodified clients are outside this allocator.

The Client keeps the name and length inside an encrypted header. It derives an AES-256-GCM file key in WebCrypto using PBKDF2-SHA256 with 600,000 iterations, a fresh 16-byte salt and the entered password. Independent IVs and authenticated positions bind every part to its order and count. The receipt contains format version, public salt and ciphertext CIDs. Keep it private. Anyone with it can locate ciphertext and attempt to guess a weak password. The password stays in the browser. The Jet sees the signing key, requested objects, sizes and timing.

## Integrating a publisher

An owner service can use the [author ledger](quickstart-author.md) instead of the desktop form. Preserve the original signed request. After approval, sign each upload on the issuing service and send it over a connection you trust. This example assumes a connected Socket.IO `/Safecloud/cloud` socket. It sends an existing encrypted chunk using the standard Safecloud raw CID of `SHA-256(ciphertext || tag)`. The Jet still enforces its ordinary write policy.

```js
const {open} = require('./classes/Safecloud/AuthorLicenses');
const {request} = require('./classes/Safecloud/DB/JetStorage');
const ledger = open(privateAuthorDirectory);
try {
    const payload = {
        rootCid: chunk.cid, link: ['track', 'data'], chunks: [chunk]
    };
    payload.reservation = ledger.protect(approvedRequest, payload);
    const result = await request(socket, 'subtree/put', payload, 30000);
    if (!result.results.every(x => x.stored && x.reserved)) {
        throw Error('The Drop could not protect all parts');
    }
} finally {
    ledger.close();
}
```

Each proof binds the signing key, Jet ID, request ID, root, link, peer-sharing choice and ordered ciphertext addresses with their IVs. It lasts at most five minutes. The older sealed-bid model in `PriorityContract.js` is an independent simulation. Its bids do not create these grants or charge Safebux. [Domain licenses](quickstart-author.md) govern permitted playback through an integrated issuer. A storage request conveys no media license.

## Reproduce the checks

```sh
node --test tests/roadmap/reservations.test.cjs tests/drop_quota_5.test.js
node tests/roadmap/reservations-live.cjs
node tests/roadmap/reservations-live.cjs --native
```

The browser check uses disposable local Jet and Client profiles, a Chromium passkey fixture, a 1 MiB browser Drop, two independent issuers, a restart and a real encrypted file transfer. The native variant requires the packaged executables.
