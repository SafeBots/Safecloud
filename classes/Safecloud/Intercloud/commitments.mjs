// Recovered from verified Turn 16 esbuild output; original source formatting unavailable.
import {Action,Activity,Crypto as Crypto_default,Hash as Hash_default} from '../../../upstream/intercloud/src/index.js';
import {Watcher} from '../../../upstream/intercloud/src/Watcher.js';
import {FORMAT,isNonce,nonce,pin} from './pilot.mjs';

function canonical(json) {
  if (typeof json !== "string" || new TextEncoder().encode(json).length > MAX_JSON) throw Error("Invalid opening JSON");
  const text = Hash_default.canonicalize(JSON.parse(json));
  if (new TextEncoder().encode(text).length > MAX_JSON) throw Error("Opening too large");
  return text;
}
function hide(activity, salt, json) {
  if (!digest2(activity) || !isNonce(salt)) throw Error("Invalid commitment opening");
  return Hash_default.hash(["safecloud-hiding-commitment-v1", activity, salt, canonical(json)]);
}
function commitJSON(activity, json) {
  const salt = nonce(), text = canonical(json);
  return { commitment: hide(activity, salt, text), opening: { salt, json: text } };
}
function verifyOpening(activity, commitment, opening) {
  try {
    return exact2(opening, ["salt", "json"]) && digest2(commitment) && hide(activity, opening.salt, opening.json) === commitment;
  } catch (_) {
    return false;
  }
}
function bodyOK(b) {
  return exact2(b, ["protocol", "activity", "author", "sequence", "previous", "commitment"]) && b.protocol === PROTOCOL2 && digest2(b.activity) && digest2(b.author) && Number.isSafeInteger(b.sequence) && b.sequence >= 1 && b.sequence <= MAX_RECORDS && (b.sequence === 1 ? b.previous === null : digest2(b.previous)) && digest2(b.commitment);
}
async function createAuthor(seed = Crypto_default.generateSecret(32)) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw Error("Invalid author seed");
  const kp = await Crypto_default.deriveKeypair(seed, FORMAT), publicKey = hex2(kp.publicKey), id3 = pin(publicKey).id;
  let closed = false;
  return Object.freeze({ id: id3, publicKey, close() {
    closed = true;
    kp.privateKey.fill(0);
  }, async sign(input) {
    if (closed || !exact2(input, ["activity", "sequence", "previous", "commitment"])) throw Error("Invalid commitment input");
    const body = { protocol: PROTOCOL2, author: id3, ...input };
    if (!bodyOK(body)) throw Error("Invalid commitment body");
    const signature2 = Array.from(await Crypto_default.sign(message2(body), kp.privateKey, FORMAT));
    if (closed) throw Error("Author closed");
    return { body, signature: signature2 };
  } });
}
async function verifyRecord(record, authorKey) {
  try {
    const p = pin(authorKey);
    return exact2(record, ["body", "signature"]) && bodyOK(record.body) && record.body.author === p.id && sig(record.signature) && await Crypto_default.verify(message2(record.body), new Uint8Array(record.signature), p.key, FORMAT);
  } catch (_) {
    return false;
  }
}
function createProjection(activityId, authorKey) {
  if (!digest2(activityId)) throw Error("Opaque Activity ID required");
  pin(authorKey);
  const activity = new Activity({ id: activityId, initialState: { protocol: PROTOCOL2, sequence: 0, commitment: null }, reducer: (_, action) => ({ protocol: PROTOCOL2, sequence: action.payload.body.sequence, commitment: action.payload.body.commitment }) });
  const records = [];
  let busy = false;
  const head = () => ({ activity: activityId, sequence: records.length + 1, previous: activity.headHash });
  async function append(record) {
    if (busy) throw Error("Projection busy");
    busy = true;
    try {
      const r = structuredClone(record);
      if (!await verifyRecord(r, authorKey) || r.body.activity !== activityId || r.body.sequence !== records.length + 1 || r.body.previous !== activity.headHash || records.length >= MAX_RECORDS) throw Error("Unverified or out-of-order commitment");
      const a = new Action({ type: PROTOCOL2, payload: r, prev: r.body.previous, ts: r.body.sequence, nonce: new Uint8Array(16) });
      if (!activity.append(a).success) throw Error("Canonical append failed");
      records.push(r);
      return activity.headHash;
    } finally {
      busy = false;
    }
  }
  async function attest(seed) {
    if (busy || !records.length || !(seed instanceof Uint8Array) || seed.length !== 32) throw Error("Projection unavailable");
    busy = true;
    let kp;
    try {
      kp = await Crypto_default.deriveKeypair(seed, FORMAT);
      const publicKey = hex2(kp.publicKey), watcher = new Watcher({ id: pin(publicKey).id, secret: kp.privateKey, publicKey: kp.publicKey, format: FORMAT });
      return { publicKey, attestation: await watcher.attest(activity) };
    } finally {
      kp?.privateKey.fill(0);
      busy = false;
    }
  }
  async function verifyWitness(a, key) {
    try {
      const p = pin(key), k = a?.knowledgeChain;
      if (!records.length || !exact2(a, ["watcherId", "activityId", "headHash", "headIndex", "stateHash", "timestamp", "nonce", "lamportTime", "knowledgeChain", "signature"]) || a.watcherId !== p.id || a.activityId !== activityId || a.headHash !== activity.headHash || a.headIndex !== activity.headIndex || a.stateHash !== Hash_default.hash(activity.state) || !Number.isSafeInteger(a.timestamp) || a.timestamp <= 0 || typeof a.nonce !== "string" || !/^sha256:[a-f0-9]{9}$/.test(a.nonce) || !Number.isSafeInteger(a.lamportTime) || a.lamportTime < 1 || !exact2(k, ["finalHash", "sequence", "linksCount"]) || k.finalHash !== a.headHash || k.sequence !== a.headIndex || k.linksCount !== 0 || !exact2(a.signature, ["algorithm", "bytes"]) || a.signature.algorithm !== FORMAT || !sig(a.signature.bytes)) return false;
      const { signature: signature2, ...body } = a;
      return await Crypto_default.verify(message2(body), new Uint8Array(signature2.bytes), p.key, FORMAT);
    } catch (_) {
      return false;
    }
  }
  return Object.freeze({ head, append, attest, verifyWitness, records: () => structuredClone(records), state: () => structuredClone(activity.state) });
}
async function restoreProjection(activityId, authorKey, records) {
  if (!Array.isArray(records) || records.length > MAX_RECORDS) throw Error("Invalid commitment history");
  const p = createProjection(activityId, authorKey);
  for (const r of records) await p.append(r);
  return p;
}
var PROTOCOL2, MAX_RECORDS, MAX_JSON, digest2, exact2, message2, sig, hex2, newActivityId;
PROTOCOL2 = "safecloud-opaque-activity-v1";
MAX_RECORDS = 256;
MAX_JSON = 65536;
digest2 = (s) => typeof s === "string" && /^sha256:[a-f0-9]{64}$/.test(s);
exact2 = (o, keys) => !!o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
message2 = (x) => new TextEncoder().encode(Hash_default.canonicalize(x));
sig = (s) => Array.isArray(s) && s.length === 3309 && s.every((x) => Number.isInteger(x) && x >= 0 && x <= 255);
hex2 = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
newActivityId = () => "sha256:" + nonce();
export { commitJSON, createAuthor, createProjection, newActivityId, restoreProjection, verifyOpening, verifyRecord };
