# SafeDB v2 — ACID Columnar Engine with Prolly Tree Replication

SafeDB is a client-side relational database engine with MySQL wire-protocol compatibility and decentralized, end-to-end encrypted persistence. All private SQL execution, transaction processing and cryptographic operations take place within authorized Safecloud Clients. Jets coordinate the network, while Drops store encrypted database pages. Neither Jets nor Drops possess user data decryption keys.

## 1. Current state

SafeDB is ~7,500 lines across 10 files: a SQL parser (node-sql-parser, MySQL dialect), a WAL with fdatasync, columnar storage, row-level S/X locks, savepoints, MySQL wire protocol (1,700 lines implementing the binary handshake, auth, prepared statements), and a better-sqlite3-compatible API. It tracks Safecloud metadata — files, chunks, versions, devices, sync state.

The existing modules:

| File | Lines | Role |
|------|-------|------|
| Engine.js | 2,069 | SQL parser + executor: SELECT/INSERT/UPDATE/DELETE, JOINs, subqueries, aggregates, CREATE/DROP TABLE/INDEX, ALTER TABLE ADD COLUMN, TRUNCATE |
| MySQLServer.js | 1,705 | MySQL wire protocol server: handshake, mysql_native_password + caching_sha2_password auth, COM_QUERY, COM_STMT_PREPARE/EXECUTE, result-set encoding |
| MySQLToSQLite.js | 695 | MySQL→SQLite dialect translator: ENGINE=, CHARSET=, type widths, ENUM→TEXT, DATETIME→TEXT, prefix indexes, inline KEY definitions |
| ColumnarStore.js | 320 | Per-column JSON files, sorted key index, hole recycling, range scan |
| TableStore.js | 236 | Legacy row store with prefix-delta key compression (deflate/inflate) |
| Catalog.js | 228 | Schema registry: tables, columns, slot IDs, indexes, auto-increment counters |
| WAL.js | 174 | Append-only write-ahead log: fdatasync commit, two-pass crash replay, checkpoint compaction |
| LockManager.js | 190 | Row-level S/X locks, lock upgrades, per-connection tracking, savepoint-aware release |
| Statement.js | 112 | better-sqlite3 Statement API: prepare/get/all/run/iterate/pluck/raw |
| KeyCodec.js | 101 | Sortable key encoding: NULL < INTEGER/REAL < TEXT < BLOB, IEEE 754 bit-flip for numeric sort |
| Database.js | 161 | better-sqlite3 Database API: prepare/exec/transaction/close, :memory: support |

## 2. Problems

**2.1 Full-file rewrites.** ColumnarStore rewrites entire column JSON files on every flush. One-row UPDATE in a 50K-row, 8-column table serializes and writes 8 complete JSON arrays. JSON.parse() on cold start is O(n) regardless of what you need.

**2.2 No isolation.** The WAL provides atomicity and durability (fdatasync on commit, two-pass replay on crash). But there's no MVCC — concurrent readers see partial writes from in-flight transactions. The LockManager has S/X row locks, but readers must take S locks to avoid dirty reads, which blocks writers.

**2.3 No value compression.** TableStore has prefix-delta encoding on keys (deflate/inflate). ColumnarStore has nothing — `col_5.json` is literally `{"v":2,"slot":5,"values":["active","active","active",...]}`. A status column stores the string "active" 90,000 times verbatim. No dictionary encoding, no RLE, no byte-level compression.

**2.4 Single-tenant.** MySQLServer is hardwired to one Database instance. `COM_INIT_DB` and `USE dbname` both return OK without doing anything (Engine.js line 230: "accept any", line 393: "we only have one"). A community organization that runs its own Jet can't host multiple isolated databases behind a single MySQL port.

**2.5 No automatic failover.** JetEpoch.js has the succession machinery (ranked list, hash chain verification, netsplit tiebreak) but requires manual invocation (`JetEpoch.succeedFrom()`). No heartbeat, no failure detection, no automatic promotion.

**2.6 No replication to Drops.** The database is local files on the Jet's disk. If the Jet's disk fails, the database is gone. File chunks get replicated to Drops automatically; database pages don't. The Prolly tree infrastructure exists but isn't used for the database.

## 3. Storage architecture: hybrid local + Prolly tree

### 3.1 Why hybrid

Two pure approaches were considered:

**Pure local files** — fast (0.1ms reads), always available, simple write path. But no replication, no encryption at rest, no cryptographic integrity verification, and a separate replication protocol needed for failover.

**Pure Prolly tree** — free replication, free encryption, free versioning, cryptographic integrity. But 100–1000× slower reads (network RTT per page miss), availability depends on Drops being reachable, complex write path (SHA-256 + encrypt + upload + Merkle rehash per commit), and a circular dependency (the `chunks` table that tracks Drop locations can't be stored on Drops).

**Hybrid** — local CBOR page files for the hot path, Prolly tree as an async replica. This is how production databases work: the write-ahead log is local and fast, replication is async or semi-sync to replicas.

### 3.2 Data flow

All paths below run on the **Safecloud Client**, not the Jet. Jets only route encrypted chunks.

```
WRITE PATH (on Safecloud Client)

  PHP → MySQL query → Client's Engine
       │
       ▼
  Engine: validate, lock, evaluate (all plaintext, all local)
       │
       ▼
  WAL: append entries + COMMIT record + fdatasync     ← COMMIT POINT (durable)
       │
       ▼
  ColumnarStore: apply to in-memory buffer pool
       │
       ▼
  Flush: write dirty pages to local CBOR files        ← LOCAL MATERIALIZATION
       │
       ▼
  Background replicator (async):                      ← PROLLY TREE REPLICATION
    for each dirty page:
      CBOR encode → pad to size class → encrypt with DB key tree → CID = SHA-256(ciphertext)
      → Jets.put() → Drops (Jet routes encrypted chunk, never decrypts)
    update Prolly tree (Merkle path from leaf to root)
    post new DB root CID to Streams metadata channel
```

```
READ PATH (normal operation, on Safecloud Client)

  PHP → MySQL query → Client's Engine
       │
       ▼
  Engine: parse, plan (index or scan)
       │
       ▼
  Buffer pool: check local page cache
       │
       ├─ HIT:  return decoded values (0.01ms)
       │
       └─ MISS: fetch encrypted page from Drops via Jets.get()
                → decrypt with HKDF key → decode CBOR → cache → return (~50ms first time)
                (Jet routes the encrypted chunk, never decrypts)
```

```
READ PATH (new device / recovery)

  User opens database on a new device
       │
       ▼
  Client pulls DB subtree from Prolly tree:
    fetch root CID from Streams metadata
    walk Merkle tree → fetch each column page chunk from Drops
    decrypt locally → write local CBOR cache files
       │
       ▼
  Now operating at local speed (buffer pool hits, 0.01ms)
```

### 3.3 What goes where

| Data | Local files | Prolly tree | Why |
|------|-------------|-------------|-----|
| `safecloud` metadata DB (files, chunks, devices, sync_state) | Yes — primary | No | Bootstrap database. Tracks where chunks live on Drops. Can't depend on Drops to find itself. |
| Tenant databases (org_acme, org_widgets, ...) | Yes — hot cache | Yes — durable replica | Tenant data must survive Jet disk failure. Prolly tree = encrypted backup on Drops. |
| WAL | Yes — always local | No | The WAL is a local crash-recovery log. It's compacted after checkpoint. Replication uses the Streams message channel, not WAL replication. |
| Catalog | Yes — local | Yes — included in DB subtree | Schema is part of the database snapshot. Included in the Prolly tree root so failover restores the full schema. |

### 3.4 DB key tree (encryption for tenant databases)

Tenant database pages on Drops are encrypted. Each tenant database derives its encryption keys from the user's root key, the same way file encryption works:

```
userRootKey
  └─ HKDF("safedb", tenantName)
       └─ HKDF("table", tableName)
            └─ HKDF("col", slotId)
                 └─ HKDF("page", pageNum) → { key, iv }
```

Each page gets its own derived key. Drop operators see encrypted CBOR blobs with content-addressed CIDs. They can't read the data, can't tell which table or column a chunk belongs to, and can't correlate pages across snapshots (different page content = different CID, even for the same logical page).

The `safecloud` metadata database is NOT encrypted on the Prolly tree because it's not on the Prolly tree at all — it's local-only.

### 3.5 Prolly tree integration

The DB subtree sits under a dedicated track in the user's Safecloud tree:

```
rootCid
  ├─ track/data/...        ← file chunks (existing)
  ├─ track/index           ← file index (existing)
  └─ track/db/{tenant}/    ← database pages (new)
       ├─ catalog.cbor
       ├─ tables/{name}/col_{slotId}/page_{N}.cbor
       └─ ...
```

The Prolly tree already handles content-addressed chunks, Merkle proofs, and reconciliation. Database pages are chunks. The only new thing is the background replicator that feeds dirty pages into the existing `Jets.put()` pipeline after each checkpoint.

**Dedup within the Prolly tree:** A column page that didn't change between checkpoints has the same content → same ciphertext (deterministic encryption with HKDF-derived key) → same CID. The Prolly tree and Drops already dedup by CID. Only changed pages consume new storage on Drops. A database with 1,000 pages where 3 changed uploads 3 chunks, not 1,000.

## 4. Page format: CBOR with compression

### 4.1 Why CBOR

Cap'n Proto and Protobuf require schema-compiled code generation — you generate reader code from a .proto/.capnp file. A database column is a homogeneous array whose schema lives in the catalog and changes at runtime (ALTER TABLE ADD COLUMN). Generating code per schema change is impractical.

CBOR (RFC 8949) is self-describing, binary, compact (integers < 24 in 1 byte, null in 1 byte), and already used in `Attestation/util/cbor.js`. The `cbor-x` npm addon is a C++ binding, 10–50× faster than JSON.parse for large arrays.

For integer columns where CBOR decode is still a bottleneck, a raw-binary fast path packs values as fixed-width int64 LE — a page header flag switches the codec without changing the page format.

### 4.2 Page layout on disk

```
tables/{name}/col_{slotId}/
  meta.cbor          — { version: 3, type: "INTEGER", pageSize: 4096,
                         rowCount: N, encoding: "cbor"|"dict"|"rle",
                         dict: [...],
                         zoneMap: [ {min, max}, {min, max}, ... ] }
  page_0000.cbor     — CBOR array of values for rows 0..4095
  page_0001.cbor     — rows 4096..8191
  ...
tables/{name}/
  index.cbor         — { posToKey: [...], holes: [...] }
```

Page size is 4096 values (not bytes). For INTEGER columns with 8-byte CBOR encoding, that's ~32KB per page. For short TEXT values averaging 20 bytes, ~80KB. Small enough for atomic rename, large enough to amortize syscall overhead.

Dirty tracking is per-page. UPDATE on row 6000 dirties only page 1 (rows 4096–8191). Flush writes only dirty pages. A single-row update writes one ~32KB page instead of the entire column.

### 4.3 Value compression

Three encodings, chosen per-column automatically based on value statistics sampled during compaction:

**Plain CBOR (default).** CBOR array of values. For high-cardinality columns (paths, hashes, timestamps). Already 2–5× more compact than JSON for numeric data.

**Dictionary encoding.** For columns with < 256 distinct values (status, type, role). Dictionary stored in meta.cbor. Each page stores a CBOR array of uint8 indices into the dictionary. 100K "active" values → 3-entry dict + 100K single-byte integers instead of 100K × 8-byte strings.

**Run-length encoding.** For sorted or clustered columns with long value runs. Stored as CBOR array of [value, count] pairs. A boolean "is_deleted" column that's false for 49K rows and true for 1K rows becomes ~1K entries instead of 50K.

Encoding is per-column (not per-page) so the reader doesn't branch per-page. Encoding changes happen on compaction (a full column rewrite), not on individual page flushes.

### 4.4 Transparent byte-level compression

Matching TableStore's deflate/inflate pattern. Each page on disk:

```
[1-byte flags][payload]

flags bit 0 = zstd compressed
flags bit 1 = reserved (raw int64 fast path, future)
flags bits 2–7 = reserved
```

On flush: pages > 1KB are zstd-compressed. On load: check flags byte, decompress if needed, CBOR-decode. Transparent — ColumnarStore callers never see compression.

A v2 page (legacy JSON) starts with `{` (0x7B). A v3 page (uncompressed CBOR) starts with 0x80–0x9F (CBOR array). A v3 page with flags starts with a byte outside both ranges. Backwards-compatible detection, no version field needed.

zstd gives 3–5× compression ratio at speed comparable to LZ4. This runs independently of ZFS — if ZFS is also compressing, zstd output is incompressible so ZFS's LZ4 pass adds ~0 overhead.

## 5. Buffer pool

LRU cache of decoded page arrays:

```
this._bufferPool = new Map();  // "col_5:page_3" → { values: [], dirty, lastAccess, txStamp }
this._maxPages = 256;          // ~8–20MB depending on column types
```

Pages load on demand (first access to a row in that page range). Dirty pages flush on commit. Clean pages evict LRU when the pool is full. A 1M-row table doesn't load into memory — only the pages the query touches.

**Streaming scans.** Full-table aggregations (SELECT SUM(x)) stream pages through the pool one at a time: load page 0, aggregate its values, evict, load page 1. Memory is O(pageSize), not O(tableSize).

## 6. MVCC — snapshot isolation (ACID Isolation)

The WAL is already the commit point (fdatasync'd). Column pages are a materialized cache. The WAL becomes a versioned delta store on top of the column pages.

### 6.1 How it works

1. Each transaction gets a monotonic `txId` from WAL.beginTx() (already happens).
2. On BEGIN, the reader records a snapshot: `snapTxId = currentCommittedTxId`.
3. Column pages represent the baseline state at the last checkpoint.
4. The WAL holds committed deltas not yet checkpointed, indexed in memory as `deltaIndex: Map<"table:key", [{txId, op, row}]>`.
5. A read at snapshot S sees: column page value, overlaid by the latest WAL delta with committed txId ≤ S for that key. Uncommitted deltas (from other transactions) are invisible.
6. Writers write to the WAL only. In-memory stores get the mutation immediately (for the writer's own reads), but other readers at earlier snapshots don't see it.
7. Checkpoint materializes all committed deltas into column pages, then compacts the WAL, then triggers the background Prolly tree replicator.

### 6.2 Isolation levels

| Level | Snapshot taken at | Sees |
|-------|-------------------|------|
| READ COMMITTED | Each statement | Committed state as of statement start |
| REPEATABLE READ (default) | BEGIN | Committed state as of transaction start |
| SERIALIZABLE | BEGIN + write conflict detection | Same as RR + aborts on write-write conflict |

Default is REPEATABLE READ (MySQL's default). The deltaIndex lookup is O(1) per key (hash map). The overhead per row read is a hash lookup, negligible compared to page I/O.

### 6.3 Write-write conflict detection (SERIALIZABLE)

If two transactions both write to the same key, the second to commit checks whether the first committed after its snapshot. If yes, abort with ER_LOCK_DEADLOCK (MySQL error 1213). Optimistic concurrency control — no lock during the write, only a check at commit.

### 6.4 Garbage collection

After checkpoint, deltas with txId ≤ checkpoint are removed from deltaIndex. Old page versions are overwritten by the checkpoint flush (no multi-version pages — only the WAL is multi-version). The Prolly tree keeps previous root CIDs for point-in-time recovery.

### 6.5 What this gives us

Readers never block writers. Writers never block readers. The only blocking is write-write on the same row (detected at commit, not at write time). Same isolation model as PostgreSQL's REPEATABLE READ.

## 7. Zone maps (OLAP predicate pushdown)

Each column's meta.cbor stores per-page min/max values:

```
zoneMap: [
  { min: 100, max: 500 },    // page 0
  { min: 501, max: 900 },    // page 1
  ...
]
```

`WHERE amount > 800` skips every page whose max < 800. For sorted columns, this eliminates most pages. Zone maps update on page flush. Cost: one field per page in meta.cbor. Benefit: orders-of-magnitude fewer page loads for range queries.

## 8. Batch aggregation (OLAP)

Aggregate functions operate on page-sized arrays instead of row-at-a-time:

```js
// v1: row-at-a-time
rows.forEach(r => sum += r.amount);

// v2: batch over page arrays
pages.forEach(page => {
    var vals = page.values;
    for (var i = 0; i < vals.length; i++) sum += vals[i];
});
```

For dictionary-encoded columns, aggregation operates on the dictionary + index arrays directly. COUNT(DISTINCT status) on a dict-encoded column is `dict.length` — O(1).

## 9. Index-aware query execution (OLTP)

Currently the engine full-scans every table. With paged storage, full scans are more expensive, so index utilization matters:

1. Before scanning, check if any index covers the WHERE clause columns (equality or range predicates on leading columns).
2. If yes, scan the index for matching keys, collect primary keys, then do point lookups into data pages (loading only the pages containing matching rows).
3. If no index matches, fall back to sequential page scan with zone-map pruning.

Rule-based, not cost-based. If an index exists on the WHERE column(s), use it.

## 10. Deduplication pipeline

Safecloud deduplicates chunks via content-addressing: `CID = SHA-256(data)`. Same bytes → same CID → stored once.

**Pipeline order:** `plaintext → CDC.split(plaintext) → pad to size class → encrypt(padded_chunk, derived_key) → CID = SHA-256(ciphertext) → store to Drops`

The CID is computed on ciphertext, not plaintext. This is correct:

- **Within one user:** Same plaintext + same derived key (deterministic HKDF from path + chunk index) = same ciphertext = same CID. Dedup works.
- **Across users:** Same plaintext + different keys = different ciphertext = different CIDs. No cross-user dedup. This is a privacy feature — cross-user dedup would leak whether two users share a file (the convergent encryption attack).

CDC split happens on plaintext (before encryption) because content-defined boundaries must see the actual data to find stable cut points. Chunking ciphertext would produce random boundaries (ciphertext is pseudorandom), defeating CDC.

**Database pages follow the same pipeline.** When the background replicator uploads a dirty page to the Prolly tree: `CBOR page → pad → encrypt with DB key tree → CID = SHA-256(ciphertext) → Drops`. A page that didn't change has the same content → same ciphertext → same CID → not re-uploaded. Only changed pages consume storage.

## 11. Multi-tenant MySQL wire protocol

### 11.1 Problem

MySQLServer is hardwired to one Database instance. `COM_INIT_DB` returns OK without switching anything. `USE dbname` returns OK without switching anything. A community organization running a Jet can't host multiple isolated databases.

### 11.2 Design

The database name in the DSN becomes the tenant key:

```php
$pdo = new PDO('mysql:host=127.0.0.1;port=3307;dbname=org_acme', 'acme_admin', 'secret');
$pdo = new PDO('mysql:host=127.0.0.1;port=3307;dbname=org_widgets', 'widgets_admin', 'pw');
$pdo = new PDO('mysql:host=127.0.0.1;port=3307;dbname=safecloud', 'root', '');
```

**DatabaseManager** maps names to Database instances:

```
DatabaseManager
  _databases: Map<string, Database>     // "org_acme" → Database instance
  _baseDir:   string                    // e.g. ~/.safecloud/databases/

  get(name)        → opens or returns cached Database at {baseDir}/{name}/
  create(name)     → creates new database directory + catalog
  drop(name)       → closes and deletes
  list()           → lists database directories
```

Each tenant: separate directory, separate WAL, separate catalog, separate column files, separate buffer pool budget. Full isolation. One tenant's crash recovery doesn't touch another's data.

```
~/.safecloud/databases/
  safecloud/          — Safecloud's own metadata (bootstrap, local-only)
  org_acme/           — Acme Corp's tables (replicated to Prolly tree)
  org_widgets/        — Widgets Inc's tables (replicated to Prolly tree)
```

### 11.3 Cryptographic tenant identity

Instead of arbitrary database names, tenants are identified by their Client's public key. The database name in the DSN is derived from the client's crypto identity:

```
Database namespace = "db_" + SHA-256(clientPublicKey).hex().slice(0, 16)
```

Or the client picks a human-readable name and the mapping is stored in the DatabaseManager:

```
clientPublicKey → authorized databases: ["org_acme", "my_personal"]
```

**MySQL auth via OCP claims.** The MySQL protocol's auth plugin system supports custom authentication. Instead of mysql_native_password (shared secret), the client authenticates with a signed OCP claim:

```
Server sends:  20-byte random challenge (scramble)
Client sends:  OCP claim { publicKey, challenge: <scramble>, sig: sign(scramble, privateKey) }
Server:        verify sig against publicKey → look up authorized databases for that key
```

For standard MySQL clients that can't do OCP auth, mysql_native_password still works with a per-database password. The OCP path is for Safecloud-aware clients.

This integrates with the existing key hierarchy:

```
userRootKey (from WebAuthn PRF or passphrase)
  └─ HKDF("safedb-identity")  = dbIdentityKey
       ├─ publicKey → used for MySQL auth + tenant namespace
       └─ HKDF("database", dbName)  = dbEncryptionRoot
            └─ (per-table, per-column, per-page keys as in §3.4)
```

The dbIdentityKey is derived from the user's root, so it's deterministic — the same user on a different device derives the same key and accesses the same databases.

### 11.4 Engine runs on the Client, not the Jet

This is the critical architectural consequence of "Jets never see plaintext or encryption keys" (Cloud.md line 54). The SafeDB Engine — the SQL parser, query executor, buffer pool, WAL, everything that touches plaintext — runs in the Safecloud Client process, not on the Jet.

The Jet is an encrypted chunk router. It stores and serves encrypted column pages via Drops. It never decrypts, never parses SQL against user data, never replays a WAL containing plaintext rows.

```
PHP / WordPress / Qbix Platform
    │
    │ mysql://app:local_token@127.0.0.1:3307/org_acme
    │ (standard mysql_native_password, localhost only)
    │
    ▼
Safecloud Client (local daemon — THE DATABASE SERVER)
    │  Holds: private key, dbIdentityKey, encryption keys
    │  Runs:  SafeDB Engine (SQL parser, query exec, buffer pool, WAL)
    │  Runs:  MySQL server on 127.0.0.1:3307
    │  Auth:  local_token for PHP (random, scoped, chmod 600)
    │
    │  Reads: fetch encrypted pages from Drops → decrypt locally → query
    │  Writes: mutate → WAL → encrypt dirty pages → Jets.put() → Drops
    │
    ▼
Jets (remote, in the swarm)
    │  Route encrypted chunks between Clients and Drops
    │  Run only the `safecloud` metadata DB (their own operational data)
    │  Never see tenant database plaintext or keys
    │
    ▼
Drops (storage)
    Encrypted CBOR column pages, content-addressed by CID
```

**What lives where:**

| Responsibility | Safecloud Client (local) | Jet (remote) |
|---------------|--------------------------|--------------|
| Private key + encryption keys | Yes — never leaves | No |
| SafeDB Engine (SQL) | Yes — runs locally for tenant DBs | Only for `safecloud` metadata DB |
| MySQL server | Yes — serves PHP on 127.0.0.1 | Only for `safecloud` metadata (admin) |
| Buffer pool | Yes — local page cache | Only for `safecloud` metadata |
| WAL | Yes — local crash recovery | Only for `safecloud` metadata |
| Read path | Fetch encrypted pages from Drops → decrypt → query | Not in tenant data path |
| Write path | Mutate → WAL → encrypt pages → Jets.put() → Drops | Routes encrypted chunks |
| Shared view grants | Holds delegated keys, decrypts shared pages locally | Routes encrypted chunks |
| MVCC snapshots | Yes — local snapshot isolation | N/A for tenant data |

The Client IS the database server. It's not a proxy forwarding queries to a Jet — it runs the full Engine locally with decrypted data. The Jet never touches tenant data.

**Defense in depth:**

| If compromised... | Attacker gets | Attacker does NOT get |
|-------------------|---------------|-----------------------|
| PHP app | MySQL connection with local_token scope — can query the databases the app was configured for | Private key, encryption keys, access to other databases, ability to forge grants |
| Safecloud Client | Private key, all authorized databases in plaintext | Other users' databases, Drops data for keys the user doesn't hold |
| Jet | Encrypted chunks on disk, `safecloud` metadata (operational data), public keys of connected Clients | Tenant database plaintext (Jet has no decryption keys), other users' data |
| Drops | Encrypted CBOR blobs | Plaintext (no keys), which blob belongs to which table/column, correlation across users |

The local_token is a 256-bit random value regenerated on each Client restart. It's written to a file readable only by the app's user (chmod 600). PHP reads it from the file (or from an environment variable). The Client can further scope it:

```json
{
  "token": "a1b2c3...",
  "databases": ["org_acme"],
  "level": "readwrite",
  "maxQPS": 1000
}
```

A compromised PHP can't escalate to databases the token wasn't scoped for, even though the Client's private key authorizes more.

### 11.5 Safecloud Client as MySQL proxy

The Safecloud Client already runs as a local daemon for file sync. The MySQL proxy is a second interface on the same process, using the same root key and the same Jet connections:

```
Safecloud Client daemon
  ├─ File sync agent (existing — watcher → CDC → encrypt → Jets.put)
  ├─ MySQL proxy (new — local TCP → OCP auth → Jet query)
  └─ Shared view manager (new — holds delegated keys, registers shared DBs)
```

Configured in `~/.safecloud/config.json`:

```json
{
  "Safecloud": {
    "db": {
      "proxy": {
        "port": 3307,
        "host": "127.0.0.1",
        "tokenFile": "~/.safecloud/mysql_token",
        "databases": {
          "org_acme": { "level": "readwrite" },
          "org_widgets": { "level": "read" }
        }
      }
    }
  }
}
```

PHP DSN in the Qbix Platform config:

```php
// local/app.json
{
  "Db": {
    "connections": {
      "main": {
        "dsn": "mysql:host=127.0.0.1;port=3307;dbname=org_acme",
        "username": "app",
        "password": "file:///home/user/.safecloud/mysql_token"
      }
    }
  }
}
```

Standard PDO. No Safecloud SDK needed in PHP. No special driver. WordPress, Laravel, Drupal — anything that speaks MySQL — connects the same way.

### 11.6 MySQLServer on the Jet (metadata only)

The Jet's MySQLServer serves only the `safecloud` metadata DB (files, chunks, devices, sync_state) — the Jet's own operational data. This is plaintext on the Jet's local disk and is not tenant data.

The Jet's MySQL port is for admin and debugging. It does not serve tenant databases. Tenant data never passes through the Jet in plaintext.

### 11.7 What this enables

A Safecloud-powered community runs a Jet swarm. Members install the Safecloud Client on their servers. Each member's PHP app connects to `127.0.0.1:3307` — the Client's local MySQL server — and gets a database backed by encrypted columnar storage on Drops, with automatic recovery via the Prolly tree. The private key stays in the Client process. The Jet never sees tenant data. Standard MySQL tools (Workbench, phpMyAdmin, ORMs) connect to the Client and work unchanged.

## 12. Shared database views via OCP grants

### 12.1 The idea

Safecloud already shares files by delegating a subtree key + an OCP grant. SharedFolder.delegate() encrypts a folderKey to a recipient's public key; the recipient unwraps it and can decrypt the shared subtree.

The same mechanism works for databases. A database owner can share a subset of their database — specific tables, specific columns, or a filtered view — by creating an OCP grant that carries:

1. The decryption key for the shared tables/columns (delegated via HKDF, encrypted to the recipient's public key)
2. An authorization claim specifying what the recipient can access

### 12.2 Grant structure

```json
{
  "type": "db_view",
  "database": "org_acme",
  "owner": "<owner_public_key_hex>",
  "tables": {
    "orders": {
      "columns": ["id", "product", "amount", "status"],
      "level": "read"
    },
    "products": {
      "columns": "*",
      "level": "read"
    }
  },
  "exp": 1735689600,
  "delegatedKeys": {
    "orders":   "<ECIES-encrypted ordersTableKey or column keys>",
    "products": "<ECIES-encrypted productsTableKey>"
  },
  "sig": "<owner_signature>"
}
```

**Tables** — which tables are visible. Unlisted tables don't exist for the recipient.

**Columns** — which columns within each table. `"*"` means all. Listed columns = only those column keys are delegated. Unlisted columns are undecryptable — the recipient doesn't have the key.

**Level** — `"read"` (SELECT only), `"write"` (SELECT + INSERT + UPDATE + DELETE), or `"admin"` (DDL on the shared tables).

**DelegatedKeys** — per-table (or per-column) encryption keys, ECIES-encrypted to the recipient's public key (same mechanism as SharedFolder.delegate()). The recipient unwraps these to decrypt pages fetched from Drops.

**No row-level WHERE filtering.** Jets never see encryption keys — that's the fundamental Safecloud security boundary (Cloud.md: "Jets never see plaintext or encryption keys"). Row filtering would require the Jet to decrypt and filter, violating this. If the developer needs to share a subset of rows, they structure their data so sharing boundaries align with table boundaries: a table per customer, a table per region, a database per tenant. The developer owns the schema design.

### 12.3 How the recipient connects

The recipient's Safecloud Client receives the grant, unwraps the delegated keys with their private key, and registers the shared tables as a local database on their MySQL proxy:

```php
// Recipient's PHP app connects to their own local Safecloud Client proxy
// The Client already has the grant and the delegated keys
$pdo = new PDO(
    'mysql:host=127.0.0.1;port=3307;dbname=shared_org_acme',
    'app',
    '<local_token>'
);

// Standard SQL — only shared tables are visible
$stmt = $pdo->query('SELECT * FROM orders');       // works (shared)
$stmt = $pdo->query('SELECT * FROM secret_table'); // error: table not found
$stmt = $pdo->query('SELECT secret_col FROM orders'); // error: can't decrypt that column
```

The Client fetches the shared tables' encrypted pages from Drops, decrypts with the delegated keys, and serves them locally. The owner's Jet is not in the read path. The recipient can query offline.

### 12.4 Read and write modes

**Reads: direct from Drops (zero-trust).** The recipient's Client fetches encrypted column pages from Drops using the Prolly tree, decrypts with delegated keys, caches locally, and serves via the MySQL proxy. The owner's Jet is never involved. Changes propagate via the Prolly tree — when the owner updates the database, new page CIDs appear, and the recipient's Client pulls the diff automatically.

**Writes: through the owner's Jet.** The grant carries write authorization. The recipient's Client sends the mutation (encrypted with the shared table key) to the owner's Jet via the existing JetSwarm Noise channel. The owner's Jet applies it to the primary WAL. The write propagates to Drops via the normal replication path and becomes visible to all recipients. Conflict resolution: optimistic — reject if the row was modified since the recipient's snapshot (same as SERIALIZABLE isolation).

### 12.5 Share links

A share link encodes the grant as a URL:

```
safecloud://db/org_acme/share?grant=<base64_OCP_grant>
```

The recipient opens the link in their Safecloud Client, which unwraps the delegated keys (using their private key), registers the shared tables as a local database (`shared_org_acme`), and starts serving them on their MySQL proxy port. Standard MySQL tools (Workbench, phpMyAdmin, ORMs) connect via the proxy and query as if it were a local database.

### 12.6 Key tree for shared views

```
ownerRootKey
  └─ HKDF("safedb-identity") = ownerDbIdentityKey
       └─ HKDF("database", "org_acme") = dbEncryptionRoot
            ├─ HKDF("table", "orders") = ordersTableKey
            │    ├─ HKDF("col", 1) = col1Key
            │    │    └─ HKDF("page", 0) = { key, iv }  ← page encryption
            │    └─ HKDF("col", 2) = col2Key ...
            └─ HKDF("table", "products") = productsTableKey ...

Share "orders" table:
  owner delegates ordersTableKey to recipient via ECIES
  → recipient can derive col keys → page keys → decrypt order pages from Drops
  → recipient CANNOT derive productsTableKey (HKDF is one-way)

Share "orders.amount" column only:
  owner delegates HKDF(ordersTableKey, "col", 3) to recipient
  → recipient can decrypt only the amount column's pages
  → other columns are opaque ciphertext
```

This composes with the existing SharedFolder HKDF delegation. Sharing a table is structurally identical to sharing a folder — delegate a subtree key, the recipient can derive everything below it, nothing beside it.

### 12.7 What this enables

A community organization shares its product catalog with a supplier — the supplier sees the shared tables and columns via a standard MySQL connection on their own machine. No API to build, no export to manage, no access to revoke manually (the grant expires). The supplier's PHP app connects to `127.0.0.1:3307` and queries with standard PDO. The data stays encrypted on Drops; the supplier's Client decrypts locally with the delegated keys. The owner's Jet never sees the supplier's queries or data.

If the supplier should see only their own orders, the developer creates a per-supplier table (`orders_supplier_42`) and shares that table's key. The schema design determines the sharing boundaries — not a WHERE clause that the Jet would have to enforce. This keeps Jets key-free.

Revocation: rotate the table key and re-delegate to remaining recipients (same mechanism as SharedFolder key rotation on participant removal). The old delegated key can't decrypt new pages.

## 12. Failover and multi-device coordination

### 12.1 Jets vs Clients — who fails over what

Jets fail over for **Streams and chunk routing** — the Jet swarm machinery (JetEpoch, JetSwarm, heartbeats, succession) handles Jet-level failures. This is the existing design and it stays unchanged.

Tenant database failover is a **Client-level** concern. The Engine runs on the Client. If a Client goes down, the database is unavailable until another Client with the same keys comes up — a different device, a restarted process, or a recovery from the Prolly tree.

Jets never see tenant database plaintext. They can't run the Engine on tenant data, can't replay a WAL with plaintext rows, can't serve read replicas of tenant databases. What they can do: store and serve encrypted pages, route chunks, maintain the `safecloud` metadata DB (their own operational data).

### 12.2 Jet swarm failover (unchanged)

JetEpoch.js handles Jet succession for Streams and chunk routing:
- **Signed hash chain:** Each Streams message carries `sig + prev_hash`.
- **Succession list:** Jets ranked by `lex(SHA-256(publicKey))`. Deterministic tiebreak.
- **Pull replication:** New primary pulls via `GET /Streams/messages?after=N`, verifies hash chain.
- **Netsplit tiebreak:** `shouldDefer()` — lower-ranked Jet defers.

The heartbeat and auto-promotion additions from the original plan apply here — for Jet-level concerns (Streams, routing, the `safecloud` metadata DB). Not for tenant databases.

### 12.3 Heartbeat protocol (Jet swarm)

Each Jet pings peers every 30 seconds over the existing JetSwarm Noise connection:

```json
{ "type": "heartbeat", "epoch": 5, "rank": 2, "timestamp": 1702166400,
  "load": { "conns": 12, "qps": 340, "diskPct": 67 } }
```

Three missed heartbeats (90 seconds) → standbys consider the primary dead. Highest-ranked standby promotes. Deterministic — no election protocol.

### 12.4 Tenant database durability: the Prolly tree

The Client's database survives Client failures through the Prolly tree on Drops:

```
Client writes to local WAL + pages
       │
       ▼ (async background)
Encrypt dirty pages → Jets.put() → Drops
Update Prolly tree → post root CID to Streams
```

If the Client's disk fails, the database is recoverable:
1. New Client (same device or different device) derives the same keys from userRootKey.
2. Fetches the latest DB root CID from Streams metadata.
3. Walks the Prolly tree, fetches encrypted pages from Drops, decrypts locally.
4. Resumes operation at local speed.

This is the same recovery path as restoring files from backup — because it uses the same infrastructure.

### 12.5 Multi-device write coordination

If two Clients (two devices) both have the same keys and write to the same database, they need coordination. Without it, they produce conflicting Prolly tree roots.

**Single-writer model (default).** One Client is the primary writer for a database. Other Clients with the same keys read from the Prolly tree (pulling the latest root CID and fetching pages from Drops) but do not write. The primary writer is whichever Client started first; a second Client detecting an active primary enters read-only mode.

Detection: the primary Client posts its identity to a Streams metadata channel (`db/{tenant}/writer`). A second Client sees this and enters read-only mode. If the primary stops posting (missed heartbeat), the second Client can promote itself.

**Write-through for secondary Clients.** A secondary Client that needs to write sends the mutation (encrypted) to the primary Client via Streams. The primary applies it to its local WAL and replicates. Same pattern as the shared-view write path, but between the user's own devices.

### 12.6 Replication modes (Client → Drops)

| Mode | Latency | Durability | Use case |
|------|---------|------------|----------|
| Async (default) | Lowest | Local WAL is durable; Drops may lag | General use |
| Semi-sync | +1 RTT | At least one Drop has the encrypted pages before Client acknowledges commit | High-value data |

Default is async. The WAL fdatasync is the local commit point. The Prolly tree upload happens in the background. Semi-sync waits for at least one Drop to ACK the encrypted page upload before the Client returns success to PHP.

## 13. DDL audit

### 13.1 What works today

| Statement | Notes |
|-----------|-------|
| CREATE TABLE | Column types, PK (column + table level), UNIQUE, NOT NULL, DEFAULT, AUTO_INCREMENT, IF NOT EXISTS, implicit rowid |
| DROP TABLE | IF EXISTS, cascades to indexes |
| CREATE INDEX / DROP INDEX | UNIQUE, IF NOT EXISTS, builds from existing data |
| ALTER TABLE ADD COLUMN | Type, NOT NULL, DEFAULT, backfills existing rows, idempotent |
| TRUNCATE | Clears table + indexes, refuses inside explicit tx |
| INSERT ... ON DUPLICATE KEY UPDATE | VALUES(col) / excluded.col references |
| INSERT IGNORE | Silently skips conflicts |
| MySQL dialect translation | ENGINE=, CHARSET=, display widths, LONGTEXT→TEXT, ENUM→TEXT, DATETIME→TEXT, prefix indexes, inline KEY definitions |
| Transactions | BEGIN/COMMIT/ROLLBACK, SAVEPOINT/RELEASE/ROLLBACK TO |

### 13.2 What's missing — included in this plan

| Statement | Difficulty | Notes |
|-----------|------------|-------|
| ALTER TABLE DROP COLUMN | Low | ColumnarStore designed for it — delete col file, flip catalog flag. Engine needs one branch. |
| ALTER TABLE RENAME COLUMN | Low | Catalog update only, no data movement. |
| ALTER TABLE MODIFY/CHANGE COLUMN | Medium | Type change requires value coercion scan. Width change is catalog-only. |
| RENAME TABLE | Low | Rename directory + catalog entry. |
| SHOW TABLES / DESCRIBE / SHOW COLUMNS | Low | Intercept before parser, return catalog data. MySQL clients send these on connect. |
| SHOW CREATE TABLE | Low | Reconstruct DDL from catalog schema. |
| CREATE DATABASE / DROP DATABASE / SHOW DATABASES | Low | Map to DatabaseManager. |
| INFORMATION_SCHEMA (TABLES, COLUMNS) | Medium | Virtual tables backed by catalog queries. ORMs need these. |
| SET / SELECT @@variable | Low | No-op shim for SET NAMES, SET character_set_*, SELECT @@version. MySQL drivers send these on connect. |

### 13.3 Not in scope

Views, triggers, stored procedures, foreign key enforcement. Complexity vs value doesn't justify it for the target workload.

## 14. Migration path

1. On first open after upgrade, detect v2 format (JSON column files) and migrate to v3 (CBOR pages). Read each JSON column file, split into 4096-value pages, CBOR-encode, write page directory. Delete JSON file after success. Same pattern as existing `_migrateLegacyTableStore()` in Engine.js.
2. Catalog bumps from v1 to v2: per-table storage format, MVCC metadata (minActiveTxId), replication state (lastReplicatedTxId, dbRootCid).
3. ColumnarStore API stays identical (get, set, delete, scan, all, count, flush, load). Engine.js changes are additive.
4. The `safecloud` bootstrap database migrates in place. Tenant databases migrate on first open.

## 15. File inventory

```
classes/Safecloud/DB/
  PageCodec.js         — NEW: CBOR encode/decode, dict encoding, RLE, zstd compress,
                          zone-map extraction, raw-int64 fast path
  BufferPool.js        — NEW: LRU page cache with per-page dirty bits, tx stamps,
                          streaming scan mode
  DeltaIndex.js        — NEW: in-memory WAL delta index for MVCC reads
                          Map<"table:key", [{txId, op, row}]>, snapshot filtering
  DatabaseManager.js   — NEW: multi-tenant database directory, open/create/drop/list,
                          per-key auth, grant verification, shared view registry
  DBServer.js          — NEW: MySQL server in the Safecloud Client — runs the full
                          SafeDB Engine locally, accepts PHP connections with local
                          token, fetches encrypted pages from Drops via Jets.get(),
                          decrypts with HKDF keys, writes encrypted pages via
                          Jets.put(), scopes connections by token config
  DBGrant.js           — NEW: OCP grant creation/verification for shared database views,
                          column/row filtering, delegated key wrapping/unwrapping,
                          materialized view tracking
  DBReplicator.js      — NEW: background replicator that uploads dirty pages to
                          Prolly tree after checkpoint — encrypt, CID, Jets.put(),
                          Merkle path update, root CID post to Streams
  ColumnarStore.js     — REWRITE: paged storage with PageCodec + BufferPool,
                          zone-map pruning, streaming scan, batch aggregation
  Engine.js            — UPDATE: MVCC snapshot reads via DeltaIndex overlay,
                          index-aware SELECT with zone-map pruning,
                          DDL: DROP/RENAME/MODIFY COLUMN, RENAME TABLE,
                          CREATE/DROP/SHOW DATABASES,
                          SHOW TABLES, DESCRIBE, SHOW CREATE TABLE,
                          INFORMATION_SCHEMA shim, SET/@@variable no-ops,
                          isolation level support
  Catalog.js           — UPDATE: v2 format with storage version, MVCC metadata,
                          replication state, dropColumn(), renameColumn(),
                          modifyColumn()
  WAL.js               — UPDATE: page-targeted replay, DeltaIndex population on
                          open, GC of old deltas after checkpoint, replication
                          hook (notify DBReplicator after checkpoint)
  MySQLServer.js       — UPDATE (Jet side, metadata only): minor — serves only
                          `safecloud` metadata DB for admin/debugging
  MySQLToSQLite.js     — UPDATE: MODIFY/CHANGE COLUMN translation
  index.js             — UPDATE: export new modules

classes/Safecloud/
  JetHeartbeat.js      — NEW: heartbeat send/receive over JetSwarm Noise connections,
                          failure detection (3 missed = dead), load + replication
                          lag reporting, dbRootCid propagation
  JetFailover.js       — NEW: automatic promotion sequence, Prolly tree DB pull
                          (diff-based — only changed pages), split-brain resolution,
                          read-only mode for deferred Jets, client redirect errors
  JetEpoch.js          — UPDATE: hook into JetFailover for automatic succession,
                          DB replication state in epoch messages

tests/
  safedb-paged.test.js       — page split, dirty tracking, partial flush, zone maps
  safedb-codec.test.js       — CBOR roundtrip, dict encoding, RLE, zstd, mixed types
  safedb-bufferpool.test.js  — LRU eviction, dirty flush, memory bounds, streaming scan
  safedb-mvcc.test.js        — snapshot isolation, dirty read prevention, write-write
                                conflict, concurrent reader+writer, GC
  safedb-migration.test.js   — v2→v3 migration, mixed-version catalog
  safedb-ddl.test.js         — DROP/RENAME/MODIFY COLUMN, RENAME TABLE, SHOW TABLES,
                                DESCRIBE, SHOW CREATE TABLE, INFORMATION_SCHEMA,
                                CREATE/DROP/SHOW DATABASES
  safedb-multitenant.test.js — database switching, per-tenant isolation, crypto auth,
                                per-tenant Prolly tree replication, key-scoped namespaces
  safedb-grants.test.js      — OCP grant creation/verification, shared view connection,
                                table-level + column-level key delegation, undecryptable
                                columns → error, delegated key unwrapping via ECIES,
                                grant expiry, revocation via key rotation, direct
                                Drops read (Jet never sees keys), write-through path
  safedb-replicator.test.js  — dirty page upload, encrypt/CID pipeline, Prolly tree
                                update, diff-based pull, dedup (unchanged pages
                                not re-uploaded)
  safedb-index.test.js       — index-aware SELECT, zone-map pruning
  safedb-failover.test.js    — heartbeat, failure detection, auto-promotion,
                                Prolly tree DB pull, split-brain tiebreak,
                                read-only standby, read replica queries
  safedb-bench.js            — v2 vs v3: single-row UPDATE, full-table aggregation,
                                cold start, memory at 100K rows, concurrent r/w,
                                failover recovery time
```

## 16. Work order

### Phase 1 — Storage engine (OLTP + OLAP)

1. **PageCodec.js** — CBOR encode/decode with dict/RLE modes, zstd compression, zone-map extraction. Pure functions, fully testable in isolation.
2. **BufferPool.js** — LRU page cache. get(pageNum), markDirty(pageNum), flushDirty(callback), evictClean(). No I/O — takes read/write callbacks.
3. **ColumnarStore.js rewrite** — Paged storage with PageCodec + BufferPool. Same API surface. Zone-map pruning on scan. Streaming aggregation path.
4. **Migration** — v2 JSON → v3 CBOR pages on first open.
5. **Tests:** safedb-paged, safedb-codec, safedb-bufferpool.

### Phase 2 — ACID isolation

6. **DeltaIndex.js** — In-memory WAL delta index for MVCC snapshot reads.
7. **WAL.js update** — DeltaIndex population on open, page-targeted replay, GC.
8. **Engine.js MVCC** — Snapshot acquisition, DeltaIndex overlay on reads, write-write conflict detection.
9. **Tests:** safedb-mvcc.

### Phase 3 — DDL + query

10. **Catalog.js v2** — New DDL methods, storage version, MVCC metadata.
11. **Engine.js DDL** — DROP/RENAME/MODIFY COLUMN, RENAME TABLE, SHOW/DESCRIBE, INFORMATION_SCHEMA, SET no-ops.
12. **Engine.js query** — Index-aware SELECT, zone-map pruning, batch aggregation.
13. **Tests:** safedb-ddl, safedb-index.

### Phase 4 — Multi-tenancy + cryptographic identity

14. **DatabaseManager.js** — Multi-tenant directory, per-key auth, public key → database authorization mapping, grant registry.
15. **DBServer.js** — MySQL server in the Safecloud Client. Runs the full SafeDB Engine locally. Accepts PHP connections with local token (mysql_native_password on 127.0.0.1). Fetches encrypted pages from Drops, decrypts locally. Writes encrypted pages via Jets.put(). Token scoping (databases, read/write level, QPS limit). Token file generation on startup (chmod 600). Multi-device write coordination (single-writer detection via Streams metadata).
16. **Tests:** safedb-multitenant, safedb-server (token auth, scope enforcement, PHP-compatible DSN, compromised-token-can't-escalate, encrypted page fetch/decrypt, Jet never sees plaintext).

### Phase 5 — Shared database views

17. **DBGrant.js** — OCP grant creation/verification for shared views. Table-level and column-level key delegation (ECIES to recipient public key). Grant expiry, revocation via key rotation.
18. **DBServer.js shared view support** — Register shared databases from accepted grants. Fetch shared pages from Drops, decrypt with delegated keys, serve locally. Write-through to owner's Client via Streams.
19. **Tests:** safedb-grants.

### Phase 6 — Prolly tree replication (Client → Drops)

20. **DBReplicator.js** — Background replicator in the Client: encrypt dirty pages with HKDF keys, upload via Jets.put(), update Prolly tree, post root CID to Streams metadata.
21. **Catalog.js replication state** — lastReplicatedTxId, dbRootCid.
22. **Tests:** safedb-replicator (encrypt/CID pipeline, Prolly tree update, dedup of unchanged pages, Jet never sees plaintext).

### Phase 7 — Jet swarm failover + Client recovery

23. **JetHeartbeat.js** — Heartbeat over Noise for Jet swarm (Streams and routing failover, not tenant DBs).
24. **JetFailover.js** — Auto-promotion for Jet swarm. Applies to `safecloud` metadata DB and chunk routing only.
25. **JetEpoch.js update** — Hook into JetFailover for automatic Jet succession.
26. **DBServer.js recovery** — Client-side database recovery from Prolly tree. Fetch latest root CID, diff against local cache, pull changed pages, decrypt, resume. Multi-device single-writer coordination.
27. **Tests:** safedb-failover (Jet swarm succession, Client recovery from Prolly tree, multi-device writer coordination, single-writer detection).

### Phase 8 — Benchmarks

28. **safedb-bench.js** — v2 vs v3: single-row UPDATE flush time, full-table aggregation, cold start, memory at 100K rows, concurrent read/write throughput, Prolly tree recovery time, encrypted page fetch latency, shared view query overhead.

## 17. Summary tables

### ACID after v2

| Property | v1 (current) | v2 |
|----------|-------------|-----|
| **Atomicity** | WAL commit is atomic (fdatasync). Cross-table atomicity via WAL replay on crash. | Same. |
| **Consistency** | PK, UNIQUE, NOT NULL enforced. | Same. |
| **Isolation** | None. Readers see in-flight writes. | MVCC snapshot isolation. Readers never block writers. Default REPEATABLE READ. |
| **Durability** | WAL fdatasync on commit. Column files flushed after. Crash replays from WAL. | Same locally on Client. Tenant DBs also replicated (encrypted) to Drops via Prolly tree. Recovery = pull from Drops + decrypt. |

### OLTP + OLAP after v2

| Capability | v1 | v2 |
|------------|----|----|
| Write amplification | Full column file rewrite | Single dirty page (~32KB) |
| Cold start | JSON.parse entire column | Load only touched pages |
| Point lookup | O(1) after full load | O(1) with buffer pool miss = 0.1ms local read |
| Full-table scan | O(n) in-memory | Streaming O(pageSize) memory, zone-map pruning |
| Aggregation | Row-at-a-time | Batch over page arrays, dict COUNT DISTINCT = O(1) |
| Compression | None | Dict + RLE + zstd |
| Concurrent reads | Block on X-locks | MVCC snapshots — zero blocking |
| Index utilization | Built but never consulted | Rule-based index selection |
| Multi-tenant | One database | Per-key isolation, CREATE/DROP/USE DATABASE, crypto auth |
| Sharing | N/A | OCP grants: share tables/columns via key delegation, MySQL DSN |
| Replication | None | Async/semi-sync to Drops via Prolly tree |
| Failover | Manual | Jets: auto heartbeat/promotion for Streams+routing. Client: recovery from Prolly tree on Drops |
| Encryption at rest | Plaintext local files | Tenant DBs encrypted on Drops (HKDF key tree). Jets never see plaintext. |
| Multi-device | N/A | Same keys on another device → pull from Drops → full local Engine. Single-writer coordination via Streams. |
| Shared views | N/A | Recipients decrypt shared tables/columns locally with delegated keys. Standard MySQL. |
