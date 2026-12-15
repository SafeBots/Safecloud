# Signing Safecloud 5

The current [release and signing guide](docs/release-signing.md) contains the step-by-step GitHub, Apple Developer ID, SSL.com Authenticode and Linux OpenPGP instructions. It describes what to verify before signing and how to validate final downloads.

Use the [native release workflow](.github/workflows/release.yml) on the reviewed commit. Keep private keys, PINs, approval codes and Apple credentials on the signing machine or in the provider's protected service. Use the separate [desktop guide](docs/desktop.md) for installation.
