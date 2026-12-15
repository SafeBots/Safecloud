# Account access across Jet domains

Use two independently reachable HTTPS addresses for the same Jet. Each WebAuthn relying party is the exact hostname. A Jet owner explicitly binds separate public credentials to one stable user ID. Sign-in on either origin can read the same private Streams data, subject to the user's resource permissions. Operator enrollment is [separate](jet-portal.md). A Drop has its own IndexedDB database and provider identity at each origin. Do not clone that identity to a browser which lacks the stored chunks.

## Configure the identity service

Use direct TLS with a valid certificate for both hostnames. The optional `allowLoopbackTlsProxy` setting accepts TLS terminated by a trusted local proxy only. Bind to loopback and require the proxy to replace client forwarding headers and preserve the exact Host. Avoid this setting on a shared or untrusted host. Configure Secure Streams separately if needed. Each origin must control its own trusted code, CSP and TLS. A compromise of a page authorized to decrypt data can expose that data.

```json
{
  "Safecloud": {
    "identity": {
      "enabled": true,
      "origin": "https://jet.example.org",
      "origins": ["https://jet.example.net"],
      "vault": true,
      "users": [{
        "userId": "ada",
        "credentials": [
          {"id":"FIRST_ID","publicKeySpki":"FIRST_PUBLIC_SPKI_HEX"},
          {"origin":"https://jet.example.net","id":"SECOND_ID","publicKeySpki":"SECOND_PUBLIC_SPKI_HEX"}
        ],
        "scopes": [{
          "publisherId":"ada","streamName":"work/main",
          "operations":["stream.create","stream.read","stream.update"]
        }]
      }]
    },
    "secureStreams": {"enabled":true}
  }
}
```

Replace placeholders with public records from the user's ES256 enrollment on each site. Request user verification and `extensions: {prf: {}}` during credential creation for an encrypted vault. The exact origins and user credentials are provisioned by the owner. An omitted credential origin refers to the primary origin only. Wildcards, unlisted alternates and reused keys are rejected. Each session, login challenge and signed operation is bound to the origin. A token or a session delegation for one origin is not accepted on the other. An account logged in on both still counts as one active account.

## Set up access from a browser

1. On the Jet computer, configure `Safecloud.identity` in `local/app.json` with the exact HTTPS origins above. To collect the first public records, start with `"vault": true` and `"users": []`. The enrollment page is available on those origins, and nobody can sign in yet. On an existing Jet, keep the configured users. The **Manage Jet** operator list governs a different service.
2. Agree on an account ID and an owned stream with the user. For the example, use `ada` and `work/main`. The browser form requests only `stream.read`. Grant only the operations the app needs. The optional Secure Streams API has its own configuration.
3. On **each** approved address open **App account** on the Jet, or visit `/Safecloud/account/`. Enter the agreed ID and stream, choose **Create a passkey**, verify with your authenticator, then **Save public record**. Use a supported browser and a passkey with WebAuthn PRF. Keep the record and send the operator a copy. It contains the origin, credential ID and public key.
4. The operator checks the account and origin, independently compares the public key fingerprint with the user, adds the matching JSON records to that user's `credentials` list, sets the approved scopes and restarts the Jet. Compare SHA-256 of the decoded SPKI bytes. Creating or downloading a record grants no access.
5. Choose the corresponding public record and **Sign in with passkey** at each site. On a personal device you may remember the account, stream and public record. **Forget record** removes this browser's saved information. It does not remove the passkey from the authenticator or revoke access on the server.

### Link the addresses and rehearse recovery

1. On the first address, choose **Create vault** once. Keep that tab open. Enter a non-sensitive test note and **Save encrypted note**. Keep the downloaded file. The Jet keeps the encrypted key records, and the note stays in the file.
2. On the second address sign in to the same account and stream, then choose **Get linking code**. Keep both tabs open and verify both addresses. Only use a code you created yourself.
3. On the first address enter the second HTTPS origin and its code. Select the confirmation and **Approve link**. Back on the second address enter the first HTTPS origin and choose **Finish linking**. The code expires within five minutes.
4. Sign out and sign back in on the second address. Select **Test access** and open the saved note. Confirm the contents before retiring the original address. The limit is 32 KiB of UTF-8. Sign-out clears the page. Keep separate backups of your data.
5. Repeat while the first name is unavailable. The alternate name must reach the same live Jet and vault database. If the computer itself is lost, an alternate DNS record cannot restore it. Plan independent backups for configuration, encrypted records and data.

## Use the vault from your own application

Load `/js/ocp.js`, `/js/identity-protocol.js` and `/js/identity-client.js` in that order in a trusted first-party app. On both pages call the SDK using the approved credential ID for that hostname. The account must own the stream and have read permission.

```js
const scope = {publisherId:'ada',streamName:'work/main',operations:['stream.read']};
const account = await SafecloudIdentity.login(credentialId, scope);
const vault = account.vault;
if (!vault) throw Error('Enable the vault and use a passkey with PRF support.');
const state = await vault.status();
```

On the first domain only, call `await vault.initialize()` when `state.initialized` is false. The SDK creates a random 256-bit data key for this user and stream. For small app data, seal up to 32 KiB of bytes with a stable label. Save the encrypted result using the app's normal storage. A record stored solely on an offline host remains unavailable.

```js
const box = await vault.seal('draft', new TextEncoder().encode('Private draft'));
```

To enroll a second domain while the first is reachable, sign into both. Keep both sessions open throughout the exchange.

1. On the second page, call `const {code, origin} = await vault.requestLink()`. Show the 24 hexadecimal characters and the HTTPS destination to the user.
2. On the first page, have the user confirm the exact destination and enter the code from the second page. Call `await vault.approveLink(code, 'https://jet.example.net')`. Never approve a code supplied by someone else.
3. On the second page call `await vault.finishLink('https://jet.example.org')`. The request lasts at most five minutes and ends with either session or a Jet restart. A restart after completion preserves the stored encrypted envelopes.
4. On either page retrieve the same encrypted `box` and call `new TextDecoder().decode(await vault.unseal('draft', box))`. The label must match. Confirm independent recovery before retiring a domain.

The login assertion requests WebAuthn PRF evaluation in the browser. HKDF-SHA-256 derives a wrapping key scoped to the origin, credential, account and stream. AES-256-GCM protects the data key and the app's bytes with separate contexts and fresh IVs. A short-lived P-256 ECDH exchange transfers only an encrypted copy to an already enrolled credential. The code commits to the destination, credential binding, expiration and ephemeral public key. The Jet keeps sealed envelopes in `local/account-vault/envelopes.sqlite` and pending exchanges in memory. It receives no PRF output, raw app data key or passkey private key in this flow. The server still sees the identity, scope and timing. The SDK vault is optional and independent of Jet operator keys, backup passwords, wallet keys and Drop storage.

Protect the configuration, database and original app ciphertext together. Removing an account credential and restarting prevents future access through this Jet. It cannot revoke material already decrypted or copied by a device. Rotate application keys and re-encrypt affected data after a compromise. Losing every linked credential without separate recovery loses access. This is a controlled pilot without external cryptographic review or automatic cross-Jet replication.

`node tests/roadmap/jet-origins.cjs` exercises two HTTPS origins in isolated browsers, encrypted linking, restart, loss of the original address, owner approval, sign-in and revocation.

## Browser storage at another address

To reconnect a browser Drop or copy its encrypted chunks, follow [Drop recovery](drop-continuity.md). Each feature needs its own enrollment. The Jet account service cannot read an unrelated site's IndexedDB.
