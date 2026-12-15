# Keep a browser Drop available when a Jet changes address

Open a trusted Jet and choose **Launch a Drop**, or visit its HTTPS address followed by `/Drop`. The page knows its Jet. You only need an alternate address if you are recovering the original connection. Each browser profile and origin (scheme, host and port) has separate storage. Registering two DNS names for one Jet does not share a passkey or IndexedDB.

Choose the operation that fits the situation.

| Goal | Where to start | What happens |
|---|---|---|
| Move the Jet to another machine under the same URL | Open the usual `/Drop` after the operator has moved the service and kept the same identity | The same browser profile can reopen its local storage. |
| Keep serving from the original storage after its web server goes offline | Open the previously saved `/Drop/recover` at the original address | The original page verifies a different address for the same Jet. It keeps the same Drop identity and local inventory. |
| Make a separate copy on another address before losing the original | Launch a new Drop at the destination and use **Bring copies here** | The destination verifies encrypted chunks and registers its own inventory. The original remains intact. |
| Keep access to a private app at another address | Use [account continuity](account-continuity.md) while both sites still work | A separate passkey can unwrap the same application data key. This does not copy a Drop. |
| Recover after the browser cleared the original site's data | Use your other verified copies or restore a backup | The Jet cannot reconstruct a deleted browser database or an evicted service worker. |

## Prepare on the original site

1. Ask the operator to [enable recovery](drop-continuity-operator.md) on the trusted HTTPS sites. Keep control of the original domain. Copying to someone else's server with a similar name is unsafe.
2. In the browser profile holding the chunks, [launch the original Drop](quickstart-drop.md). Check its stored bytes and connection. In **Drop recovery**, select **Save recovery page**. This choice is optional. If the section is missing, check the Jet configuration, browser support and HTTPS.
3. Wait for confirmation, then bookmark **Open saved page**. The address should end in `/Drop/recover`. The browser pins the Jet's recovery public key and saves an integrity-checked copy of the public interface. Save the replacement address separately. You may also request persistent storage in the dashboard.
4. Under **Where copies are allowed**, approve only addresses you trust with the encrypted chunks. Approval can be prepared before a transfer route goes live. A Jet must still sign the specific direction of each transfer. **Stop sharing here** withdraws future access at that address. It leaves previously verified copies in place.

Safecloud checks the files it saves before the recovery page takes over. If the browser reports a successful cache write but returns no file, the service worker saves that verified public file in a separate IndexedDB database. An explicit storage or quota error stops installation. Keep the original page online until you see **Saved**.

If the browser removes the service worker but keeps your preferences, the original Drop will offer to save the page again. Reopen it while the original site is still available and trusted. Existing approvals remain in effect. Review the listed addresses before using them.

**Keep independent backups.** An ordinary profile may still discard data when storage is low or a site has been unused. The browser decides whether to grant persistence. Private browsing, browser cleanup, changing devices and administrator policies can all remove access. A service worker cannot guarantee a final warning or a chance to copy data before eviction.

## Copy before the move

Use the **same browser profile** at the destination URL.

1. Set up its own Drop. Choose a limit with room for the new copies. Save its recovery page too. Check the exact source under **Bring copies here**.
2. Select **Copy encrypted chunks** for an approved transfer, or **Copy when available** for a planned transfer. The latter waits for a signed notice. While the dashboard is active it checks when you launch, about every 15 seconds, and on **Check for updates**. Each listed source has its own controls. Choosing one never requests the others.
3. Keep the destination open. If the original and destination can share access to the original site's storage, an invisible, read-only frame can finish the transfer. A browser that partitions storage may show **Allow access to this Drop** inside the page. This uses a direct click to request storage access. On some browsers permission may include cookies or leave IndexedDB isolated. Safecloud checks for the actual saved database.
4. If the frame is blocked, the browser requires a separate visit, or the original site needs your approval, use **Open original address**. Read the origin in the address bar and the verified destination in that window. Select **Allow encrypted copies** only if both match. A popup blocker, cross-origin isolation or an evicted worker can prevent this fallback.
5. Watch for the verified chunk count and bytes. **Pause copies** preserves acknowledged batches. If the page closes during a copy, return to that Drop and launch it again. An authorized, unfinished copy can resume. A paused one requires another click. Resuming rechecks earlier batches. If the inventory changed or a batch failed, inspect the message, restore connectivity or free space and try again.
6. After **Verified**, test retrieval and decryption from the publisher's side with the original Drop disconnected. If the source changed, choose **Check copies again**. A finished operation is a single copy, without continuous mirroring. Verify backups before changing DNS or retiring any origin.

The copy runs in the background **while the page is open and running**. Browsers may throttle suspended tabs. An off-screen reader cannot bypass Safari's tracking prevention or storage partitioning. Loading a reader may disclose the address and timing of the visit to the other site. Even when the original server is down, the installed worker may still respond in a first-party window if the browser retains that registration, its cache and IndexedDB.

## Reconnect through a verified alternative

1. In the original profile, open the original `/Drop/recover` bookmark. When a request to `/Drop` fails, its saved worker can also offer the recovery page. Prefer the bookmark during a planned change.
2. Choose or enter an approved replacement origin. Select **Verify Jet identity**. The page requires a fresh signed response for the exact source and destination from the Jet key it pinned earlier. A name listed as a suggestion may have been retired.
3. Review both addresses and choose a limit large enough for the stored data. Select **Reconnect with original passkey**. The old domain remains the WebAuthn relying party. The private passkey stays in the authenticator. The other Jet address carries the connection.
4. Confirm the stored amount and test a read. Fresh approval is requested before registration and periodically during the connection. If approval expires or the Jet withdraws the route, the recovered connection stops. Return to the original address for future sessions.

**Never rely on a saved page after someone else gains control of its origin.** A new operator could change the code served from that site. Resolve a changed signing key through a trusted channel before re-enrolling. Recovery cannot replace an operator's backup of the Jet identity, metadata, content links or publisher index.

## What moves and what stays

- The read-only widget returns an inventory summary and ordered encrypted chunk batches. A different site cannot read IndexedDB directly. Both ends bind messages to the expected origin, window and transfer ID. Fresh challenges require a valid, short-lived Jet signature. The original checks its local permission again before sending a batch.
- Each page has at most eight chunks and normally up to 1 MiB decoded, including IVs and authentication tags. A single larger record can use up to 4 MiB. The receiver checks the content identifier against ciphertext and tag, compares the IV separately, verifies the stored result and waits for Jet acknowledgement. The receiving Drop has no publisher plaintext key. A successful copy does not establish that the contents are decryptable.
- A copy cannot evict existing chunks to create space. Existing identical chunks are reused. Copied chunks consume ordinary free space and are subject to later eviction. A publisher must arrange [reservations](reservations.md) at the destination independently. The original retains its leases, signing material, payment authorizations, service history and passkey.
- **Remove recovery settings** removes this origin's saved recovery key, permissions, transfer checkpoints, service worker and public pages from both types of browser storage. Close other saved windows. It leaves the original Drop data and passkey intact. Removing the whole site's browser data is a different operation and can erase the inventory.

## Reproduce the checks

From a built [source checkout](../BUILDING.md) with Node 22, OpenSSL and the pinned Playwright Chromium installed, run the following commands.

```sh
node --test tests/roadmap/drop-continuity.test.cjs tests/roadmap/drop-worker.test.cjs
node tests/roadmap/drop-copy.cjs
node tests/roadmap/drop-continuity.cjs
```

Add `--native` to each of the two browser commands after building the Linux Jet. For an isolated inventory reader check, use `node tests/roadmap/drop-copy.cjs --reader firefox` or select `webkit` or `chromium` after installing that browser. The full HTTPS test uses local names, temporary TLS certificates, disposable data and virtual passkeys. For a separate Linux check of the saved page and read-only widget, install the pinned Playwright Firefox and WebKit engines, OpenSSL and the NSS `certutil` utility. Firefox uses a new temporary certificate store. WebKit accepts a local certificate in an isolated test profile. The two HTTPS names resolve only to the test Jet.

```sh
node tests/roadmap/drop-reader-https.cjs firefox
node tests/roadmap/drop-reader-https.cjs webkit
```

These checks create a synthetic encrypted inventory, close the original listener, restart the browser and use the saved window to approve a transfer. They also remove the worker, save the page again and check that clearing recovery leaves the inventory in place. Add `--native` for the packaged Jet. This covers the public reader and a test receiver. The separate Chromium trial uses actual authenticated Drop connections. Linux WebKit cannot establish behavior on a physical iPhone or a Safari profile.
