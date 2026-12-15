# Reproduce the Safecloud 5 tests

> Saved reports, log files and browser captures are in the [full archive](../MERGE_README.md#archived-materials). Source checks can be run from this checkout.

Use [BUILDING.md](../BUILDING.md) to obtain the complete checkout, install both locked dependency sets and build the runtime. The [evidence index](../VERIFICATION.md) records the exact revisions, results, machine scope and remaining deployment limits. The test orchestrator is [scripts/verify-5.cjs](../scripts/verify-5.cjs). It runs real processes in addition to unit suites.

## Verify Jet operations, licensing and storage

With the dependencies installed and the browser setup below, run `npm run test:operators` for the controlled source checks and `npm run test:operators:native` after `npm run build:native` for the eleven packaged scenarios, including [licensed video](../examples/video/), the [dataset read](../examples/datasets/) and the [Editors trial](../examples/editors/). These commands use local test sites, virtual passkeys, local discovery seeds and a registrar fixture. They create no production name or payment. The Linux x64 release job runs both. The complete `verify:5` suite covers the same scenarios as separate checks.

## Linux prerequisites

The complete set runs on Linux x86-64 with the Node version in `.node-version`. Install Git, OpenSSL, Bash, Python 3.11 or later, GNU coreutils, util-linux, a C++ toolchain, xdg-utils, the MariaDB client with `mysql`, PHP CLI with PDO MySQL and a local Chromium. For Debian the following are representative packages.

```sh
sudo apt-get update
sudo apt-get install -y build-essential git openssl python3 util-linux xdg-utils \
  libglib2.0-bin desktop-file-utils php-cli php-mysql mariadb-client skopeo caddy
npx --no-install playwright install --with-deps chromium
php -r 'exit(extension_loaded("pdo_mysql") ? 0 : 1);'
```

To select a different Chromium use `SAFECLOUD_CHROMIUM`. The PHP and MariaDB programs talk to temporary loopback Client servers on dynamic ports. A system MySQL database and administrative credentials are unnecessary. The MariaDB command accepts `--skip-ssl` on this loopback-only path. If your `mysql` command is from a different vendor set `SAFECLOUD_MYSQL` to the absolute path of the MariaDB client. Run tests under an unprivileged account on a clean system. Do not load operator configuration or payment keys. Free the application ports and leave memory and disk for independent processes and browsers.

## Run and inspect

```sh
npm run verify:5 -- --list --native
npm run verify:5 -- --native --screenshots
npm run verify:5 -- --native --only=database,apps
npm run verify:5 -- --native --only=performance
```

The default includes source-only checks. `--native` adds the binary build, launch, protocol, database, browser and workload checks. `--only` selects named sections **without** running their prerequisites. Build the binaries first if filtering out `foundation`. The order is printed by `--list`. Reruns create new `dist/verification/run-*` directories, or set `SAFECLOUD_VERIFY_DIR` to a private directory outside the checkout. The runner continues after a failed check and exits nonzero if any selected command failed.

Each `results.json` records commit, working tree state at start, runtime, command, working directory, duration, exit status and SHA-256 of the corresponding local log. A check can contain many assertions, processes or browser sessions. The legacy console and file browser include UI fixtures. The Drop schema test starts a real Jet and asks the shipped Qbix browser code to create its stores. The EVM checks deploy the compiled contracts to a temporary local chain. The JSON counts commands. Screenshots are optional. Do not publish raw logs, transient launch links, test directories, private test keys or unmanaged screenshots. Review any evidence before sharing it. A hash can match a retained log byte for byte. Durations, ports and random inputs differ across runs.

The legacy Streams schema suite loads the bundled standalone access levels. It runs 26 database cases without a separately installed Qbix plugin. The live browser migration and signed session suites are separate. The cryptography compatibility suite uses the locked library directly and checks both signature directions and both key encapsulation directions.

### Standalone database acceptance

Once both locked dependency sets are installed, run `npm run verify:safedb-v2 -- --native` on a clean Linux checkout. The runner builds SafeScript, the browser assets and Intercloud before testing the source tree. It builds the executables before the packaged checks. The default output is a new folder under `dist/verification/safedb-*`. An explicit `SAFECLOUD_VERIFY_DIR` selects the exact output directory for this runner. Use a new private directory per run. Each row in `results.json` has a status, elapsed time and log digest. The SQL and Activity workload results in the full suite are separate runs.

## Interoperability and certificate renewal

Install [Kubo 0.43.2](https://dist.ipfs.tech/kubo/v0.43.2/), Skopeo, Caddy, Go and the following test tools. Put the installed executables on PATH. An alternative is to set `SAFECLOUD_KUBO`, `SAFECLOUD_SKOPEO`, `SAFECLOUD_CADDY`, `SAFECLOUD_PEBBLE` and `SAFECLOUD_CHALLTESTSRV` individually. Use absolute paths since subprocesses operate in temporary directories.

```sh
go install github.com/letsencrypt/pebble/v2/cmd/pebble@v2.8.0
go install github.com/letsencrypt/pebble/v2/cmd/pebble-challtestsrv@v2.8.0
go install github.com/rhysd/actionlint/cmd/actionlint@v1.7.9
export PATH="$(go env GOPATH)/bin:$PATH"
npm run verify:5 -- --native --interop --only=interop
```

- `npm run test:formats` covers Git, shared folders, OCI, S3 and IPFS. The extra interop checks require a real Skopeo executable and [isolated Kubo](../scripts/verify-kubo.sh). The latter creates a fresh test repo, verifies the loopback and no-bootstrap settings, then runs the block and gateway tests.
- [ACME lab](../tests/lab/acme.cjs) generates the managed Jet Caddyfile, adapts it through Caddy and restricts addresses to loopback. Pebble and its challenge server provide a private CA and DNS. The test requires changed certificate bytes, valid TLS and a WebSocket upgrade before and after renewal. It checks the wrong trust anchor as well. Test lifetimes are deliberately short. Cloudflare and PowerDNS receive local API contract tests. Live DNS, public issuance and real edge behavior require an operator deployment.
- `actionlint .github/workflows/release.yml` and `npm run test:release` validate workflow structure, pinned actions, tag and architecture checks, the file inventory and hash generation. A hosted run is required for GitHub permissions, runner behavior and provenance.

### Additional local storage checks

Install `rclone` and run these commands on Linux after building the executables. They exercise the optional live sections in the older S3 and rclone suites without access to provider accounts.

```sh
node tests/lab/storage-adapters.cjs
node tests/lab/storage-adapters.cjs --native
```

The [storage test](../tests/lab/storage-adapters.cjs) uses a temporary loopback Client, an isolated bucket, a five-minute grant and the real AWS SDK. It runs the rclone CLI against a private filesystem alias in a directory containing a space. The test revokes the grant and checks that the remote holds no files after deletion. The default run uses the source Client. The second run uses the packaged Client. These checks do not exercise public R2, Arweave or Filecoin.

## Docker and two Linux guests

For `--image` install Docker with a Linux engine that can pull the digest in [Dockerfile](../Dockerfile). `npm run test:image` builds the current native x64 Jet into the image, starts it under UID 1000 with capabilities dropped and a loopback port, checks storage over a real WebSocket, restarts it and compares service identities. Docker removes the disposable container and its anonymous volumes at shutdown. The local image can remain in Docker's cache.

The [kernel test](../tests/lab/linux.py) uses two QEMU x86-64 guests with separate kernels, RAM filesystems, host processes, native executables and clocks. They communicate only through a private virtual Ethernet link. Each guest gets 3 GiB and two emulated CPUs. Budget at least 10 GiB available RAM on the test machine and several GiB of temporary storage. KVM, root, public IP addresses and bridge devices are unnecessary.

Use Debian's `qemu-system-x86`, `seabios`, `busybox-static`, `cpio` and a readable `linux-image-cloud-amd64` kernel with matching modules. You can extract packages into a private directory instead of modifying the host bootloader. `SC_LAB_SYSROOT` can point to that Debian package layout with `usr/bin`, `usr/lib/modules`, `usr/share/qemu`, `usr/share/seabios` and `boot`. `SC_LAB_KERNEL` selects the full path to the desired `vmlinuz-*-cloud-amd64`. Use matching uncompressed or xz-compressed `virtio_net`, `failover` and `net_failover` modules. The host's `node`, `flock`, `setpriv` and `prlimit` must be dynamically linked executables. Build `dist/native` with the locked Linux Node first.

```sh
npm run test:kernels
npm run verify:5 -- --native --image --only=image
npm run verify:5 -- --native --interop --image --kernels --screenshots
```

The lab first checks that its status reads use separate connections and reject incomplete replies. To run these checks without QEMU, use `node --test tests/lab/guest-json.test.cjs`. The first guest waits for a new exchange in both directions before disconnecting the network. It records the peer counters again while disconnected. Reconnection requires fresh observations from the same peer on the same boot. A failed request is not proof of an outage.

The guests exercise encrypted replication, package transfer, witness quorum loss and recovery, stale publication rejection, independent replay and cold restore after loss of the first guest. Their tunnels require peer TLS authentication. Timing is affected by software emulation. Separate kernel instances on one physical machine cover network and process isolation. They do not simulate independent physical failure domains, geographic latency or long-term media durability.

## Check the supplied evidence

For a complete local delivery with Python 3.11 or newer, run the following from the source checkout. Give `--delivery` the folder that contains the original ZIP, the JSON delivery record, checksums and the 11 downloads. The archive alone supports the first two commands.

```sh
python3 verification/5.0-update/review.py
python3 verification/5.0-update/review.py 28
python3 verification/5.0-update/review.py --delivery /path/to/Safecloud-5.0-Update
python3 verification/5.0-update/verify-downloads.py /path/to/Safecloud-5.0-Update/Downloads
```

The index supports milestones 1 through 32 and SafeDB 8A through 8M. It checks consistency and reads the available measurements. It cannot authenticate its own source, independently recreate a private log or replace a native platform test. Verify the origin of the archive before running scripts.

For a separate browser check, install Chromium, Firefox and WebKit from the pinned Playwright package. The first command runs 512 local pairing, queue and reopen cycles per browser. The other commands check the optional older author page and the offline reader. To exercise the pinned Editors document methods, see the [Editors instructions](../examples/editors/README.md).

```sh
npx playwright install chromium firefox webkit
node verification/5.0-update/browser-keys.cjs
node verification/5.0-update/legacy-author.cjs
node verification/5.0-update/legacy-author.cjs --native
for engine in chromium firefox webkit; do
  node tests/roadmap/drop-copy.cjs --reader "$engine"
done
```

### Saved Drop after a restart

See the [recovery guide](drop-continuity.md) to exercise the cross-origin reader on Linux using Firefox and WebKit. Both browsers run with persistent profiles and local HTTPS test names. The Chromium command also exercises the authenticated handoff. Keep other copies of valuable files. The browser may clear stored data.

### Rebuild with a Jet running

Use a clean Linux x64 checkout, with the dependencies and pinned Node version installed. The observer starts local Jets in temporary data directories. During the build it checks the original process and opens another Jet. After the build it compares the new files with the prior manifest and starts a third Jet. The test expects a reproducible build of the same revision, architecture and options.

```sh
npm run test:release
npm run build:native
node verification/5.0-update/rebuild-live.cjs --native
```

Each build uses a temporary directory in the output folder to prepare both programs. It checks the pair before renaming each file into place and writes the manifest last. If replacement fails, the builder tries to restore every affected file. If a restore fails, stop new launches and inspect the backup directory named in the error. Windows may refuse a rename while a process has an executable open. Close Safecloud and the Jet, check the old installation and run the build again. Use separate checkouts for parallel builders because the source bundles and payload files are shared within each checkout.

### Paid video playback

Use a disposable development computer with the dependencies installed, Playwright Chromium, OpenSSL and the prepared Safecloud runtime. The first command checks a single payment of 100 test Safebux. The second starts a private Jet and Drop, serves an encrypted six-second test clip, then checks a refused payment, paid playback and a confirmed payment whose playback permit expires before key release. The last case waits for the original deadline without changing the system clock. The recorded charge remains on the local chain. The publisher example blocks a duplicate charge for that segment. The last command repeats the browser exercise with packaged programs. Run from the repository root.

```sh
node verification/5.0-update/safebux-split.cjs
node verification/5.0-update/paid-video.cjs
npm run build:native
node verification/5.0-update/paid-video.cjs --native
```

Set `SAFECLOUD_SCREENSHOT_DIR` to an empty output folder to save the player views. The tests use temporary local accounts with no public network or real funds. Review the recorded results (`../verification/5.0-update/paid-video.json` in the full archive) and the balance and license behavior (`../verification/5.0-update/report.md#paid-playback-in-chromium` in the full archive).

### Registered desktop browser

To repeat the registered Firefox menu check on a disposable Linux x64 desktop, install the Firefox build for the locked Playwright package. Install GIO, Xvfb, D-Bus and desktop-file-utils. Use an ordinary account. The test needs an available port 17643 and the exact documented Linux x64 archive. It sets up a temporary desktop, opens the application twice through its menu entry and observes the resulting Firefox tabs. It never uses the current Firefox profile.

```sh
npx playwright install firefox
node verification/5.0-update/test-default-firefox.cjs /path/to/Safecloud-linux-x64.tar.gz
```

To check the route from a local copy of the website through to a running Jet, extract the static website ZIP into an empty directory. OpenSSL and the full Playwright Chromium installation are required. Run the second command after building the native programs. Each run uses fresh temporary profiles and two local test names for HTTPS. The public DNS service and the deployed website stay out of the test.

```sh
node verification/5.0-update/site-to-drop.cjs /path/to/website
node verification/5.0-update/site-to-drop.cjs /path/to/website --native
```

The signing exercises (`../verification/5.0-update/signing-tests.json` in the full archive) and Mac signature checks (`../verification/5.0-update/mac-cms.json` in the full archive) used temporary identities on disposable copies. The distributed files carry no publisher signature. Follow the [signing guide](signing-guide.md) on the release machines.

## Linux ARM64 release archive

The [ARM64 package lab](../tests/lab/arm64.py) boots a Debian ARM64 kernel in software emulation with two virtual CPUs, 3 GiB RAM, an in-memory filesystem and no network interface except loopback. Run it on Linux with QEMU for ARM, cpio and the locked host dependencies installed. Use an extracted Debian 13 ARM64 package tree for `SC_ARM64_SYSROOT`. The tested tree contains `linux-image-6.12.117+deb13-cloud-arm64`, `busybox-static`, `util-linux`, `libc6`, `libstdc++6`, `libgcc-s1`, `libsmartcols1` and `libcap-ng0`. Supply the official ARM64 Node binary at the version in `.node-version` for the test driver. The Client and Jet use their embedded runtimes.

```sh
export SC_ARM64_SYSROOT=/path/to/debian-arm64
export SC_ARM64_NODE=/path/to/node-v22.21.1-linux-arm64/bin/node
python3 -u tests/lab/arm64.py dist-desktop/Safecloud-linux-arm64.tar.gz
```

You can set `SC_ARM64_QEMU` and `SC_ARM64_CPIO` to full paths and use `SC_LAB_SYSROOT` for a privately extracted x86-64 QEMU package tree. The harness checks both archive members and their execute bits, then runs them as an unprivileged user with no host mounts. It checks the bundled addons and all five SafeScript phases, opens and verifies a private Tally app, runs a Jet and Drop storage round trip, and checks shutdown. Use a real desktop or a separate browser test for menu integration and rendering.

## Nitro device transport

`npm run test:nsm-abi` builds the Linux helper and checks its CBOR request and size limits. Install a C compiler and recent Linux userspace headers with `linux/nsm.h`. For the isolated device test, add the Debian cloud kernel, CPU emulator and initramfs tools from the two-guest instructions above. Check `qemu-system-x86_64 -device help` for `virtio-nsm-pci`. Some distribution builds omit this device. Select a suitable QEMU with `SC_NSM_QEMU`. The lab can run without KVM. The release test used QEMU 10.0.13 with libcbor, the i440fx board, VirtIO PCI and `CONFIG_VIRTIO_NSM=y`.

Run `npm run test:nsm` or add `--nsm` to the full verifier. The [guest](../tests/lab/nsm.py) has no network adapter. It loads the Linux NSM driver and asks the [provider](provider-trust.md) to perform a real ioctl against the virtual device. The test compares all three returned fields with the request. It requires a fresh mutual TLS session to reject the simulated certificate chain with no grant. No trust root or certificate policy changes for this test. It provides no hardware identity or evidence of protected execution.

## Independent dependencies and deployment checks

Run `npm run verify:upstream` separately to reproduce the pinned Intercloud and SafeScript results. For one failing-or-passing exit status across all checks, add `--upstream` to the full command. This option executes the original dependency suites. The upstream results (`../verification/5.0-update/upstream-results.json` in the full archive) are reported even when a dependency command returns nonzero. No patched dependency checkout or test-result substitution is used.

See [provider trust](provider-trust.md) for the real hardware gate. A locally signed fixture cannot establish AWS Nitro attestation. EVM tests deploy and transact on an isolated development chain. Tests move no public funds. Paid-host deployment, a real sponsor and remote impersonation-resistant key release need separate review.

For a desktop release also test the [native packages](desktop.md) on each target through the [workflow](../.github/workflows/release.yml) and validate the [signed downloads](release-signing.md) on clean machines. A Linux cross-build or Wine launch has narrower coverage.
