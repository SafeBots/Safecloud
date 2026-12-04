# Attested Key Generation

Specification for a TEE-based key generation ceremony that produces root authority keypairs with cryptographic proof that no human ever held the private keys.

## Problem

Any root-of-trust key generated on a general-purpose computer is suspect. The person who ran the generation could have kept a copy. No amount of ceremony or video recording can prove otherwise. The private key bytes existed in user-accessible memory, and there is no way to prove they weren't read.

## Solution

Generate the keys inside a Safebox TEE (AWS Nitro Enclave). The attestation document proves which code ran. The code is open and auditable. The enclave has no path to export private key bytes. The keys are sealed to the TPM and can only be used for signing within the attested environment.

## What to build

A measured key-generation service that runs inside the Safebox base image. It should be part of the measured boot — included in the Nix closure so its code is reflected in the PCR measurements.

### Entry point

A single Node.js script: `keygen/attested-keygen.js`

Functionality:

1. Generate N Ed25519 keypairs (default 3) using `crypto.generateKeyPairSync('ed25519')`
2. Seal each private key to the TPM via the existing `seal-key-to-policy.sh` mechanism, bound to the current PCR measurements
3. Write the public keys to a well-known output path (`/var/lib/safenet/authority-keys/`)
4. Request an attestation document from the Nitro hypervisor (via `/dev/nsm` or the NSM library) that includes the SHA-256 hash of all public keys as `user_data`
5. Write the attestation document to the output path alongside the public keys
6. Print a summary: public key hex values, attestation document path, PCR values

The script must NOT:
- Write private key bytes to disk in cleartext
- Log private key bytes
- Send private key bytes over any network interface
- Accept any input that could redirect key output

### Output format

```
/var/lib/safenet/authority-keys/
  authority-1.pub.hex          # 64 hex characters (32-byte Ed25519 public key)
  authority-2.pub.hex
  authority-3.pub.hex
  attestation.cbor             # Nitro attestation document (COSE Sign1)
  ceremony.json                # metadata (see below)
```

`ceremony.json`:
```json
{
  "timestamp": "2026-12-01T00:00:00Z",
  "keyCount": 3,
  "algorithm": "Ed25519",
  "publicKeys": [
    "a1b2c3...",
    "d4e5f6...",
    "789abc..."
  ],
  "publicKeysHash": "sha256-of-concatenated-public-keys-hex",
  "pcrValues": {
    "pcr0": "...",
    "pcr1": "...",
    "pcr4": "..."
  },
  "imageHash": "sha256-of-enclave-image",
  "attestationPath": "attestation.cbor"
}
```

### Signing service

After generation, the keys need to be usable for signing license claims and image blessings. A second script: `keygen/authority-sign.js`

This runs inside the same attested environment (or a subsequent boot of the same blessed image). It:

1. Unseals a private key from the TPM
2. Signs the payload passed on stdin (a canonical JSON OCP claim)
3. Writes the signature to stdout
4. Wipes the private key from memory (`buffer.fill(0)`)

The private key exists in process memory only for the duration of the sign operation. The script exits after each signature. It does not hold keys in memory between invocations, and it does not listen on a network port.

For production use, wrap this in an HTTP endpoint behind the Safebox Console's authenticated API, so license issuance calls it via `POST /authority/sign` with the claim body. Rate-limit to prevent abuse. Log every signing request (payload hash, timestamp, requester) to the transparency log.

### Verification

Anyone can verify a ceremony by:

1. Fetching `ceremony.json` and `attestation.cbor` from the published ceremony record
2. Verifying the Nitro attestation document signature against AWS's root certificate
3. Checking that the `user_data` in the attestation matches `publicKeysHash` in `ceremony.json`
4. Checking that the PCR values in the attestation match a blessed image (via `bless-measurement.py`)
5. Inspecting the source code of `attested-keygen.js` (it's in the measured image, so the PCR measurements commit to the exact code that ran)
6. Confirming the code has no export path for private keys

Publish a standalone verification script: `keygen/verify-ceremony.js` that takes a `ceremony.json` and `attestation.cbor` and prints PASS/FAIL.

### Key rotation ceremony

When rotating authority keys (compromise, scheduled rotation, governance change):

1. Boot a fresh Safebox with the blessed image
2. Run `attested-keygen.js` to generate new keys (new attestation document)
3. Run `authority-sign.js` on the OLD Safebox to sign a key-rotation claim:
   ```json
   {
     "ocp": 1,
     "type": "SafecloudKeyRotation",
     "iss": "old-authority-key-hex",
     "sub": "safecloud:authority",
     "stm": {
       "action": "rotate",
       "oldKeys": ["old1", "old2", "old3"],
       "newKeys": ["new1", "new2", "new3"],
       "effectiveAt": 1733000000,
       "retireOldAt": 1735600000,
       "ceremonyAttestation": "sha256-of-new-attestation-cbor",
       "reason": "scheduled annual rotation"
     },
     "nbf": 1733000000,
     "exp": 1735600000
   }
   ```
4. Publish the rotation claim, old and new ceremony records
5. Clients that receive the rotation add the new keys and drop the old keys after `retireOldAt`

The old Safebox can then be decommissioned. The old TPM-sealed keys become inaccessible once the hardware is destroyed.

### Integration with existing infrastructure

This builds on:
- `attestation/seal/seal-key-to-policy.sh` — TPM key sealing (already exists)
- `attestation/bless/bless-measurement.py` — image blessing (already exists)
- `attestation/verify/verify-attestation.py` — attestation verification (already exists)
- `attestation/bless/transparency-log.py` — append-only ceremony log (already exists)

The keygen scripts go into the Nix closure alongside these existing tools. Adding them changes the PCR measurements, so a new image blessing is required after adding them to the closure.

### Where the files go

```
infrastructure/
  attestation/
    keygen/
      attested-keygen.js       # key generation (measured boot)
      authority-sign.js         # single-shot signing
      verify-ceremony.js        # standalone verification
      README.md                 # ceremony runbook
```

Include `attested-keygen.js` and `authority-sign.js` in the Nix closure. `verify-ceremony.js` is a client-side tool and does not need to be in the measured image.

### Testing

Write tests that mock the NSM device and TPM seal/unseal:
- Key generation produces valid Ed25519 keys
- Public keys hash matches ceremony.json
- Signing with unsealed key produces a valid Ed25519 signature
- Verification script accepts a valid ceremony and rejects tampered ones (wrong hash, wrong PCR, modified attestation)
- Rotation claim is valid OCP and verifies against old keys
- Private key bytes are zeroed after signing (check buffer contents)
