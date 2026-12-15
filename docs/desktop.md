# Safecloud 5 desktop

Launch **Safecloud** to open the Client in your default browser. The small local service runs only on this computer. Use **Quit** to stop it. Closing a tab leaves the Client available. Launch Safecloud again to open a fresh tab. The Jet and Drop start only when you choose them on **Network**.

## Pick a download

Use the checksum and GitHub provenance for the exact file you download. CI produces beta files. For publisher-signed distribution see [release and signing](release-signing.md).

| Computer | Download | How to start |
|---|---|---|
| Apple Silicon | `Safecloud-macos-arm64-beta.zip` | Extract and drag Safecloud.app into Applications. Open it, then use the menu bar icon to reopen or quit. |
| Intel Mac | `Safecloud-macos-x64-beta.zip` | Follow the same steps with the Intel archive. |
| Windows x64 | `Safecloud-windows-x64-beta-Setup.exe` | Install for your account and open Safecloud in the Start menu. Uninstall leaves personal data in place. |
| Windows x64 portable | `Safecloud-windows-x64-beta-portable.zip` | Extract all files into one folder. Run Safecloud.exe. |
| Linux x64 or ARM64 | `Safecloud-linux-x64.tar.gz` or `Safecloud-linux-arm64.tar.gz` | Extract the archive, run `./install.sh` inside Safecloud and use the applications menu. |
| Headless server | `safecloud-jet-<platform>-<processor>` with `.exe` on Windows | See [install](install.md). On Linux and Mac, run `chmod +x` on the downloaded file. |

On Mac use **macOS 13 Ventura or later** on either processor. Both libraries bundled with the optional Jet target macOS 13.

On Linux, use a current glibc distribution with a browser, xdg-utils and the full util-linux package. The packaged Jet requires at least glibc 2.33 and the CXXABI_1.3.13 runtime found in GCC 11 or newer libstdc++. Ubuntu 22.04 or newer and Debian 12 or newer provide these versions. The private apps use `flock`, `prlimit` and `setpriv`. Windows requires .NET Framework for the GUI launcher. Keep the Client and Jet executables together. You do not need to install Node for a packaged app.

Beta CI archives use ad hoc signatures on macOS. Windows binaries are unsigned. If your system requires publisher verification, wait for a signed release. An Apple Developer ID build also needs notarization. Linux cross-check Mac ZIPs have `-cross-` in the name and launch the Client directly without the native menu. Use native macOS builds for distribution.

Each distribution includes a plain-text starter guide called `START-HERE.txt`. On macOS it is inside `Safecloud.app/Contents/Resources`. Run either command-line executable with `--help` for a summary and `--licenses` for the embedded licensing notices. The custom source ZIP for the same release contains the source, dependency pins and build instructions.

## First launch

1. The Client listens on `127.0.0.1:17643`. It opens a private link and exchanges the fragment for a per-run browser session. The fragment is removed from the address bar. Keep launch links private. If a browser fails to open, run the installed `safecloud-client --no-open` in a private terminal. On macOS, use the binary in `Safecloud.app/Contents/MacOS`.
2. If a second launch finds that port occupied, the launcher requires proof of the existing instance before opening a browser. Investigate any conflict. Do not forward this port, publish the service through a reverse proxy or share the data folder between running Clients.
3. In **Files**, select files, a folder or a video. Save an [encrypted archive](browser-archives.md) to this computer, a connected drive, a file or a Jet. Keep a Jet link file separately. Choose **Open archive** to browse, edit, restore or sync a folder. Test a restore before relying on any copy.
4. **Apps** gives you Tally, a shared local counter, and Pocket, a private notebook with small attachments. **Open** starts an isolated app origin and grants this browser one hour. Allow the new tab if prompted. **Verify** replays the signed Activity journal against its current local head. **Revoke** blocks a browser from making new requests. **Stop** closes the app. Open it again to use its encrypted database.
5. **Network** reports verified observations from configured Intercloud peers. A fresh installation stays local. **Check network** sends one reachability check to the public bootstrap list, which can observe your network address. The optional terminal flag `--discover` asks for an automatic check at startup and every minute. Start the optional local Jet, then the storage-only Drop for a 64 MiB local storage trial. The Client writes and reads back a fresh encrypted object. The panel shows the verification time and stored size. The local trial earns no payment. Stopping the Jet also stops its Drop.

## Authors

Open **Authors → New license** to sign a time-limited certificate for a website and content root. Track daily playback minutes and Safebux approvals, authorize a segment or revoke a grant. See the [author and publisher guide](quickstart-author.md). Usage is charged to local allowances even when playback never starts. Enabling a license does not enable public payments.

Use **Authors → Request reserved storage** to ask for space. After approval, encrypt files to the Jet and recover them with a separate password and receipt. See [reserved storage](reservations.md).

## Manage your Jet

Choose **Network → Start Jet → Manage Jet** to open a separate local tab with operator privileges. Use **Open Jet** for the visitor view. The manager can hide the graphs, list another HTTPS address, and review or revoke a remote passkey. The desktop Jet saves its first browser port under `optional-jet/browser-origin.json` and reuses it for this profile. If the port is busy, free it and restart the Jet. Changing ports gives a browser Drop a different storage origin. Use a fixed port and a reviewed HTTPS deployment for a public server. See [Jet administration](jet-portal.md).

## Choose a private network

See [configure a private Client](jet-swarms.md#4-point-a-client-at-this-group) to supply an ordered list of direct HTTPS origins and disable the public bootstrap list.

## Optional signed directory

For operator-managed discovery, place a `public-directory.json` file in the account data directory while the Client is stopped. Include exactly two strings, `peer` and `registrarKey`. The peer is the exact HTTPS Jet origin without a trailing slash. Obtain the 64-character Ed25519 registrar public key through an independent trusted channel. A controlled loopback test can also use HTTP. No credentials are stored in this file.

On the next launch choose **Network → Verify directory**. The Client contacts the chosen Jet, checks the registrar signature, rejects older snapshots and hides expired entries. If that Jet serves a verified package directory, **Browse public packages** opens it separately. Opening a link contacts that host and discloses ordinary browser network metadata. No advertised Jet is contacted automatically. Registration proves neither storage nor code validity. See the [registration guide](jet-registration.md).

## Boundaries

- The local service checks the direct host and loopback peer. Mutations require an exact browser origin and a session header. The desktop never accepts user session tokens from cookies or query strings.
- New backups use encrypted SFCL v2 volumes. Bounded parallel workers encrypt 1 MiB chunks. Each volume has its own protection and can travel inside a larger archive. **Open archive** also includes a recovery panel for earlier 32 MiB `SCBACK01` snapshots. This limit applies only to that legacy format. See [archive limits, passkeys and storage policy](browser-archives.md).
- File snapshots cover only files you select. They do not include app databases automatically. The private app keys and encrypted databases use different directories under the local account. Protect both with OS permissions and full-disk encryption. Stop the Client before backing up that account data. A process with access to both directories could decrypt them.
- Each app pins its shipped package CID and separate browser/API ports. Reopening a stopped app reapproves only the same package. Changing code requires an explicit migration. A grant cannot erase information that a browser has already received. Local replay checks up to 2,048 signed transitions. It covers the Activity, including the Pocket title. Notes and attachments use the separately authorized private vault. Replay does not certify vault backups, prove freshness against an external witness or evaluate arbitrary applications.
- The optional Jet and Drop use separate processes and directories and a minimal environment. No Client key or browser session is passed to them. An inherited control channel closes those processes if the Client dies. They still run as the same OS user. This does not provide an OS sandbox. The local Jet disables swarm, operator payments and third-party app execution. Local opaque storage is accessible to trusted local programs. It provides no off-device redundancy.
- HTTPS reachability does not certify storage, membership, availability or public swarm participation. Browser Drop enrollment on a remote Jet uses its own origin. No port forwarding, firewall changes or public registration happen at startup.
- Linux locks the local writer with flock. macOS and Windows use a zero-length SQLite mutex file for the OS lock. No app data is stored in it. Windows flushes files before replacement. Node does not expose directory fsync there, so power-loss durability of directory entries remains unverified.

## Data and troubleshooting

| Platform | Account data |
|---|---|
| macOS | `~/Library/Application Support/Safecloud` including the native menu launch log |
| Windows | `%LOCALAPPDATA%\Safecloud` |
| Linux | `$XDG_DATA_HOME/safecloud` or `~/.local/share/safecloud` |

Keep the installed program separate from this directory. To try the source version after installing dependencies, run `npm run client`. You can select a separate data directory with `--data-dir` and request an unused port with `--port 0`. Browser sessions are bound to their origin. Use the stable default for normal launches.

Run `npm run test:desktop`, `npm run test:browser:client` and `npm run test:desktop-apps` for source checks. After `npm run build:native` run `npm run test:desktop-apps:native`. The workflow additionally tests extracted and installed executables, Linux browser dispatch, the macOS menu and the Windows shortcut. See [verification](../VERIFICATION.md) for the actual environments exercised.
