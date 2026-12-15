# Attestation trust roots

The Activity Nitro policy loads `nitro.json` through `TrustStore.nitroRoot()`. It verifies the self-signature, CA bit and the SHA-256 digest of the certificate's DER bytes. This pin is bundled in the native executables.

* [AWS Nitro Enclaves G1 source archive](https://aws-nitro-enclaves.amazonaws.com/AWS_NitroEnclaves_Root-G1.zip) has SHA-256 `8cf60e2b2efca96c6a9e71e851d00c1b6991cc09eadbe64a6a1d1b1eb9faff7c`.
* [AWS fingerprint instructions](https://docs.aws.amazon.com/enclaves/latest/user/verify-root.html) give the DER SHA-256 value `641a0321a3e244efe456463195d606317ed7cdcc3c1756e09893f3c68f79bb5b`.
* Review any vendor rotation independently before updating both the bundled certificate and code pin. Never select a root from the evidence itself.

Other verifier modules have separate trust and provisioning requirements. This distribution doesn't bundle AMD or Intel DER roots or an OCI Veraison key. Unit tests use their own fixtures. The Activity policy only enables the Nitro profile. Live Nitro acceptance still requires independent validation on real hardware.
