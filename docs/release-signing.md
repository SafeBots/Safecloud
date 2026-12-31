# Safecloud 5 release and signing

The [release workflow](../.github/workflows/release.yml) builds and exercises five native targets. A manual run produces test downloads and GitHub artifact attestations. Only pushing a matching version tag such as `v5.0.0-rc.1` publishes a prerelease. Keep production credentials out of the repository and these build jobs. A GitHub attestation binds bytes to a build. Publisher signatures and Apple's notarization are separate checks.

For detailed platform commands, fingerprints and verification steps, use the [release owner’s guide](signing-guide.md). To publish separately signed binaries without triggering the automatic beta job, use a distinct tag such as `signed-v5.0.0` on the same reviewed commit. Do not replace files inside an existing attested beta release.

## Put the checkout on GitHub

The custom `Safecloud-5.0.zip` contains the top-level Git repository and the pinned source checkouts. Extract it with dotfiles intact, then work in the inner `Safecloud` directory. Preserve the Git history and gitlinks. Do not upload the large ZIP as a file in the repository or reinitialize the submodule folders. The release asset is generated from the reviewed Git commit.

For an **empty** destination repository, replace `OWNER` and run the following after reviewing the changes. Use an authenticated Git transport. The archive has no top-level remote.

```sh
git status --short
git fsck --full --no-dangling
git submodule status
git remote add origin https://github.com/OWNER/Safecloud.git
git push -u origin HEAD:main
```

For an existing repository, inspect `git remote -v`, add the intended remote if missing and fetch it. Push to a new review branch with `git push -u origin HEAD:review/safecloud-5`. Reconcile the history through your normal review process. Avoid force-pushing, particularly if the existing repository has a different history. The uploaded baseline was reconstructed. Make sure the release workflow is on the default branch before attempting manual dispatch.

1. Enable GitHub Actions and the pinned official actions. Ensure all five hosted runner labels are available. GitHub artifact attestations require a public repository or a supported Enterprise Cloud plan for private or internal projects. The verify job needs OIDC and attestation writes. Only the publication job needs repository contents write access.
2. Choose **Actions → Release → Run workflow** on the reviewed ref. This builds without publishing. Inspect all jobs, including the menu, portable Windows launcher and Start menu shortcut tests. The workflow expects **12 files** before generating checksums. There is one complete source ZIP, five headless Jets and six desktop downloads including the Windows portable ZIP. Actions may wrap a download in an outer archive. Unpack that wrapper first. Verify the inner file bytes.
3. To publish the tested beta as a **prerelease**, use an unused tag matching the version in `package.json`. For example, run `git tag -a v5.0.0-rc.1 -m "Safecloud 5.0 release candidate 1"` on the exact approved commit and then `git push origin v5.0.0-rc.1`. A matching tag reruns the build. All platforms, the source check and provenance generation must pass. Inspect and sign the artifacts from that tag. Pushing `v5.0.0` also creates a prerelease under this workflow. Publishing a signed stable release is a separate owner decision.
4. For a private signing process, keep builds as manual Actions runs and distribute reviewed signed copies through your chosen release channel. The scripts never publish to GitHub.

## Verify the build

Use a fresh checkout of the **reviewed release commit**, on the correct platform and processor. Install the Node version in [.node-version](../.node-version), npm and Git. For each downloaded file, compare SHA-256 to `checksums.txt` and check the producing repository and workflow using a current GitHub CLI. Replace the example repository below with the one you control.

```sh
export SAFECLOUD_REPOSITORY=owner/Safecloud
git submodule update --init --depth 1
npm ci
npm ci --prefix upstream/intercloud
npm run deps:verify
gh attestation verify checksums.txt --repo "$SAFECLOUD_REPOSITORY" \
  --source-digest "$(git rev-parse HEAD)" \
  --signer-workflow "$SAFECLOUD_REPOSITORY/.github/workflows/release.yml"
```

Repeat the last command for the asset you are about to sign. For a complete set on Linux, run `sha256sum -c checksums.txt` from the directory containing all 12 files. For a single download compare the matching line with `shasum -a 256 FILE` on macOS or `Get-FileHash -Algorithm SHA256 FILE` on Windows. The locally prepared downloads have no GitHub attestation. Use the native CI output for distribution. The script and workflow record different hashes after signing because signing changes the binaries.

## Apple Developer ID outside the Mac App Store

The bundled Jet libraries require macOS 13 or later on both architectures.

1. Enroll in the Apple Developer Program. Install Xcode, select it with `xcode-select`, accept its license, and install the latest GitHub CLI. In Xcode's account settings, select the team and use **Manage Certificates** to create a **Developer ID Application** certificate. The matching private key must be present in your local login Keychain. Check with `security find-identity -v -p codesigning`. A Developer ID Installer certificate is for PKG installers.
2. Make an app-specific password for the Apple ID with your team access. Store credentials once with `xcrun notarytool store-credentials safecloud --apple-id "you@example.com" --team-id "TEAMID"`. Enter the password when prompted. You can also create the profile with an App Store Connect API key. Keep it out of shell history, Actions and source control.
3. Review the native CI artifact for the matching processor. Run the following in the verified checkout, substituting your exact identity. For Intel use the x64 ZIP on an x64 Mac or a matching x64 toolchain. Never submit a cross-check ZIP as a signed release.

```sh
./scripts/sign-release.sh ~/Downloads/Safecloud-macos-arm64-beta.zip \
  "Developer ID Application: Example Company (TEAMID)" safecloud
```

The [script](../scripts/sign-release.sh) checks repository, source commit and workflow, asks before using the key, verifies the ad hoc bundle, rebuilds the Jet with signed native libraries, and signs inside out. It enables hardened runtime and the Node JIT entitlement, tests both executables, and checks for an **Accepted** notary response. It staples and validates the app and DMG. It also submits the headless Jet ZIP. A standalone CLI Mach-O cannot carry a stapled ticket. Use the stapled app or DMG for offline distribution.

4. Inspect `codesign --verify --deep --strict --verbose=2 /path/to/Safecloud.app`, `xcrun stapler validate /path/to/Safecloud.app` and `spctl --assess --type execute --verbose=4 /path/to/Safecloud.app` on the distributed app. Test a browser download on a clean Mac. Open from Applications, check the menu bar and private browser page, start and stop the optional Jet, then quit. Inspect any rejected submission with `xcrun notarytool log SUBMISSION_ID --keychain-profile safecloud`. Publish the new ZIP, DMG, CLI ZIP and their new checksums only after testing.

See [Apple's distribution guide](https://developer.apple.com/developer-id/) and [notarization guidance](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).

## Windows with Azure Artifact Signing (recommended)

Azure Artifact Signing (formerly Trusted Signing) is Microsoft's managed code signing service. It uses FIPS 140-2 Level 3 HSMs, integrates with SignTool, and Public Trust certificates are default-trusted on Windows — no separate SmartScreen reputation building. The Basic SKU is $9.99/month. You need a DUNS number for organization identity validation.

### One-time setup

1. Create an **Artifact Signing** account in the Azure portal. Choose the region closest to your signing machine.

2. Submit **organization identity validation**:
   - Organization name: your legal entity name (must match D&B records exactly)
   - Business identifier: your DUNS number (format: `DUNS` + 9 digits)
   - Primary email: on a domain you control
   - Microsoft verifies against Dun & Bradstreet and may take 1–7 days

3. Create a **Public Trust** certificate profile and associate it with the validated identity.

4. Assign the **Artifact Signing Certificate Profile Signer** role to the Azure AD identity that will sign (your user account or a service principal).

5. Install the signing tools on your Windows machine:

```powershell
winget install Microsoft.Azure.ArtifactSigningClientTools
```

Or download the MSI from the Azure portal. This installs the dlib that bridges SignTool to the Azure signing service.

6. Create a `metadata.json` file for SignTool:

```json
{
  "Endpoint": "https://eus.codesigning.azure.net",
  "CodeSigningAccountName": "your-account-name",
  "CertificateProfileName": "your-profile-name"
}
```

Replace `eus` with your account's region code (`wus`, `neu`, etc.).

### Signing a release

From the reviewed commit with dependencies installed:

```powershell
npm run build:native
az login
signtool sign /v /fd SHA256 /tr "http://timestamp.acs.microsoft.com" /td SHA256 `
  /dlib "C:\Program Files\Azure Code Signing Client Tools\bin\x64\Azure.CodeSigning.Dlib.dll" `
  /dmdf metadata.json `
  dist\native\safecloud-client.exe dist\native\safecloud-jet.exe
```

To use the existing packaging script with Azure Artifact Signing, set the certificate thumbprint to the one Azure provisions (visible in the portal under your certificate profile) and ensure the dlib is installed:

```powershell
$env:SAFECLOUD_CERT_THUMBPRINT = 'AZURE_PROVISIONED_CERT_THUMBPRINT'
.\build\desktop\package-windows.ps1 -Sign -Output dist-signed
```

The [packager](../build/desktop/package-windows.ps1) calls [SignTool](../scripts/sign-windows.ps1) for the GUI launcher, Client, Jet, NSIS uninstaller and final installer. File digests and RFC 3161 timestamps use SHA-256. The timestamp service for Azure Artifact Signing is `http://timestamp.acs.microsoft.com`.

### Verification

On a clean Windows machine verify the publisher in Properties and run `signtool verify /pa /all /v /tw Safecloud-windows-x64-Setup.exe`. Repeat for all installed executables including `Uninstall.exe`. Test Start menu launch, the browser session and uninstall. Keep credentials out of scripts and CI.

See [Azure Artifact Signing quickstart](https://learn.microsoft.com/azure/artifact-signing/quickstart), [signing integrations](https://learn.microsoft.com/azure/artifact-signing/how-to-signing-integrations) and [Microsoft SignTool](https://learn.microsoft.com/windows/win32/seccrypto/signtool).

## Windows with SSL.com or another Authenticode provider (alternative)

If you prefer a traditional code-signing certificate instead of Azure Artifact Signing:

1. Obtain a **code-signing** certificate for your business or identity. A website TLS certificate cannot sign Windows applications. For SSL.com eSigner, enroll for code signing, configure multi-factor approval, install **eSigner Cloud Key Adapter (CKA)** on your signing machine and use its interactive mode. Alternatively install the appropriate hardware-token driver. Make sure the signing certificate appears in the current user's Personal store with its key accessible through the provider. Use a fresh Microsoft Windows x64 machine, Windows SDK signing tools, .NET Framework, NSIS 3 with amd64-unicode support, Git and the pinned Node runtime.
2. From the reviewed commit with dependencies installed, build the unsigned native pair. Confirm that the certificate subject, EKU, expiration, and thumbprint belong to your organization. Run in PowerShell.

```powershell
npm run build:native
Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert | Format-Table Subject,Thumbprint,NotAfter
$env:SAFECLOUD_CERT_THUMBPRINT = 'REPLACE_WITH_THE_40_HEX_DIGIT_CERTIFICATE_THUMBPRINT'
.\build\desktop\package-windows.ps1 -Sign -Output dist-signed
```

3. Approve the signing operations in your provider. The [packager](../build/desktop/package-windows.ps1) calls [SignTool](../scripts/sign-windows.ps1) for the GUI launcher, Client, Jet, NSIS uninstaller and final installer. The SHA-1 thumbprint is a certificate selector. File digests and RFC 3161 timestamps use SHA-256. The default timestamp service is `http://ts.ssl.com`. Verify your provider's timestamp URL if using a different service. The portable ZIP contains Authenticode-signed EXEs. Share its hash as well.
4. On a clean Windows machine verify the publisher in Properties and run `signtool verify /pa /all /v /tw Safecloud-windows-x64-Setup.exe`. Repeat for all installed executables including `Uninstall.exe`. Test Start menu launch, the browser session and uninstall. SmartScreen reputation is a separate decision and can still warn for new binaries. Keep your token PIN, credentials and MFA seed out of scripts and CI.

See [SSL.com eSigner](https://www.ssl.com/esigner/) and [Microsoft SignTool](https://learn.microsoft.com/windows/win32/seccrypto/signtool).

## Linux detached signatures

Choose an existing protected OpenPGP release key or use `gpg --full-generate-key` on the signing machine. Keep the primary key offline where practical and use a signing subkey. Publish the **full primary fingerprint** through a separately trusted channel. From the directory with the final release assets and updated checksums, run the following with the actual fingerprint and script path.

```sh
gpg --list-secret-keys --keyid-format long --fingerprint
FPR=REPLACE_WITH_FULL_PRIMARY_KEY_FINGERPRINT
/path/to/Safecloud/scripts/sign-linux.sh "$FPR" \
  Safecloud-linux-x64.tar.gz Safecloud-linux-arm64.tar.gz \
  safecloud-jet-linux-x64 safecloud-jet-linux-arm64 checksums.txt
gpg --armor --export "$FPR" > safecloud-release-key.asc
```

Publish each `.asc` beside its unchanged asset and the public key independently. A recipient checks the fingerprint with `gpg --show-keys --fingerprint safecloud-release-key.asc`, imports the verified public key, then runs `gpg --verify Safecloud-linux-x64.tar.gz.asc Safecloud-linux-x64.tar.gz` and checks the SHA-256 digest. APT and RPM repositories require their own package and repository metadata signing steps. The provided Linux downloads are user-local tar archives.

## Release operator checklist

- Review the test evidence and all five native results. A local Linux cross check cannot validate Gatekeeper, SmartScreen, macOS LaunchServices or Windows Explorer.
- Use a clean staging directory. Keep each signed asset distinct from its beta counterpart. Generate the combined `checksums.txt` from the final platform files before signing it.
- Verify a download from the intended channel. Do not overwrite a published tag or silently replace attested beta bytes. Keep a changelog and hashes for every distributed build.
