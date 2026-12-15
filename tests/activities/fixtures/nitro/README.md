# Archived public Nitro attestation

`attestation.cose` is copied unchanged from `tests/fixtures/attestation.cose` in the [nitro_attest 0.2.0 release](https://crates.io/crates/nitro_attest/0.2.0), distributed under the accompanying [MIT license](LICENSE). The [source project](https://github.com/aws-nitro-enclaves/nitro-attest) reports revision `754576047fef5d637c0346acb0522aa5a8712de1` with a dirty tree in its Cargo metadata. The checksums below identify the exact published bytes.

| File | SHA-256 |
|---|---|
| [Cargo archive](https://static.crates.io/crates/nitro_attest/nitro_attest-0.2.0.crate) | `4e20bcc68142b3690ee13e163ae3a131d8aefd84bed74ea63a303e736100c4c4` |
| `attestation.cose` | `19b71700ef369a55ad201e09843c7cfcbaecd2a07917e77cafa42fb227d582b7` |

Only [the archive test](../../nitro-archive.test.cjs) runs with a test-local historical clock. It checks the pinned AWS root, actual certificate path, ES384 signature and measurements. This document predates the Safecloud challenge, has no nonce or session binding, and has expired. Safecloud rejects it for delegation even at the historical time. Never use these PCRs as deployment policy.
