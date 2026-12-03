#!/bin/bash
# scripts/pin-authority-keys.sh
#
# Reads Ed25519 public key .pem files and pins them into JetLicense.js
# as the default authority keys for the Safecloud network.
#
# Usage:
#   cd safecloud
#   ./scripts/pin-authority-keys.sh /path/to/keys/
#
# Expects the key directory to contain: authority1.pub.pem, authority2.pub.pem, authority3.pub.pem
# (or any files matching *.pub.pem — takes up to 5)

set -euo pipefail

KEYS_DIR="${1:?Usage: $0 /path/to/keys/}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
TARGET="$REPO_DIR/classes/Safecloud/JetLicense.js"

if [ ! -f "$TARGET" ]; then
    echo "ERROR: $TARGET not found. Run this from the Safecloud repo root."
    exit 1
fi

# Collect public keys
PUBKEYS=()
for pem in "$KEYS_DIR"/*.pub.pem; do
    [ -f "$pem" ] || continue
    # Extract raw 32-byte Ed25519 public key as hex
    hex=$(openssl pkey -in "$pem" -pubin -outform DER 2>/dev/null | tail -c 32 | xxd -p -c 64)
    if [ ${#hex} -ne 64 ]; then
        echo "WARNING: $pem did not produce a 32-byte key (got ${#hex} hex chars), skipping"
        continue
    fi
    PUBKEYS+=("$hex")
    echo "  ✓ $(basename "$pem"): $hex"
done

if [ ${#PUBKEYS[@]} -eq 0 ]; then
    echo "ERROR: No valid *.pub.pem files found in $KEYS_DIR"
    exit 1
fi

echo ""
echo "Found ${#PUBKEYS[@]} authority key(s). Pinning into JetLicense.js..."

# Build the JS array literal
JS_ARRAY="["
for i in "${!PUBKEYS[@]}"; do
    [ "$i" -gt 0 ] && JS_ARRAY+=", "
    JS_ARRAY+="'${PUBKEYS[$i]}'"
done
JS_ARRAY+="]"

# Replace the DEFAULT_AUTHORITY_KEY line
# Old: var DEFAULT_AUTHORITY_KEY = null;
# New: var DEFAULT_AUTHORITY_KEYS = ['hex1', 'hex2', 'hex3'];
#      var DEFAULT_AUTHORITY_KEY = DEFAULT_AUTHORITY_KEYS[0];

if grep -q 'var DEFAULT_AUTHORITY_KEYS = ' "$TARGET"; then
    # Already patched — update the array
    sed -i.bak "s|var DEFAULT_AUTHORITY_KEYS = .*|var DEFAULT_AUTHORITY_KEYS = $JS_ARRAY;|" "$TARGET"
else
    # First time — replace the null line with the array + compat alias
    sed -i.bak "s|var DEFAULT_AUTHORITY_KEY = null;.*|var DEFAULT_AUTHORITY_KEYS = $JS_ARRAY;\nvar DEFAULT_AUTHORITY_KEY = DEFAULT_AUTHORITY_KEYS[0];|" "$TARGET"
fi

rm -f "$TARGET.bak"

echo ""
echo "Done. Pinned ${#PUBKEYS[@]} authority key(s) into:"
echo "  $TARGET"
echo ""
echo "The first key is the primary authority. All keys are accepted during verification."
echo ""
echo "IMPORTANT: Store the matching private keys (.pem files) securely."
echo "           These are the root of trust for the Safecloud network."
echo "           Move them to an HSM or encrypted backup before launch."
