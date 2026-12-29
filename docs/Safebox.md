# Safebox — trusted compute for Safecloud

A Safecloud Jet stores and serves encrypted data. A Safebox adds the ability to run code on that data in an attested environment. The operator never sees the plaintext. The user verifies that the code ran correctly by replaying the signed journal or checking the enclave attestation.

This document covers the Safebox architecture, the Jet features that lead into it, and the progression from browser Drop to full Safebox tenant.

## What a Jet already does

A Jet is a single binary (`safecloud-jet`) that handles everything a storage node needs:

- **TLS termination** with built-in ACME cert provisioning — no nginx, no Caddy, no reverse proxy. The Jet provisions Let's Encrypt certificates on first request via HTTP-01 and renews them automatically.
- **OCP registrar client** for automatic domain names. The Jet registers with the network using an OpenClaiming Protocol claim chain: the Jet signs a claim requesting a name, the registrar counter-signs after verifying reachability. The name (e.g. `silver-otter-8f2c41a9d0-jet.safecloud.network`) is permanently bound to the Jet's registration key.
- **Encrypted chunk storage** on attached volumes.
- **Browser Drop hosting** at `/Drop` — visitors contribute IndexedDB storage from a browser tab.
- **Archive-backed Drops** on server volumes — persistent Drops that survive reboots and have disk-sized capacity instead of browser quota.
- **Content publishing** with author licenses, daily Safebux allowances, and OCP-signed delegation chains.
- **Intercloud witnessing** for InterActivities that require consensus.
- **Safebux settlement** via on-chain OCP payments with atomic policy splits (creator, infrastructure, protocol).
- **Operator panel** with WebAuthn passkey authentication, accessible remotely over HTTPS.

## Auto-TLS

The Jet handles TLS directly using Node's `tls.createServer` with an SNI callback. When a new hostname arrives:

1. The SNI callback returns a bootstrap self-signed cert while provisioning runs in the background.
2. The Jet serves ACME HTTP-01 challenge tokens on `/.well-known/acme-challenge/`.
3. On successful validation, the Let's Encrypt cert is stored in `local/certs/` and used for all subsequent requests.
4. A periodic timer checks expiry and renews certs with 30 days remaining.

This replaces the Caddy-in-front architecture described in earlier versions. The Jet is the web server.

## OCP registrar protocol

The Jet registers for a managed domain name using OCP claims over HTTPS:

1. **Jet → Registrar**: OCP claim signed by the Jet's Ed25519 key: `{ sub: "safecloud:jet:register", jetKey, timestamp, nonce }`.
2. **Registrar → Jet**: Counter-signed challenge: `{ challenge, expires, jetKey, observedIp }`.
3. **Jet → Registrar**: OCP claim answering the challenge: `{ sub: "safecloud:jet:commit", challenge, sig }`.
4. **Registrar**: Verifies signatures, probes the IP, provisions DNS, issues a receipt (counter-signed OCP claim).
5. **Renewal**: Same flow, the Jet references the existing lease claim.

The claim chain is auditable. Anyone with the chain can verify that the registrar authorized the name for that specific key. Name retirement uses a signed intent and receipt. Names are never recycled.

## Archive-backed Drops

Browser Drops use IndexedDB and are ephemeral — closing the tab stops service. Archive-backed Drops use Safecloud archive files on disk and are persistent.

The Jet autodiscovers attached volumes and offers to run Drops on them through the operator panel. Each archive Drop:

- Stores encrypted chunks as archive files, not in a browser's IndexedDB.
- Survives reboots and has capacity limited only by disk size.
- Earns Safebux to the operator's private key.
- Does not need domain handoff when the Jet's hostname changes — archive files are addressed by content hash, not by browser origin.

Browser Drops still need domain handoff because IndexedDB is origin-scoped. The `DropContinuity` module handles that migration when a Jet's domain changes.

## Safebux and on-chain settlement

Two contracts handle payments:

- **OpenClaiming** (`contracts/OpenClaiming.sol`) — the settlement rail. EIP-712 signed payments with watermark channels, atomic policy splits, and optional custody hooks. Deployed once per chain, no admin roles.
- **Safebux** (`contracts/Safebux.sol`) — an ERC-20 token. The Jet accepts Safebux for storage and content access.

The Jet auto-generates an EVM wallet on first start. Setting `Safecloud.safebux.address` in the config flips the Jet from signature-only mode to on-chain settlement. The auto-settlement cron runs every 15 minutes, executing retained OCP payment claims on-chain.

A policy split distributes each payment atomically: the content creator, the infrastructure operator (Jet), and the protocol each receive their basis-point fraction in one transaction. The dynamic payee slot lets the serving Drop claim its share at execution time.

To deploy on a real chain:

1. Deploy `OpenClaiming.sol` — no constructor args.
2. Deploy `Safebux` with an initial supply.
3. Set the addresses in `local/app.json`.
4. Fund the Jet wallet with gas (~0.01 BNB on BSC) and Safebux float.

The `local-evm/deploy-and-test.cjs` script exercises the full pipeline against a local Hardhat node.

## What Safebox adds

A Jet stores data and serves it. A Safebox runs computation on that data in an attested environment.

### Async workflows

A user submits a SafeScript workflow — a chain of WHEN/VALIDATE/PROPOSE/EMIT/REQUIRE handlers — and the Safebox executes it server-side. The user does not need a browser tab open.

Examples:

- **Automatic licensing**: "When someone sends me a payment, issue them a license." Runs continuously in the Safebox.
- **Multi-party signing**: "When this document is signed by all three parties, publish it and notify everyone." Fires when the last signature arrives.
- **Storage operations**: "Process incoming reservations, verify proof-of-storage from Drops, settle Safebux." The Jet's own operational workflows.

SafeScript is deterministic and replayable. The Safebox produces a signed journal of every action. Anyone with the journal can replay it and verify the output matches.

### Trusted AI

Run inference inside the Safebox's attested enclave. The model sees the plaintext (decrypted inside the enclave), produces output, and the enclave re-encrypts it. The operator never sees the data or the output.

Use cases:

- **PII redaction** before data leaves the Safebox.
- **Content moderation** and toxicity scoring on encrypted messages.
- **Language detection**, topic classification, summarization.
- **AI agents** that act on encrypted data while the user is offline — with attestation that the agent ran approved code and nothing else.

For deterministic SafeScript workflows, verification is replay: re-run the journal and check the output. For AI inference (which is not deterministic), the attestation is different — the enclave attests that it ran a specific model on specific input. The user trusts the enclave, not the operator.

### Trust model

The Safebox trust model has three tiers:

| Tier | Trust assumption | Verification | Example |
|---|---|---|---|
| **Local** | Trust yourself | You hold the keys, you run the code | Desktop Client, browser Drop |
| **Trusted operator** | Trust the Jet operator | Signed journals, OCP claim chains | Jet-hosted archives, author content |
| **Attested compute** | Trust the enclave, not the operator | Enclave attestation, journal replay | Safebox workflows, trusted AI |

Each tier is a strict superset. A Safebox can do everything a Jet can, plus attested compute. A Jet can do everything a browser Drop can, plus persistence and server-side hosting.

## Onboarding progression

Users enter through the Jet and graduate to Safebox capabilities as their needs grow.

### 1. Browser Drop

Open a Jet's `/Drop` page. Contribute IndexedDB storage from a browser tab. Everything is client-side encrypted. No trust required beyond the browser's own security model.

### 2. Jet operator

Run a Jet on a server. Attach volumes, run persistent archive-backed Drops. Manage content through the operator panel (WebAuthn passkey auth). Earn Safebux for storage. The operator trusts themselves.

### 3. Safebox tenant

The first time a user trusts someone else's compute. Submit SafeScript workflows to run in an attested environment. The Safebox executes them 24/7 and produces a signed journal. The user verifies by replaying the journal or checking the enclave attestation.

Concrete triggers for the upgrade:

- **Always-on Activities** — a marketplace, payment channel, or game server that must respond to incoming messages without a browser tab open.
- **Multi-party workflows** — workflows involving multiple independent parties where no single party should run the logic.
- **Key custody** — users who want their keys recoverable across devices without a seed phrase, stored in an attested enclave rather than a browser.
- **Attested storage guarantees** — cryptographic proof that chunks are still stored and uncorrupted, beyond the operator's word.

### 4. Safe Space

A community portal built on Safebox infrastructure. Forums, calendars, documents, chat, CRM, all running on attested infrastructure. The community members trust the portal because the Safebox attests to the code it runs.

Safe Space is the UI layer. It wraps Safebox/Safecloud primitives in an interface that non-technical users can navigate without understanding encrypted chunks or OCP claims.

## Jet operator panel

The Jet serves a unified operator panel behind WebAuthn passkey authentication, accessible remotely over HTTPS. The panel provides:

- **Dashboard** — health, volumes, connected Drops, earnings, settlement status.
- **Drops** — manage archive-backed Drops on volumes, monitor browser Drops.
- **Storage** — file browser, root CIDs, publishers, grant chains.
- **Authors** — content management, licenses, delegations, Safebux allowances.
- **Network** — Intercloud status, peer Jets, swarm configuration, registrar lease.
- **Workflows** — active async SafeScript chains, execution history, journal viewer.
- **Settings** — domains, TLS certs, payment configuration, identity service.

The operator panel supports multiple HTTPS origins for the same Jet. Each origin gets its own WebAuthn credentials, but they resolve to the same operator session. If a domain changes, the operator registers a new passkey on the new domain.

Authors manage their content through OCP claims signed with their own Ed25519 keys. The claim chain is self-authenticating — it travels with the content regardless of which Jet serves it.

## Intercloud integration

The Jet participates in Intercloud as both a node operator and a potential Watcher:

- **InterActivities** — Activities involving multiple parties get Intercloud witnessing. Randomly selected Watchers verify that no party submitted conflicting actions.
- **Watcher candidacy** — a Jet operator can stake INTER tokens and enter the Watcher candidate pool. Assignments come from a verifiable random function each epoch.
- **Epoch attestation** — Watchers see only hashes. They attest to the absence of equivocation and commit their attestation to the epoch's Merkle root.

Intercloud witnessing rides on top of the Jet's existing infrastructure at negligible marginal cost. The INTER token is for spam protection, not for rewarding validators.

## Deploying a Jet on AWS

No Terraform or CloudFormation scripts exist yet. The manual process:

1. Launch an EC2 instance (Ubuntu 22.04+, public IP, ports 22/80/443).
2. Attach an EBS volume for `/var/safecloud/chunks`.
3. Install the `safecloud-jet` binary or use the Docker image.
4. Create a systemd service (see `docs/install.md` for the unit file).
5. Point a domain's A record at the EC2 IP.
6. The Jet auto-provisions a TLS cert on the first HTTPS request.

For managed naming, configure `Safecloud.jetRegistration` in `local/app.json` and the Jet registers with the network automatically via OCP.

For on-chain settlement, deploy the OpenClaiming and Safebux contracts, set their addresses in the config, and fund the Jet's wallet.
