# Safecloud Apps (5.0)

Safecloud Apps are portable, content-addressed application handlers authored in [SafeScript](https://github.com/SafeScript/safescript). They are intended for public network coordination and business rules on Jets, private application logic on authorized Clients, and confidential always-online execution on Safeboxes. The 5.0 candidate implements the approved public-state Jet runtime; other execution environments and distributed app state are future integration work.

See [SafeScript.md](SafeScript.md) for the version 2 manifest, capability vocabulary, installation example, state and receipt format, and security limits. See [docs/jet-portal.md](docs/jet-portal.md) for Jet deployment.

The previous WASM application runtime and its manifest format are incompatible and removed. The public Jet does not accept user root keys or key fragments. Existing internal WASM scanners and trusted libraries are not part of this migration. Historical architecture documents that describe the old app runtime are design history, not the current API. Consult SafeScript.md for the authoritative 5.0 contract.

The development follow-up introduces a narrow signed invocation gate and signed compute quotes. See [App compute, authorization and deployment roadmap](docs/app-compute.md). Paid execution remains disabled.
