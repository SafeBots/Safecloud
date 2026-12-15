// Explicit host-supplied interfaces; none of these grants application access.
// No transport, identity, storage or finality is silently fabricated.
export function createHostPorts({ transport, storage, identity, commitments }) {
  const required = { transport: ['send', 'subscribe'], storage: ['put', 'get', 'has'],
    identity: ['sign', 'verify'], commitments: ['submit', 'get'] };
  const supplied = { transport, storage, identity, commitments };
  const ports = {};
  for (const [name, methods] of Object.entries(required)) {
    const host = supplied[name];
    if (!host) throw Error('Missing Intercloud host port: ' + name);
    const port = {};
    for (const method of methods) {
      if (typeof host[method] !== 'function') throw Error('Missing Intercloud host method: ' + name + '.' + method);
      port[method] = host[method].bind(host);
    }
    ports[name] = Object.freeze(port);
  }
  return Object.freeze(ports);
}
