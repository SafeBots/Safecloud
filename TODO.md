# Decisions before a public Safecloud 5 deployment

Use the [milestone register](Safecloud-5.0-roadmap.md) and release report (`verification/5.0-update/report.md` in the full archive) for completed work. These checks depend on the intended deployment. A local desktop user does not need to run a registrar, payment system or enclave.

## Release owner

- [ ] Review the Git history and submodule origins in the custom source ZIP. Confirm the repository owner, default branch, `safecloud.tech` metadata and download destinations before publishing the static site.
- [ ] Run [Release](.github/workflows/release.yml) with **Run workflow** on the exact reviewed ref. Verify all five native builds, menu launch, shutdown, installer removal, hashes and GitHub attestations. This requires the hosted runner labels and repository features described in the [release guide](docs/release-signing.md).
- [ ] Sign and notarize on macOS with Developer ID, sign the Windows programs and installer with a hardware-backed Authenticode identity, and sign the Linux files and final manifest with the published OpenPGP identity. Verify downloads on clean machines. Avoid signing cross-check builds.
- [ ] Review upstream test failures and third-party license obligations before wider distribution. Publish matching source with every binary version. Re-run the suite on any new pins.

## Service rollout checks

- [ ] Test a real second hostname and TLS renewal with your DNS providers. Enroll and try a separate operator and app credential there, then take the primary name offline during a maintenance window. Check the encrypted account note separately from the Drop inventory.
- [ ] Confirm the private group's allowed Jet keys, internal discovery addresses and website access controls. Verify backup locations, inventory loss and the behavior when an entire Jet is unavailable.
- [ ] Review issuer custody and eligibility rules, agree on how publishers will submit competing storage requests together, and document how each origin's actual player will obtain permits. A Safebux allowance alone does not collect a payment.

## Operators and service owners

- [ ] For attested execution, deploy an approved, reproducibly measured image. Validate fresh AWS Nitro evidence bound to the actual TLS session, one-use wrapping key, deployment, service and independently established current checkpoint. Exercise key rotation and rollback recovery. See [provider trust](docs/provider-trust.md).
- [ ] For the public directory, confirm first-level Cloudflare DNS and TLS coverage, Full (strict), registrar permissions, operator allowlists, origin separation, abuse controls and backups. Exercise reservation, real per-Jet certificate issuance, proxied WebSockets, renewal, address change and retirement through the live provider. Deploy and monitor HTTPS and UDP bootstrap services separately. See [registration](docs/jet-registration.md).
- [ ] Before public consensus, independently review quorum assumptions, conflict locks, activation, coordinator liveness, recovery-set changes and long-term custody. The controlled sequential beacon profile does not implement an automatic two-epoch pipeline or proactive resharing. Test separate physical failure domains and longer partitions before making availability claims.
- [ ] Before billing, independently review the exact contracts, networks, finality policy, funding-line ownership, sponsor controls, pricing, reconciliation and recovery from provider outages. Local chain results provide no public settlement guarantee. There is no automatic slashing or promised reward.
- [ ] Before hosted multi-tenant use, validate deployment-specific transport and browser isolation, OS confinement, account recovery, capacity and backups. Test Qbix integration inside the target platform if needed. The standalone Streams and Activity profiles have explicit limits.
