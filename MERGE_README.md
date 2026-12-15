# Update SafeBots/Safecloud from 4.8 to 5.0

Use `Safecloud-5.0-Merge.zip` with [the 4.8 checkout at ad1342d](https://github.com/SafeBots/Safecloud/commit/ad1342dbac881e8e644f1aee3fbaca96136da12c). The ZIP contains changed and new files only. Keep your existing `.git` directory. For the public website, use the separate `Safecloud-website-5.0.zip` and serve the folder containing `index.html`.

## Apply the update

Use Git and Node.js 22.21.1. Start with a clean copy of 4.8. Extract the ZIP **inside the repository root**, where `package.json` and `.git` live. Preserve hidden files, including `.github/workflows/release.yml` and `.gitmodules`. Extraction replaces matching paths, so save any local work first.

On macOS or Linux, from the root of a clean 4.8 checkout, run the commands below. Change the ZIP path if needed. On Windows, use Extract All into the checkout, then run the Node and Git commands.

```sh
git status --short
git rev-parse HEAD
```

The first command should print nothing and the second should print `ad1342dbac881e8e644f1aee3fbaca96136da12c`. If your checkout has moved on, use a separate clone of this revision and merge the reviewed commit normally.

```sh
git switch -c safecloud-5
unzip -o ~/Downloads/Safecloud-5.0-Merge.zip
node merge-5.cjs
git diff --cached --stat
```

The ZIP includes a one-time helper, `merge-5.cjs`. It verifies the base and extracted files, stages the update, restores script permissions and records the four submodule revisions in Git. It retires the unchanged 4.8 files `classes/Safecloud/Jets/WasmRunner.js` and `tests/safedb_checkpoint.test.js`. Existing runtime files under `local/` stay on disk and leave the Git index. The app's backup and restore features remain available. Existing screenshots already in 4.8 are untouched.

The helper works offline. It leaves the remote, branch and history intact, and makes no commits. Git ignores the helper itself. After review you can delete it. If any previously tracked local credentials were used outside development, rotate them. Removing files from the current revision does not erase historical copies.

## Build and review

```sh
git submodule update --init --depth 1
npm ci
npm ci --prefix upstream/intercloud
npm run deps:verify
npm run build:runtime
npm run build:intercloud
npm run test:5
npx --no-install playwright install chromium
npm run test:archives
```

Intercloud, SafeScript, SafeScript PHP and Qbix Platform are pinned by `upstreams.lock.json` and the Git index. Node packages are pinned separately in the npm lockfiles. See [BUILDING.md](BUILDING.md) for the optional nested Qbix plugins and platform prerequisites.

Review the staged changes, then use `git commit -m "Upgrade Safecloud to 5.0"` and your normal branch review process. GitHub's browser file uploader skips the indexing step that records submodules.

## Check the release before tagging

After you commit the upgrade, push the reviewed branch. In **Actions → Release → Run workflow**, select the branch. This builds the five native targets, checks browser launch and encrypted archives, and assembles the release artifacts without publishing them. Publishing requires a matching Git tag such as `v5.0.0-beta.1`. Use a new prerelease number each time. Only tag a commit after its branch run succeeds. See [the signing guide](docs/signing-guide.md) for distribution signatures and notarization.

The ZIP you are reading contains only the files needed to update the existing project. The CI source package produced by the release job is a separate, self-contained checkout. Your current `.git` directory supplies the original history. Never replace it with a directory from another clone.

## Archived materials

The upgrade omits old checkpoints, copies of earlier source trees, saved browser captures, run logs and Git objects. Historical evidence mentioned in the documentation is available in the separate full 5.0 archive. Executable checks and their fixtures stay with the source.
