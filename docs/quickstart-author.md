# License a work to a publisher

Open the **Client → Authors** tab. It belongs to the desktop launcher. The visitor dashboard of a public Jet never offers author credentials or signing tools.

1. Choose **New license**. Enter the title, the exact HTTPS origin of the publisher and a content root. Use the published CIDv1 or the SHA-256 hash of a single asset. **Hash a file** computes a local digest for files up to 64 MiB. A hash alone does not upload or encrypt a file.
2. Set the UTC start and end. The start is inclusive and the end is exclusive. A scheduled certificate cannot issue permits early. Two unrevoked windows for the same origin and root cannot overlap.
3. Enter **Playback minutes per day** and **Safebux spending cap per day**. Both limit the combined usage of all viewers of this work on the origin. The ledger counts playback in seconds and Safebux in millionths. Enter at most six fractional digits. A zero spending cap allows only free segments.
4. Choose **Sign and issue**. Download the signed OCP certificate and share it with the publisher. Give the publisher the public key under **Signing identity and usage rules** over a trusted channel. Keep the private author folder on the owner's device.
5. Use **Authorize playback** to approve a specific segment ID, duration in seconds and Safebux amount. Download the signed permit from **Playback permits**. The ledger commits both allowances when the permit is issued. Permits expire after the approved number of seconds. For automatic short segments, integrate the ledger on the trusted author service as described below.
6. **Revoke** refuses future permits and unused redemption immediately on this ledger. A signed revocation record can be exported. Create a new certificate to change the dates or allowances. Usage follows the origin and content root across replacement certificates on the same UTC day.

The optional local 4.x author panel at `/Safecloud/author/panel` still manages its own older certificates. It stores an exportable identity in browser local storage. Use a dedicated, trusted profile there and protect the backup. It cannot manage daily allowances or replace the 5.0 desktop issuer.

Want to prioritize encrypted storage for a work? Follow [Reserve space on a Jet](reservations.md). A certificate does not by itself upload or reserve the work.

## What the limits cover

At midnight UTC a new daily allowance begins. Split requests that would cross midnight or the certificate end. A failed check charges neither counter. Retrying identical terms with the same 32-byte hexadecimal request ID returns the existing proof. A redeemed, unused or expired permit does not refund the reserved allowance. Repeat delivery or a second redemption requires new authority. Claims and usage persist in one local SQLite ledger with transactional updates. The author list shows the day's totals and up to 100 recent permits per license.

Treat Safebux here as an **authorization limit**. The Client never submits a chain transaction or debits a wallet in this flow. Metered payments need independent funding, price checks and settlement. The permitted duration measures media authorized, not the time spent listening. A player that has received bytes can copy them. Revocation cannot recall them. A signed certificate does not force other software to enforce the policy. The publisher needs a trusted server that calls the same author ledger before releasing each segment. The old local console's delegation counters, Jet membership licenses and raw encrypted chunk endpoints are separate protocols.

## Publisher integration

Use one trusted author service and its ledger per signing identity. Keep the private key, the ledger and all issuing privileges off the public Jet and publisher browsers. Authenticate the publisher independently and bind its configured HTTPS origin, signed manifest, segment ID, length and cost on the server. Loading an arbitrary Origin header or request body is insufficient. Grant only the redemption operation to a publisher. Never expose the Client's loopback endpoints. The following runs **inside the author-controlled service**. It assumes the author already approved the exact request. The receiver must pin the expected author public key.

```js
const {open, verifyCertificate, verifyPermit} = require('./classes/Safecloud/AuthorLicenses');
const ledger = open(privateAuthorDirectory);
const grant = verifyCertificate(certificate, pinnedAuthorPublicKey);
const resource = {
    origin: 'https://screen.example.org',
    rootCid: approvedManifest.rootCid,
    segment: 'episode-1/part-1',
    seconds: 60,
    safebux: '0.25'
};
const permit = ledger.authorize({
    ...resource,
    licenseId: grant.id,
    requestId: durableRequestId
});
verifyPermit(certificate, permit, {issuer:pinnedAuthorPublicKey, ...resource});
const result = ledger.redeem(permit, resource);
if (result.allowed) await releaseApprovedSegment(resource.segment);
ledger.close();
```

Generate `durableRequestId` once using `require('node:crypto').randomBytes(32).toString('hex')` and persist it with the request. Online redemption checks the original stored permit, current license, origin, root, segment, amount, duration, expiration and single use in one transaction. A verified file alone cannot tell the reader whether it was revoked or already used. Make any external settlement and media-delivery retries idempotent. Offline copies of a ledger can overspend the daily allocation. Never operate independent copies concurrently or restore stale accounting history.

## If a payment settles but the viewer gets no key

A blockchain receipt and a playback permit answer different questions. A receipt can confirm payment even if the issuer no longer permits playback. A slow confirmation can leave too little time to redeem a short permit. Always check redemption immediately before releasing a key.

Keep a durable record of the authorization request ID, the agreed price, the payment line and the transaction receipt. Store the delivery result separately. If payment succeeds but redemption fails, show the viewer that the purchase needs attention. Block another charge for the same order, preserve the receipt and review it with the publisher. Resolve it under the publisher’s refund or replacement policy before closing the order. Never extend an expired permit on the viewer’s device.

The [local payment example](../verification/5.0-update/paid-video.cjs) exercises this case and refuses the repeat request during that session. Its in-memory guard lasts only for that run. Safecloud’s author ledger alone cannot reverse an external payment or reconcile a publisher’s orders after a restart. A paid service needs durable settlement records and a refund process.

## Try a licensed video

Run `node examples/video/trial.cjs` after [setting up the examples](examples.md). The [local publisher example](../examples/video/) sends encrypted video through a Jet and filesystem Drop. Chromium decrypts and plays the first two segments. The test publisher refuses the third once the daily amount is exhausted. The issuer and publisher are trusted in this example. No money changes hands.

## Backups and verification

The Client creates `author/author.pk8` and `author/licenses.sqlite` in its private data directory on first use. Keep this directory private and back it up together on encrypted storage while the Client and issuer are stopped. The Ed25519 signing key relies on host file permissions and full-disk protection. It is distinct from a wallet or an OS code-signing identity. File snapshots in the Client include only the selected files. Do not upload the author key, copy it to publishers or commit the author folder.

`node --test tests/roadmap/author.test.cjs` exercises timing, precision, replacement, simultaneous approvals, restart and revocation. `node tests/roadmap/author-client.cjs` opens the Client in Chromium, issues a license, enforces both caps and uses a disposable local HTTPS publisher to play a WAV file. The second redemption is rejected. Use `--native` to test packaged executables.
