#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
jet=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
client=$(cd "$(dirname "$2")" && pwd)/$(basename "$2")
target=$3
out=${4:-"$root/dist-desktop"}
mkdir -p "$out"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/Safecloud"
install -m 755 "$jet" "$stage/Safecloud/safecloud-jet"
install -m 755 "$client" "$stage/Safecloud/safecloud-client"
install -m 755 "$root/build/desktop/install-linux.sh" "$stage/Safecloud/install.sh"
install -m 644 "$root/build/desktop/Safecloud.png" "$stage/Safecloud/Safecloud.png"
install -m 644 "$root/build/desktop/START-HERE.txt" "$stage/Safecloud/START-HERE.txt"
archive="$out/Safecloud-$target.tar.gz"
tar -czf "$archive" -C "$stage" Safecloud
mkdir "$stage/extracted"
tar -xzf "$archive" -C "$stage/extracted"
home="$stage/Isolated User"
HOME="$home" "$stage/extracted/Safecloud/install.sh"
base="$home/.local/lib/safecloud"
cmp "$root/build/desktop/START-HERE.txt" "$base/START-HERE.txt"
grep -Fqx "Exec=\"$base/safecloud-client\"" "$home/.local/share/applications/tech.safecloud.desktop.desktop"
cmp "$client" "$base/safecloud-client"
cmp "$jet" "$base/safecloud-jet"
if [[ "$target" == "linux-$(node -p process.arch)" ]]; then
  node "$root/tests/desktop_packaged_5.js" "$base/safecloud-client" "$base/safecloud-jet"
  node "$root/tests/desktop_launch_5.cjs" "$base/safecloud-client"
  if [[ "${GITHUB_ACTIONS:-}" == true || "${SAFECLOUD_MENU_TEST:-}" == 1 ]]; then
    node "$root/tests/desktop_linux_5.cjs" "$home"
  fi
elif [[ "$target" == linux-arm64 && -z "${GITHUB_ACTIONS:-}" ]]; then
  echo 'Cross build. Test the extracted ARM64 programs using QEMU or a native ARM64 host.'
else
  echo 'Build target does not match the runner.' >&2
  exit 1
fi
