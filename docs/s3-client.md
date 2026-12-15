# Local S3 object storage for a PHP checkout

The Client can expose a private, path-style S3 bucket to trusted applications on the same computer. It uses an encrypted SafeDB directory separate from SQL and separate, revocable signing credentials. An application receives a short-lived S3 credential scoped to a prefix. It never needs the bucket encryption key. Use `npm run test:checkout` for a temporary checkout with PHP, PDO MySQL and the official AWS SDK for JavaScript. Use `npm run test:checkout:native` after `npm run build:native`.

The example assumes a trusted local OS and no proxy. Do not make either port public. SigV4 authenticates an S3 request. It provides neither a private transport nor evidence about the server. For remote private processing, keep both services and the PHP process inside the trusted environment and secure the application channel as described in [provider trust](provider-trust.md).

## Run the example

Use Bash in the repository root with dependencies installed, PHP CLI with PDO MySQL and `allow_url_fopen` enabled. Pick unused ports. The commands below create fresh keys and an example purchase in a private temporary directory.

```bash
set -eu
umask 077
work=$(mktemp -d)
dbclient() {
  local op="$1"
  shift
  node bin/client.js db "$op" --dir "$work/orders" --key-file "$work/orders.key" "$@"
}
objects() {
  local op="$1"
  shift
  node bin/client.js s3 "$op" --dir "$work/objects" --key-file "$work/objects.key" --bucket receipts "$@"
}
dbclient init --name orders
dbclient issue --name orders --user checkout --role admin --token-file "$work/checkout"
dbclient issue --name orders --user receipt --role read --token-file "$work/reader"
objects init
objects issue --role write --ttl 600 --prefix checkout/ --access-file "$work/receipt.json"
node bin/client.js db serve --dir "$work/orders" --key-file "$work/orders.key" --port 13306 >"$work/sql.ready" &
sqlpid=$!
node bin/client.js s3 serve --dir "$work/objects" --key-file "$work/objects.key" --bucket receipts --port 19330 >"$work/objects.ready" &
s3pid=$!
trap 'kill -TERM "$sqlpid" "$s3pid" 2>/dev/null || true' EXIT
while [ ! -s "$work/sql.ready" ] || [ ! -s "$work/objects.ready" ]; do
  kill -0 "$sqlpid" "$s3pid"
  sleep .1
done
php examples/safedb/orders.php 13306 checkout "$work/checkout"
php examples/safedb/receipt.php 13306 receipt "$work/reader" 19330 "$work/receipt.json" 1
kill -TERM "$sqlpid" "$s3pid"
wait "$sqlpid"
wait "$s3pid"
trap - EXIT
objects revoke --id "$(node -p 'require(process.argv[1]).accessKeyId' "$work/receipt.json")"
dbclient revoke --user checkout
dbclient revoke --user receipt
```

The [orders script](../examples/safedb/orders.php) creates the table and commits order 1. The [receipt script](../examples/safedb/receipt.php) uses a read-only SQL account. It signs an HTTP PUT and GET with SigV4, then compares the exact bytes. Receipt names derive from the committed order content. A retry of an unchanged order uses the same key. If the object service is unavailable, retry the receipt separately. The SQL commit and object write are independent transactions.

## Use an existing S3 library

Run this snippet in a private Node process while the local object service is running. Set `RECEIPT_FILE` to the path of the scoped access file. The access file contains a signing secret. Restrict file permissions and never embed it in a web application. A local secret and its credentials belong to the private Client. Real AWS account credentials are unnecessary.

```js
const fs = require('node:fs');
const {S3Client, ListObjectsV2Command} = require('@aws-sdk/client-s3');
const grant = JSON.parse(fs.readFileSync(process.env.RECEIPT_FILE));
const s3 = new S3Client({
  endpoint: 'http://127.0.0.1:19330',
  credentials: grant, region: grant.region, forcePathStyle: true
});
s3.send(new ListObjectsV2Command({Bucket: grant.bucket, Prefix: grant.prefix}))
  .then(page => console.log(page.Contents))
  .finally(() => s3.destroy());
```

This profile implements GET, HEAD, PUT, DELETE and paginated ListObjectsV2 for one private bucket per process. Use a regular byte buffer and a signed payload hash. The region is `us-east-1`. Read grants can list and retrieve within their prefix. Write grants add PUT and DELETE. Pass a prefix ending in a slash. Omitting the prefix grants the whole bucket. Expiry is checked on every request and the clock tolerance is 120 seconds. Stop the service for offline issuance or revocation.

Limits include 256 KiB per object, 1,024 objects, 32 MiB of live content per bucket, a 320-byte normalized key and 2,048 recent write receipts. Keys have no empty, dot or parent segments. There is no multipart upload, unsigned payload, presigned URL, conditional or range request, public ACL, bucket administration over HTTP, automatic remote replication or third-party cloud connection. ETags are opaque SHA-256 values. The [separate S3 backend](storage-backends.md) allows a Drop operator to use S3-compatible storage for opaque data. An external R2 or AWS account was not used for this integration.
