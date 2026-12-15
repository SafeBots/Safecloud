# How Jets find each other and serve files

Safecloud has one shared public group. A company, family or cooperative can instead run an isolated group, or a single Jet with no peers. A Jet can have multiple HTTPS names. **A name is an address. Only the owner can authorize an administrator.**

## Choose the boundary first

| Goal | Setting | Effect |
|---|---|---|
| One computer | Start the Client, then optionally **Network → Start Jet** | Local services on loopback. A fresh Client makes no automatic public discovery request. |
| One independent Jet | Leave `swarm.enabled` off | People use the Jet's HTTPS address directly. A browser Drop connects to that Jet. |
| Shared public group | `network.mode` set to `public` or `hybrid` and `swarm.enabled` set to true | Discover other Jets on the public storage topic. A managed name, public aggregate reporting and file sharing each have separate controls. |
| Private group | `network.mode` set to `private` plus the private settings below | Use only the supplied discovery servers and explicitly approved peer keys. No managed registration, public directory, public aggregate reporting or public Router gossip. |
| Private dashboard | `--dashboard private`, its alias `--private`, or **Manage Jet → Operators only** | Hide usage from visitors. The Jet and **Launch a Drop** stay available. This setting alone does not change group membership or admit users. |

The HTTP listener starts on loopback. For a private deployment, expose it only on your internal network or through a controlled access proxy. Membership governs Jet-to-Jet connections. Website access, who can become a Drop, operator passkeys, file passwords and application authorization are separate. A visitor who reaches either dashboard can follow **Launch a Drop**. No visitor becomes the owner by arriving first. See [Jet administration](jet-portal.md) and [account continuity](account-continuity.md).

## Where data goes

```text
Browser Client ── encrypted upload ──► Jet A ──► selected local Drops
                                       ▲
                                       │ authenticated peer read, one hop
                                       │
Second Client ── request by CID ────► Jet B
```

**A Drop** registers with the Jet it opened. Its browser inventory belongs to that exact browser origin. Other Drops do not download the inventory. A local browser manager is separate from the public web origin.

**A write** goes to the selected Jet. That Jet keeps its root and link index and routes ciphertext to eligible connected Drops. Ordinary writes use that Jet's configured selection and replication policy. A successful per-chunk response means at least one Drop confirmed the chunk. It does not certify that every requested replica exists. [Reservations](reservations.md) target one protected copy on a specifically assigned inventory. Unused priority space can hold ordinary chunks until claimed. The discovery network holds neither file bytes nor the root index.

**A read** first uses the chosen Jet's index and local inventories. For the shared-file profile, each encrypted piece is its own raw CID. The remote caller must supply that CID. Both Jets must allow free encrypted piece transfer, the uploader must have opted in for the piece on this group, and the caller must explicitly allow peer lookup. In **Authors → Store or retrieve a file**, the two checkboxes control these independent choices. Both start off. The receipt holds the addresses and public salt. Keep the file password separate. An application using Socket.IO sends `shareWithPeers: true` on the original `subtree/put` before signing, then `allowPeerFetch: true` on `subtree/get` at the second Jet.

A request that misses locally can try up to six connected candidates within a 13.5-second peer budget. The serving Jet only looks at its own Drops. It checks that the piece is marked for this exact network and verifies the raw CID against SHA-256 of ciphertext and tag. The requester checks again and the Client authenticates the encrypted piece with AES-GCM. Directly connected Jets can observe traffic, timing and requested CIDs. They receive no originating Client IP field, browser credentials, author key, license, grant or payment token. Operators and network providers may still observe network addresses.

This transfer profile accepts individual free pieces up to 256 KiB of ciphertext. It excludes paid services, grant-restricted uploads, private database objects, streams and arbitrary manifest searches. It never broadcasts the content list, copies a whole index or promises another persistent replica. If Jet A or all its relevant Drops go offline, Jet B cannot recover the pieces by discovery alone. A separately replicated SafeDB, an Activity journal, the Intercloud observation service and the public statistics feed each have their own policy and protocol.

## Join the shared public group

Merge these settings into the server's configuration, usually `local/app.json`. Enable `shareCiphertext` only on a free Jet that will honor explicit sharing. Omit it for discovery alone. Keep the existing HTTPS and operator settings appropriate for the service.

```json
{
  "Safecloud": {
    "network": { "mode": "public", "networkId": "safecloud-public-v1" },
    "swarm": {
      "enabled": true,
      "networkId": "safecloud:jet:v1",
      "shareCiphertext": true
    },
    "networkStats": { "enabled": false },
    "requirePayment": false,
    "requireGrants": false
  }
}
```

`safecloud-public-v1` identifies the public directory and reports. `safecloud:jet:v1` selects the shared storage discovery topic. The updated piece protocol requires version 2 peers. The public group accepts independent operators. Peer identity proves possession of a Noise key and does not certify reputation, uniqueness or attested execution. The unrelated epoch and committee pilot does not gate this transport. The Jet refuses the unsupported `swarm.secureIds` mode.

A public Jet can use its own domain without registration. [Managed naming](jet-registration.md) requests a first-level name when the operator chooses public mode and supplies the registrar HTTPS URL and pinned public key. Explicit `jetRegistration.enabled: false` opts out. Hybrid operators must explicitly enable managed naming. The planned HTTPS entry points, optional [public statistics](public-network.md) and UDP discovery servers serve different purposes. A registered name does not switch on file transfer.

## Run a private group

Use separate data directories for every Jet, network and discovery process. For two Jets, A and B, start with fixed private addresses reachable on your LAN or VPN. The examples below use an internal subnet. Substitute addresses assigned to your own hosts. Restrict UDP and HTTPS reachability to members of that network. A network label alone is public information.

### 1. Start private discovery

The desktop archive contains a Jet executable. A standalone server can use the matching headless download. Commands below use `safecloud-jet` for that executable. Source users can substitute `node /path/to/Safecloud/bin/jet.js`. Run each of these commands as a separate process on its named host.

```sh
safecloud-jet --swarm-bootstrap 10.20.0.10:49737
safecloud-jet --swarm-bootstrap 10.20.0.11:49737 10.20.0.10:49737
safecloud-jet --swarm-bootstrap 10.20.0.12:49737 10.20.0.10:49737 10.20.0.11:49737
```

The first argument is the local UDP bind address. The remaining addresses introduce earlier members. This process serves only HyperDHT discovery and uses no default public seeds. The private profile accepts IPv4 loopback, RFC 1918 addresses and the shared VPN range 100.64.0.0/10. Loopback only works when all participants are on the same computer. Use separate IPs or ports for separate processes. Keep discovery on the private network even though the peer connection also checks keys. A browser HTTP reverse proxy does not forward this UDP protocol.

### 2. Make an identity for each Jet

Run the following once **inside each Jet's own working directory** before starting it.

```sh
safecloud-jet --swarm-key
```

This creates or reads `local/jet-swarm.seed` and prints the public key. With `--config PATH`, it uses the folder containing the existing configuration. A preconfigured 32-byte `swarm.seed` takes precedence. Back up the seed privately. Exchange only the 64-character public keys through a channel that identifies the operator. Confirm each value. Repeat the command to verify a key without starting a listener.

### 3. Configure A and B

Put this in Jet A's `local/app.json`. Replace the placeholder with Jet B's actual public key. On B use A's key. Additional mutually approved peers may be listed. Keep the same network ID on every group member.

```json
{
  "Safecloud": {
    "network": { "mode": "private", "networkId": "private:film-cooperative" },
    "swarm": {
      "enabled": true,
      "privateMesh": true,
      "networkId": "private:film-cooperative",
      "trustedPeers": ["REPLACE_WITH_THE_OTHER_JET_PUBLIC_KEY"],
      "bootstrap": [
        { "host": "10.20.0.10", "port": 49737 },
        { "host": "10.20.0.11", "port": 49737 },
        { "host": "10.20.0.12", "port": 49737 }
      ],
      "shareCiphertext": true
    },
    "jetRegistration": { "enabled": false },
    "jetDirectory": { "enabled": false },
    "networkStats": { "enabled": false },
    "requirePayment": false,
    "requireGrants": false
  }
}
```

Start each server with `safecloud-jet --port 8090 --manage` in its directory. Protect that terminal's private management link. In **Manage Jet**, look for the private group name and the expected number of approved peers connected. A fresh private Jet hides graphs by default. Missing bootstrap entries, public bootstrap addresses or missing peer keys cause this private mesh to refuse startup. Removing a peer means removing its key on the appropriate Jets and restarting them. Rotate other permissions independently. A private Jet with `privateMesh` omitted remains standalone.

### 4. Point a Client at this group

With the [Client](desktop.md) stopped, save `private-network.json` in its data directory. Choose the real HTTPS origins under your control. No trailing slash, path, query or credentials are allowed. Local tests may use `http://localhost:PORT`.

```json
{
  "networkId": "private:film-cooperative",
  "jets": ["https://screen.example.org", "https://studio.example.net"]
}
```

Open **Network → Check network**. The Client tries these origins in order and stops at the first reachable Jet. With this profile the Client skips the public directory, built-in public bootstraps and the independent Intercloud observation configuration. A malformed profile stops startup. Fix the file while the Client is closed. Moving it aside restores the default public reachability list. The check only confirms that an endpoint responds. Verify the HTTPS origin and peer membership with your operator. Explicit actions such as choosing a Jet address for a file or opening an outside link still contact the address you choose. The **Start Jet** trial remains a separate standalone process.

## When a site or domain goes down

| Outage | What remains available |
|---|---|
| Marketing site at `safecloud.tech` | Existing Jet listeners, direct addresses, peer connections, Client applications and locally installed tools continue independently. New visitors may lose the website's instructions and links. |
| Registrar or signed directory | Existing connections and usable DNS names can continue. New leases or renewals can fail. Expired directory entries disappear. A leased hostname can expire. |
| DNS for `safecloud.network` | An independently hosted hostname with a working certificate and independent DNS can still reach the same Jet. A CNAME ending in the failed zone shares that dependency. New public Clients may need an alternate address. |
| One discovery server | Other configured discovery servers can bootstrap new peers. Direct browser access to reachable Jets remains possible. Existing connections can persist. |
| Original Jet or Drop | An alias cannot repair a failed server or recover a lost storage inventory. Use independent replicas or backups. |

Before an outage, configure DNS and TLS for two origins and explicitly add them in the [owner manager](jet-portal.md). Enroll the operator's passkey separately at each approved domain. Link a user account and its encrypted [account vault](account-continuity.md) before losing the first name. Origin-specific cookies, passkeys, local app storage and browser Drops stay scoped to their respective origins. An operator may advertise an alternate address without granting it administrative access. A URL alone grants no privileges.

A Jet operator can separately [enable recovery for browser Drops](drop-continuity-operator.md). Volunteers can then [save the recovery page or copy encrypted chunks](drop-continuity.md) between approved origins. Only the same Jet identity can authorize a route. Peer discovery, reservations, passkeys and public registration remain independent of the copy.

## Verification

```sh
node --test tests/roadmap/swarm-profile.test.cjs
node tests/roadmap/private-swarm.cjs
node tests/roadmap/reservations-live.cjs
node tests/roadmap/jet-origins.cjs
```

The three process tests accept `--native` after building release executables. They use isolated test infrastructure. The five-Jet check runs three UDP bootstrap processes and independent public and private profiles. The browser check exercises a real encrypted two-part transfer, a configured fallback address, explicit reader consent and exact recovery through a second Jet. The domain check tests passkey enrollment and access after the first origin is unavailable. Production DNS, TLS, firewall rules, uptime and real hardware authenticators require deployment checks.
