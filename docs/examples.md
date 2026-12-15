# Safecloud 5 examples

Run the examples from the repository root with the [pinned Node version](../.node-version). The complete source archive includes the pinned submodules. For a new Git clone run `git submodule update --init` first. The integration checks use a private loopback network. No external storage accounts, wallet balances or domain names are required.

```sh
npm ci
npm ci --prefix upstream/intercloud
npm run deps:verify
npm run build:runtime
npm run build:intercloud
npx --no-install playwright install chromium
```

On Linux install util-linux, PHP CLI with PDO MySQL and a MariaDB client. For tests using Playwright on a fresh Linux runner, install its system dependencies as described in the release workflow.

| Application | Start or run | What to try | Integration check |
|---|---|---|---|
| [Licensed video](../examples/video/) | `node examples/video/trial.cjs` | Decode encrypted video frames until the domain reaches its daily spending cap | Append `--native` for packaged Jet and Drop processes |
| [Research dataset](../examples/datasets/) | `node examples/datasets/trial.cjs` | Read 104 KiB of a 64 MiB fixture across two Jets with scoped encryption keys | Append `--native` for packaged Jet and Drop processes |
| [Daybook](../web/room/) | `node examples/room/start.cjs ./daybook-data 17910` | Enroll two passkeys in separate profiles, post chat messages and make offline Yjs edits | `npm run test:daybook` and `npm run test:room` |
| [Tally](../examples/activities/counter/) | `npm run client` then **Apps → Open Tally** | Add to a counter, check its journal, then revoke browser access | `npm run test:applications` |
| [Pocket](../examples/activities/pocket/) | `npm run client` then **Apps → Open Pocket** | Save a note and attachment, restart, restore it and verify the notebook title history | `npm run test:desktop-apps` |
| [Ticket reservations](../examples/activities/reservation.cjs) | `npm run market` | Observe one sale and one release after insufficient funds | `node tests/activities/events-live.cjs` |
| [Public package registry](../web/registry/) | `npm run registry` | Browse, inspect and verify published content across two independent keys | `npm run test:registry` |
| [PHP checkout](s3-client.md) | `npm run test:checkout` | Commit a purchase with PDO and store a signed S3 receipt using separate limited credentials | `npm run test:client-mysql` and `npm run test:checkout` |
| [Private SQL](client-databases.md) | `npm run test:db-replication` | Share a projected table, apply a signed update and recover after losing a writer | `npm run verify:safedb-v2 -- --native` |
| [Dispatch](effects.md) | `node --test tests/activities/effects.test.cjs` | Execute a scheduled HTTPS request and recover a lost reply | The test launches its own local authenticated HTTPS service |
| [Paid computation](compute-payments.md) | `npm run test:evm` then `npm run test:compute` | Compare individual and sponsored jobs using a real contract on an ephemeral local chain | `npm run test:compute:native` |

Run `npm run build:native` before using a native test command. Native tests launch the packaged service or use its bundled phase worker as documented in the test. No example depends on publicly reachable Safecloud services.

## Daybook and Pocket

The [browser guide](browser-sdk.md) includes the enrollment commands for Alice and Bob. Daybook uses the built-in Jet identity and Streams endpoints. Stream metadata and messages are visible to the authorized Jet. The notes shared in Daybook and the private vault in Pocket have different trust boundaries. Pocket uses scoped local document revisions and encrypted storage. The operator of a public Jet does not receive those records. Neither app provides a guarantee against code compromised on the app's own origin.

## Marketplace

The [market package](../examples/activities/market/) provides two types, inventory and wallet. [The policies](../examples/activities/market-policy.cjs) pin both keys and the package. Inventory holds one ticket and emits a signed debit. The wallet starts with ten credits and receives a request for seven. After it accepts, inventory commits the sale. The second debit exceeds the balance. Its authenticated refusal releases the hold. Timeouts keep the hold pending because payment might already have happened. The multi-process test exercises four abrupt stops, duplicate messages, signed compensation and PHP replay. Demo credits are local business state. See the paid computation example for blockchain settlement.

## Signed dataset example

Run `npm run test:catalog` to publish [four synthetic readings](../examples/activities/stations/samples.json) and catalog metadata through the same signed package registry. The example dedicates these original synthetic readings to the public domain under CC0-1.0. The package binds the source path, retrieval date, license, exact byte count, SHA-256 and CIDv1. A second Jet mirrors it. An authorized observer fetches each copy, measures the actual bytes and signs an observation. The public catalog Activity rejects mismatches and records the successful checks. After both Jets stop, an independent replay verifies both records. The observation is an assertion by the observer, with the code and data available for verification. It cannot establish future availability. No live external data has been ingested.

## Public registry

`npm run registry` starts a disposable Jet and prints its URL and the two publisher keys. Open the URL, select **Publication details**, compare the publisher key with the expected one, and choose **Verify & download**. Ctrl+C removes the disposable registry. The download contains the original publisher statement and immutable package as JSON. Nothing is installed automatically.

The browser reads `/Safecloud/packages/v1` on the same Jet. It verifies Ed25519 OCP publication statements at their signing time and follows version links. On download it rechecks the manifest, handler and asset hashes. The browser verifies the information received. A Jet can omit a newer version or withhold the code. Authenticate publisher keys separately and use [the CLI](applications.md) to compare peers or enforce a minimum version. Keep an independent trusted copy of the verifier when the serving Jet is untrusted.

To consume the same read-only API from a trusted page load `/js/activity-client.js` followed by `/js/safecloud-sdk.js`. Supply an independently authenticated 64-character publisher key. The SDK does not use browser cookies or authorize execution.

```js
async function latestPackage(publisher, name) {
  const rows = await SafecloudSDK.listPackages({publisher});
  const match = rows.filter(row => row.name === name)
    .sort((a, b) => b.version - a.version)[0];
  if (!match) throw Error('No matching publication');
  return match.download();
}
```
