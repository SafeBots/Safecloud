# Start a Jet

A Jet connects Clients to Drops and can serve applications. A new standalone Jet shows public aggregate statistics on its listener. The listener defaults to this computer. Public visibility, network membership and managed DNS are separate choices.

## From the desktop Client

1. Open **Network → Start Jet**. Choose **Open Jet** for the visitor page. A visitor can [launch a browser Drop](quickstart-drop.md) without operator rights.
2. Choose **Manage Jet** from the Client. This opens a separate local management page. Save the statistics preference, review a reservation or approve an administrator’s public passkey record there. Protect the private launch link. No website visitor can claim the Jet.
3. Stop the Jet in **Network** or choose **Quit** to stop the Client and the optional services. The local Jet remembers the visitor port for this profile so an existing browser Drop can reconnect.

## From a terminal

Use the standalone Jet package for your operating system, or follow [the source build](../BUILDING.md) first. Run one of these commands from a dedicated writable directory or the source root respectively.

```sh
safecloud-jet --port 8090 --manage
# Source checkout
node bin/jet.js --port 8090 --manage
```

Open `http://localhost:8090/` for the visitor page. Open the separate private link printed by the terminal to manage this run. Only the visitor listener belongs behind a public HTTPS proxy. Keep the manager on the host, keep its link out of shared logs and back up the Jet’s configuration and state before upgrades.

Use `--dashboard private` to restrict statistics for this run. Both public and private visitor pages still offer **Launch a Drop**. To run your own independent group, configure peer keys, discovery and access separately. A private graph alone does not restrict access to the network.

- [Operator controls and HTTPS addresses](jet-portal.md)
- [Private groups and public discovery](jet-swarms.md)
- [Optional names under safecloud.network](jet-registration.md)
- [Separate passkeys and encrypted account access](account-continuity.md)
- [Storage requests and priority](reservations.md)
- [Publishing aggregate statistics](public-network.md)

Starting a Jet creates no public hostname, paid service or wallet by itself. Managed naming requires a configured public registrar and a verified lease. Paid operation requires separate funding and settlement.
