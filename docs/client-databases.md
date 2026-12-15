# Private Client databases

Use this for a client-side database on an explicitly trusted Linux machine with Node 22.21.1 or the Linux Client executable and `/usr/bin/flock`. The browser desktop launcher on other platforms is a separate feature. Keep SQL on loopback. Standard PDO and MariaDB connections here use the local MySQL protocol without TLS. Remote installations need a separately authenticated channel and a trust policy for the machine.

## Run a real PHP checkout

Install PHP CLI, PDO MySQL and a MariaDB command-line client for the tests. From the repository root after `npm ci`, run the following in Bash. Keep the key backed up outside the tenant directory, ideally in a separate secure key store. This example uses a private temporary directory.

```sh
umask 077
work=$(mktemp -d)
dbclient() {
  local op="$1"
  shift
  node bin/client.js db "$op" --dir "$work/vault" --key-file "$work/vault.key" "$@"
}
dbclient init --name orders
dbclient issue --name orders --user checkout --role admin --token-file "$work/checkout.token" --ttl 600
node bin/client.js db serve --dir "$work/vault" --key-file "$work/vault.key" --port 13306 > "$work/ready.json" &
server=$!
while [ ! -s "$work/ready.json" ] && kill -0 "$server" 2>/dev/null; do sleep .1; done
php examples/safedb/orders.php 13306 checkout "$work/checkout.token"
kill -TERM "$server"
wait "$server"
dbclient revoke --user checkout
```

The example uses `admin` to create a table, a transaction with native prepared statements and a savepoint. Provision the schema separately and grant `write` for normal DML or `read` for queries. Reissuing to the same account invalidates the previous token and sessions. Use a fresh token path and restrict it to the PHP account. SQL authorization covers database IDs. Tenant alias reuse cannot transfer authority. The optional `--login-port 0` opens a separate local OCP challenge listener. See `tests/safedb/multitenant.test.cjs` for enrollment and challenge binding. Use `dbclient list` to inspect the local tenants. Stop serving before offline administration since the store has an exclusive writer.

## Publish, share and recover

Run `npm run test:db-replication` for a complete working example with ephemeral directories and ports. `tests/safedb/replication-live.cjs` launches two independent Clients, two storage Jets and two persistent Drops. The trusted loopback lab config enables `Safecloud.dbTrack.enabled` with a dedicated Drop on each Jet. Run `node bin/jet.js --storage-drop http://127.0.0.1:PORT DIR DROP_ID` for each assigned storage root. Do not enable free lab storage on a public node.

1. Each recipient initializes its own vault and runs `dbclient device`. Authenticate the returned public keys with the recipient before trusting them.
2. On the primary, `dbclient share --name orders --peers "$peers" --recipient reader.json --table purchases --columns id,amount --role update --packet view.packet >view.pin` creates an encrypted grant. The peers variable is a comma-separated list of the two Jet base URLs. Protect the pin independently and authenticate it to the reader. A pin supplied by the same untrusted source as a packet cannot establish identity or freshness.
3. The reader runs `dbclient receive --name totals --peers "$peers" --packet view.packet --pin view.pin` and issues a read-only token for `totals`. This materializes the allowed projection. It never copies the primary database encryption key. Use a separate materialized table for a row subset.
4. To change a value, pipe `{"row":{"id":1,"amount":1250},"patch":{"amount":1200}}` to `dbclient update --peers "$peers" --packet view.packet --pin view.pin --out change.packet`. The recipient signs and seals a write-through intent. Transfer the opaque packet to the primary and run `dbclient apply --name orders --peers "$peers" --packet change.packet`. A stale or replayed update fails. Publish a fresh snapshot and grant for subsequent edits.
5. On the primary, `dbclient unshare --name orders --peers "$peers" --grant GRANT_ID` rotates the key epoch. Reissue grants for the remaining readers. Expiry also forces rotation before future publication. No mechanism can erase already disclosed rows from a recipient.
6. Full recovery delegates the entire database key. Only use a fully trusted device. Run `dbclient replicate --name orders --peers "$peers" --recipient recovery-device.json --packet restore.packet >restore.pin`. On the authorized new Client run `dbclient restore --name restored --peers "$peers" --packet restore.packet --pin restore.pin` after independently authenticating the pin. Retain an offline backup independent of the storage operators.

## Durability and authority

Local SQL commits sync the WAL. `DBReplicator.publish()` checkpoints pages and waits for the entire authenticated tree to be retrievable at every configured store. `publish({mode:'async'})` returns local status and a separate `ready` promise. An outage before remote publication can lose changes since the last successful snapshot. Retry the stored pending publication. A signed pin authenticates a snapshot. It does not tell a new Client which of two signed snapshots is newer without independent trusted state.

For automatic writer fencing use `WriterAuthority` with `Intercloud/ProofLog` and a pinned four-member scope. See `tests/safedb/failover-live.cjs`. Three independent members must certify the writer decision. No number of missed heartbeats promotes a standby. If a partition interrupts the promotion, reopen with the last trusted head and retry the same signed claim. The journal first sends any missing public certificates to returning voters. They verify each step before preparing the next slot. A status reply cannot replace a vote, unlock a different claim or change the writer. The CLI transfer example uses authenticated pins without automatic promotion.

Encryption uses per-tenant and per-epoch domain separation, random AES-GCM nonces, authenticated reuse for unchanged objects, size classes and ciphertext CIDs. The storage operator can still observe timing, access patterns, object counts, padded lengths and repeated ciphertext. Resource budgets account for logical payloads and do not cap total operating-system memory. Recovery verifies the complete snapshot before activation. A projected share can read pages lazily. Linux filesystem durability assumes working sync, atomic rename and non-rollback storage.

## Reproduce

- `npm run test:safedb-v2` covers codec, WAL, DDL, budgets, migration, MVCC, SQL, sharing and recovery.
- `npm run test:client-mysql` runs real PHP, CLI and mysql2. Add `:native` after `npm run build:native` for the Linux executable.
- `npm run bench:safedb` measures legacy and paged writes, a mixed workload, two complete replicas, a projected share and a cold restore.
- `npm run verify:safedb-v2 -- --native` collects both source and packaged evidence. See the [specification](safedb-v2.md).
