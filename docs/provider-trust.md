# Choosing a provider for private execution

A personal Client on the owner's device can use `trust: "owner"`. A remote Client on a server can explicitly trust the operator. The operator can then read data and control execution. If that is unacceptable, require `trust: "attested"` and `environment: "safebox"`. This release contains a verifier and provider protocol for AWS Nitro Enclaves. **Hardware acceptance is blocked** until tested on an approved, measured deployment. Never fall back to operator trust on a verification error.

## Client integration

Use the module from trusted Client code. Provision the expected endpoint, its TLS public key fingerprint (`Trust.spki(leafCertificate)`), Activity executor Ed25519 public key, exact deployment policy, approved PCRs and independently verified latest checkpoint locally. Never take these values from an application or a provider response.

```js
const {Trust} = require('./classes/Safecloud/Activities')
const handle = await Trust.connect({
  policy, issuer, endpoint, tlsKey, pcrs,
  current: () => ({version: trustedHead.version, root: trustedHead.root})
})
try {
  Trust.requireAttested(handle, policy, issuer)
  const wrapped = Trust.release(handle, policy, issuer, perSessionKey)
  // Deliver only wrapped.delegation to the matching workload over its
  // authenticated application transport. Bind the scope on receipt.
} finally {
  perSessionKey.fill(0)
  Trust.close(handle)
}
```

For an explicitly trusted server, select `environment: "server"` and `trust: "operator"`, omit the attestation requirement and expect no hardware evidence. This profile still verifies the signed response and channel binding. A private PKI can supply its CA with `certificate`. Neither profile allows redirects. `current()` must return a synchronous cached, independently authenticated latest head, maintained by the owner or by checking a fresh certified checkpoint through [replication](client-databases.md). A provider that controls this callback could conceal rollback. A stable application identity does not establish freshness.

## Endpoint contract

1. Terminate TLS 1.3 inside the trusted boundary. Accept JSON POST on `/safecloud/session` and generate a fresh uncompressed P-256 wrapping key there. Call `Trust.responseData({socket: req.socket, challenge, policy, signer, box, current, endpoint, tlsKey})`, with the hex public point as `box`. Only the approved program may use this signer. Verify the checkpoint against the actual restored state.
2. Pass the returned `nonce`, `userData` and `publicKey` buffers to the Nitro Secure Module as nonce, user data and public key inside the enclave. Return `{statement, evidence}` as JSON where evidence is canonical base64 of the raw COSE document, or exactly `null` for operator trust. The measured image must generate, use and discard the private key inside the enclave. Never sign caller-selected public keys or binding bytes.
3. On the verifier side a challenge covers the package, authority, executor, endpoint, TLS pin, trusted head, fresh nonce and session. The binding adds the TLS exporter and wrapping key. The built-in [AWS pin](../classes/Safecloud/Attestation/trust-roots/README.md), ES384, certificate path, nonce, user data, timestamp and every configured SHA-384 PCR must verify. PCRs 0, 1 and 2 are mandatory and zero measurements are rejected. Require additional deployment-specific PCRs if appropriate. Use pinned reproducible image measurements, vendor advisories, a trusted clock and an explicit rotation policy.
4. The verifier issues a process-local handle for at most 30 seconds. Its scope and head are checked at use. Only one 32-byte key may be wrapped. The workload must verify the authenticated sender, exact scope (`statement.stm.binding`), expiration and single use when unwrapping, zero the key after use and prohibit reuse of old wrapping keys. Expiry cannot erase a secret already learned by a remote operator. Incoming delegation transport and the NSM driver belong in the measured deployment.

Local native MySQL access belongs inside this boundary. Keep the wire listener on loopback and use scoped accounts. Do not publish it or connect a public TCP tunnel to it. PHP can run beside it. A remote UI needs an independently authenticated channel bound to the measured service. MySQL login alone establishes neither attestation nor query provenance. A signed receipt, replay of public logic and an Intercloud ordering certificate each supply different evidence.

## Running the trusted endpoint

[The reference provider](../examples/providers/provider.cjs) runs inside an owner-approved Client. It requires mutual TLS, a trusted client CA and a separate pin for the allowed owner's public key. It must finish TLS inside the measured boundary. A relay may carry the encrypted stream. The provider creates its own ephemeral P-256 key for each session. It limits pending sessions, binds each grant to one verified session and discards the private key reference on timeout, shutdown or first use.

```js
const {createProvider} = require('./examples/providers/provider.cjs')
const service = createProvider({
  policy, signer, endpoint, cert, key, clientCA,
  ownerKey: Trust.spki(approvedOwnerCertificate),
  current: () => restoredAndVerifiedHead(),
  async receive(borrowedKey, {scope, expiry, head, policy}) {
    // Trusted host code. Complete or cancel before expiry.
    await readApprovedProjection({borrowedKey, scope, expiry, head, policy})
  }
})
service.listen(port, privateAddress)
```

Set `endpoint` to the exact origin used by the Client, including its port. Provision the Ed25519 executor signer and the TLS server key independently from the owner identity. On the owner Client, pass `identity: {cert: ownerCertBuffer, key: ownerKeyBuffer}` to `Trust.connect` and use `await Trust.deliver(handle, policy, issuer, perSessionKey)` **in place of** `Trust.release` for this endpoint. Keep the same `try/finally` cleanup. Use a freshly generated 32-byte application key with sufficient entropy. Never supply a password or expose raw keys to SafeScript. `Trust.deliver` returns a scope and expiry only after verifying a session-bound HMAC over the scope from the receiving host. It consumes the handle even if the response is lost. Check the application's journal before starting another operation. The confirmation proves possession of the key. Application correctness and exactly-once effects require their own checks.

The provider validates scope, expiry, current checkpoint and mutual TLS identity before calling the trusted consumer. It zeroes the borrowed buffer when the callback settles. The callback must enforce its own deadline, close database handles and discard copies. A host that can read a key can retain it. JavaScript memory management, an expiring lease and a confirmation do not guarantee erasure. For real applications, provision ephemeral data keys and narrowly scoped encrypted projections. The [integration test](../tests/activities/provider.test.cjs) exercises the operator path against a temporary protected database, including changed checkpoints, one-use grants and consumer failure.

## Linux Nitro Secure Module

Install Linux userspace headers providing `linux/nsm.h` and a C compiler inside the build environment. Run `npm run test:nsm-abi`. Include the resulting `dist/nitro/safecloud-nsm` at that path inside the measured image alongside the trusted source. Make the image read-only, pin the build inputs and ensure the service can use the real NSM character device under its deployment policy. Never grant a web application or an untrusted handler access to the device. The [native helper](../examples/providers/nsm.c) accepts exactly 129 bytes, constructs only the AWS `Attestation` request and uses the Linux `NSM_IOCTL_RAW` interface. The [driver adapter](../examples/providers/nsm.cjs) checks the reply shape. A missing helper, a missing device or a failed call refuses the attested session.

The [device lab](verification.md#nitro-device-transport) uses a virtual Linux NSM to check the data path and rejection of simulated evidence. It cannot create a trusted session. On a real deployment, run the owner verifier from a separate trusted system using approved, nonzero image PCRs. Call `Trust.requireAttested` before releasing any key. Test a disposable key with `Trust.deliver`, rotate it after reboot and confirm that changing the measurement, endpoint, owner pin or latest checkpoint stops delivery. Never promote an observed measurement to the approval list automatically.

## Checks

Run `node --test tests/activities/trust.test.cjs tests/activities/provider.test.cjs tests/activities/nitro-archive.test.cjs` with OpenSSL installed and `node tests/attestation_verifier.test.js`. These tests exercise TLS, the operator path, wrapping, freshness and verifier components. The [archived Nitro test](../tests/activities/fixtures/nitro/README.md) validates an existing AWS-signed document against the built-in root at its original issue time. It checks that the current clock rejects the expired chain, a changed signature fails and a document without the binding cannot authorize a session even with the historical clock.

No test here establishes that a live Safecloud workload runs inside an enclave. Before an attested deployment, test the measured image on a real Nitro host with a fresh challenge, separately check all PCRs and exercise reboot, stale-head, expiry and key rotation failures.
