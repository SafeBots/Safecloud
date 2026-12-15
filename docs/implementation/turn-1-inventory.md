# Turn 1 source inventory and environment

The input archive is identified by SHA-256 in `verification/turn-1/source-inventory.json`. The supplied roadmap is authoritative; the signing guide is retained unchanged. Source was inspected and dependencies were installed before application changes.

## Canonical dependencies

| Dependency | Locked revision | Use |
|---|---|---|
| Intercoin/Intercloud | `8445dc90e20cbf07bda2fb252c11e021a53f1262` | Actual Activity, Action, Runtime, Rules, Hash, Crypto and Watcher source |
| SafeScript/safescript | `d135ed18360f6ad2b6661e6d3565e3e2eacef4f6` | Existing approved Jet handler interpreter; full upstream source retained |
| Qbix/Platform | `2157bd4e302d4f5864be14d34e553b96f43e867f` | Existing browser crypto, transport, data structures and translated resources |

`upstreams.lock.json` also records Git tree IDs. `build/upstreams.js` checks HEAD, tree and all tracked modifications before use. No upstream source files were edited. Intercloud's original package name is preserved; it is not republished or renamed. Its historical nested `intercloud/` directory is retained as supplied, but Safecloud loads only `upstream/intercloud/src/`.

## Existing implementation map

| Area | Source | Observed status |
|---|---|---|
| Standalone Jet | `bin/jet.js`, `classes/Safecloud/Jets.js` | Real HTTP and Socket.IO; packaged Linux SEA exercised |
| Browser Drop | `web/js/methods/Safecloud/Drops/` | Real PRF virtual authenticator, IndexedDB storage, transfer, reload and identity recovery exercised |
| Desktop Client | `desktop/client-runtime.js`, `web/desktop/` | Loopback authentication, encrypted disk backups, restore, optional separate Jet, quit exercised |
| SafeDB | `classes/Safecloud/DB/` | Existing SQL engine reused; 192 existing assertions, no added DB engine |
| Approved SafeScript apps | `classes/Safecloud/Jets/SafeScriptRunner.js` | Actual pinned interpreter, isolation, state commit/restart and rejection tests exercised; still operator-approved public-state pilot |
| Streams | `classes/Safecloud/Streams.js` | Bundled but not activated by standalone Jet; identity/ACL work remains milestones 4 and 7 |
| Intercloud integration | `classes/Safecloud/Intercloud/`, `build/intercloud.js` | Canonical classes and public transitions load in Node and Chromium; not yet an operational peer service |
| OCP | `web/js/ocp.js`, Q runtime, `AppAuthorization.js` | Existing distinct profiles; full cross-profile interoperability not established |
| OpenClaiming | Existing `references/OpenClaiming.sol`, `tests/evm/` | Existing contract compiled and settled on local Ganache; no new contract added |
| Signing and packaging | `.github/workflows/release.yml`, `scripts/sign-release.sh` | Linux development SEA binaries tested; publisher signing and other platform gates remain |

A generic interface is exposed through `createHostPorts({transport, storage, identity, commitments})`. All methods must be supplied; the wrapper binds their receivers, freezes its interface and exposes no incidental raw-key properties. It provides no default transport, authority, persistence, witness or finality implementation. Concrete adapters and policy enforcement remain later milestones.

## Reproduce from a fresh clone

Use Node 22 or newer, Git, npm, and a supported build host. On a fresh Git checkout:

```sh
npm ci
npm run deps:bootstrap
npm run build:runtime
npm run build:intercloud
npm run test:all
npm run test:5
npm run test:db
npm run test:desktop
npm run test:intercloud
npm run test:browser:client
npm run verify:turn1
```

The full release ZIP already includes the upstream worktrees, Git metadata, installed npm dependency source, generated runtime assets, development binaries, logs, screenshots and optional `.tools/node22` installation. Use a fresh platform-appropriate `npm ci` if changing host/architecture: included native npm modules are Linux x64 development artifacts, not portable binaries. The optional Node 22 installation is separate from app dependencies and can be reproduced on Linux x64 with `npm ci --prefix .tools/node22`.

The verifier runs every selected check, preserves failures and writes JSON plus one log per command. Some existing suites use Q/transport/contract fixtures; logs and the report distinguish them from real browser, process, crypto, disk and local-EVM tests. It does not run every historical test file in the repository. The selected upstream Intercloud core suite excludes two standalone browser scripts and the historical nested duplicate source tree; the canonical `test/e2e.test.js` is included and its broken exports are reported.

For Linux development SEA binaries, run `npm run build:native:dev`. The generated `dist/native/build-info.json` contains runtime, platform, unsigned status, dependency pins and artifact hashes. These are not publisher-signed release artifacts and are not a substitute for the signing guide.

## Environment findings and bounded repairs

- Standard Playwright Chromium download returned HTTP 403; the preinstalled Chromium launcher pointed at a missing executable. Installed and used the pinned `@sparticuz/chromium` npm browser (Chromium 143.0.7499.0), with normal web-security and site-isolation behavior restored. Container launch uses `--no-sandbox`; this verifies application behavior, not production OS sandboxing.
- The original browser test used an IP literal as a WebAuthn RP ID. The test now uses the same real Jet through `localhost`, without weakening passkey requirements.
- The pinned Q source contains `signRaw`/`verifyRaw` but omits their lazy declarations. Safecloud registers those existing methods, supplies actual bundled translations and configures the standalone page to skip its nonexistent PHP nonce endpoint. It does not fabricate a session nonce.
- Drop delegation signing explicitly requests ES256, matching its existing session key; the Q runtime's current default is ES384.
- The original transport fixture sent a raw SHA-256 hex string as a CID. The test now sends the CIDv1 raw/SHA2-256 format required by the actual Drop and verifies actual byte recovery.
- Client close cancels in-flight bootstrap discovery and stops new discovery attempts; the CLI exits only after the runtime closes. The packaged quit regression now passes.
- Existing fragment-route tests now separately verify public Jet denial and explicit local-mode legacy behavior. The operator setup test now checks the generated persisted wallet. These update obsolete expectations; production access restrictions were not weakened.
- The Drop earning address now wraps on narrow screens. All screenshots are from real browser tests, not mockups.
- The local EVM test prints the actual installed compiler version instead of its historical hardcoded version. No contract source was changed.

## Trust and privacy limits

Public fixture transitions only were used in Intercloud integration tests. `Watcher.attest(activity)` still hashes `activity.state`; it must not receive private application state. No commitment-only privacy boundary, peer lifecycle, authenticated roster, BFT/finality, passkey user session model, durable outbox, attestation or paid-compute settlement is established by this turn. Port unit tests use explicit receiver fixtures and are not evidence of operational services.

An independent Node crypto test characterizes an existing ES256 discrepancy: the Intercloud signature verifies after double SHA-256 preprocessing, while standard ES256 verification on the original message fails. The Node/browser tests prove agreement between builds of the same upstream implementation, not standards interoperability or correctness of Qbix OCP integration. Preserve this as an upstream generic blocker.

No Safe Server, Safebox, SafeScript JS or SafeScript PHP implementation was changed. The source handoff does not publish a release, send messages or provide production signing keys.
