# Deploy a Safecloud Jet in the cloud

This guide covers deploying a Jet on AWS, Azure, GCP, Oracle Cloud, Alibaba Cloud, or any VPS with a public IP. Terraform modules in `deploy/` automate the infrastructure for all five providers. See `deploy/README.md` for a quick-start table. Manual steps are listed for operators who prefer them.

## What gets deployed

A single VM running:

- **safecloud-jet** — the Jet binary, listening on `127.0.0.1:8080`
- **nginx + Autohost** — reverse proxy on ports 80/443, auto-provisions Let's Encrypt certs when a domain points at the IP
- **systemd** — manages both services, restarts on failure
- **EBS/managed disk** — attached volume for encrypted chunk storage at `/var/safecloud/chunks`

The Jet runs as an unprivileged `safecloud` user. nginx handles TLS termination and passes traffic to loopback. Autohost provisions and renews certs automatically via ACME HTTP-01.

## Prerequisites

- Terraform 1.5+ (for the automated path)
- An SSH key pair
- A domain name (optional — the Jet works by IP, by Azure's auto-DNS, or with a managed `safecloud.network` name)

## AWS

### Terraform

```sh
cd deploy/aws
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars — set ssh_key_name, optionally domain and hosted_zone_id
terraform init
terraform plan
terraform apply
```

Terraform creates an EC2 instance (default `t3.small`), a 100 GB encrypted EBS volume, a security group (22/80/443), and optionally a Route53 A record. The user-data script installs the Jet binary, nginx, Autohost, and starts both services.

After `apply`, the output shows the public IP and SSH command. The Jet is ready in about 3 minutes.

### Manual

```sh
# 1. Launch Ubuntu 24.04, t3.small, open ports 22/80/443
# 2. Attach a gp3 EBS volume (e.g. 100 GB)
# 3. SSH in:

# Format and mount the data volume
sudo mkfs.ext4 -L safecloud-data /dev/nvme1n1
sudo mkdir -p /var/safecloud/chunks
echo "LABEL=safecloud-data /var/safecloud/chunks ext4 defaults,nofail 0 2" | sudo tee -a /etc/fstab
sudo mount -a

# Create service user
sudo useradd --system --home-dir /var/lib/safecloud --create-home --shell /usr/sbin/nologin safecloud
sudo chown safecloud:safecloud /var/safecloud/chunks

# Install the Jet binary (from the v5.5.0 release)
curl -fSL https://github.com/SafeBots/Safecloud/releases/download/v5.5.0/safecloud-jet-linux-x64 -o /tmp/safecloud-jet
sudo install -m 755 /tmp/safecloud-jet /usr/local/bin/safecloud-jet

# Install nginx + Autohost
sudo apt-get update && sudo apt-get install -y nginx nodejs npm git
cd /tmp && git clone https://github.com/SafeBots/Autohost.git && cd Autohost
sudo bash install.sh --engine nginx --provider letsencrypt --contact you@example.com

# Configure Autohost proxy target
sudo tee /etc/Autohost/config.json <<'EOF'
{
  "provider": "letsencrypt",
  "proxyTarget": "127.0.0.1:8080"
}
EOF
sudo systemctl enable Autohost && sudo systemctl start Autohost
sudo systemctl reload nginx

# Write Jet config
sudo -u safecloud mkdir -p /var/lib/safecloud/local
sudo -u safecloud tee /var/lib/safecloud/local/app.json <<'EOF'
{
  "Safecloud": {
    "node": { "host": "127.0.0.1", "port": 8080 },
    "ui": { "mode": "jet" },
    "storage": { "chunksDir": "/var/safecloud/chunks" },
    "requirePayment": false
  }
}
EOF

# Install systemd unit (copy from docs/install.md) and start
sudo systemctl daemon-reload
sudo systemctl enable safecloud-jet
sudo systemctl start safecloud-jet

# 4. Point your domain's A record at the EC2 public IP
# 5. Visit https://your-domain.com — Autohost provisions the cert on first request
```

## Azure

### Terraform

```sh
cd deploy/azure
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars — set ssh_public_key_path, optionally domain
terraform init
terraform plan
terraform apply
```

Terraform creates a resource group, VNet, subnet, NSG (22/80/443), public IP with DNS label, a Standard_B2s VM, and a 100 GB managed disk. Cloud-init installs the Jet, nginx, Autohost, and starts both services.

Azure gives you a free DNS name at `<dns_label>.<region>.cloudapp.azure.com`. Autohost provisions a Let's Encrypt cert for that name automatically.

### Manual

Same as the AWS manual steps, with these differences:

- Use an Azure VM (Ubuntu 24.04, Standard_B2s)
- Attach a managed data disk instead of EBS
- The data disk appears at `/dev/sdc` or `/dev/disk/azure/scsi1/lun0`
- Azure's public IP can have a DNS label — use that if you do not have your own domain

## GCP

### Terraform

```sh
cd deploy/gcp
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars — set project, ssh_public_key, optionally domain
terraform init
terraform plan
terraform apply
```

Terraform creates an e2-small instance, a 100 GB pd-ssd disk, and a firewall rule (22/80/443). The startup script installs the Jet, nginx, Autohost, and starts both services. GCP's Always Free tier includes an e2-micro instance.

## Oracle Cloud (OCI)

### Terraform

```sh
cd deploy/oracle
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars — set compartment_id, availability_domain, ssh_public_key
terraform init
terraform plan
terraform apply
```

Terraform creates a Flex VM (1 OCPU, 8 GB RAM), a 100 GB block volume, VCN, subnet, and security list. OCI has a generous Always Free tier: up to 4 ARM Ampere A1 OCPUs, 24 GB RAM, and 200 GB block storage — enough to run a Jet indefinitely at no cost. Use `shape = "VM.Standard.A1.Flex"` and `shape_ocpus = 1` for the free tier.

## Alibaba Cloud

### Terraform

```sh
cd deploy/alibaba
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars — set region, zone, ssh_key_name
terraform init
terraform plan
terraform apply
```

Terraform creates an ECS instance, a 100 GB cloud_essd disk, VPC, vSwitch, and security group.

## Any VPS (DigitalOcean, Hetzner, Linode, bare metal)

The manual steps above work on any Ubuntu 22.04+ machine with a public IP and ports 80/443 open. Substitute the data-volume commands for whatever the provider uses (DigitalOcean Block Storage, Hetzner Volumes, local disk).

## Domain options

Three ways to get HTTPS working:

### Your own domain

Point an A record at the VM's public IP. Autohost provisions a Let's Encrypt cert on the first HTTP request to that hostname. HTTPS is working within 30 seconds.

### Managed safecloud.network name

If the registrar is deployed, add this to `local/app.json`:

```json
{
  "Safecloud": {
    "jetRegistration": {
      "enabled": true,
      "registrarUrl": "https://registrar.safecloud.network",
      "registrarKey": "REGISTRAR_PUBLIC_KEY_HEX"
    }
  }
}
```

The Jet registers itself via OCP claims. The registrar assigns a name like `silver-otter-8f2c41a9d0-jet.safecloud.network`, creates a DNS record, and the Jet auto-provisions a cert for it. No manual DNS configuration needed.

The OCP claim chain:

1. Jet signs a registration claim with its Ed25519 key
2. Registrar verifies the signature and probes the IP
3. Registrar creates a Cloudflare DNS record and counter-signs a receipt
4. Jet writes the hostname to its Autohost/Caddy config
5. ACME provisions the cert
6. Registrar verifies HTTPS reachability and activates the lease
7. Renewal repeats automatically before the lease expires

### Azure auto-DNS

Azure public IPs can carry a DNS label. Set `dns_label` in the Terraform variables and you get `<label>.eastus.cloudapp.azure.com` with no extra configuration.

## Registrar interaction

The registrar is a separate service (see `docs/jet-registration.md`). It runs at a fixed HTTPS address, holds a Cloudflare API token for the `safecloud.network` zone, and manages name-to-IP bindings.

The Jet and registrar communicate using OCP (OpenClaiming Protocol) claims over HTTPS:

| Step | Who | What |
|---|---|---|
| 1 | Jet | Signs `{ sub: "safecloud:jet:register", jetKey, nonce }` |
| 2 | Registrar | Verifies signature, checks IP reachability, returns counter-signed challenge |
| 3 | Jet | Signs `{ sub: "safecloud:jet:commit", challenge }` |
| 4 | Registrar | Creates DNS-only A record (60s TTL), waits for propagation |
| 5 | Registrar | After DNS resolves, verifies HTTPS at the Jet, promotes record to Cloudflare-proxied |
| 6 | Registrar | Issues active lease (1 hour), adds to signed directory |
| 7 | Jet | Renews before expiry using the same flow |

Names are permanently bound to a registration key. They are never recycled. Retirement requires a signed intent. The claim chain is auditable by any third party.

## On-chain settlement (optional)

To enable Safebux payments, deploy the contracts and configure the Jet:

```sh
# 1. Deploy contracts (BSC or any EVM chain)
# Use local-evm/deploy-and-test.cjs as reference
# Deploy OpenClaiming.sol (no constructor args)
# Deploy Safebux.sol with initial supply

# 2. Configure the Jet
cat >> /var/lib/safecloud/local/app.json <<'EOF'
{
  "Safecloud": {
    "requirePayment": true,
    "safebux": { "address": "0xSBUX_ADDRESS", "chainId": "eip155:56", "perChunkWei": "500" },
    "openclaiming": { "address": "0xOCP_ADDRESS" },
    "jet": { "settleIntervalSec": 900 }
  }
}
EOF

# 3. Fund the Jet wallet
# The Jet prints its address on first start (or check local/app.json → Safecloud.jet.address)
# Send ~0.01 BNB for settlement gas
# Send Safebux for channel float
```

The auto-settlement cron runs every 15 minutes. Each settlement executes OCP payment claims on-chain, distributing Safebux to creators, infrastructure operators, and the protocol atomically via policy splits.

## Verify the deployment

```sh
# Health check
curl -f https://your-domain.com/Safecloud/health

# Status
curl -f https://your-domain.com/Safecloud/api/status

# Visit the portal
open https://your-domain.com/

# Launch a browser Drop
open https://your-domain.com/Drop
```

## Security notes

- The Jet runs as an unprivileged user with systemd hardening (PrivateTmp, NoNewPrivileges, ProtectHome, ProtectSystem=strict)
- The Jet wallet (`jet-wallet.json`) is in `/var/lib/safecloud/local/` with mode 600 — back it up separately
- SSH key access only — no password auth
- The Terraform security groups allow 22/80/443 from anywhere — restrict SSH to your IP in production
- Autohost rate-limits cert provisioning (10/hour per IP, 50/hour global) to stay under Let's Encrypt quotas
- EBS volumes are encrypted by default in the AWS module
