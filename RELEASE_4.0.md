# Safecloud Release Notes — 3.7 through 4.0

For storage, streaming, payments, and cryptography, see the [README](README.md). This document covers what versions 3.7–4.0 add.

---

## Safecloud 3.7 — SafeDB

SafeDB is a pure-JavaScript database engine with a better-sqlite3-compatible API. It sits alongside real SQLite in the architecture: MySQL clients connect via the wire protocol, MySQLToSQLite translates the dialect, and real SQLite (better-sqlite3) handles query planning and execution. SafeDB provides the columnar storage layer, prefix compression, and the MySQL wire protocol server.

### SafeDB Engine (`classes/Safecloud/DB/`)

The engine parses SQL via `node-sql-parser` (MySQL dialect), walks the AST, and executes against ColumnarStore instances. Supports DDL (CREATE TABLE, DROP TABLE, CREATE INDEX), DML (INSERT, SELECT with WHERE/GROUP BY/HAVING/ORDER BY/LIMIT/JOINs/subqueries, UPDATE, DELETE), TCL (BEGIN/COMMIT/ROLLBACK), aggregates (COUNT, SUM, AVG, MIN, MAX, GROUP_CONCAT), and expressions (CASE/WHEN, BETWEEN, LIKE, IS NULL, scalar functions).

**ColumnarStore** — each table is a directory, each column is a separate JSON file (`col_{slotId}.json`), plus an `index.json` mapping row positions to keys. Hot columns stay in OS page cache; cold columns are evicted. Deleted rows leave null holes recycled on insert (LIFO stack).

**TableStore** — the legacy row-oriented format with transparent prefix-delta compression on disk. Sorted adjacent entries share a key prefix; only the suffix is stored. Used for secondary indexes.

**KeyCodec** — encodes SQL values into lexicographically-sortable strings matching SQLite affinity rules (NULL < INTEGER/REAL < TEXT < BLOB). Numeric encoding flips IEEE 754 sign bits so the byte string compares in the same direction as the numeric value. This sorted key format is what enables Prolly-tree-based BFT consensus across Jets.

**WAL** — write-ahead log for crash safety. Atomic write-to-temp-then-rename per column file. Catalog saved last as the commit marker.

### MySQL wire protocol (`MySQLServer.js`)

Any MySQL client — PHP PDO, Python, Go, Ruby, Grafana, WordPress — can connect over TCP. Implements the full MySQL handshake, `mysql_native_password` and `caching_sha2_password` authentication, COM_QUERY, COM_STMT_PREPARE/EXECUTE (binary protocol), result-set encoding, and error packets. Password is required with minimum 12 characters and >= 40 bits of entropy.

### MySQLToSQLite translator

Rewrites MySQL DDL (type normalization, stripping ENGINE/CHARSET/indexes), MySQL DML (ON DUPLICATE KEY UPDATE → INSERT OR REPLACE, CONCAT → `||`, IFNULL → COALESCE, date functions, LIMIT m,n → LIMIT n OFFSET m), and registers 30+ MySQL UDFs (NOW, CONCAT, CONCAT_WS, LPAD, RPAD, DATE_FORMAT, STR_TO_DATE, UNIX_TIMESTAMP, FIELD, FIND_IN_SET, MD5, SHA1, UUID, etc.) as SQLite user-defined functions.

### Test suite

192 tests across 13 test files covering DDL, CRUD, WHERE, ordering, indexes, JOINs, aggregates, transactions, types, dedup, large datasets, NULL semantics, and expression correctness.

---

## Safecloud 3.8 — Control Panel

### Payment replay protection

`RightsManagement.verifyPublisherAuth()` rejects replay attacks. Every `publisherAuth` token carries a `nonce`; on first successful verification the nonce is recorded in a `used_nonces` table. A second request with the same token returns 409 Conflict. Expired nonces are cleaned up automatically at most once per minute.

### Admin control panel (`ControlPanel.js`)

Single-page HTML admin UI at `/Safecloud/admin/` with a JSON API. Gives operators a live dashboard for rights-management state: registered roots, publishers, grant chains, rate-limit buckets, and used nonces.

**WebAuthn passkey authentication** (`AdminAuth.js`) — admin sessions are protected by WebAuthn. First visit registers a passkey; subsequent visits authenticate via the passkey. Session tokens are signed JWTs with configurable duration. The admin panel and all admin routes require a valid session.

**Routes:**

| Method | Path | Description |
|--------|------|-------------|
| GET | `/Safecloud/admin/` | HTML SPA |
| GET | `/Safecloud/admin/api/stats` | Aggregate counts |
| GET | `/Safecloud/admin/api/roots` | Root list |
| GET | `/Safecloud/admin/api/roots/:cid` | Root detail + grant chain |
| GET/DELETE | `/Safecloud/admin/api/publishers` | Publisher list / deregister |
| GET/POST | `/Safecloud/admin/api/chain/:cid` | Grant chain read / append |
| GET/DELETE | `/Safecloud/admin/api/rate-limits` | Rate-limit buckets |
| GET | `/Safecloud/admin/api/nonces` | Active nonces |

---

## Safecloud 3.9 — Firestore-style Query API

The Firebase-alternative release. Static sites can add `<script src="your-jet.com/safecloud.js">` and get a structured database with real-time sync, auth, and encryption — no backend code required.

### POST /Streams/query — structured query endpoint

A safe, structured query interface for web clients. No raw SQL is accepted. The client specifies a collection, filters, ordering, and pagination:

```json
POST /Streams/query
{
  "collection":  "streams",
  "publisherId": "alice",
  "where":       [["type", "==", "Streams/document"], ["title", "!=", ""]],
  "orderBy":     { "field": "insertedTime", "direction": "desc" },
  "limit":       20,
  "offset":      0,
  "select":      ["name", "title", "type", "insertedTime"]
}
```

**Collections:** `streams` (readLevel >= see), `messages` (readLevel >= messages), `participants` (readLevel >= participants).

**Where clauses:** `[field, operator, value]` with whitelisted operators (`==`, `!=`, `<`, `>`, `<=`, `>=`). The special value `$USER` is replaced with the caller's `byUserId`, so a client can write `["userId", "==", "$USER"]` without hardcoding identity.

**Column whitelist:** each collection exposes only safe fields. Internal columns (sig, prev_hash, permissions, etc.) are not queryable.

**Access enforcement:** for streams, every result row is filtered through `calculateAccess()` — fields above the caller's read level are stripped. For messages and participants, access is checked on the parent stream before any rows are returned.

**Pagination:** response includes `{ results, total, limit, offset }` for cursor-free pagination.

### Wildcard CORS

`Safecloud.cors.allowedOrigins` now supports glob patterns:

```json
{
  "Safecloud": {
    "cors": {
      "allowedOrigins": [
        "https://myapp.com",
        "https://*.myapp.com",
        "*.staging.example.com"
      ]
    }
  }
}
```

Content authors whitelist their domain (including with wildcards for subdomains), and the Jet accepts requests only from those origins. Applies to both HTTP (Express middleware) and WebSocket (socket.io CORS). Updatable at runtime via the admin panel.

---

## Safecloud 4.0 — Access Control, Delegation, Encrypted VCS

Streams access enforcement, OCP delegation for publisher distribution, and encrypted version control transport for git and Mercurial. Collaborative editors (Univer Docs/Sheets, CodeMirror, Slides) have been extracted into the standalone **Editors** Qbix plugin — Safecloud stays a blind storage and relay appliance.

### Streams access enforcement (via Streams plugin or vendored fallback)

Safecloud 4.0 uses the Qbix **Streams** plugin for stream-based access control when running inside a Safebox (full Qbix stack). The Jet loads Streams via `Q.require('Streams')` and uses the existing `Streams.fetchOne()` / `calculateAccess()` infrastructure — the same PHP-authoritative implementation that powers all Qbix apps.

Standalone Safecloud (no Qbix stack) runs without Streams. RightsManagement and Delegation handle access control independently. This is binary: either the Streams plugin is present and fully functional, or it isn't and Streams features are unavailable.

When the Streams plugin is loaded, the Jet gets three-axis access control: READ_LEVEL (9 levels, 0–40), WRITE_LEVEL (14 levels, 0–40), ADMIN_LEVEL (6 levels, 0–40). `calculateAccess(byUserId, stream)` takes the MAX of stream defaults, direct access rows, contact-label access, participant-role access, and the recursive `inheritAccess` chain with per-axis caps. Every route is gated. Publisher of a stream always gets 40/40/40.

A companion patch for the Streams plugin adds `Streams/HttpRoutes.js` — Express HTTP routes for the Streams API, enabled via config `Streams.node.exposeHttp = true` (off by default — PHP is canonical). This lets Jets and other Node.js apps serve stream CRUD, messages, access management, relations, fork, and structured queries over HTTP.

### Relations table (new in Node.js engine)

The Streams/Node.js engine adds `related_to` and `related_from` tables — the Node equivalent of `Streams_RelatedTo` and `Streams_RelatedFrom` in PHP. Relations are indexed for efficient lookup ("find all forks of repo X", "find all children of folder Y") rather than requiring a message scan.

New routes:

| Route | Method | Description |
|-------|--------|-------------|
| `GET /related` | GET | Query relations by type and direction |
| `POST /stream/fork` | POST | Create a forked stream with relation |

### inheritAccess — folder → file cascade

When a file is put into a folder via `POST /Streams/relate`, the client can set `inheritAccess: true` to cascade the folder's access into the file. Optional per-axis caps: `[readCap, writeCap, adminCap]`. Multiple parents supported (MAX across all). Cycle detection prevents infinite loops.

### New access routes

| Route | Guard | Description |
|-------|-------|-------------|
| `POST /relate` | writeLevel >= relate (23) | Relate child to parent, optionally inherit access |
| `DELETE /relate` | adminLevel >= manage (30) | Remove inheritAccess entry |
| `POST /access` | adminLevel >= invite (20) | Grant access row (can't grant more than you have) |
| `DELETE /access` | adminLevel >= invite (20) | Revoke access row |
| `GET /access` | adminLevel >= invite (20) | List access rows |
| `PATCH /stream` | writeLevel >= edit (30) or adminLevel >= manage (30) | Update content or ACLs |

Per-axis caps enable granular inheritance patterns. For example, event attendees with full access to a main event stream can inherit into breakout rooms with capped write (chat but not present) and zero admin (breakout rooms have their own moderators), while inheriting full access to the main stage. Caps limit what flows through each inheritance path without overriding direct grants — a user who is separately granted admin on a breakout room keeps it regardless of what the event inheritance caps at.

Common patterns:
- **Events**: main event → main stage (full write), breakout rooms (read + limited write, no admin)
- **Repos**: org stream → all repos inherit read, write only on assigned repos
- **Content catalogs**: publisher delegation inherits read across the catalog, capped write on individual streams
- **Classrooms**: course → materials (read), assignments (submit-level write), grading (TA-only admin)

Full documentation with diagrams: [`web/streams-access.html`](web/streams-access.html)

### OCP Delegation enforcement (`Delegation.js`)

Authors grant publishers the right to distribute their content via OCP (OpenClaiming Protocol) delegation claims. The jet enforces delegations using the browser's Origin header — no crypto setup needed from the publisher.

Features:
- **Origin-based lookup** — jet checks the Origin header against active delegations. No `.well-known` keys, no signed certs required for the basic flow.
- **Global rate limits** — author sets total quotas per delegation (e.g. 10,000 minutes/month across all the publisher's viewers). Quantity keys are freeform and application-defined.
- **Geographic restrictions** — `includeCountries` or `excludeCountries` (ISO 3166-1 alpha-2). Optional; requires `npm install geoip-lite`.
- **IP allowlists** — CIDR, wildcard, or exact match. Restricts which server IPs the publisher can call from.
- **Max re-delegation depth** — prevents unbounded chain delegation.
- **Scope narrowing** — child delegations can only tighten parent constraints, never loosen them.
- **Revocation + webhooks** — author revokes via the control panel; publisher is notified via webhook.
- **Delegation bypasses payment** — a valid delegation IS the authorization for the free tier.
- **AuthorPanel UI** — new "Delegations" tab for creating, listing, and revoking delegations.

New routes:

| Route | Method | Description |
|-------|--------|-------------|
| `/Safecloud/author/panel/api/delegations` | GET | List delegations by author |
| `/Safecloud/author/panel/api/delegation` | POST | Create delegation (signed OCP claim) |
| `/Safecloud/author/panel/api/delegation/:id` | DELETE | Revoke delegation |
| `/Safecloud/author/panel/api/delegation/:id/usage` | GET | Consumption stats |

Schema additions: `delegations`, `delegation_domains`, `delegation_usage` tables.

### Encrypted VCS transport — git and Mercurial

Two remote helpers that let standard VCS clients push and pull encrypted repos through Safecloud. Git does git, hg does hg — the helpers handle encryption, chunking, and storage.

**`bin/git-remote-safecloud`** (Node.js) — implements the git remote-helper protocol. Git invokes it automatically for `safecloud://` URLs.

```bash
git clone safecloud://jet.example.com/my-repo
git push origin main
git pull
```

**`bin/hg-safecloud.py`** (Python, Mercurial extension) — registers a `safecloud://` URL scheme.

```bash
# In .hgrc:
[extensions]
safecloud = /path/to/safecloud/bin/hg-safecloud.py

hg sc-clone safecloud://jet.example.com/my-repo
hg sc-push
hg sc-pull
```

Both helpers:
- Encrypt packfiles/bundles with AES-256-GCM before uploading
- Store encrypted chunks via the existing Safecloud chunk API (`PUT /Safecloud/cloud/subtree`)
- Store encrypted refs on the jet (`GET/POST /Safecloud/git/refs/:repo`)
- Content-addressed dedup — identical packfiles (same content + same key) produce the same CID; the helper checks before uploading and skips if the chunk already exists
- Git submodules with `safecloud://` URLs work automatically — git handles the orchestration, the helper handles each submodule's transport independently
- Each repo has its own CID, its own encryption, its own governance signature

Config: set `safecloud.key` in git config (or `[safecloud] key =` in hgrc), or `SAFECLOUD_KEY` env. 32 bytes or 64 hex chars.

New server-side routes:

| Route | Method | Description |
|-------|--------|-------------|
| `/Safecloud/git/refs/:repo` | GET | Fetch encrypted refs for a repo |
| `/Safecloud/git/refs` | POST | Update encrypted refs |

Schema addition: `git_repos` table.

### Repos as Streams (planned)

Each git/hg repo maps naturally to a Safecloud Stream of type `Safecloud/repo`. The stream's attributes hold the repo metadata (`contentCid`, `packCids`, `encryptedRefs`, `vcs`). This wires repos into the full Streams infrastructure:

- **Access control** — `calculateAccess` gates clone (readLevel >= see) and push (writeLevel >= edit)
- **inheritAccess** — put repos in org folders; org-level read access cascades to all repos, write access only where explicitly granted
- **Forks** — fork a repo by creating a new stream related to the parent via `Safecloud/fork` relation. The fork copies the parent's `packCids` (no data duplication — same CIDs) and diverges from there. All forks of a repo are queryable via `GET /Streams/related`.
- **Pull requests** — a `Streams/post` message on the parent stream with type `Safecloud/pullRequest`, containing the fork's stream name and commit range. Maintainers see it via normal Streams subscriptions.
- **Real-time notifications** — a push to a repo notifies all observers (CI triggers, deployment hooks, collaborator alerts)
- **IPLD/CID in attributes** — the stream's `contentCid` references the encrypted Merkle tree root on Safecloud, same architecture as video content. PHP never decrypts.

The current `git_repos` table is a standalone implementation that works today. The Streams integration replaces it with proper access control and the full relation graph.

### Archive storage format (v2)

A portable, single-file archive format for pre-loaded chunk stores. A `.safecloud` file contains encrypted chunks in depth-first order (contiguous per subtree), a cleartext tree descriptor (zlib-compressed JSON), and a 32-byte footer with offsets and magic `SFCL`.

The tree descriptor lets anyone navigate the archive — see filenames, sizes, chunk counts, subtree CIDs — without decrypting any content. HKDF key derivation follows the tree: a grant for a subtree node is that node's derived key, which unlocks all descendants but not ancestors.

**Storage backend** — `classes/Safecloud/Storage/Archive.js` implements the standard interface (`init`, `get`, `has`, `put`, `list`) plus three tree-navigation methods:
- `tree()` — full tree descriptor (for boot-time discovery, governance review)
- `resolve(path)` — look up a node by path (for partial grants, model installs)
- `subtreeCids(path)` — all CIDs under a subtree (for partial download, load sharing)
- `subtreeRange(path)` — byte range for HTTP range requests on CDN-hosted archives

Auto-detects flat v1 directories (shard/cid.bin) for backward compatibility.

**CLI tools:**
- `bin/safecloud-pack` — creates `.safecloud` archives from a directory of chunks, optionally recording HKDF derivation paths with `--key`
- `bin/safecloud-inspect` — inspects archives: summary, tree, ls, resolve, cids, range, verify, extract

Use cases: volume delivery (pre-loaded EBS/persistent disk), model weight distribution (tiered subtree keys), `git-remote-safecloud` backing store, browser drops (IndexedDB), and partial CDN download via HTTP range requests.

### Editors plugin (extracted)

The collaborative editors (Univer Docs/Sheets, CodeMirror Markdown, Slides) have been extracted into a standalone Qbix plugin: **Editors**. This keeps Safecloud as a blind storage appliance and puts application-layer editing where it belongs — in the Qbix plugin system.

The Editors plugin depends on Streams for real-time sync and access control. Yjs CRDT updates travel as Streams messages. When Q.PeerMesh is loaded, updates also propagate via WebRTC data channels for lower latency. The server-delivered version is authoritative; P2P delivery is optimistic. Periodic snapshots (full Y.Doc state) are stored in stream attributes.

Install the Editors plugin alongside Safecloud to get collaborative editing. Safecloud works without it — it's not a dependency.

---

## Test suite

```
node tests/streams_safedb.test.js    # 26 tests — access, inheritAccess, upserts, WAL, transactions
node tests/db/run_all.js             # 192 tests — full SafeDB engine coverage
```

## Version history

| Version | Focus |
|---------|-------|
| **4.0** | Streams access enforcement, encrypted VCS (git + hg), editors extracted |
| **3.9** | Firestore-style query API, wildcard CORS, static-site backend |
| **3.8** | Payment replay protection, admin control panel, WebAuthn auth, OCP delegation |
| **3.7** | SafeDB engine, MySQL wire protocol, MySQLToSQLite translator |
| **3.6** | Binary releases |
| **3.5** | Five additional storage backends |
| **3.4** | S3-compatible storage backend |
| **3.3** | IPFS/IPNS pinning integration |
| **3.2** | Persistent SafecloudDB, Jet HTTP file serving, ML-DSA-65 governance attestation |
| **3.1** | PQClaim ML-DSA-65 scanner authorization |
| **3.0** | TEE attestation (6 providers), content moderation |
| **2.x** | Safebux micropayments, OCP authorization/payment verification |
| **1.x** | Core storage network: chunking, encryption, Merkle proofs, Drop/Jet/Cloud |
