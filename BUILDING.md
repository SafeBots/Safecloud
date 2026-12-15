# Build Safecloud 5.0

Use [desktop downloads](docs/desktop.md) to run the packaged Client. Build from a Git checkout for development, release work or inspection of the pinned source.

## Get a complete checkout

To upgrade the existing [SafeBots repository](https://github.com/SafeBots/Safecloud) from 4.8, follow the [merge guide](MERGE_README.md). The overlay uses your checkout’s existing history. Run `node merge-5.cjs` there once, then `git submodule update --init --depth 1`.

For the original full archive, use these steps.

Extract the **Safecloud-5.0.zip** release asset with hidden files and Unix permissions intact. Open its inner `Safecloud` directory. It has the full reachable Git history and four initialized submodules. The Qbix Users and Streams plugin sources are included for reference. Three upstream Users icon links are stored as text for portability. No workstation remotes, hook files, dependency installs or operator data are copied into the source package.

The custom ZIP preserves Git executable bits and sets `core.filemode=false` and `core.autocrlf=false` inside its checkouts. This keeps Windows extractions clean and preserves pinned file contents. On Unix, use an extractor that restores permissions, such as `unzip`. If you change an executable bit while developing from the ZIP, stage it explicitly with `git update-index --chmod=+x path/to/script` or enable mode tracking with `git config --local core.filemode true` on a filesystem that supports it.

You can also clone your repository with Git. Use the commit for the version you intend to build. GitHub's automatic “Source code (zip)” archive omits Git metadata and submodules. A Git checkout, including one updated with the merge ZIP, supports the full build. Put Windows checkouts in a short path such as `C:\src\Safecloud` and disable automatic line-ending conversion **before** cloning.

```sh
git clone -c core.autocrlf=false https://github.com/OWNER/Safecloud.git
cd Safecloud
git submodule update --init --depth 1
```

Use Git, [Node 22.21.1](https://nodejs.org/dist/v22.21.1/) for the host architecture and its bundled npm. On Linux install Python 3, a C++ toolchain, OpenSSL, util-linux and xdg-utils. Native dependency installation may need local compilation. Use Visual Studio Build Tools with C++ on Windows and Xcode Command Line Tools on macOS. See [verification](docs/verification.md) for the extended test prerequisites.

```sh
git status --short
node --version
npm ci
npm ci --prefix upstream/intercloud
npm run deps:verify
npm run build:runtime
npm run build:intercloud
npm run check:docs
npx --no-install playwright install chromium
```

On a clean Linux runner use `npx --no-install playwright install --with-deps chromium` so the browser also gets its system libraries. An existing Chromium executable can be selected with `SAFECLOUD_CHROMIUM`. The two npm installs are separate because Intercloud owns its own dependency graph. Keep the [revision lock](upstreams.lock.json) and every gitlink together. Do not run npm install inside the other submodules.

## Try the code

```sh
npm run client
```

This opens a private Client tab. **Quit** ends the local service. For a separate headless Jet use `npm run jet -- --port 8080` and visit `http://127.0.0.1:8080/Safecloud/`. The developer guides are at `/developers/`. Check [Jet operations](docs/install.md) before changing interface or service settings.

```sh
npm run test:5
npm run test:desktop
npm run test:release
npm run test:desktop-apps
npm run test:docs
```

For an automated acceptance run with evidence see [VERIFICATION.md](VERIFICATION.md). The [examples](docs/examples.md) cover local applications, signed publishing, collaboration, storage and payment.

## Native desktop and server packages

`npm run build:native` uses the exact version in [.node-version](.node-version). It compiles the pinned browser runtimes and Activity packages, injects the Jet and Client payloads into separate Node single-executable applications and starts both binaries. Jet embeds the target builds of sodium-native and udx-native. It loads both with `--check-addons`. Output is in `dist/native`. Keep the two programs together.

Build and package on the corresponding operating system and processor. Run the commands from the repository root. Start with a fresh output directory. Desktop deliverables appear under `dist-desktop`.

### Linux x64 or ARM64

```sh
npm run build:native
target=linux-$(node -p process.arch)
bash build/desktop/package-linux.sh dist/native/safecloud-jet dist/native/safecloud-client "$target"
```

The script extracts into a temporary home, compares files, starts a real optional Jet and tests xdg-open with an isolated Chromium. Set `SAFECLOUD_MENU_TEST=1` to exercise the actual desktop entry using GIO on a machine with TCP 17643 free. Install `desktop-file-utils` and `libglib2.0-bin` for this check. The [Docker image](docs/install.md#docker) uses the Linux Jet from this build.

### macOS Apple Silicon or Intel

Use macOS 13 or later. The two native Jet libraries set this minimum on both processor architectures.

```sh
npm run build:native
target=macos-$(node -p process.arch)
bash build/desktop/package-macos.sh dist/native/safecloud-jet dist/native/safecloud-client "$target"
```

Xcode builds the AppKit menu launcher. The script verifies architectures, signs ad hoc, creates a ZIP with `ditto`, extracts it and exercises the packaged Client and Jet. A GitHub-hosted Mac also uses LaunchServices to open the app. Use Developer ID and notarization before public distribution.

### Windows x64

Use Windows PowerShell or PowerShell 7 with Windows SDK SignTool, .NET Framework 4.x and NSIS 3 with amd64-unicode support.

```powershell
npm run build:native
.\build\desktop\package-windows.ps1
```

The script compiles the GUI launcher, packages a per-user installer and portable ZIP and runs the binary tests. Installation, Start menu and uninstallation checks run on a disposable GitHub-hosted Windows runner. See [signing](docs/release-signing.md) to sign the inner programs and uninstaller before signing Setup.

## Source release

The release packager needs the full parent history, all four top-level submodules and the two pinned nested plugins. The latter are optional for normal builds. Use a clean committed tree on Linux with Python 3.11+ and Git.

```sh
git -C upstream/qbix-platform submodule update --init --depth 1 -- platform/plugins/Users platform/plugins/Streams
python3 scripts/package-source.py dist/Safecloud-5.0.zip
unzip -tq dist/Safecloud-5.0.zip
```

It reconstructs clean repositories from the reviewed commits, verifies their Git object stores, builds relocatable submodule pointers, checks archive integrity and excludes local state. See [GitHub publication](docs/release-signing.md) for tag and workflow rules.

## Existing Qbix deployments

These checks target the standalone Jet and Client. The Qbix plugin entry point uses the host platform's `Q` service and lifecycle. Standalone identity enrollment, ACL checks and the encrypted Client database have their own trust boundaries. Validate integration and upgrades in the host application before relying on its login, user mapping or plugin hooks. The presence of bundled Qbix source alone does not validate that configuration.
