# Run and manage a Jet

Open **Safecloud → Network → Start Jet** on the computer running the Client. Choose **Open Jet** to see the visitor page or **Manage Jet** to open a separate private tab. Both are bound to loopback. Starting the Client alone neither starts a Jet nor enrolls in a public network. The desktop Jet chooses a visitor port on the first launch and saves it in `optional-jet/browser-origin.json`. Later launches reuse it so a browser Drop can find its existing inventory. If the port is busy, stop the conflicting service before starting this Jet. The private manager uses a separate temporary port and a new link on each launch. For stable remote hostnames, use a standalone Jet with a fixed loopback port behind your HTTPS proxy.

## Start a standalone Jet

```sh
safecloud-jet --port 8090 --manage
# From the source checkout
node bin/jet.js --port 8090 --manage
```

The visitor URL is `http://localhost:8090/`. The terminal prints a **separate private manager link**. Anyone with that link and access to that computer can administer this run. Keep the link and the terminal log private. The browser removes the fragment on opening. After refresh, reopen the link. The desktop Client passes this link to its parent process privately. Restarting the Jet creates a fresh link. Never publish or proxy this manager port.

| Setting | Effect |
|---|---|
| Fresh standalone Jet | Public aggregate dashboard on the configured listener. Default listener is loopback. |
| **Manage Jet → Show usage to → Operators only** | Save the choice in `jet-dashboard.json` beside the config. The visitor page stays available with **Launch a Drop**. |
| `--dashboard private` or `--private` | Pin the private dashboard for this run. |
| `--dashboard public` | Pin a public dashboard for this run. |
| `Safecloud.ui.dashboard` | Pin `public` or `private` in configuration. CLI takes precedence, followed by config and then the saved choice. |
| `Safecloud.network.mode` set to `private` | Start with private statistics on a fresh installation. Select independent discovery and membership separately. |

Changing visibility clears graph history and restarts transfer totals. The Jet refuses to hide the visitor dashboard if public aggregate sharing or managed registration is enabled. Disable those publishers explicitly before going private. Previously published records can persist in caches. Hiding a graph does not restrict connections, encrypt traffic, withdraw DNS or change a swarm. See [network choices](public-network.md).

At `/Safecloud/`, visitors can open `/Drop` and choose a quota before consenting. **Client connections** counts storage sockets excluding connected Drops. Multiple tabs may be multiple connections. **Active accounts** counts distinct signed-in identity users when enabled. **Offered** and **Used** reflect connected Drops' reports in binary units. Transfer graphs count successfully sent and returned ciphertext bytes. These figures are operational estimates, unsuitable for charging or verifying replication. The 5 minute, 1 hour and 24 hour views retain aggregate samples in memory. Reloading a page does not manufacture samples. Restarts clear them. Operators can pause and inspect points with a pointer, arrow keys or the data table. Private visitors receive basic availability and payment capability only.

## Approve reserved space

Open **Reserved storage** in the local manager to share your Jet ID, review competing requests together and end grants. See [allocation, eviction and file retrieval](reservations.md). A preapproved remote passkey cannot control this ledger.

## Add a second HTTPS address

1. Set up DNS and HTTPS for both names. Preserve the external Host and strip incoming proxy headers at your trusted reverse proxy. Use direct TLS or a same-host proxy to loopback which sets `X-Forwarded-Proto: https` itself. Keep operator pages uncached. A [managed address](jet-registration.md) is optional. The website at `safecloud.tech` is separate from managed names such as `silver-otter-8f2c41a9d0-jet.safecloud.network`.
2. In **Manage Jet → Domains and operator passkeys**, add an exact HTTPS origin, for example `https://jet.example.org`. Include a nonstandard port if applicable. Use canonical lowercase DNS names with no path or wildcard. This creates no DNS record and grants no access.
3. Open **Create passkey** at that origin. Verify the browser address and create a user-verified ES256 passkey. The browser produces a public enrollment record. Return to the owner tab, paste that record under the matching origin, choose **Review passkey** and compare the fingerprint on both screens before approving. Only approve records you created. Visiting a page or being the first visitor can never complete this step.
4. Use **Sign in** and save the private operator URL in a trusted place. Repeat for the alternate origin before the first one becomes unavailable. Every origin uses an independent RP ID and key. Only the public records are saved beside the config in `jet-domains.json`. Back up that file privately along with the Jet configuration.
5. Choose **List address** only if visitors should see an alternative on this Jet. The operator path, key list and private manager link stay out of the public list. An active managed lease also supplies a visitor address. A managed name alone grants zero admin rights.
6. Revoking a passkey ends its active operator sessions. Removing an address revokes all its dynamic operator records. Change pinned records in configuration and restart. Losing every remote passkey still leaves the launcher owner able to manage the Jet. Remove approval before giving up control of a DNS name.

Remote sessions are HTTPS-only, host-bound and expire in one hour. They start read-only. An operator may explicitly grant dashboard edits or full authority to add other operators in the Jet configuration. Do this only for trusted administrators. Example with a pre-provisioned address follows. Generate a random path and replace both public fields using an enrollment record.

```json
{
  "Safecloud": {
    "node": {"host": "127.0.0.1", "port": 8090},
    "admin": {
      "path": "/operator-REPLACE_WITH_32_RANDOM_URL_SAFE_CHARACTERS",
      "allowDashboardChanges": true,
      "allowDomainChanges": false,
      "sites": [
        {
          "origin": "https://jet.example.org",
          "advertise": false,
          "credentials": [
            {"id": "BASE64URL_CREDENTIAL_ID", "publicKeySpki": "HEX_DER_SPKI_PUBLIC_KEY"}
          ]
        }
      ]
    }
  }
}
```

The previous single `admin.origin` and `admin.credentials` fields are supported. Never put private keys in those fields. Configuration-pinned sites are immutable from the browser. A maximum of 16 sites and 20 independent passkeys per site apply. WebAuthn keys, sessions and browser storage stay separate between domains. A new domain does not automatically contain old IndexedDB data. Use the separate [App account page](account-continuity.md) at `/Safecloud/account/` to link private application data. It appears only on an explicitly approved HTTPS origin when the identity service and vault are enabled. The legacy local console requires explicit local mode and separate safeguards. Never expose it through a proxy. First-visitor Streams administrator registration has been removed.

## Network membership

A configured Jet shows its public or private group, peer count and sharing state in the operator view. Read [Jet swarms and independent discovery](jet-swarms.md) before opening a listener outside the machine.

## Verify

Run `node --test tests/roadmap/jet-control.test.cjs`, `node tests/roadmap/jet-dashboard.cjs` and `node tests/roadmap/jet-origins.cjs` with Chromium and OpenSSL installed. The last two support `--native` after a native build. They use temporary local data and virtual passkeys. Verify physical authenticators, TLS, proxies, DNS and deployment access separately.

## Prepare for an address change

Configure [Drop recovery](drop-continuity-operator.md) before retiring a hostname. Every volunteer must [opt in on the original browser](drop-continuity.md). The origin allowlist for operator sign-in, account linking, peer discovery and encrypted Drop copying are separate decisions.
