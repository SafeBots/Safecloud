#!/usr/bin/env bash
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
base="$HOME/.local/lib/safecloud"
case "$base" in *'"'*|*'\'*|*'%'*|*'$'*|*'`'*|*$'\n'*|*$'\r'*) echo 'Install path contains unsupported desktop-entry characters'; exit 1;; esac
mkdir -p "$base" "$HOME/.local/share/applications"
install -m 755 "$src/safecloud-client" "$base/safecloud-client"
install -m 755 "$src/safecloud-jet" "$base/safecloud-jet"
install -m 644 "$src/Safecloud.png" "$base/Safecloud.png"
install -m 644 "$src/START-HERE.txt" "$base/START-HERE.txt"
cat > "$HOME/.local/share/applications/tech.safecloud.desktop.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Safecloud
Comment=Private Safecloud Client
Exec="$base/safecloud-client"
Icon=$base/Safecloud.png
Terminal=false
Categories=Network;Utility;
DESKTOP
printf 'Installed Safecloud. Open it from your applications menu.\n'
if ! command -v xdg-open >/dev/null; then
  printf 'For automatic browser opening, install xdg-utils. For a manual URL run "%s/safecloud-client" --no-open\n' "$base"
fi
