# Safecloud 5 documentation

Start with [desktop installation](desktop.md), [the build guide](../BUILDING.md) or [a runnable example](examples.md). For the interactive version, open `web/developers/index.html` or use the [portal on your Jet](developer-portal.md).

## Use the system

| Goal | Guide |
|---|---|
| Back up files, run Tally or Pocket, control the optional Jet and Drop | [Desktop](desktop.md) |
| Share a folder with invited contacts, chat, manage roles and nicknames | [Groups and nicknames](identity-exchange.md) |
| Launch a browser Drop and choose a quota | [Volunteer storage](quickstart-drop.md) |
| Operate the visitor page and approve remote administrators | [Start a Jet](quickstart-jet.md) and [Jet management](jet-portal.md) |
| Prepare for a browser Drop's change of address | [Save or copy a Drop](drop-continuity.md) and [configure the Jet](drop-continuity-operator.md) |
| Use passkeys on two independently reachable domains | [Encrypted account continuity](account-continuity.md) |
| Choose public or private peer discovery and alternate addresses | [Jet swarms](jet-swarms.md) |
| Give a publisher a license with daily playback and spending allowances | [Authors and publishers](quickstart-author.md) |
| Request priority, upload a file and recover it by receipt | [Storage reservations](reservations.md) |
| Start a headless Jet or Docker service | [Install and operate a Jet](install.md) |
| Manage Jet names, HTTPS, directory signatures and cached listings | [Registration](jet-registration.md) and [network statistics](public-network.md) |
| Integrate PHP through local MySQL or store encrypted receipts with SigV4 | [Client databases](client-databases.md) and [private S3](s3-client.md) |
| Understand the storage engine, migration, durability and replication gates | [SafeDB v2](safedb-v2.md) |
| Explore Git, IPFS, OCI and object storage | [Integration guide](../web/developers/integrations.html) and [interoperability tests](verification.md) |

## Build an application

| Goal | Guide |
|---|---|
| Sign in with a passkey, send messages or edit shared Yjs text | [Browser SDK and Daybook](browser-sdk.md) |
| Compare Qbix Streams and the Jet, or connect an editor | [Tier 1 comparison](streams-compatibility.md) and [Editors integration](editors-integration.md) |
| Verify an author and the order of a Stream's messages | [Stream proofs](stream-proofs.md) |
| Implement and replay a method | [SafeScript Activities](activities.md) |
| Publish a package, admit a deployment and launch an isolated browser app | [Applications](applications.md) |
| Journal scheduled HTTPS effects and authenticated replies | [External effects](effects.md) |
| Select owner, operator or attested private execution | [Provider trust and the Nitro hardware gate](provider-trust.md) |
| Price requests, settle claims or share a sponsor budget | [Compute payments](compute-payments.md) |
| Interpret voter participation and payments | [Watcher accounting](watcher-accounting.md) |
| Maintain an earlier Jet HTTP handler | [Compatibility guide](../SafeScript.md) and [handler billing](app-compute.md) |

## Verify a release

- The [roadmap](../Safecloud-5.0-roadmap.md) maps all 32 gates to implementations and tests.
- The [verification guide](verification.md) gives prerequisites and commands. The report (`../verification/5.0-update/report.md` in the full archive) states the measured results and environments. Check the [remaining gates](../TODO.md) before public operation.
- [Sign the desktop packages](signing-guide.md) includes the full release-owner checklist, with Apple Developer ID, SSL.com and Linux commands.
- [Build, publish and sign](release-signing.md) describes GitHub Actions, Developer ID and notarization, Windows Authenticode and Linux OpenPGP.
- The [implementation notes](implementation/) and [earlier reference](../REFERENCE.md) give historical design context. The current guides above define the tested deployment profiles.
