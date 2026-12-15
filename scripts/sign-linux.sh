#!/usr/bin/env bash
# Use the full fingerprint of an existing OpenPGP release key.
set -euo pipefail
if [[ $# -lt 2 || ! "$1" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]]; then
  echo 'Usage: scripts/sign-linux.sh PRIMARY_FINGERPRINT /path/to/asset [...]' >&2
  exit 2
fi
key=$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]')
shift
gpg --batch --list-secret-keys "$key" >/dev/null
for file in "$@"; do
  [[ -f "$file" && ! -L "$file" && ! -e "$file.asc" ]] || { echo "Invalid input or existing signature for $file" >&2; exit 1; }
  gpg --local-user "$key" --armor --detach-sign --output "$file.asc" -- "$file"
  status=$(gpg --batch --status-fd 1 --verify "$file.asc" "$file")
  awk -v key="$key" '$2=="VALIDSIG" && ($3==key || $NF==key) {good=1} END {exit !good}' <<< "$status"
  sha256sum -- "$file" "$file.asc"
done
