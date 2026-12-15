# Volunteer storage on a Jet

A browser Drop stores and serves encrypted chunks while the page is connected. The standard Safecloud 5 pilot is unpaid. There is no wallet deposit, automatic payout or promise of earnings.

## Start and stop

1. Choose a Jet you trust. Open the HTTPS address you verified with its operator and select **Launch a Drop**. The direct path is `/Drop`. For a local trial, use **Safecloud → Network → Start Jet → Open Jet → Launch a Drop**. No operator account is needed.
2. Pick MiB or GiB and choose your maximum. The browser estimates available space. Start small. This limit counts stored ciphertext, authentication tags and initialization vectors. Browser indexes and metadata use extra disk space.
3. Check the service and payment information. Select **Set up passkey and launch** and verify a passkey with WebAuthn PRF support. Use a regular browser profile. Allow the browser to store data for this site.
4. Leave the tab open. Check the connection, space in use and bytes returned. Your browser can suspend a background tab. **Stop Drop** or closing the tab disconnects it. Stopping leaves local data in the browser.
5. Return to the exact same site with the same profile and passkey to reconnect. Changing the scheme, hostname or port changes the storage origin. A second address for the Jet does not carry your browser’s inventory with it. Clearing site data can permanently remove the only copy of a chunk.

A Drop can lend unused space to ordinary data. As approved authors or publishers use their reservations, the Drop evicts ordinary chunks first, starting with the least recently used. Lowering your own limit can also evict protected data. Read [how reservations work](reservations.md) before depending on a Drop.

## Watch a live Drop

The chart follows transfers once a second. Switch between recent traffic, storage and the estimated earning rate over a minute or five minutes. **Safebux** distinguishes estimates and pending authorizations from payments. The wallet is the place to check settlement. A volunteer Jet shows that it pays nothing. Recent transfers show real activity, and a quiet Drop can have an empty graph.

On a supported HTTPS Jet you can [save the recovery page and copy encrypted chunks to another authorized address](drop-continuity.md). Prepare while the original site and its data are available. An alias alone cannot transfer a local inventory.

## A smaller local test

**Network → Start Jet → Start Drop** in the desktop Client starts a separate local storage process with a 64 MiB limit. The Client verifies a write and read. This test uses no browser passkey and ends when you quit the Client. Use **Open Jet** to try the browser version instead.

## Privacy and availability

A Jet sees your network address, connection status, public provider identity and storage reports. Use an operator you trust to serve the browser code. This beta cannot guarantee retention or availability. Keep an independent backup, especially before clearing site data or switching browsers. See [Jet dashboards](jet-portal.md), [groups and discovery](jet-swarms.md) and [payment boundaries](compute-payments.md).
