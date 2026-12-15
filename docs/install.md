# Install and operate a Safecloud 5 Jet

For the browser-based desktop application, start with [Install the Client](desktop.md). That package includes its own optional local Jet. A **headless Jet** is a separate server process. It routes storage, serves the Jet portal and can host explicitly enabled public services. An operator who starts a Jet does not receive any Client's tenant keys.

## Binary release

Use the [release workflow](../.github/workflows/release.yml) output for the operating system and processor. Downloads named `safecloud-jet-linux-x64`, `safecloud-jet-linux-arm64`, `safecloud-jet-macos-arm64`, `safecloud-jet-macos-x64` and `safecloud-jet-windows-x64.exe` contain the server. The desktop installer is a different file. Pick the release explicitly. Beta downloads can be prereleases.

Verify the producing repository, commit, workflow and SHA-256 as described in [Release and signing](release-signing.md). Signing changes the file hash. For owner-signed releases use the new signed manifest. Avoid running servers as an administrator.

### Quick start on Linux x64

For the Linux downloads, use glibc 2.33 or later, libstdc++ from GCC 11 or later and the full util-linux package. Start in the folder containing the verified download. Change the filename for an ARM64 machine. The working directory must be writable and private.

```sh
install -d -m 700 "$HOME/safecloud-jet"
install -m 755 safecloud-jet-linux-x64 "$HOME/safecloud-jet/safecloud-jet"
cd "$HOME/safecloud-jet"
./safecloud-jet --version
./safecloud-jet --check-addons
./safecloud-jet --port 8080
```

The equivalent Windows command in a private service directory is `.\safecloud-jet-windows-x64.exe --port 8080`. On macOS 13 or later grant the Unix executable permission, verify the publisher signature and notarization, then use the Unix commands above. See [Build from source](../BUILDING.md) for a development checkout.

## Health check

See [Jet swarms and independent discovery](jet-swarms.md) to use a private group, enable the public storage topic or prepare a second domain. See [Jet administration](jet-portal.md) to control dashboard visibility and operator passkeys.

A new server listens on `127.0.0.1:8080`. It creates a private wallet file named `jet-wallet.json` beside the selected configuration file if no key exists. It does not need an account with funds for local tests. Protect the whole directory against other accounts. Keep the wallet and any service credentials out of source control. Retain consistent offline backups.

```sh
curl --fail http://127.0.0.1:8080/Safecloud/health
curl --fail http://127.0.0.1:8080/Safecloud/api/status
```

Open [the local Jet portal](http://127.0.0.1:8080/Safecloud/), [browser Drop](http://127.0.0.1:8080/Drop) or [developer guides](http://127.0.0.1:8080/developers/). A Jet does not automatically start a browser. The desktop Client does. Health, signing readiness and reported capacity say nothing about recoverable replicas, payment or trust in an operator.

## Configuration reference

The default file is `local/app.json` under the working directory. To switch service directories set `SAFECLOUD_DIR`. To select a file use `--config /absolute/path/to/app.json`. An explicit `SAFECLOUD_CONFIG` takes precedence. An absent implicit file uses defaults. An explicit missing file or malformed configuration stops startup.

```json
{
  "Safecloud": {
    "node": { "host": "127.0.0.1", "port": 8080 },
    "ui": { "mode": "jet" },
    "swarm": { "enabled": false },
    "storage": { "backend": "indexeddb" },
    "requirePayment": false,
    "apps": { "enabled": false }
  }
}
```

`--port` takes precedence over `SAFECLOUD_PORT`, then `Safecloud.node.port` and `Q.node.port`. Port 0 requests an available port. An explicit host under `Safecloud.node` or `Q.node` takes priority over `SAFECLOUD_HOST`. Bind to a non-loopback address only in an intentionally isolated network or after reviewing the public service configuration. The default storage mode routes requests to registered Drops. It provides no capacity by itself. For private application data see [Client SQL](client-databases.md) and [Client S3](s3-client.md).

### HTTPS

The preferred managed-name setup runs Caddy in front of a Jet on loopback. Use [Jet registration](jet-registration.md) and [network operations](public-network.md) for DNS, WebSockets, bootstrap and telemetry. The local ACME exercise uses a test authority. A public installation requires owned DNS, a trusted certificate and a deployment review.

For a manually provisioned direct HTTPS listener, merge the following top-level `Q` section into the configuration. The files must be readable by the service account. `Q.node.https.ca` optionally accepts a CA file. The Jet requires TLS 1.2 or newer. Missing paths, unreadable files and invalid key material stop startup. Disable direct TLS by omitting the field or setting it to `false` only when the chosen deployment uses HTTP on the internal side.

```json
{
  "Q": {
    "node": {
      "https": {
        "key": "/etc/safecloud/privkey.pem",
        "cert": "/etc/safecloud/fullchain.pem"
      }
    }
  }
}
```

Keep private desktop, app management, identity enrollment and tenant SQL listeners separate. The trusted standalone Streams, witness and beacon pilots have tighter loopback requirements. Never proxy a private pilot to the public internet.

## Docker

Build a Linux native binary for the same architecture as the Docker engine first. The image consumes only that executable. The runtime is Debian, runs as UID 1000 and uses the embedded browser assets and native libraries. Run the following in a prepared Linux checkout.

```sh
npm run build:native
npm run test:image
docker build -t safecloud-jet:5.0 .
docker run -d --init --name safecloud-jet --cap-drop=ALL --security-opt=no-new-privileges \
  -p 127.0.0.1:8080:8080 \
  -v safecloud-local:/app/local \
  -v safecloud-chunks:/var/safecloud/chunks \
  safecloud-jet:5.0
docker inspect --format '{{.State.Health.Status}}' safecloud-jet
```

The container uses `SAFECLOUD_HOST=0.0.0.0` internally. The example publishes only on host loopback. Isolate its Docker network from untrusted containers. Keep that internal bind when overriding the config for this pattern. If you change the internal port, set `SAFECLOUD_PORT` and the port mapping together. The default health check expects local HTTP. Supply an appropriate HTTPS health check for a direct TLS server. Use the same volumes after upgrades. Bind mounts must be writable by UID 1000. Building the image does not publish it to any registry.

### Optional systemd service

For the native server, place the executable at `/usr/local/bin/safecloud-jet` owned by the administrator. Create an unprivileged account named `safecloud`. The following service uses the state directory provided by systemd. Put configuration and wallet backups in protected storage outside the installation path.

```ini
[Unit]
Description=Safecloud Jet
After=network.target

[Service]
User=safecloud
Group=safecloud
StateDirectory=safecloud
StateDirectoryMode=0700
WorkingDirectory=/var/lib/safecloud
UMask=0077
ExecStart=/usr/local/bin/safecloud-jet --port 8080
Restart=on-failure
PrivateTmp=yes
NoNewPrivileges=yes
ProtectHome=yes
ProtectSystem=strict

[Install]
WantedBy=multi-user.target
```

Save as `/etc/systemd/system/safecloud-jet.service`, reload the service manager and enable the service. Check its journal and health before connecting peers. The release tests cover the binary and Docker paths. Validate the sample unit on the destination distribution.

## Upgrade and recovery

Stop writers and take a consistent backup before switching binaries. Retain configuration, wallet, credentials, keys, data and the latest independently trusted heads. Keep the previous executable separately. Validate a restore away from the running service. Launch the replacement, compare the reported Jet identity to the expected one and test retrieval.

For standalone Streams, read the [offline migration procedure](safedb-v2.md#current-controlled-streams-migration-operation) first. Stop all previous versions, retain the SQLite file and its journals, run the explicit migration and then enable `backend: "safedb"`. Test new messages and old signed receipts. A cutover marker prevents an accidental fallback. Never simply remove the marker or roll back a live writer. For a tenant Client database, use the [encrypted recovery and writer-fencing procedure](client-databases.md). A local commit may precede remote publication.

If a launch fails, check the selected architecture, executable bit, working-directory permissions, port, configuration path and certificate files. A second process using the same database can hold its writer lock. Resolve the live writer before trying recovery.
