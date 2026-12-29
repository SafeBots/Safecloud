# Deploy a Safecloud Jet

Terraform modules for five cloud providers. Each provisions a VM, a data disk, firewall rules (SSH/HTTP/HTTPS), and a startup script that installs the Jet binary, nginx, Autohost (auto-TLS), and a systemd service.

| Provider | Directory | Default VM | Free tier |
|---|---|---|---|
| AWS | `aws/` | t3.small | 12-month free tier (t2.micro) |
| Azure | `azure/` | Standard_B2s | 12-month free tier (B1s) |
| GCP | `gcp/` | e2-small | Always Free (e2-micro) |
| Oracle | `oracle/` | VM.Standard.E4.Flex | Always Free: 4 ARM OCPUs + 24 GB RAM + 200 GB storage |
| Alibaba | `alibaba/` | ecs.t6-c1m1.large | — |

## Quick start

```sh
cd deploy/<provider>
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars
terraform init
terraform plan
terraform apply
```

The VM boots, installs the Jet, and starts serving within 3 minutes. The output shows the public IP and SSH command.

## Domain options

Every module supports three ways to get HTTPS:

1. **Your own domain** — set `domain` and point an A record at the VM's IP. Autohost provisions a Let's Encrypt cert on the first HTTP request.

2. **Managed safecloud.network name** — set `registrar_url` and `registrar_key`. The Jet registers itself via OCP claims and gets a name like `silver-otter-8f2c41a9d0-jet.safecloud.network` automatically.

3. **Provider auto-DNS** — Azure gives you `<label>.<region>.cloudapp.azure.com`. GCP and others: use the IP directly, or set up DNS separately.

## What the startup script does

1. Formats and mounts the data disk at `/var/safecloud/chunks`
2. Creates a `safecloud` system user
3. Downloads the `safecloud-jet` binary from the GitHub release
4. Installs nginx and Autohost (auto-TLS via Let's Encrypt)
5. Writes `local/app.json` with the Jet configuration
6. Creates and starts a systemd service

## After deployment

```sh
# Verify
curl -f https://your-domain.com/Safecloud/health

# Visit the portal
open https://your-domain.com/

# Launch a browser Drop
open https://your-domain.com/Drop
```

See [docs/cloud-deploy.md](../docs/cloud-deploy.md) for the full guide including on-chain settlement setup, registrar interaction, and manual deployment steps.
