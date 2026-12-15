# Scheduled operations and authenticated results

Run `node --test tests/activities/effects.test.cjs` for a complete [dispatch example](../examples/activities/dispatch) with two separate encrypted SafeDB stores and a loopback TLS 1.3 service. It commits a ticket, loses the reply, restarts, retries and checks there is exactly one ticket. A second order is refused. Replay then runs with the server shut down.

The host approves an immutable route when deploying the package. The `send` method emits a symbolic channel and the order number. Only that method can use the route.

```js
const post = {
  kind: 'effect', from: ['send'], target: 'postal', method: 'send',
  key: postalEd25519, package: postalProfileDigest, delay: 2, ttl: 60,
  confirm: 'accepted', compensate: 'cancel'
}
const policy = host.deploy({...spec, routes: {post}}, ordersDB, {create: true})
const dispatcher = new Effects.Dispatcher(policy, {
  post: {endpoint: 'https://post.example.org', tlsKey: pinnedSpki}
})
const stop = dispatcher.start(host, {interval: 1000, limit: 8})
// On shutdown await stop() before closing the host or database.
```

* The host pins one HTTPS origin and certificate public key per channel. Only POST to `/safecloud/effects` is supported. A private CA can be supplied via `certificate`. No caller-supplied URLs, methods, headers or redirects. An approved API sees its payload. For private deployments explicitly approve the fields that may leave the Client.
* `delay` (default zero) and `ttl` are whole seconds from the signed commit time. The dispatcher uses signed validity bounds and persisted due times. Retries back off to five minutes. This is a durable delayed operation, with no guarantee of precise dispatch time. Both parties need reliable clocks.
* A cooperating service uses `new Effects.Service({db, signer, target, program, sources, methods})` and `service.http(req, res)` on its TLS server. It checks source key, source package and method, channel, recipient, operation, target profile, validity and payload digest. Use synchronous handlers that validate their exact business inputs and atomically commit only to this database. Return `{verdict: 'applied', data: {...}}` or refuse without mutating state. Maximum payload and result sizes are 4 and 8 KiB.
* A signed response binds the request hash, event identifier, verdict, revision and returned data. Timeout and transport failures never trigger a refund. A lost response can be retrieved with the identical signed packet even after expiration. The service retains its receipt and returns a signed `expired` response if the first arrival was too late. If an independent upstream performs the actual operation, it must durably deduplicate the event identifier there. No generic exactly-once promise spans two independent systems.
* The callback or compensation transition and delivery marker commit together. Replay verifies the original signed response and recomputes the transitions without a network request. This verifies what an approved source said. Its business accuracy remains a source trust assumption. Configure callback methods only as internal routes, exclude them from user grants and keep them total over the service's response schema.
