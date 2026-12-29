#!/bin/bash
set -euo pipefail

# --- Wait for EBS volume ---
while [ ! -b /dev/nvme1n1 ] && [ ! -b /dev/xvdf ]; do sleep 2; done
DEVICE=$([ -b /dev/nvme1n1 ] && echo /dev/nvme1n1 || echo /dev/xvdf)

# --- Format and mount data volume (only if not already formatted) ---
if ! blkid "$DEVICE" | grep -q ext4; then
  mkfs.ext4 -L safecloud-data "$DEVICE"
fi
mkdir -p /var/safecloud/chunks
echo "LABEL=safecloud-data /var/safecloud/chunks ext4 defaults,nofail 0 2" >> /etc/fstab
mount -a

# --- Create service user ---
useradd --system --home-dir /var/lib/safecloud --create-home --shell /usr/sbin/nologin safecloud
install -d -m 700 -o safecloud -g safecloud /var/lib/safecloud
chown -R safecloud:safecloud /var/safecloud/chunks

# --- Install Safecloud Jet ---
ARCH=$(dpkg --print-architecture)
case "$ARCH" in
  amd64) BINARY="safecloud-jet-linux-x64" ;;
  arm64) BINARY="safecloud-jet-linux-arm64" ;;
  *) echo "Unsupported architecture: $ARCH"; exit 1 ;;
esac

cd /tmp
curl -fSL "https://github.com/SafeBots/Safecloud/releases/download/v${safecloud_version}/$BINARY" -o safecloud-jet
install -m 755 safecloud-jet /usr/local/bin/safecloud-jet
rm -f safecloud-jet

# --- Install nginx + Autohost ---
apt-get update -qq
apt-get install -y -qq nginx nodejs npm

cd /tmp
git clone https://github.com/SafeBots/Autohost.git
cd Autohost
bash install.sh --engine nginx --provider letsencrypt --contact admin@safebots.ai

# Configure Autohost to proxy to the Jet on loopback
cat > /etc/Autohost/config.json <<'AUTOHOSTCFG'
{
  "provider": "letsencrypt",
  "proxyTarget": "127.0.0.1:8080",
  "perIpLimitPerHour": 10,
  "globalLimitPerHour": 50
}
AUTOHOSTCFG

systemctl enable Autohost
systemctl start Autohost
systemctl reload nginx

# --- Write Safecloud config ---
cat > /var/lib/safecloud/local/app.json <<'JETCFG'
{
  "Safecloud": {
    "node": { "host": "127.0.0.1", "port": 8080 },
    "ui": { "mode": "jet" },
    "storage": { "chunksDir": "/var/safecloud/chunks" },
%{ if registrar_url != "" ~}
    "network": { "mode": "public", "networkId": "safecloud-public-v1" },
    "jetRegistration": {
      "enabled": true,
      "registrarUrl": "${registrar_url}",
      "registrarKey": "${registrar_key}"
    },
    "jetDirectory": {
      "enabled": true,
      "registrarUrl": "${registrar_url}",
      "registrarKey": "${registrar_key}"
    },
%{ endif ~}
    "requirePayment": false
  }
}
JETCFG

chown -R safecloud:safecloud /var/lib/safecloud

# --- systemd service ---
cat > /etc/systemd/system/safecloud-jet.service <<'UNIT'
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
RestartSec=5
PrivateTmp=yes
NoNewPrivileges=yes
ProtectHome=yes
ProtectSystem=strict
ReadWritePaths=/var/safecloud/chunks /var/lib/safecloud

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable safecloud-jet
systemctl start safecloud-jet

echo "Safecloud Jet ${safecloud_version} installed and running"
