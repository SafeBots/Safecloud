# Operator guide — running Jets on safecloud.network

This guide walks through deploying the production Safecloud network: the registrar, the bootstrap Jets, additional operator Jets, server-side Drops on EC2 volumes, and redeeming earned Safebux.

## Architecture overview

```
                        safecloud.network DNS (Cloudflare)
                                |
        ┌───────────────────────┼───────────────────────┐
        │                       │                       │
  registrar.safecloud.network   │                       │
  (name assignment via OCP)     │                       │
        │                       │                       │
  ┌─────┴─────┐          ┌─────┴─────┐          ┌──────┴─────┐
  │ main-jet  │          │ jet2      │          │ operator   │
  │ .safecloud│          │ .safecloud│          │ -name-jet  │
  │ .network  │          │ .network  │          │ .safecloud │
  │           │          │           │          │ .network   │
  │ Bootstrap │          │ Bootstrap │          │            │
  │ Jet #1    │          │ Jet #2    │          │ Third-party│
  │           │          │           │          │ operator   │
  └─────┬─────┘          └─────┬─────┘          └──────┬─────┘
        │                       │                       │
   EBS volumes             EBS volumes             EBS volumes
   with Drops              with Drops              with Drops
```

## Step 1: Deploy the registrar

The registrar is a separate service that assigns `*.safecloud.network` names to Jets via OCP claims. It runs on its own VM and holds a Cloudflare API token for the DNS zone.

### Prerequisites

- Cloudflare account with `safecloud.network` zone (Full strict SSL)
- Universal SSL active on `*.safecloud.network`
- A VM with a public IP for the registrar (a small instance is fine — it handles only registration traffic, not data)

### Deploy

```sh
# On the registrar VM
ssh ubuntu@registrar-ip

# Install Node 22
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs

# Clone and install
git clone https://github.com/SafeBots/Safecloud.git /opt/safecloud
cd /opt/safecloud
npm ci

# Create registrar data directory
sudo install -d -m 700 /var/lib/safecloud-registrar
sudo chown $(whoami) /var/lib/safecloud-registrar
export SAFECLOUD_REGISTRAR_DIR=/var/lib/safecloud-registrar

# Generate the registrar identity
node bin/registrar.js --print-key
# Save the printed public key — Jets will pin it in their config
```

### Cloudflare setup

1. Create a DNS-only A record for `registrar.safecloud.network` pointing at the registrar VM's IP. Do not orange-cloud it — the registrar needs direct TLS and the real source IP.

2. Create a scoped Cloudflare API token:
   - Permissions: DNS Write, Zone Read, Zone Settings Read
   - Zone: `safecloud.network` only
   - Store as `SAFECLOUD_CLOUDFLARE_TOKEN` in the registrar's environment

3. Write the registrar config:

```json
{
  "host": "0.0.0.0",
  "port": 443,
  "dnsBackend": "cloudflare",
  "cloudflareZoneId": "YOUR_ZONE_ID",
  "allowedJetKeys": [],
  "tlsKey": "/etc/letsencrypt/live/registrar.safecloud.network/privkey.pem",
  "tlsCert": "/etc/letsencrypt/live/registrar.safecloud.network/fullchain.pem"
}
```

4. Obtain a TLS cert for `registrar.safecloud.network` using certbot or similar (this cert is for the registrar itself, separate from the Jet namespace).

5. Start the registrar:

```sh
SAFECLOUD_CLOUDFLARE_TOKEN=your_token npm run registrar
```

### How auto-DNS works

When a Jet starts with `jetRegistration.enabled: true`:

1. The Jet generates an Ed25519 registration key pair on first run (`local/jet-registration/seed`). Back this up.

2. The Jet signs an OCP claim: `{ sub: "safecloud:jet:register", jetKey: <pubkey>, nonce }`.

3. The registrar verifies the signature, records the Jet's observed public IP, and returns a counter-signed challenge.

4. The Jet signs the challenge response. The registrar:
   - Creates a DNS-only A record: `silver-otter-8f2c41a9d0-jet.safecloud.network → Jet's IP` (60s TTL)
   - Waits for DNS propagation
   - Verifies the Jet is reachable at that IP via HTTPS
   - Promotes the record to Cloudflare-proxied
   - Issues an active lease (1 hour)

5. The Jet auto-renews before the lease expires. If the IP changes, the same name is reclaimed through a fresh proof.

The name is permanently bound to the registration key. It is never recycled. The Jet operator does not need to buy a domain or configure DNS manually.

### Whitelisting Jets

The registrar starts with an empty `allowedJetKeys` list, which denies all registrations. To whitelist a Jet:

1. On the Jet machine, print its registration public key:

```sh
node -e "console.log(require('./classes/Safecloud/Registration/Protocol').identity('/path/to/jet/local/jet-registration').id)"
```

2. Add the hex public key to `allowedJetKeys` in the registrar config and restart.

## Step 2: Deploy the bootstrap Jets

The bootstrap Jets (`jet1.safecloud.network` through `jet4.safecloud.network`) are the HTTPS entry points for the network. The desktop Client tries these addresses for health and discovery.

### Using Terraform

```sh
cd deploy/aws
cp terraform.tfvars.example terraform.tfvars
```

Edit `terraform.tfvars`:

```hcl
region            = "us-east-1"
instance_type     = "t3.medium"
storage_gb        = 500
ssh_key_name      = "safecloud-prod"
safecloud_version = "5.5.0"
registrar_url     = "https://registrar.safecloud.network"
registrar_key     = "REGISTRAR_PUBLIC_KEY_HEX"
```

```sh
terraform init
terraform apply
```

Repeat for each bootstrap Jet, in different regions for redundancy:

| Jet | Region | Instance |
|---|---|---|
| jet1 | us-east-1 | t3.medium |
| jet2 | eu-west-1 | t3.medium |
| jet3 | ap-southeast-1 | t3.medium |
| jet4 | us-west-2 | t3.medium |

For the bootstrap Jets specifically, create DNS records manually in Cloudflare:

```
jet1.safecloud.network → A → <jet1 IP> (proxied)
jet2.safecloud.network → A → <jet2 IP> (proxied)
jet3.safecloud.network → A → <jet3 IP> (proxied)
jet4.safecloud.network → A → <jet4 IP> (proxied)
```

These four names are fixed infrastructure, not auto-registered. The registrar handles names for third-party Jets.

### Bootstrap Jet config

Each bootstrap Jet needs `local/app.json` with:

```json
{
  "Safecloud": {
    "node": { "host": "127.0.0.1", "port": 8080 },
    "ui": { "mode": "jet" },
    "storage": { "chunksDir": "/var/safecloud/chunks" },
    "network": { "mode": "public", "networkId": "safecloud-public-v1" },
    "swarm": { "enabled": false, "networkId": "safecloud:jet:v1" },
    "networkStats": { "enabled": true },
    "jetRegistration": {
      "enabled": true,
      "registrarUrl": "https://registrar.safecloud.network",
      "registrarKey": "REGISTRAR_PUBLIC_KEY_HEX"
    },
    "jetDirectory": {
      "enabled": true,
      "registrarUrl": "https://registrar.safecloud.network",
      "registrarKey": "REGISTRAR_PUBLIC_KEY_HEX"
    }
  }
}
```

## Step 3: Set up server-side Drops on EC2

Browser Drops use IndexedDB and disappear when the tab closes. Server-side Drops use archive files on EBS volumes and run persistently. This is how you earn Safebux from your Jet's storage.

### Attach and mount EBS volumes

Each EBS volume becomes a Drop's storage backend. You can run multiple Drops on one Jet, each on a different volume.

```sh
# On the Jet EC2 instance
# Assuming you attached a 500GB EBS volume at /dev/nvme1n1

# Format (only on first use)
sudo mkfs.ext4 -L drop-storage /dev/nvme1n1
sudo mkdir -p /var/safecloud/drops/drop-1
sudo mount /dev/nvme1n1 /var/safecloud/drops/drop-1
echo "LABEL=drop-storage /var/safecloud/drops/drop-1 ext4 defaults,nofail 0 2" | sudo tee -a /etc/fstab
sudo chown safecloud:safecloud /var/safecloud/drops/drop-1
```

### Configure the Jet to run server-side Drops

Add Drop configuration to `local/app.json`:

```json
{
  "Safecloud": {
    "storage": {
      "backend": "filesystem",
      "chunksDir": "/var/safecloud/chunks"
    },
    "drops": {
      "server": {
        "enabled": true,
        "storageDir": "/var/safecloud/drops/drop-1",
        "tier": "online",
        "pricePerGBMonth": 0.5
      }
    }
  }
}
```

Restart the Jet:

```sh
sudo systemctl restart safecloud-jet
```

### How server-side Drops work

The Jet discovers attached volumes through `VolumeDiscovery.js`, which runs `lsblk` on Linux to find mounted ext4/xfs/btrfs filesystems that are not the root volume. The Drop admin panel (`/console/drop-panel.html` from loopback, or the Drops tab in the operator panel remotely) shows discovered volumes and lets you activate them.

When a volume is activated as a Drop:

1. The Jet creates an archive-backed storage backend on that volume
2. Encrypted chunks are stored as files on disk (CID as filename)
3. The Drop joins the Jet's storage pool and starts accepting chunk assignments
4. The Drop reports its capacity and uptime to the Jet
5. The Jet includes the Drop in its storage market listings

Server-side Drops do not need domain handoff when the Jet's hostname changes. Archives are addressed by content hash, not by browser origin. The data stays on the EBS volume regardless of what domain the Jet serves.

### Monitor your Drops

```sh
# Health check
curl -f https://your-jet.safecloud.network/Safecloud/health

# Drop stats (from the Jet's API)
curl -f https://your-jet.safecloud.network/Safecloud/api/status
```

The operator panel (authenticate with your passkey at the Jet's manage URL) shows per-Drop storage stats, earned Safebux, and volume health.

## Step 4: Set up on-chain settlement

For Drops to earn Safebux, the Jet needs on-chain settlement configured.

### Deploy the contracts

If the contracts are not yet deployed on your target chain (BSC mainnet):

```sh
# Using the local test script as reference
cd /opt/safecloud
npx hardhat node  # or use your preferred RPC

# Deploy OpenClaiming (no constructor args, no admin roles)
# Deploy Safebux with initial supply
# See local-evm/deploy-and-test.cjs for the full flow
```

### Configure settlement

Add to `local/app.json`:

```json
{
  "Safecloud": {
    "requirePayment": true,
    "safebux": {
      "address": "0xSAFEBUX_CONTRACT_ADDRESS",
      "chainId": "eip155:56",
      "perChunkWei": "500"
    },
    "openclaiming": {
      "address": "0xOPENCLAIMING_CONTRACT_ADDRESS"
    },
    "jet": {
      "settleIntervalSec": 900,
      "minInfraBp": 500
    }
  }
}
```

### Fund the Jet wallet

The Jet prints its EVM address on first start (also in `local/app.json → Safecloud.jet.address`):

```sh
# Send gas for settlement transactions
# ~0.01 BNB on BSC is enough for hundreds of settlements

# Send Safebux float for the channel
# Enough to cover one settlement interval of Drop payouts
```

### Revenue split

Each settlement distributes Safebux atomically via the OCP payment policy:

| Recipient | Share | Description |
|---|---|---|
| Content creator | 90% | When viewers pay for content (author has `revenue.incomeContract`) |
| Infrastructure | 10% | Subdivided between Jet and Drops |
| — Jet operator | ~3% | The Jet's wallet address |
| — Drop operator | ~5% | The Drop's EVM address |
| — Protocol | ~2% | Protocol fee |

For pure storage (no content creator), the full 100% goes to infrastructure.

## Step 5: Redeem earned Safebux

Drops earn Safebux through the settlement flow. The Jet signs OCP payment claims on behalf of viewers, and the auto-settlement cron (every 15 minutes) executes these claims on-chain.

### Check earnings

On-chain: query the OpenClaiming contract's public ledger:

```
receivedTotal[safebux_address][your_drop_address]
```

This returns the cumulative Safebux ever directed to your Drop's address.

In the operator panel: the Drop dashboard shows "Safebux earned" in real time.

Via the Jet API:

```sh
curl -f https://your-jet.safecloud.network/Safecloud/api/status | jq '.drops'
```

### Withdraw

Safebux are standard ERC-20 tokens. Once settled on-chain, they sit at your Drop's EVM address. You can:

1. **Transfer** to another wallet using any EVM wallet (MetaMask, etc.)
2. **Trade** on a DEX if a liquidity pool exists
3. **Hold** for future staking or Intercloud Watcher participation

The Jet wallet's private key is in `local/app.json → Safecloud.jet.privateKey`. Import it into MetaMask or another wallet to manage your Safebux. Keep a backup — losing this key means losing access to earned Safebux.

### Testnet first

Before going to mainnet, test the full flow on BSC testnet:

1. Deploy contracts on testnet
2. Enable the testnet faucet on your Jet:

```json
{
  "Safecloud": {
    "faucet": { "enabled": true, "wei": "1000000", "perIpPerDay": 3 }
  }
}
```

3. Have a browser Drop connect, store some chunks, verify that settlement runs and Safebux appear at the Drop address
4. Disable the faucet and switch to mainnet contract addresses

## Step 6: Add more Jets

Third-party operators follow the same process:

1. Deploy a Jet using any of the Terraform modules (AWS, Azure, GCP, Oracle, Alibaba) or manually on any VPS
2. Configure `jetRegistration` with the registrar URL and public key
3. The Jet auto-registers and gets a `*.safecloud.network` name
4. Attach EBS/disk volumes and activate server-side Drops
5. Configure settlement to earn Safebux

The registrar operator whitelists each Jet's registration public key before it can register.

## Jet network modes

A Jet can operate in three network modes, controlled by `Safecloud.network.mode` in `local/app.json`. The mode determines whether the Jet joins the public Safecloud network, serves a specific domain, or both.

### Public mode (`"public"`)

The Jet registers with the Safecloud registrar and receives a `*.safecloud.network` subdomain. It participates in the public storage network: accepts chunks from any publisher, serves data to any client, earns Safebux through the settlement flow. The bootstrap Jets (jet1–jet4.safecloud.network) run in public mode.

```json
{
  "Safecloud": {
    "network": { "mode": "public", "networkId": "safecloud-public-v1" },
    "jetRegistration": {
      "enabled": true,
      "registrarUrl": "https://registrar.safecloud.network",
      "registrarKey": "REGISTRAR_PUBLIC_KEY_HEX"
    }
  }
}
```

When a third-party operator registers a public Jet, the registrar assigns an auto-generated subdomain like `silver-otter-8f2c41a9d0-jet.safecloud.network`. The name is permanently bound to the Jet's Ed25519 registration key — it follows the Jet even if the IP changes. The operator does not need to own a domain.

### Hybrid mode (`"hybrid"`)

The Jet registers with the public network (gets a `*.safecloud.network` name) **and** serves a specific domain. It participates in the public storage market and also hosts SafecloudApp sites mapped to its own domain. This is the recommended mode for operators who want to earn Safebux while also hosting their own site.

```json
{
  "Safecloud": {
    "network": { "mode": "hybrid", "networkId": "safecloud-public-v1" },
    "jetRegistration": {
      "enabled": true,
      "registrarUrl": "https://registrar.safecloud.network",
      "registrarKey": "REGISTRAR_PUBLIC_KEY_HEX"
    },
    "apps": {
      "mysite.example.com": "bafy...appCid"
    }
  }
}
```

### Private mode (`"private"`)

The Jet does **not** register with the public network. It serves a specific domain and stores data only for its own operator. No `*.safecloud.network` subdomain is assigned. The Jet operator manages their own DNS and TLS certificates.

```json
{
  "Safecloud": {
    "network": { "mode": "private" },
    "apps": {
      "files.mycompany.com": "bafy...appCid"
    }
  }
}
```

### Summary

| Feature | Public | Hybrid | Private |
|---|---|---|---|
| Gets `*.safecloud.network` subdomain | Yes | Yes | No |
| Serves public storage network | Yes | Yes | No |
| Earns Safebux | Yes | Yes | No |
| Hosts operator's own domain | No | Yes | Yes |
| Needs own DNS | No | Optional | Yes |
| Needs own TLS | No (Cloudflare) | For own domain | Yes |

## TLS for Jets

How a Jet gets TLS depends on its network mode and whether it uses the registrar.

### Public and hybrid Jets (registrar-managed)

Jets with a `*.safecloud.network` subdomain get TLS through Cloudflare. The registrar creates DNS records in the `safecloud.network` zone, which has Universal SSL active. Cloudflare terminates TLS at their edge and proxies to the Jet. The Jet itself listens on port 8080 behind the Cloudflare proxy.

This means public Jets do not need to provision their own TLS certificates. The registrar handles DNS, Cloudflare handles TLS.

### Hybrid Jets with their own domain

A hybrid Jet serves its `*.safecloud.network` name through Cloudflare (no cert needed) and its own domain through a separate TLS certificate. For the operator's own domain, there are two approaches:

**Certbot (Let's Encrypt)** — standard ACME HTTP-01 or DNS-01 challenge:

```sh
sudo apt install certbot
sudo certbot certonly --standalone -d files.mycompany.com
```

Configure in `local/app.json`:

```json
{
  "Safecloud": {
    "tls": {
      "key": "/etc/letsencrypt/live/files.mycompany.com/privkey.pem",
      "cert": "/etc/letsencrypt/live/files.mycompany.com/fullchain.pem"
    }
  }
}
```

**Cloudflare Origin CA** — if the operator's own domain is also on Cloudflare, they can use an Origin CA certificate and proxy through Cloudflare the same way the public jets work.

### Private Jets

Private Jets manage their own TLS entirely. Use certbot, Cloudflare Origin CA, or any ACME client. The Jet needs `tls.key` and `tls.cert` in its config pointing to the PEM files. Set up a cron job or systemd timer for automatic renewal:

```sh
# Certbot auto-renewal (runs twice daily by default)
sudo systemctl enable certbot.timer
```

### Future: built-in ACME

The Jet will handle TLS termination directly using Node's `tls.createServer` with an SNI callback and built-in ACME HTTP-01 provisioning, similar to [Autohost](https://github.com/SafeBots/Autohost). When this ships, Jets will auto-provision certificates without needing certbot or an external reverse proxy. The config will be:

```json
{
  "Safecloud": {
    "tls": { "acme": true, "email": "admin@example.com" }
  }
}
```

## Bootstrap Jet architecture

The Safecloud network relies on four bootstrap Jets as its HTTPS entry points. The desktop Client tries these addresses for health and peer discovery.

### Current bootstrap subdomains

| Subdomain | Region | Purpose |
|---|---|---|
| `jet1.safecloud.network` | us-east-1 | Primary US East |
| `jet2.safecloud.network` | eu-west-1 | Europe |
| `jet3.safecloud.network` | ap-southeast-1 | Asia-Pacific |
| `jet4.safecloud.network` | us-west-2 | US West (redundancy) |

These four names are **fixed infrastructure** — they are created as manual DNS records in Cloudflare, not through the auto-registration flow. The Client hardcodes these as its bootstrap list.

### Setting up the bootstrap Jets with Terraform

For each bootstrap Jet, use the AWS Terraform module:

```sh
cd deploy/aws
cp terraform.tfvars.example terraform.tfvars
```

Edit for each Jet (example for jet1):

```hcl
region            = "us-east-1"
instance_type     = "t3.medium"
storage_gb        = 500
ssh_key_name      = "safecloud-prod"
safecloud_version = "5.6.0"
registrar_url     = "https://registrar.safecloud.network"
registrar_key     = "REGISTRAR_PUBLIC_KEY_HEX"
domain            = "jet1.safecloud.network"
```

```sh
terraform init && terraform apply
```

After the instance is up, create the DNS record manually in Cloudflare:

```
jet1.safecloud.network → A → <instance IP> (proxied)
```

Repeat for jet2 (eu-west-1), jet3 (ap-southeast-1), jet4 (us-west-2).

### How third-party Jets join the network

A third-party operator deploys a Jet anywhere (any cloud, any VPS, bare metal) and configures `jetRegistration.enabled: true` with the registrar URL and key. The enrollment flow:

1. Operator generates a registration key pair on first run (`local/jet-registration/seed`)
2. Operator sends the hex public key to the Safecloud team
3. The Safecloud team adds the key to the registrar's `allowedJetKeys`
4. On next start, the Jet sends a signed OCP registration claim
5. The registrar creates `<random-name>-jet.safecloud.network → Jet IP` in Cloudflare
6. The registrar verifies HTTPS reachability, promotes to proxied, issues a 1-hour lease
7. The Jet auto-renews before the lease expires; IP changes trigger a fresh proof

The Jet is now part of the public network, discoverable by Clients, and earning Safebux for chunks it stores and serves.

## Operational checklist

- [ ] Registrar deployed with TLS cert and Cloudflare token
- [ ] Bootstrap Jets (jet1-jet4) deployed in different regions
- [ ] Bootstrap Jet DNS records created in Cloudflare (proxied)
- [ ] Each Jet's registration key whitelisted in the registrar
- [ ] EBS volumes attached and mounted for server-side Drops
- [ ] OpenClaiming and Safebux contracts deployed (testnet first)
- [ ] Jet wallets funded with gas and Safebux float
- [ ] Settlement verified: Drops earn, claims settle on-chain
- [ ] Backup: Jet wallets, registration seeds, archive data
- [ ] Monitoring: systemd journal, health endpoint, settlement logs

## Backup

Critical files to back up for each Jet:

| File | What it is | Loss consequence |
|---|---|---|
| `local/app.json` | Config including wallet private key | Lose access to earned Safebux |
| `local/jet-wallet.json` | EVM wallet (if separate) | Lose access to earned Safebux |
| `local/jet-registration/seed` | Registration identity | Lose the registered domain name |
| `/var/safecloud/drops/` | Archive data on volumes | Lose stored chunks (EBS snapshots recommended) |

Use EBS snapshots for the data volumes. Store wallet backups in a separate, encrypted location. The registration seed is the only way to control the registered hostname — there is no recovery or transfer mechanism.
