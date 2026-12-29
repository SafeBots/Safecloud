# Safecloud 5.5

**A storage network no one owns.** Anyone can contribute storage by opening a Drop in a browser tab. The browser stores and serves encrypted pieces of files without mining. You can also run a Jet, the server that helps people find those pieces. Jet operators can join the public network or keep a group private.

The desktop Client opens in your default browser. You can back up files and run private apps on your own computer before connecting to a Jet. Developers can also ask a group of independent nodes to witness selected changes. A [Safebox](docs/Safebox.md) extends a Jet with attested compute — async workflows, trusted AI, and server-side SafeScript execution in an environment the operator cannot inspect.

[Back up in your browser](docs/browser-archives.md) · [Install the desktop Client](docs/desktop.md) · [Run a Jet](docs/install.md) · [Deploy to AWS/Azure](docs/cloud-deploy.md) · [Safebox architecture](docs/Safebox.md) · [Public and private groups](docs/jet-swarms.md) · [Build from source](BUILDING.md) · [Try the examples](docs/examples.md) · [Test evidence](VERIFICATION.md)

**Updating an existing 4.8 checkout?** Follow the [GitHub merge instructions](MERGE_README.md) before installing dependencies.

## Try the desktop beta

Use the release matching your system. Check its origin, signatures and checksums using the [release guide](docs/release-signing.md) and [publisher signing instructions](docs/signing-guide.md). The automated builds are prerelease artifacts. macOS builds use ad hoc signing and Windows builds need publisher signing.

| System | File from the native release workflow | Launch |
|---|---|---|
| Apple Silicon, macOS 13+ | `Safecloud-macos-arm64-beta.zip` | Extract, move Safecloud.app to Applications and open it. |
| Intel Mac, macOS 13+ | `Safecloud-macos-x64-beta.zip` | Use the Intel app the same way. |
| Windows x64 | `Safecloud-windows-x64-beta-Setup.exe` | Install for your account and select Safecloud in the Start menu. |
| Windows x64 portable | `Safecloud-windows-x64-beta-portable.zip` | Extract the whole folder and open Safecloud.exe. |
| Linux x64 or ARM64 | `Safecloud-linux-x64.tar.gz` or `Safecloud-linux-arm64.tar.gz` | Extract, run `./install.sh` in the Safecloud folder and launch from the applications menu. |

1. Open **Apps** and try **Tally**. Change the counter, then verify the signed history. Use **Pocket** to save a local note and attachment.
2. In **Files**, choose a folder, files or a video. Save to your computer, a connected drive or a Jet. Keep the link for a Jet backup and protect the key separately. File backups do not automatically include your app databases.
3. Use **Authors** to issue [time-limited domain licenses](docs/quickstart-author.md), track daily playback and Safebux allowances, or [request storage](docs/reservations.md) from a Jet.
4. **Network** is optional. A fresh profile stays local. **Check network** contacts bootstrap services. Use [Manage Jet](docs/jet-portal.md) for visibility and approved domains. The optional Jet and Drop trial runs on this computer. Keep a separate backup for recovery from device loss.
5. Choose **Quit** to stop the Client and its child services. Closing a tab leaves the Client running. Launch again to reopen it.

Use [the Jet quick start](docs/quickstart-jet.md) or [launch a volunteer Drop](docs/quickstart-drop.md). Public registration is optional and uses `safecloud.network`. A managed name grants no operator permissions. Approve a second HTTPS domain and test its passkey before you need it. Read about [linked accounts](docs/account-continuity.md) and [independent Jet groups](docs/jet-swarms.md).

The Client listens on `127.0.0.1:17643`. Keep the private launch link secret. The [desktop guide](docs/desktop.md) covers reopening, manual launch, account files and uninstalling. A headless Jet is a separate download for server operators.

## Build or develop

From a Git clone, run `git submodule update --init --depth 1` to fetch the four pinned dependencies. If you downloaded the 4.8 upgrade ZIP, run `node merge-5.cjs` in the checkout first. See [BUILDING.md](BUILDING.md) for the toolchain and platform steps. From the repository root with Node.js 22.21.1 and its npm installed, run the following.

```sh
npm ci
npm install --prefix upstream/intercloud
npm run deps:verify
npm run build:runtime
npm run build:intercloud
npm run client
```

To host the [developer portal](docs/developer-portal.md) locally, run `npm run jet -- --port 8080` and open [the guides](http://127.0.0.1:8080/developers/). You can also open `web/developers/index.html` directly. The [documentation index](docs/README.md) maps use cases to working examples and code.

| Role | What it does | Trust boundary |
|---|---|---|
| Client | Decrypts authorized data, runs private Activities and provides scoped MySQL and S3 access. | The owner controls the keys. A remote operator must be explicitly trusted or meet the required attestation policy. |
| Jet | Routes storage, serves applications, operates public services and can witness changes. | Private tenant storage stays encrypted. The authorized Streams service sees the messages it processes. |
| Drop | Stores and returns assigned opaque objects and can participate in bounded observation. | No general third-party app execution. |

A SafeScript **Activity** owns a versioned state and journal. Independent Activities can run concurrently. Cross-Activity work uses signed events and retries. A scoped Intercloud certificate proves an ordering decision under its configured quorum assumptions. Use independent replay for public business logic and a trusted execution policy for confidential computation.

## Run a Jet or publish a work

- [Manage a Jet](docs/jet-portal.md) from its launcher. Give visitors a public dashboard or restrict the numbers to operators. Both views let visitors launch a Drop. Visiting a new Jet never confers ownership.
- [Choose a Jet group](docs/jet-swarms.md) and, optionally, [request a name](docs/jet-registration.md) such as `foo-bar-jet.safecloud.network`. An operator can also use independent DNS and HTTPS. Set up [separate passkeys and account recovery](docs/account-continuity.md) for each permitted origin before an outage.
- In **Authors**, [issue a domain license](docs/quickstart-author.md) with a UTC interval, daily playback minutes and a daily Safebux ceiling. [Request storage](docs/reservations.md) separately. A reservation protects eligible writes on an assigned Drop. Keep another copy of important files.

## Safebox and trusted compute

A Jet stores encrypted data. A [Safebox](docs/Safebox.md) runs computation on that data in an attested environment — the operator never sees the plaintext.

- **Async workflows** — submit SafeScript handlers that run server-side 24/7 without a browser tab open. Automatic licensing, multi-party signing, storage settlement.
- **Trusted AI** — inference inside an attested enclave. PII redaction, content moderation, language detection, AI agents acting on encrypted data while the user is offline.
- **On-chain settlement** — the [OpenClaiming](docs/deploy.md) contract and the Safebux ERC-20 token handle payments. Atomic policy splits distribute each payment to creator, infrastructure, and protocol in one transaction. See `local-evm/` for the contracts and deployment scripts.

The progression from Drop to Safebox is documented in [docs/Safebox.md](docs/Safebox.md).

## What has been verified

This is a **controlled beta**. Review the [32 milestone gates](Safecloud-5.0-roadmap.md), [SafeDB 8A–8M](docs/safedb-v2.md), measured results (`verification/5.0-update/report.md` in the full archive) and [open deployment gates](TODO.md). The tests include browser sessions, multi-process failures, two isolated Linux guests, real PHP and MariaDB clients, local contract settlement and desktop packaging.

Live Safebox delegation requires a measured deployment. Public admission, DNS, public payments and platform distribution require separate operator verification. Some original pinned upstream suites report failures. The supported Activity profile is deliberately bounded.

The [release notes](RELEASE_NOTES.md) summarize the changes. The [earlier architecture and API reference](REFERENCE.md) and reconstruction inventory in the full archive preserve historical context.

## License

Safecloud is distributed under [GNU AGPL version 3](LICENSE). Use `--licenses` on a packaged Client or Jet for the bundled notices. Distribute the matching source archive with binaries.
