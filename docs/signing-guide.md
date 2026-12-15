# Signing Safecloud 5.0 for desktop distribution

**Release owner’s guide · 13 December 2026 · Engineering beta**

Use this guide to produce a notarized Mac app and DMG, a signed Windows installer and portable ZIP, and signed Linux downloads. The scripts are in the Safecloud repository. Run each command from the repository root unless a step says otherwise.

> **Engineering beta.** Use controlled test data and test funds. Review `VERIFICATION.md` and `TODO.md` in the source checkout. A real release still needs native macOS and Windows launches, a hosted Actions run, publisher signing and a decision on the live Nitro gate. Review the original dependency test failures before expanding scope.

| System | What you need | What to publish after verification |
| --- | --- | --- |
| macOS 13+, Apple Silicon and Intel | Apple Developer Program, Developer ID Application certificate, Xcode, GitHub CLI | App ZIP, DMG and standalone Jet ZIP for each architecture |
| Windows x64 | Authenticode code-signing certificate, SSL.com eSigner or a compatible hardware token, Windows SDK | Setup EXE, portable ZIP and signed standalone Jet EXE |
| Linux x64 and ARM64 | GnuPG and a protected OpenPGP signing key | Original tarballs and Jets, detached signatures, public key and signed final checksums |

## 1. Prepare a reviewed native build

### Identify the source

For an existing 4.8 repository, use the [overlay guide](../MERGE_README.md). Review and commit the upgrade and record the resulting commit before signing. The full archive import below applies to the independent repository with its original history.

Run `git rev-parse HEAD` in the extracted source checkout. Compare the result and the archive’s SHA-256 digest with the delivery record you received independently. GitHub Actions creates a new archive with its own digest.

Extract the custom ZIP with hidden files and executable permissions intact. Enter the inner `Safecloud` folder. Preserve its `.git` directory and pinned submodules. If the code is already on GitHub, skip the import.

For an **empty** destination, replace `OWNER` and run these commands after reviewing the history.

```bash
git status --short
git fsck --full --no-dangling
git submodule status
git remote add origin https://github.com/OWNER/Safecloud.git
git push -u origin HEAD:main
```

For an **existing** destination, check `git remote -v`, configure the intended origin if needed and push `git push -u origin HEAD:review/safecloud-5`. Review and merge normally. Record the actual release commit after the merge. Avoid force-pushing.

### Run GitHub Actions without publishing

1. Make sure `.github/workflows/release.yml` is on the default branch. Enable Actions, the five hosted runner targets, OIDC and artifact attestations. Private repositories need a plan supporting attestations.
2. Select **Actions → Release → Run workflow** on the reviewed ref. Confirm the source job, both Mac architectures, Windows x64, both Linux architectures and the verification job all pass.
3. Download the `safecloud-source`, `safecloud-<target>` and `reviewed-metadata` artifacts from that one run. Remove the outer Actions wrappers. Keep the inner ZIPs intact. Put the 12 release files and that run’s `checksums.txt` together in `~/Downloads/safecloud-ci`.
4. Keep the original CI files separate from the final signed files. **Pushing a matching version tag can publish a prerelease automatically.** Use manual runs while preparing private signing.

### Verify provenance

Use a current [GitHub CLI](https://cli.github.com/) signed in to the correct account. Check that `gh attestation verify --help` lists `--source-digest` and `--signer-workflow`. Run this in Bash on macOS or Linux from the reviewed checkout. Replace `OWNER`. Compare `git rev-parse HEAD` with the exact commit shown by Actions before continuing.

```bash
export SAFECLOUD_REPOSITORY=OWNER/Safecloud
git rev-parse HEAD
(
  set -eu
  rev="$(git rev-parse HEAD)"
  cd "$HOME/Downloads/safecloud-ci"
  gh attestation verify checksums.txt --repo "$SAFECLOUD_REPOSITORY" \
    --source-digest "$rev" \
    --signer-workflow "$SAFECLOUD_REPOSITORY/.github/workflows/release.yml"
  shasum -a 256 -c checksums.txt
)
```

On Linux you can substitute `sha256sum --strict --check checksums.txt` for `shasum`. Expect 12 successful file checks. Stop if the provenance, commit or hashes differ. The local cloud downloads have no GitHub attestation. **Never rename a `-cross-beta.zip` file to pass it to the Mac signer.**

### Prepare each Mac and Windows signing checkout

Use a clean native checkout of the same reviewed commit and the architecture-specific [Node.js 22.21.1](https://nodejs.org/dist/v22.21.1/) with its bundled npm. On Windows, use a short checkout path and disable automatic line-ending conversion before cloning. Review source and dependency changes before making your signing identity available. Run these commands one at a time and stop on an error.

```text
git rev-parse HEAD
git status --short
git submodule update --init --depth 1
node --version
npm ci
npm ci --prefix upstream/intercloud
npm run deps:verify
```

## 2. macOS — Developer ID and notarization

1. Install Xcode and its command-line tools, select Xcode and accept its license. In **Xcode → Settings → Accounts**, select your Apple Developer team and open **Manage Certificates**.
2. Create or select **Developer ID Application** for distribution outside the Mac App Store. The matching private key must be in your login Keychain. Copy the exact identity displayed by the first command below.
3. Create an app-specific password for your Apple Account. Replace the email and team ID. Enter the password only at the prompt. This stores a local notarization profile named `safecloud`.

```bash
security find-identity -v -p codesigning
xcrun notarytool store-credentials safecloud \
  --apple-id "you@example.com" --team-id "TEAMID"
```

Run once on Apple Silicon with arm64 Node and once on Intel with x64 Node. The command selects the native ZIP by Node architecture. Replace the repository and certificate identity. Choose a fresh output folder for each run.

```bash
export SAFECLOUD_REPOSITORY=OWNER/Safecloud
(
  set -eu
  repo="$(git rev-parse --show-toplevel)"
  arch="$(node -p process.arch)"
  archive="$HOME/Downloads/safecloud-ci/Safecloud-macos-$arch-beta.zip"
  output="$(mktemp -d "$HOME/Downloads/Safecloud-signed-$arch.XXXXXX")"
  cd "$output"
  "$repo/scripts/sign-release.sh" "$archive" \
    "Developer ID Application: Example Company (TEAMID)" safecloud
  shasum -a 256 -c "Safecloud-macos-$arch-signed-checksums.txt"
  printf 'Signed files in %s\n' "$output"
)
```

Approve only after the provenance check succeeds. The script signs the Jet’s native libraries, rebuilds the Jet, signs the programs and app with hardened runtime, runs smoke tests and submits the app, Jet ZIP and DMG to Apple. Require **Accepted** for every submission. The app and DMG get stapled tickets. A standalone command-line executable cannot carry a stapled ticket.

For Apple Silicon, expect `Safecloud-macos-arm64.zip`, `Safecloud-macos-arm64.dmg` and `safecloud-jet-macos-arm64.zip`. Intel uses `x64`. Test the downloaded app from each distribution format on a clean matching Mac. After moving the app to Applications, run the following.

```bash
codesign --verify --deep --strict --verbose=2 /Applications/Safecloud.app
xcrun stapler validate /Applications/Safecloud.app
spctl --assess --type execute --verbose=4 /Applications/Safecloud.app
```

For a rejection, inspect `xcrun notarytool log SUBMISSION_ID --keychain-profile safecloud`. Fix the reported issue and repeat signing from a clean build. See [Apple Developer ID](https://developer.apple.com/developer-id/) and [Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).

## 3. Windows — SSL.com eSigner and Authenticode

1. Enroll for an SSL.com **code-signing** certificate. A website TLS certificate cannot sign programs. Enable MFA and install **eSigner Cloud Key Adapter (CKA)** in interactive mode on your Windows x64 signing machine.
2. Confirm the certificate appears in the current user’s **Personal** store and its signing key is accessible through the provider. Install the Windows SDK signing tools, .NET Framework 4.x, Visual Studio C++ Build Tools and NSIS 3. Use an NSIS distribution with amd64 Unicode support.
3. Complete the checkout preparation in section 1. Open PowerShell from the Windows SDK or Developer shell so `signtool.exe` is on `PATH`. Run the following locally.

```powershell
npm run build:native
if ($LASTEXITCODE -ne 0) { throw 'Native build failed' }
Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
  Format-Table Subject, Thumbprint, NotAfter, HasPrivateKey
```

Check the organization, validity and key availability. Replace the placeholder with your certificate’s 40-character hexadecimal thumbprint. Start with a fresh output directory.

```powershell
$ErrorActionPreference = 'Stop'
$env:SAFECLOUD_CERT_THUMBPRINT = 'REPLACE_WITH_40_HEX_DIGITS'
if (Test-Path .\dist-signed) { throw 'Choose a fresh output directory' }
.\build\desktop\package-windows.ps1 -Sign -Output dist-signed
signtool.exe verify /pa /all /v /tw .\dist-signed\Safecloud-windows-x64-Setup.exe
if ($LASTEXITCODE -ne 0) { throw 'Installer verification failed' }
```

Approve each expected request in eSigner. The packager signs the launcher, Client, Jet, NSIS uninstaller and final installer. The thumbprint selects a certificate. The file digest and RFC 3161 timestamp use SHA-256. The script uses `http://ts.ssl.com` for timestamping.

Keep `Safecloud-windows-x64-Setup.exe`, `Safecloud-windows-x64-portable.zip` and `safecloud-jet-windows-x64.exe` from `dist-signed`. The portable ZIP contains signed programs. Compare the files against `Safecloud-windows-x64-signed-checksums.txt` after transfer.

Test the portable folder and installer on a clean Windows machine. After installing to the default path, verify the publisher and timestamp on all four installed files before uninstalling.

```powershell
$install = Join-Path $env:LOCALAPPDATA 'Programs\Safecloud'
foreach ($file in 'Safecloud.exe','safecloud-client.exe','safecloud-jet.exe','Uninstall.exe') {
  $path = Join-Path $install $file
  $sig = Get-AuthenticodeSignature -LiteralPath $path
  if ($sig.Status -ne 'Valid' -or !$sig.TimeStamperCertificate) { throw "Check $file" }
  $sig.SignerCertificate | Format-List Subject, Thumbprint
}
```

Match every displayed thumbprint to your approved certificate. Test the Start menu, the installer’s browser-launch checkbox in both states and uninstall. SmartScreen may still prompt for a new publisher. See [SSL.com eSigner](https://www.ssl.com/esigner/) and [Microsoft SignTool](https://learn.microsoft.com/windows/win32/seccrypto/signtool).

## 4. Linux — detached OpenPGP signatures and final checksums

Use an existing protected release key or run `gpg --full-generate-key`. Prefer a signing subkey with the primary key stored offline. Run `gpg --list-secret-keys --fingerprint` and copy the **full primary fingerprint** without spaces.

Create a fresh `~/Downloads/safecloud-final` directory. Copy in the verified CI source ZIP, four unchanged Linux assets, six final Mac assets and three signed Windows assets listed below. Check each Mac and Windows transfer against its signing machine’s checksum file. Leave the earlier manifests outside this folder.

Run this block with Bash on Linux. Replace the fingerprint. It generates one new manifest from the **final** distribution bytes, signs both Linux archives, both Linux Jets and the manifest, then verifies the signatures.

```bash
(
  set -euo pipefail
  repo="$(git rev-parse --show-toplevel)"
  FPR='REPLACE_WITH_FULL_PRIMARY_FINGERPRINT'
  cd "$HOME/Downloads/safecloud-final"
  test ! -e checksums.txt
  linux_files=(Safecloud-linux-{x64,arm64}.tar.gz safecloud-jet-linux-{x64,arm64})
  files=(Safecloud-5.0.zip "${linux_files[@]}"
    Safecloud-macos-{arm64,x64}.{zip,dmg} safecloud-jet-macos-{arm64,x64}.zip
    Safecloud-windows-x64-Setup.exe Safecloud-windows-x64-portable.zip
    safecloud-jet-windows-x64.exe)
  for file in "${files[@]}"; do test -s "$file"; done
  sha256sum -- "${files[@]}" > checksums.txt
  sha256sum --strict --check checksums.txt
  "$repo/scripts/sign-linux.sh" "$FPR" "${linux_files[@]}" checksums.txt
  gpg --armor --export "$FPR" > safecloud-release-key.asc
  gpg --show-keys --fingerprint safecloud-release-key.asc
)
```

Publish the 14 assets, `checksums.txt`, five detached `.asc` signatures and the exported public key. Publish the primary fingerprint through a separately trusted channel. APT and RPM repositories have additional signing requirements. These Linux releases use tar archives.

A recipient should compare the displayed fingerprint with the independently published value **before** importing the key. With the full download set, run the following in the download directory.

```bash
gpg --show-keys --fingerprint safecloud-release-key.asc
```

After confirming the fingerprint, verify the signatures and hashes.

```bash
gpg --import safecloud-release-key.asc
gpg --verify checksums.txt.asc checksums.txt
gpg --verify Safecloud-linux-x64.tar.gz.asc Safecloud-linux-x64.tar.gz
sha256sum --strict --check checksums.txt
```

## 5. Publish the final files separately

Keep the original CI artifacts and their attestations as evidence. A publisher signature changes the distributed bytes. The website’s **Check GitHub** button understands both the automated 13-file beta set and the final 21-file set. It checks the published filenames and locations. Only independent verification can establish who signed the files.

1. In a reviewed checkout, confirm `git rev-parse HEAD` still matches the successful manual workflow run. Confirm the intended repository and the signing machine’s transfer checks.
2. In GitHub Releases, draft a **separate** release for the same commit. Use a tag outside `v*.*.*`, such as `signed-v5.0.0`, to avoid launching the automatic beta publish job. Keep it marked as a prerelease until the remaining release gates are closed. Do not move a tag or overwrite an existing distribution.
3. Attach the 21 files together, retaining the exact names. The source ZIP and the four Linux binaries are unchanged. The Mac and Windows files are new publisher builds. Add the release notes, native test results, limitations, checksum verification instructions and a link to the independently published fingerprint.
4. Inspect the draft and the actual downloads. When approved, publish and verify the public links, including the Mac disk images and the detached Linux signatures. The website prefers a complete publisher set and falls back to a complete beta set. Its default repository is `SafeBots/Safecloud`.

## 6. Before sharing the signed build

- [ ] Download from the intended distribution channel on clean machines. Check every signature, timestamp, notarization result and hash.
- [ ] Open the Mac app, Windows shortcut and Linux menu entry. Confirm the default browser opens the local Client. Reopen, create and restore a test backup, then select **Quit**. Verify the service stops.
- [ ] Confirm the optional Jet starts and stops. Verify Windows uninstall preserves the user’s data.
- [ ] Keep signed outputs separate from the original beta assets. GitHub’s original attestation covers the CI bytes. Use the new signed checksum manifest for changed files.
- [ ] Keep private keys, passwords, token PINs and MFA codes out of Git, workflow files and logs. Publish only the public key.
- [ ] Review `TODO.md`, `Safecloud-5.0-roadmap.md` and `verification/5.0-update/report.md` before expanding access. Resolve or explicitly limit affected features, including live attested execution and any public payment or network deployment.
