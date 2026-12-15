#!/usr/bin/env bash
set -euo pipefail
# Run on your own Mac after reviewing a GitHub build. No private keys in CI.
# Usage: scripts/sign-release.sh Safecloud-macos-arm64-beta.zip "Developer ID Application: ... (TEAMID)" [notary-profile]
[[ $# -ge 2 ]] || { echo "Usage: $0 beta.zip 'Developer ID Application: ...' [notary-profile]" >&2; exit 2; }
archive=$(cd "$(dirname "$1")" && pwd)/$(basename "$1"); identity=$2; profile=${3:-safecloud}
[[ $(uname -s) == Darwin ]] || { echo 'Requires macOS'; exit 1; }
case "$identity" in 'Developer ID Application:'*) ;; *) echo 'Use a Developer ID Application identity'; exit 2;; esac
root=$(cd "$(dirname "$0")/.." && pwd); out=$(pwd)
# Fail closed if provenance verification fails; inspect verified artifact before approving.
repo=${SAFECLOUD_REPOSITORY:?Set SAFECLOUD_REPOSITORY to your GitHub owner/repo}
arch=$(node -p process.arch)
[[ "$(basename "$archive")" == "Safecloud-macos-$arch-beta.zip" ]] || { echo 'Use the native CI ZIP matching this Mac and Node architecture.' >&2; exit 1; }
rev=$(git -C "$root" rev-parse HEAD)
git -C "$root" diff --quiet --ignore-submodules=untracked HEAD -- || { echo 'Sign from a clean, reviewed checkout.' >&2; exit 1; }
gh attestation verify "$archive" --repo "$repo" --source-digest "$rev" --signer-workflow "$repo/.github/workflows/release.yml"
(cd "$root" && npm run deps:verify)
printf 'Sign the verified archive with your local Keychain identity? [y/N] '; read -r answer; [[ "$answer" == y || "$answer" == Y ]] || exit 1
stage=$(mktemp -d); trap 'rm -rf "$stage"' EXIT
ditto -x -k "$archive" "$stage"
app="$stage/Safecloud.app"; [[ -d "$app" ]] || { echo 'App bundle missing'; exit 1; }
codesign --verify --deep --strict "$app"
# The optional Jet loads two embedded native addons. Give them the same
# Team ID as the hardened executable without weakening library validation.
# Rebuild only the Jet payload from this exact attested source revision.
(cd "$root" && SAFECLOUD_MAC_ADDON_IDENTITY="$identity" node scripts/build-native.cjs)
cp "$root/dist/native/safecloud-jet" "$app/Contents/MacOS/safecloud-jet"
for f in safecloud-client safecloud-jet; do
  codesign --force --sign "$identity" --timestamp --options runtime --entitlements "$root/build/desktop/node-entitlements.plist" "$app/Contents/MacOS/$f"
done
codesign --force --sign "$identity" --timestamp --options runtime "$app"
codesign --verify --deep --strict --verbose=2 "$app"
# Run a real server smoke test with the hardened runtime before requesting notarization.
"$app/Contents/MacOS/safecloud-jet" --check-addons
node "$root/tests/desktop_packaged_5.js" "$app/Contents/MacOS/safecloud-client" "$app/Contents/MacOS/safecloud-jet"
ditto -c -k --keepParent "$app" "$stage/notary.zip"
xcrun notarytool submit "$stage/notary.zip" --keychain-profile "$profile" --wait --output-format json > "$stage/notary.json"
cat "$stage/notary.json"
# notarytool can return a completed but rejected submission; explicitly check status.
node -e 'const d=require(process.argv[1]);if(d.status!=="Accepted")process.exit(1)' "$stage/notary.json"
xcrun stapler staple "$app"; xcrun stapler validate "$app"
spctl --assess --type execute --verbose=4 "$app"
name=$(basename "$archive" -beta.zip)
jetname="safecloud-jet-${name#Safecloud-}"
cp "$app/Contents/MacOS/safecloud-jet" "$stage/$jetname"
ditto -c -k --keepParent "$stage/$jetname" "$out/$jetname.zip"
xcrun notarytool submit "$out/$jetname.zip" --keychain-profile "$profile" --wait --output-format json > "$stage/jet-notary.json"
node -e 'const d=require(process.argv[1]);if(d.status!=="Accepted")process.exit(1)' "$stage/jet-notary.json"
# A standalone Mach-O executable cannot have a ticket stapled to it.
ditto -c -k --keepParent "$app" "$out/$name.zip"
mkdir "$stage/dmg"; ditto "$app" "$stage/dmg/Safecloud.app"; ln -s /Applications "$stage/dmg/Applications"
hdiutil create -volname Safecloud -srcfolder "$stage/dmg" -ov -format UDZO "$out/$name.dmg"
codesign --force --sign "$identity" --timestamp "$out/$name.dmg"
xcrun notarytool submit "$out/$name.dmg" --keychain-profile "$profile" --wait --output-format json > "$stage/dmg-notary.json"
node -e 'const d=require(process.argv[1]);if(d.status!=="Accepted")process.exit(1)' "$stage/dmg-notary.json"
xcrun stapler staple "$out/$name.dmg"; xcrun stapler validate "$out/$name.dmg"
(cd "$out" && shasum -a 256 "$name.zip" "$name.dmg" "$jetname.zip" > "$name-signed-checksums.txt")
printf 'Verified signed artifacts: %s.zip and %s.dmg\nUpload manually after review; the original GitHub provenance covers the unsigned beta, not these modified bytes.\n' "$name" "$name"
