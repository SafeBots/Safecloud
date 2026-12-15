// Recovered from verified Turn 16 esbuild output; original source formatting unavailable.
import {Action,Activity,Crypto as Crypto_default,Hash as Hash_default} from '../../../upstream/intercloud/src/index.js';
import {Watcher} from '../../../upstream/intercloud/src/Watcher.js';

function pin(key) {
  if (typeof key !== "string" || !/^[a-f0-9]{3904}$/.test(key)) throw Error("Invalid ML-DSA-65 public key pin");
  return { id: Hash_default.hash(unhex(key)), key: unhex(key) };
}
function probe() {
  const a = new Activity({ id: PROTOCOL, initialState: { protocol: PROTOCOL }, reducer: (state) => state });
  const r = a.append(new Action({ type: "public-probe", payload: { protocol: PROTOCOL }, ts: 1, nonce: new Uint8Array(16) }));
  if (!r.success) throw Error("Canonical probe failed");
  return a;
}
async function createPilot(seed = Crypto_default.generateSecret(32)) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw Error("Invalid pilot seed");
  const kp = await Crypto_default.deriveKeypair(seed, FORMAT), publicKey = hex(kp.publicKey), id3 = pin(publicKey).id;
  const watcher = new Watcher({ id: id3, secret: kp.privateKey, publicKey: kp.publicKey, format: FORMAT });
  const activity = probe();
  let closed = false, busy = false;
  async function signed3(body) {
    if (closed || busy) throw Error("Pilot unavailable");
    busy = true;
    try {
      const signature2 = Array.from(await Crypto_default.sign(message(body), kp.privateKey, FORMAT));
      if (closed) throw Error("Pilot stopped");
      return { body, signature: signature2 };
    } finally {
      busy = false;
    }
  }
  return Object.freeze({ id: id3, publicKey, async knowledgeRequest(receiver, boot, challenge) {
    const body = { protocol: KNOWLEDGE_REQUEST, sender: id3, receiver, boot, challenge, at: Date.now() };
    if (!knowledgeRequestBody(body)) throw Error("Invalid knowledge request");
    return signed3(body);
  }, async knowledgeResponse(request, windows) {
    const body = { protocol: KNOWLEDGE_RESPONSE, sender: id3, receiver: request.sender, boot: request.boot, challenge: request.challenge, at: Date.now(), windows };
    if (!knowledgeResponseBody(body)) throw Error("Invalid knowledge response");
    return signed3(body);
  }, close() {
    closed = true;
    kp.privateKey.fill(0);
  }, async receipt(observation, previous, sequence) {
    const body = { protocol: RECEIPT, receiver: id3, observation, previous, sequence };
    if (closed || busy || !receiptBody(body)) throw Error("Invalid receipt");
    busy = true;
    try {
      const signature2 = Array.from(await Crypto_default.sign(message(body), kp.privateKey, FORMAT));
      if (closed) throw Error("Pilot stopped");
      return { body, signature: signature2 };
    } finally {
      busy = false;
    }
  }, async observe(challenge, audience, boot) {
    if (closed || busy || !isNonce(challenge) || !(audience === "verifier" || digest(audience)) || !isNonce(boot)) throw Error("Pilot unavailable or invalid challenge");
    busy = true;
    try {
      const attestation = await watcher.attest(activity);
      const body = { protocol: PROTOCOL, challenge, audience, boot, attestation };
      const signature2 = Array.from(await Crypto_default.sign(message(body), kp.privateKey, FORMAT));
      if (closed) throw Error("Pilot stopped");
      return { ...body, signature: signature2 };
    } finally {
      busy = false;
    }
  } });
}
async function verify2(o, publicKey, challenge, audience, boot, historical) {
  try {
    const p = pin(publicKey), a = o?.attestation, activity = probe();
    if (!exact(o, "protocol,challenge,audience,boot,attestation,signature") || o.protocol !== PROTOCOL || !isNonce(challenge) || o.challenge !== challenge || o.audience !== audience || !(audience === "verifier" || digest(audience)) || !isNonce(boot) || o.boot !== boot || !bytes(o.signature, 3309)) return false;
    if (!exact(a, "watcherId,activityId,headHash,headIndex,stateHash,timestamp,nonce,lamportTime,knowledgeChain,signature") || a.watcherId !== p.id || a.activityId !== PROTOCOL || a.headHash !== activity.headHash || a.headIndex !== activity.headIndex || a.stateHash !== Hash_default.hash(activity.state) || !(historical ? Number.isSafeInteger(a.timestamp) && a.timestamp > 0 : fresh(a.timestamp)) || typeof a.nonce !== "string" || !/^[a-f0-9]{9}$/.test(a.nonce.slice(7)) || !a.nonce.startsWith("sha256:") || !Number.isSafeInteger(a.lamportTime) || a.lamportTime < 1) return false;
    const k = a.knowledgeChain;
    if (!exact(k, "finalHash,sequence,linksCount") || k.finalHash !== a.headHash || k.sequence !== a.headIndex || k.linksCount !== 0) return false;
    if (!exact(a.signature, "algorithm,bytes") || a.signature.algorithm !== FORMAT || !bytes(a.signature.bytes, 3309)) return false;
    const { signature: signature2, ...body } = o, { signature: inner, ...data } = a;
    return await Crypto_default.verify(message(body), new Uint8Array(signature2), p.key, FORMAT) && await Crypto_default.verify(message(data), new Uint8Array(inner.bytes), p.key, FORMAT);
  } catch (_) {
    return false;
  }
}
function receiptBody(b) {
  return exact(b, "protocol,receiver,observation,previous,sequence") && b.protocol === RECEIPT && digest(b.receiver) && digest(b.observation) && (b.previous === null || digest(b.previous)) && Number.isSafeInteger(b.sequence) && b.sequence >= 1 && b.sequence <= 4 && b.sequence === 1 === (b.previous === null);
}
async function verifyReceipt(r, key) {
  try {
    const p = pin(key);
    return exact(r, "body,signature") && receiptBody(r.body) && r.body.receiver === p.id && bytes(r.signature, 3309) && await Crypto_default.verify(message(r.body), new Uint8Array(r.signature), p.key, FORMAT);
  } catch (_) {
    return false;
  }
}
function knowledgeRequestBody(b) {
  return exact(b, "protocol,sender,receiver,boot,challenge,at") && b.protocol === KNOWLEDGE_REQUEST && digest(b.sender) && digest(b.receiver) && b.sender !== b.receiver && isNonce(b.boot) && isNonce(b.challenge) && fresh(b.at);
}
function knowledgeResponseBody(b) {
  return exact(b, "protocol,sender,receiver,boot,challenge,at,windows") && b.protocol === KNOWLEDGE_RESPONSE && digest(b.sender) && digest(b.receiver) && b.sender !== b.receiver && isNonce(b.boot) && isNonce(b.challenge) && fresh(b.at) && Array.isArray(b.windows) && b.windows.length <= 2 && b.windows.every((w) => exact(w, "observer,peer,entries") && digest(w.observer) && digest(w.peer) && w.observer !== w.peer && Array.isArray(w.entries) && w.entries.length > 0 && w.entries.length <= 4) && new TextEncoder().encode(JSON.stringify(b)).length < MAX_KNOWLEDGE - 16384;
}
async function verifySigned(envelope, key, bodyCheck) {
  try {
    const p = pin(key);
    return exact(envelope, "body,signature") && bodyCheck(envelope.body) && envelope.body.sender === p.id && bytes(envelope.signature, 3309) && await Crypto_default.verify(message(envelope.body), new Uint8Array(envelope.signature), p.key, FORMAT);
  } catch (_) {
    return false;
  }
}
async function verifyKnowledgeRequest(r, key, receiver, boot) {
  return await verifySigned(r, key, knowledgeRequestBody) && r.body.receiver === receiver && r.body.boot === boot;
}
async function verifyKnowledgeResponse(r, key, request) {
  return await verifySigned(r, key, knowledgeResponseBody) && r.body.sender === request.receiver && r.body.receiver === request.sender && r.body.boot === request.boot && r.body.challenge === request.challenge;
}
async function contactKnowledge(url, publicKey, { pilot, boot, signal }) {
  const p = pin(publicKey), request = await pilot.knowledgeRequest(p.id, boot, nonce());
  const response = await readWire(await fetch(url + "/intercloud/evidence", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request), cache: "no-store", credentials: "omit", redirect: "error", signal }), MAX_KNOWLEDGE);
  if (!await verifyKnowledgeResponse(response, publicKey, request.body)) throw Error("Unverified knowledge response");
  return response.body.windows;
}
async function readWire(response, limit = MAX_WIRE) {
  if (!response.ok || !response.body || Number(response.headers.get("content-length") || 0) > limit) {
    await response.body?.cancel().catch(() => {
    });
    throw Error("Observation unavailable");
  }
  const reader = response.body.getReader();
  let n = 0, parts = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > limit) throw Error("Observation too large");
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {
    });
  }
  const all2 = new Uint8Array(n);
  let offset = 0;
  for (const b of parts) {
    all2.set(b, offset);
    offset += b.length;
  }
  return JSON.parse(new TextDecoder().decode(all2));
}
async function contact(url, publicKey, { pilot, signal } = {}) {
  const p = pin(publicKey), challenge = nonce(), audience = pilot ? pilot.id : "verifier";
  const status = await readWire(await fetch(url + "/intercloud", { cache: "no-store", credentials: "omit", redirect: "error", signal }));
  if (status.state !== "running" || status.identity !== p.id || !isNonce(status.boot)) throw Error("Pinned peer unavailable");
  const boot = status.boot;
  const body = pilot ? await pilot.observe(challenge, p.id, boot) : null;
  const endpoint = url + "/intercloud/observation" + (pilot ? "" : "?challenge=" + challenge);
  const response = await fetch(endpoint, { method: pilot ? "POST" : "GET", headers: pilot ? { "Content-Type": "application/json" } : void 0, body: pilot ? JSON.stringify(body) : void 0, cache: "no-store", credentials: "omit", redirect: "error", signal });
  const observation = await readWire(response);
  if (!await verifyObservation(observation, publicKey, challenge, audience, boot)) throw Error("Unverified observation");
  return { id: p.id, verifiedAt: Date.now(), observation, boot };
}
var FORMAT, PROTOCOL, MAX_WIRE, TTL, hex, unhex, exact, digest, bytes, fresh, nonce, isNonce, message, verifyObservation, verifyHistorical, evidenceHash, RECEIPT, KNOWLEDGE_REQUEST, KNOWLEDGE_RESPONSE, MAX_KNOWLEDGE;
FORMAT = "ML-DSA-65";
PROTOCOL = "safecloud-intercloud-public-probe-v1";
MAX_WIRE = 65536;
TTL = 3e4;
hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
unhex = (s) => Uint8Array.from(s.match(/../g), (x) => parseInt(x, 16));
exact = (o, keys) => !!o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length === keys.split(",").length && keys.split(",").every((k) => Object.hasOwn(o, k));
digest = (s) => typeof s === "string" && /^sha256:[a-f0-9]{64}$/.test(s);
bytes = (a, n) => Array.isArray(a) && a.length === n && a.every((x) => Number.isInteger(x) && x >= 0 && x <= 255);
fresh = (t) => Number.isSafeInteger(t) && Math.abs(Date.now() - t) <= TTL;
nonce = () => hex(Crypto_default.generateSecret(32));
isNonce = (s) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
message = (x) => new TextEncoder().encode(Hash_default.canonicalize(x));
verifyObservation = (o, key, challenge, audience, boot) => verify2(o, key, challenge, audience, boot, false);
verifyHistorical = (o, key) => verify2(o, key, o?.challenge, o?.audience, o?.boot, true);
evidenceHash = (o) => Hash_default.hash(o);
RECEIPT = "safecloud-public-probe-receipt-v1";
KNOWLEDGE_REQUEST = "safecloud-knowledge-request-v1";
KNOWLEDGE_RESPONSE = "safecloud-knowledge-response-v1";
MAX_KNOWLEDGE = 512 * 1024;
export { FORMAT, MAX_KNOWLEDGE, MAX_WIRE, PROTOCOL, TTL, contact, contactKnowledge, createPilot, evidenceHash, isNonce, nonce, pin, readWire, verifyHistorical, verifyKnowledgeRequest, verifyKnowledgeResponse, verifyObservation, verifyReceipt };
