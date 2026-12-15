#!/usr/bin/env bash
set -euo pipefail
# Build artifacts are ad hoc signed. Developer ID signing is done on the owner's Mac.
root=$(cd "$(dirname "$0")/../.." && pwd)
jet=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
client=$(cd "$(dirname "$2")" && pwd)/$(basename "$2")
target=$3
out=${4:-"$root/dist-desktop"}
mkdir -p "$out"
version=$(cd "$root" && node -p "require('./package.json').version")
# Both bundled Jet addons declare macOS 13 in LC_BUILD_VERSION. Keep the
# bundle and the native menu at or above the highest required version.
minimum=13.0
stage=$(mktemp -d); trap 'rm -rf "$stage"' EXIT
app="$stage/Safecloud.app"; mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$root/build/desktop/Safecloud.icns" "$app/Contents/Resources/Safecloud.icns"
cp "$root/build/desktop/START-HERE.txt" "$app/Contents/Resources/START-HERE.txt"
cp "$jet" "$app/Contents/MacOS/safecloud-jet"
case "$target" in macos-x64|macos-arm64) ;; *) exit 2;; esac
if [[ "$(uname -s)" == Darwin ]]; then
  [[ "macos-$(node -p process.arch)" == "$target" ]]
  cp "$client" "$app/Contents/MacOS/safecloud-client"
  MACOSX_DEPLOYMENT_TARGET="$minimum" swiftc -O -swift-version 5 -framework AppKit "$root/build/desktop/MacLauncher.swift" -o "$app/Contents/MacOS/Safecloud"
else
  # A Linux cross build launches the Client directly. AppKit is built and
  # tested by macOS runners. Never publish this fallback through Actions.
  [[ -z "${GITHUB_ACTIONS:-}" && "$(uname -s)" == Linux ]]
  cp "$client" "$app/Contents/MacOS/Safecloud"
fi
chmod 755 "$app/Contents/MacOS/"*
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>tech.safecloud.desktop</string>
<key>CFBundleName</key><string>Safecloud</string>
<key>CFBundleDisplayName</key><string>Safecloud</string>
<key>CFBundleExecutable</key><string>Safecloud</string>
<key>CFBundleIconFile</key><string>Safecloud.icns</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>$version</string>
<key>LSUIElement</key><true/>
<key>LSMinimumSystemVersion</key><string>$minimum</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
archive="$out/Safecloud-$target-beta.zip"
if [[ "$(uname -s)" != Darwin ]]; then
  archive=$(cd "$out" && pwd)/"Safecloud-$target-cross-beta.zip"
  rcodesign sign "$app"
  (cd "$stage" && zip -q -r -1 "$archive" Safecloud.app)
  unzip -q "$archive" -d "$stage/extracted"
  check="$stage/extracted/Safecloud.app/Contents"
  python3 -c 'import plistlib,sys; p=plistlib.load(open(sys.argv[1],"rb")); assert p["CFBundleExecutable"] == "Safecloud" and p["CFBundlePackageType"] == "APPL" and p["LSMinimumSystemVersion"] == sys.argv[2]' "$check/Info.plist" "$minimum"
  cmp "$root/build/desktop/START-HERE.txt" "$check/Resources/START-HERE.txt"
  for bin in Safecloud safecloud-jet; do
    test -x "$check/MacOS/$bin"
    python3 "$root/build/desktop/verify-macho.py" "$check/MacOS/$bin" "${target#macos-}"
  done
  echo "Built cross-check ZIP $archive. Native launch and Gatekeeper require macOS."
  exit 0
fi
plutil -lint "$app/Contents/Info.plist"
[[ "$(plutil -extract LSMinimumSystemVersion raw -o - "$app/Contents/Info.plist")" == "$minimum" ]]
for f in "$app/Contents/MacOS/"*; do
  arch=${target#macos-}
  [[ "$arch" == x64 ]] && arch=x86_64
  lipo "$f" -verify_arch "$arch"
done
# Sign inside out. Do not use --deep for signing.
for f in safecloud-jet safecloud-client; do codesign --force --sign - "$app/Contents/MacOS/$f"; done
codesign --force --sign - "$app"
codesign --verify --deep --strict --verbose=2 "$app"
ditto -c -k --keepParent "$app" "$archive"
mkdir -p "$stage/extracted"; ditto -x -k "$archive" "$stage/extracted"
check="$stage/extracted/Safecloud.app"
codesign --verify --deep --strict "$check"
test -x "$check/Contents/MacOS/Safecloud"
cmp "$root/build/desktop/START-HERE.txt" "$check/Contents/Resources/START-HERE.txt"
node "$root/tests/desktop_release_5.test.js" >/dev/null
node "$root/tests/desktop_packaged_5.js" "$check/Contents/MacOS/safecloud-client" "$check/Contents/MacOS/safecloud-jet"
node "$root/tests/desktop_launch_5.cjs" "$check/Contents/MacOS/safecloud-client"
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then node "$root/tests/desktop_shell_5.cjs" "$check" "$check/Contents/MacOS/safecloud-client"; fi
echo "Packaged $archive (ad hoc beta, not notarized)"
