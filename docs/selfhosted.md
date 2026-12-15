# Self-Hosted Safecloud Deployment (historical design)

> **Safecloud 5 operators** — Start with [the Jet quick start](quickstart-jet.md), [operator access](jet-portal.md), [private groups and public discovery](jet-swarms.md) and [optional managed DNS](jet-registration.md). The historical profile below has different defaults. The 5.0 standalone Jet starts on loopback with public aggregate visibility. Public group participation, website access, managed naming and dashboard privacy are separate choices. [Publisher licenses](quickstart-author.md) concern the use of a work by a website.

> **5.0 public-network pilot:** see [Running public Jets and Drops](public-network.md) for DNS, HTTPS, the four bootstrap URLs, the separate UDP DHT, and opt-in statistics. The legacy public file-routing and licensed directory descriptions below are design targets, not verified production behavior.

A self-hosted Safecloud instance runs your own Jet with your own Drops, independent of the public Safecloud network. Your data stays on your infrastructure, encrypted with keys you control, with no dependency on Safebots or any external service.

Self-hosted mode is the default. The binary starts in private mode, accepts connections only from clients you configure, and stores chunks on Drops you operate. You can optionally join the public network later by obtaining a license and switching to hybrid mode.

## Prerequisites

**Binary (recommended):** Download the platform binary from [GitHub Releases](https://github.com/SafeBots/Safecloud/releases). No Node.js, npm, or build tools required.

**From source:** Node.js 22+ and npm. Clone the repository, run `npm ci`, and start with `npm run jet`.

See [install.md](install.md) for platform-specific binaries, Docker, and step-by-step installation.

## Quick Start

```bash
# Binary
curl -LO https://github.com/SafeBots/Safecloud/releases/latest/download/safecloud-jet-linux-x64
chmod +x safecloud-jet-linux-x64
mkdir -p local
./safecloud-jet-linux-x64

# From source
git clone https://github.com/SafeBots/Safecloud.git
cd Safecloud
npm ci
npm run jet
```

The Jet starts on port 8080, generates a wallet key (written to `local/app.json`, mode 600), and serves the control panel at `http://localhost:8080/console/control-panel.html`. Open a browser tab to `http://localhost:8080/safecloud/drop` to run a browser Drop on the same machine.

## Configuration

All configuration lives in `local/app.json`. The file is created on first start with defaults from `config/plugin.json`. Override any value:

```json
{
  "Safecloud": {
    "node": {
      "port": 8080,
      "host": "0.0.0.0"
    },
    "safebux": {
      "address": null,
      "chainId": "eip155:56",
      "perChunkWei": "0"
    },
    "jet": {
      "address": null,
      "privateKey": null
    },
    "swarm": {
      "enabled": false
    },
    "wallet": {
      "privateKey": null
    },
    "network": {
      "mode": "private"
    }
  }
}
```

**`safebux.address`:** ERC-20 contract address for Safebux payments. Leave null for free mode (no payments, all storage is volunteer). Set it when you deploy Safebux on-chain and want to charge for storage.

**`safebux.perChunkWei`:** Price per chunk in wei. Zero means free.

**`jet.privateKey`:** The Jet's Ed25519 private key (hex). Auto-generated on first start. Used for signing payment settlements and JetSwarm identity.

**`swarm.enabled`:** Enable JetSwarm peering with other Jets. Leave false for single-Jet deployments. Set true when joining the public network.

**`wallet.privateKey`:** EVM wallet key for the Jet's on-chain identity. Auto-generated on first start.

**`network.mode`:** One of `"private"`, `"hybrid"`, or `"public"`. See Network Modes below.

## Network Modes

### Private (default)

The Jet operates in isolation. No bootstrap connections, no JetSwarm peering, no license required. Clients connect directly to your Jet's URL. Drops register only with your Jet. Content is accessible only to users who know your Jet's address.

This is the right mode for personal backups, internal team file sync, and any deployment where data should not leave your infrastructure.

### Hybrid

The Jet holds a Safebots-issued license and joins the public JetSwarm. Your content is discoverable by clients on the public network. Your Drops can serve chunks to external clients. You benefit from the public network's Drop pool for redundancy and performance, while keeping your Jet on your own infrastructure.

Requires a license. See Getting a License below.

```json
{
  "Safecloud": {
    "network": {
      "mode": "hybrid",
      "license": "<your-license-claim-json>"
    },
    "swarm": {
      "enabled": true
    }
  }
}
```

### Public

The Jet is fully part of the public Safecloud network. Operated by Safebots or by licensed partners running attested Safeboxes. Most self-hosted operators use private or hybrid mode instead.

## Getting a License

Licenses are free for the `registered` tier. Register your Jet at [safecloud.network](https://safecloud.network) to receive a signed OCP license claim. The license binds your Jet's public key to the `safecloud-public-v1` network and sets capacity limits.

Three license types:

| Type | How you get it | What it means |
|------|---------------|---------------|
| `attested` | Run your Jet in a Safebox TEE | The attestation receipt is the license. No registration needed. |
| `registered` | Register at safecloud.network | Free. Safebots issues a signed claim. Self-hosted, your hardware. |
| `enterprise` | Contact sales@safebots.ai | Contractual SLA, custom capacity limits, priority support. |

The license is an OCP claim with `nbf` (not-before) and `exp` (expiration) fields. It expires after one year by default and can be renewed from the safecloud.network dashboard. See [licensed-network.md](licensed-network.md) for the full claim structure and verification protocol.

## Running Drops

### Browser Drops

Open `http://your-jet:8080/safecloud/drop` in a browser tab. The tab volunteers its IndexedDB storage to the Jet. The Drop is origin-bound — its storage is scoped to your Jet's domain by the browser's same-origin policy. Leave the tab open; it stores and serves encrypted chunks as long as it's running.

Multiple browser Drops can run on separate machines by opening the same URL. Each contributes its own IndexedDB storage pool.

### Server Drops

For always-on storage (EC2, a home server, a Raspberry Pi), run a server Drop process that connects to your Jet via socket.io. Server Drops register via challenge-response: the Jet sends a random nonce, the Drop signs it with its Ed25519 key, and the Jet issues a registration token valid for 24 hours.

Server Drops reconnect automatically and renew their token before it expires. Other licensed Jets can verify cross-Jet registration tokens for replication.

## Remote Access

For Drops running on remote servers (AWS EC2, a VPS), the Jet supports WebAuthn authentication and bearer tokens.

**First-access ownership:** The first user to visit the control panel after a fresh deployment claims ownership via WebAuthn. The credential is stored in `local/app.json`. Subsequent access requires the registered authenticator (phone, YubiKey, laptop biometric).

**Bearer tokens:** After authentication, the Jet issues a bearer token for API access. Tokens are time-limited and scoped to the authenticated user.

**Reset ownership:** If you lose access to the authenticator, reset with the CLI flag:

```bash
./safecloud-jet-linux-x64 --reset-owner
```

This clears the WebAuthn credential and allows the next visitor to claim ownership. Run it only on the server console (SSH), not remotely.

## Upgrading

Download the new binary from [GitHub Releases](https://github.com/SafeBots/Safecloud/releases) and replace the old one. Configuration in `local/app.json` is preserved across upgrades.

```bash
# Stop the running Jet (Ctrl+C or systemctl stop safecloud)
curl -LO https://github.com/SafeBots/Safecloud/releases/latest/download/safecloud-jet-linux-x64
chmod +x safecloud-jet-linux-x64
# Restart
./safecloud-jet-linux-x64
```

Check [RELEASE_NOTES.md](../RELEASE_NOTES.md) before upgrading for breaking changes.

For source installations: `git pull && npm ci && npm run jet`.

## Joining the Public Network

To transition from private to hybrid mode:

1. Register your Jet at [safecloud.network](https://safecloud.network) and receive your license claim.
2. Add the license to `local/app.json` under `Safecloud.network.license`.
3. Set `Safecloud.network.mode` to `"hybrid"` and `Safecloud.swarm.enabled` to `true`.
4. Restart the Jet.

The Jet connects to the bootstrap Jets, presents its license, and joins the JetSwarm. Your content becomes discoverable by clients on the public network. Your Drops can serve chunks to external clients, earning Safebux if payment is configured.

To leave the public network, set the mode back to `"private"` and restart. Your content and Drops continue to work locally; they're no longer visible to external clients.
