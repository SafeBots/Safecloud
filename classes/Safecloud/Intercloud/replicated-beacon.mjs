// Recovered from verified Turn 16 esbuild output; original source formatting unavailable.
import {ml_kem1024} from '@noble/post-quantum/ml-kem.js';
import {ml_dsa65 as ml_dsa652} from '@noble/post-quantum/ml-dsa.js';
import {sha256 as sha2563,sha512 as sha5123} from '@noble/hashes/sha2.js';
import {gcm} from '@noble/ciphers/aes.js';
import {Hash as Hash_default} from '../../../upstream/intercloud/src/index.js';
import {pin} from './pilot.mjs';

function subsets(n, f, start = 0, list = [], out = []) {
  if (!f) out.push(list);
  else for (let i = start; i <= n - f; i++) subsets(n, f - 1, i + 1, [...list, i], out);
  return out;
}
function context(c) {
  check(exact3(c, ["network", "epoch", "previousSeed", "freezeAt", "revealAt", "faults", "churn", "dealerFaults", "custodians", "dealers", "watchers"]) && typeof c.network === "string" && /^[a-z0-9-]{1,64}$/.test(c.network) && Number.isSafeInteger(c.epoch) && c.epoch >= 2 && bytes2(c.previousSeed, 32), "Invalid replicated context");
  check(Number.isSafeInteger(c.freezeAt) && c.freezeAt > 0 && Number.isSafeInteger(c.revealAt) && c.revealAt - c.freezeAt >= 1e3, "Invalid reveal schedule");
  const n = c.custodians?.length, f = c.faults, h = c.churn, q = quorum(n);
  check(Array.isArray(c.custodians) && n >= 4 && n <= 10 && Number.isInteger(f) && f >= 1 && f <= 3 && Number.isInteger(h) && h >= 0 && n - f - h >= q && q - 2 * f - h >= 1, "Unsupported fault/churn bound");
  let last = "";
  for (const m of c.custodians) {
    check(exact3(m, ["id", "publicKey", "kemKey"]) && pin(m.publicKey).id === m.id && m.id > last && bytes2(m.kemKey, 1568), "Invalid custodian");
    last = m.id;
  }
  check(new Set(c.custodians.map((m) => m.kemKey)).size === n, "Duplicate KEM key");
  check(Array.isArray(c.dealers) && c.dealers.length >= 2 && c.dealers.length <= 16 && Number.isInteger(c.dealerFaults) && c.dealerFaults >= 0 && c.dealers.length >= 2 * c.dealerFaults + 1, "Invalid dealer bound");
  last = "";
  for (const k of c.dealers) {
    const id3 = pin(k).id;
    check(id3 > last, "Duplicate/unordered dealer");
    last = id3;
  }
  check(Array.isArray(c.watchers) && c.watchers.length >= 4 && c.watchers.length <= 32, "Invalid watcher snapshot");
  last = "";
  for (const m of c.watchers) {
    check(exact3(m, ["id", "publicKey"]) && pin(m.publicKey).id === m.id && m.id > last, "Invalid watcher member");
    last = m.id;
  }
  return {
    id: H(["context", c]),
    n,
    f,
    h,
    q,
    exclusions: subsets(n, f)
  };
}
function custodyKey() {
  const k = ml_kem1024.keygen();
  return {
    publicKey: hex3(k.publicKey),
    secretKey: k.secretKey
  };
}
function checkKey(c, id3, key) {
  check(key instanceof Uint8Array && hex3(ml_kem1024.getPublicKey(key)) === c.custodians[member(c, id3)].kemKey, "Wrong custody key");
}
async function deal(c, signer) {
  const info = context(c);
  check(c.dealers.includes(signer.publicKey), "Unknown dealer");
  const values = info.exclusions.map(() => hex3(random(32)));
  const body = {
    protocol: prefix + "/deal",
    context: info.id,
    dealer: signer.publicKey,
    components: values.map((v, j) => component(info.id, signer.publicKey, j, v))
  };
  const commitment = await sig2(signer, body), digest4 = H(commitment);
  const packets = c.custodians.map((m, i) => {
    const {
      cipherText,
      sharedSecret
    } = ml_kem1024.encapsulate(unhex2(m.kemKey)), nonce2 = random(12);
    const plaintext = Uint8Array.from(indexes(info, i).flatMap((j) => Array.from(unhex2(values[j]))));
    try {
      return {
        id: m.id,
        kem: hex3(cipherText),
        nonce: hex3(nonce2),
        cipher: hex3(gcm(sharedSecret, nonce2, canon([prefix, "packet", digest4, m.id])).encrypt(plaintext))
      };
    } finally {
      sharedSecret.fill(0);
      plaintext.fill(0);
    }
  });
  return {
    commitment,
    packets
  };
}
function verifyDeal(c, d) {
  const info = context(c), b = d?.body;
  check(exact3(b, ["protocol", "context", "dealer", "components"]) && b.protocol === prefix + "/deal" && b.context === info.id && c.dealers.includes(b.dealer) && Array.isArray(b.components) && b.components.length === info.exclusions.length && b.components.every((v) => bytes2(v, 64)) && signed(d, b.dealer), "Invalid replicated deal");
  return H(d);
}
function receive(c, d, packet, key, id3) {
  const info = context(c), i = member(c, id3), ids = indexes(info, i), dh = verifyDeal(c, d);
  checkKey(c, id3, key);
  check(exact3(packet, ["id", "kem", "nonce", "cipher"]) && packet.id === id3 && bytes2(packet.kem, 1568) && bytes2(packet.nonce, 12) && bytes2(packet.cipher, ids.length * 32 + 16), "Invalid replicated packet");
  const ss = ml_kem1024.decapsulate(unhex2(packet.kem), key);
  let plain;
  try {
    plain = gcm(ss, unhex2(packet.nonce), canon([prefix, "packet", dh, id3])).decrypt(unhex2(packet.cipher));
    return ids.map((j, k) => {
      const value = hex3(plain.subarray(k * 32, k * 32 + 32));
      check(component(info.id, d.body.dealer, j, value) === d.body.components[j], "Component commitment mismatch");
      return {
        index: j,
        value
      };
    });
  } finally {
    ss.fill(0);
    plain?.fill(0);
  }
}
async function receipt(c, d, signer) {
  const dh = verifyDeal(c, d);
  member(c, signer.id);
  return sig2(signer, {
    protocol: prefix + "/custody",
    context: context(c).id,
    deal: dh,
    custodian: signer.id
  });
}
function verifyReceipt2(c, d, r) {
  const b = r?.body, i = member(c, b?.custodian);
  check(exact3(b, ["protocol", "context", "deal", "custodian"]) && b.protocol === prefix + "/custody" && b.context === context(c).id && b.deal === verifyDeal(c, d) && signed(r, c.custodians[i].publicKey), "Invalid custody receipt");
  return b.custodian;
}
function manifest(c, entries) {
  const info = context(c);
  check(Array.isArray(entries) && entries.length > c.dealerFaults && entries.length <= c.dealers.length, "Insufficient qualified dealers");
  let last = -1;
  const deals = [];
  for (const e of entries) {
    check(exact3(e, ["deal", "receipts"]) && Array.isArray(e.receipts) && e.receipts.length >= info.q && e.receipts.length <= info.n, "Insufficient custody quorum");
    const dh = verifyDeal(c, e.deal), i = c.dealers.indexOf(e.deal.body.dealer);
    check(i > last, "Duplicate/unordered qualified dealer");
    last = i;
    const seen = /* @__PURE__ */ new Set();
    for (const r of e.receipts) {
      const id3 = verifyReceipt2(c, e.deal, r);
      check(!seen.has(id3), "Duplicate custody receipt");
      seen.add(id3);
    }
    deals.push(dh);
  }
  return H(["manifest", info.id, deals]);
}
async function vote(c, entries, signer) {
  member(c, signer.id);
  return sig2(signer, {
    protocol: prefix + "/manifest",
    context: context(c).id,
    root: manifest(c, entries),
    custodian: signer.id
  });
}
function verifyVote(c, root, v) {
  const b = v?.body, i = member(c, b?.custodian);
  check(exact3(b, ["protocol", "context", "root", "custodian"]) && b.protocol === prefix + "/manifest" && b.context === context(c).id && b.root === root && signed(v, c.custodians[i].publicKey), "Invalid manifest vote");
  return b.custodian;
}
function certificate(c, cert) {
  const info = context(c);
  check(exact3(cert, ["entries", "votes"]) && Array.isArray(cert.votes) && cert.votes.length >= info.q && cert.votes.length <= info.n, "Insufficient manifest quorum");
  const root = manifest(c, cert.entries), seen = /* @__PURE__ */ new Set();
  for (const v of cert.votes) {
    const id3 = verifyVote(c, root, v);
    check(!seen.has(id3), "Duplicate manifest vote");
    seen.add(id3);
  }
  return root;
}
async function reveal(c, cert, d, signer, values) {
  const root = certificate(c, cert), dh = verifyDeal(c, d), info = context(c), i = member(c, signer.id);
  check(cert.entries.some((e) => H(e.deal) === dh), "Unqualified deal");
  validateValues(info, d, i, values);
  return sig2(signer, {
    protocol: prefix + "/reveal",
    context: info.id,
    root,
    deal: dh,
    custodian: signer.id,
    values
  });
}
function validateValues(info, d, i, values) {
  const ids = indexes(info, i);
  check(Array.isArray(values) && values.length === ids.length, "Invalid component count");
  for (let k = 0; k < ids.length; k++) {
    const v = values[k], j = ids[k];
    check(exact3(v, ["index", "value"]) && v.index === j && bytes2(v.value, 32) && component(info.id, d.body.dealer, j, v.value) === d.body.components[j], "Invalid component opening");
  }
}
function verifyReveal(c, cert, r) {
  const info = context(c), root = certificate(c, cert), b = r?.body, i = member(c, b?.custodian);
  const e = cert.entries.find((e2) => H(e2.deal) === b?.deal);
  check(exact3(b, ["protocol", "context", "root", "deal", "custodian", "values"]) && b.protocol === prefix + "/reveal" && b.context === info.id && b.root === root && e && signed(r, c.custodians[i].publicKey), "Invalid replicated reveal");
  validateValues(info, e.deal, i, b.values);
  return b.custodian;
}
function derive(c, cert, reveals, expectedContext) {
  const info = context(c);
  check(info.id === expectedContext, "Unpinned replicated context");
  const root = certificate(c, cert);
  check(Array.isArray(reveals) && reveals.length <= cert.entries.length * info.n, "Invalid reveal count");
  const groups = new Map(cert.entries.map((e) => [H(e.deal), {
    deal: e.deal,
    seen: /* @__PURE__ */ new Set(),
    values: /* @__PURE__ */ new Map()
  }]));
  for (const r of reveals) {
    const b = r?.body, i = member(c, b?.custodian), g = groups.get(b?.deal);
    check(exact3(b, ["protocol", "context", "root", "deal", "custodian", "values"]) && b.protocol === prefix + "/reveal" && b.context === info.id && b.root === root && g && !g.seen.has(i) && signed(r, c.custodians[i].publicKey), "Invalid/duplicate replicated reveal");
    validateValues(info, g.deal, i, b.values);
    g.seen.add(i);
    for (const v of b.values) g.values.set(v.index, v.value);
  }
  const secrets = [...groups.values()].map((g) => {
    check(g.values.size === info.exclusions.length, "Missing mandatory component");
    const s = new Uint8Array(32);
    for (const v of g.values.values()) {
      const a = unhex2(v);
      for (let i = 0; i < 32; i++) s[i] ^= a[i];
    }
    return hex3(s);
  });
  return hex3(sha2563(canon([prefix, "seed", info.id, root, c.previousSeed, c.epoch, secrets])));
}
function assignment(c, cert, reveals, expectedContext, activity, size) {
  check(typeof activity === "string" && /^sha256:[0-9a-f]{64}$/.test(activity) && Number.isInteger(size) && size >= 4 && size <= 16 && size <= c.watchers.length, "Invalid assignment request");
  const seed = derive(c, cert, reveals, expectedContext);
  const members = c.watchers.map((m) => ({
    m,
    rank: Hash_default.hash(["safecloud-epoch-assignment-v1", c.epoch, seed, activity, m.id])
  })).sort((a, b) => a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.m.id < b.m.id ? -1 : 1).slice(0, size).map((x) => x.m).sort((a, b) => a.id < b.id ? -1 : 1);
  return {
    epoch: c.epoch,
    seed,
    members
  };
}
var prefix, enc, hex3, unhex2, bytes2, exact3, check, random, canon, H, signed, sig2, bounded, quorum, indexes, member, component;
prefix = "safecloud-replicated-beacon-v1";
enc = new TextEncoder();
hex3 = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
unhex2 = (s) => Uint8Array.from(s.match(/../g), (x) => parseInt(x, 16));
bytes2 = (s, n) => typeof s === "string" && s.length === n * 2 && /^[0-9a-f]+$/.test(s);
exact3 = (o, k) => o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length === k.length && k.every((x) => Object.hasOwn(o, x));
check = (ok, msg2) => {
      if (!ok) throw Error(msg2);
    };
random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
canon = (x) => enc.encode(Hash_default.canonicalize(x));
H = (x) => hex3(sha5123(canon([prefix, x])));
signed = (o, key) => exact3(o, ["body", "signature"]) && bytes2(o.signature, 3309) && ml_dsa652.verify(unhex2(o.signature), canon(o.body), unhex2(key));
sig2 = async (signer, body) => ({
      body,
      signature: await signer.sign(body)
    });
bounded = (x) => {
      const s = JSON.stringify(x);
      check(typeof s === "string" && s.length <= 8 * 1024 * 1024, "Oversized beacon object");
      return JSON.parse(s);
    };
quorum = (n) => Math.floor(2 * n / 3) + 1;
indexes = (info, i) => info.exclusions.flatMap((s, j) => s.includes(i) ? [] : [j]);
member = (c, id3) => {
      const i = c.custodians.findIndex((m) => m.id === id3);
      check(i >= 0, "Unknown custodian");
      return i;
    };
component = (id3, dealer, j, value) => H(["component", id3, dealer, j, value]);
export { assignment, bounded, certificate, checkKey, context, custodyKey, deal, derive, manifest, quorum, receipt, receive, reveal, verifyDeal, verifyReceipt2 as verifyReceipt, verifyReveal, verifyVote, vote };
