# Run an application in the browser

The counter is a complete signed SafeScript application. Use a trusted Linux Client on your own machine. These commands work in the source checkout after installing dependencies and running `npm run build:runtime` and `npm run build:intercloud`. The distributed Linux Client also accepts `app` commands.

```sh
umask 077
app_home=$(mktemp -d)
appctl() {
  local op="$1"
  shift
  node bin/client.js app "$op" --dir "$app_home/counter" --key-file "$app_home/owner.key" "$@"
}
appctl init --source examples/activities/counter --activity kitchen --type counter --actor alice --methods add
appctl open --actor alice
```

The first launch issues a five-minute single-use invitation to the browser. The browser creates its own non-exportable signing key and a local AES-GCM cache key. Its default grant lasts one hour. The Client stores a signed deployment approval and revocable device grants in encrypted storage. The two listening ports are stable across restarts. Stop with Ctrl+C, inspect with `appctl inspect` and use `appctl open` to resume. A new profile or expired grant needs `appctl open --actor alice`. Grant revocation uses `appctl revoke --grant ID` while the service is stopped. Back up the owner key and directory separately.

For unattended local use, run `appctl serve --actor alice --invite-file "$app_home/first-link"`. Open that private link in a browser on the same machine. Never publish a pairing link, token, app home or owner key. A device sees only explicitly allowed methods and its current read/subscribe capabilities. Same-origin scripts can act through keys even though they cannot export private key bytes. Review frontend code and asset CIDs before granting access.

The app site and API run on separate loopback origins. Each application needs its own dedicated origins. The frontend serves only pinned assets and the built-in SDK. The API accepts the exact site Origin and Host. It rejects forwarded headers and grants no browser administration access. Socket admission, delivery and periodic sweeps repeat authorization. A notification is a hint to re-read and verify state.

## Application client

```js
const client = await SafecloudActivity.connect();
const snapshot = await client.read();
const result = await client.invoke('add', {delta: 1}, snapshot.version);
const stop = await client.subscribe(async head => {
  const next = await client.read();
  console.log(next.version, next.state.count);
});
```

Use `/_safe/socket.io.js` and `/_safe/client.js` on the isolated site. An already open app can enqueue a change with `await client.queue('add', {delta: 1})`. `flush()` sends the original requests in order and removes only acknowledged entries. `pending()` lists queued intent metadata. A conflict or an expired five-minute intent stops synchronization. Review pending edits before calling `discard()`. `cached()` reads an encrypted local copy. The cached snapshot is historical. The app verifies each live read, request-bound reply and signed commit identity. Independent business-rule validation requires [replay](activities.md). The service must be running to load a new browser page.

## Publish and mirror

Enable `Safecloud.packageStore.enabled` on an opted-in Jet. Anyone with a signing key can publish in their own namespace on that instance within its configured limits. The API serves inert JSON with read-only cross-origin access. A publication never grants execution. The operator controls availability and may refuse service. There is no central store or global uniqueness assumption.

```sh
peer=http://127.0.0.1:8080
node bin/client.js app build --source examples/activities/counter
node bin/client.js app publish --peer "$peer" --source examples/activities/counter --key-file "$app_home/publisher.key"
node bin/client.js app discover --peers "$peer" --app counter
```

Authenticate the publisher key and immutable CID over an independent channel. With these values in `publisher` and `cid` run the following commands.

```sh
node bin/client.js app fetch --peers "$peer" --publisher "$publisher" --cid "$cid" --out "$app_home/counter.json"
node bin/client.js app init --dir "$app_home/verified" --key-file "$app_home/verified.key" \
  --source "$app_home/counter.json" --publisher "$publisher" --cid "$cid" \
  --activity verified --type counter --actor alice --methods add
```

The publisher signature binds the name, version, predecessor and manifest CID. A client verifies every referenced object and rejects conflicting publisher versions across responding peers. Pin a minimum version where freshness matters. A signed Jet directory can supply discovery origins after separate verification of its registrar key and expiry. An untrusted or isolated directory cannot establish a globally latest version. `Distribution.mirror(source, destination)` copies original signed statements and verified packages to a second independent peer.

The Jet executable supports the same `app` subcommands for explicitly approved public apps. It uses the public replay policy and a separate application service. Drops have no generic application command. The examples and default network listeners are for controlled local machines. They do not configure public DNS, TLS or a hosting account.

See [the two-profile browser test](../tests/activities/browser.cjs), [mirror and directory test](../tests/activities/publish-live.cjs) and [the counter UI](../examples/activities/counter/).
