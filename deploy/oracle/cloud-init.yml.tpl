#cloud-config

package_update: true
package_upgrade: true

packages:
  - nginx
  - nodejs
  - npm
  - git

disk_setup:
  /dev/oracleoci/oraclevdb:
    table_type: gpt
    layout: true

fs_setup:
  - label: safecloud-data
    filesystem: ext4
    device: /dev/oracleoci/oraclevdb-part1

mounts:
  - ["/dev/oracleoci/oraclevdb-part1", "/var/safecloud/chunks", "ext4", "defaults,nofail,_netdev", "0", "2"]

users:
  - name: safecloud
    system: true
    home: /var/lib/safecloud
    shell: /usr/sbin/nologin

write_files:
  - path: /var/lib/safecloud/local/app.json
    owner: safecloud:safecloud
    permissions: "0600"
    content: |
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

  - path: /etc/systemd/system/safecloud-jet.service
    permissions: "0644"
    content: |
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

runcmd:
  - chown -R safecloud:safecloud /var/safecloud/chunks /var/lib/safecloud
  - chmod 700 /var/lib/safecloud
  # OCI firewall — open ports in iptables (OCI images ship with restrictive iptables rules)
  - iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
  - iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
  - netfilter-persistent save || true
  # Install Safecloud Jet binary
  - |
    ARCH=$(dpkg --print-architecture)
    case "$ARCH" in
      amd64) BINARY="safecloud-jet-linux-x64" ;;
      arm64) BINARY="safecloud-jet-linux-arm64" ;;
    esac
    curl -fSL "https://github.com/SafeBots/Safecloud/releases/download/v${safecloud_version}/$BINARY" -o /tmp/safecloud-jet
    install -m 755 /tmp/safecloud-jet /usr/local/bin/safecloud-jet
    rm -f /tmp/safecloud-jet
  # Install Autohost for auto-TLS
  - |
    cd /tmp
    git clone https://github.com/SafeBots/Autohost.git
    cd Autohost
    bash install.sh --engine nginx --provider letsencrypt --contact admin@safebots.ai
    cat > /etc/Autohost/config.json <<'EOF'
    {
      "provider": "letsencrypt",
      "proxyTarget": "127.0.0.1:8080",
      "perIpLimitPerHour": 10,
      "globalLimitPerHour": 50
    }
    EOF
    systemctl enable Autohost
    systemctl start Autohost
    systemctl reload nginx
  # Start the Jet
  - systemctl daemon-reload
  - systemctl enable safecloud-jet
  - systemctl start safecloud-jet
