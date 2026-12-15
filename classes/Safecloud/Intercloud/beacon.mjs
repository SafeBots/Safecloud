// Recovered from verified Turn 16 esbuild output; original source formatting unavailable.
import {ml_kem1024} from '@noble/post-quantum/ml-kem.js';
import {ml_dsa65 as ml_dsa652} from '@noble/post-quantum/ml-dsa.js';
import {sha256 as sha2563,sha512 as sha5123} from '@noble/hashes/sha2.js';
import {gcm} from '@noble/ciphers/aes.js';
import {Hash as Hash_default} from '../../../upstream/intercloud/src/index.js';
import {pin} from './pilot.mjs';

function scalar() {
  for (; ; ) {
    const b = random2(66);
    b[0] &= 1;
    const x = num(hex5(b));
    if (x < P) return x;
  }
}
function inverse(x) {
  let a = mod2(x), b = P, u = 1n, v = 0n;
  while (b) {
    const q = a / b;
    [a, b] = [b, a % b];
    [u, v] = [v, u - q * v];
  }
  check2(a === 1n, "Invalid interpolation");
  return mod2(u);
}
function evaluate2(coeff, x) {
  return coeff.reduceRight((a, c) => mod2(a * x + c), 0n);
}
function interpolate(points, x) {
  return mod2(points.reduce((s, [i, y], k) => s + y * points.reduce((a, [j], l) => l === k ? a : mod2(a * (x - j) * inverse(i - j)), 1n), 0n));
}
function context2(c) {
  check2(exact5(c, ["network", "epoch", "previousSeed", "custodians", "threshold", "dealers"]) && typeof c.network === "string" && /^[a-z0-9-]{1,64}$/.test(c.network) && Number.isSafeInteger(c.epoch) && c.epoch >= 2 && bytes3(c.previousSeed, 32), "Invalid context");
  check2(Array.isArray(c.custodians) && c.custodians.length >= 4 && c.custodians.length <= 35 && Number.isInteger(c.threshold) && c.threshold > Math.floor((c.custodians.length - 1) / 3) && c.threshold <= c.custodians.length - Math.floor((c.custodians.length - 1) / 3), "Invalid threshold");
  let last = "";
  for (const m of c.custodians) {
    check2(exact5(m, ["id", "publicKey", "kemKey"]) && pin(m.publicKey).id === m.id && m.id > last && bytes3(m.kemKey, 1568), "Invalid custodian");
    last = m.id;
  }
  check2(new Set(c.custodians.map((m) => m.kemKey)).size === c.custodians.length, "Duplicate KEM key");
  check2(Array.isArray(c.dealers) && c.dealers.length >= 1 && c.dealers.length <= 16, "Invalid dealers");
  last = "";
  for (const d of c.dealers) {
    const id3 = pin(d).id;
    check2(id3 > last, "Duplicate or unordered dealer");
    last = id3;
  }
  return H2(["safecloud-beacon-context-v1", c]);
}
function signed2(body, signature2, key) {
  return bytes3(signature2, 3309) && ml_dsa652.verify(unhex4(signature2), canon2(body), unhex4(key));
}
function custodyKey2() {
  const k = ml_kem1024.keygen();
  return { publicKey: hex5(k.publicKey), secretKey: k.secretKey };
}
async function deal2(c, signer) {
  const id3 = context2(c);
  check2(c.dealers.includes(signer.publicKey), "Unknown dealer");
  const secret = hex5(random2(32)), coeff = [num(secret), ...Array.from({ length: c.threshold - 1 }, scalar)];
  const shares = c.custodians.map((m, i) => ({ id: m.id, value: field(evaluate2(coeff, BigInt(i + 1))) }));
  const body = { protocol: "safecloud-beacon-deal-v1", context: id3, dealer: signer.publicKey, secret: H2(["secret", id3, signer.publicKey, secret]), shares: shares.map((s) => H2(["share", id3, signer.publicKey, s.id, s.value])) };
  const commitment = { body, signature: await signer.sign(body) };
  const packets = shares.map((s, i) => {
    const { cipherText, sharedSecret } = ml_kem1024.encapsulate(unhex4(c.custodians[i].kemKey));
    const nonce2 = random2(12);
    const aad = canon2(["safecloud-beacon-packet-v1", H2(commitment), s.id]);
    try {
      return { id: s.id, kem: hex5(cipherText), nonce: hex5(nonce2), cipher: hex5(gcm(sharedSecret, nonce2, aad).encrypt(unhex4(s.value))) };
    } finally {
      sharedSecret.fill(0);
    }
  });
  return { commitment, packets };
}
function verifyDeal2(c, d) {
  const id3 = context2(c), b = d?.body;
  check2(exact5(d, ["body", "signature"]) && exact5(b, ["protocol", "context", "dealer", "secret", "shares"]) && b.protocol === "safecloud-beacon-deal-v1" && b.context === id3 && c.dealers.includes(b.dealer) && bytes3(b.secret, 64) && Array.isArray(b.shares) && b.shares.length === c.custodians.length && b.shares.every((s) => bytes3(s, 64)) && signed2(b, d.signature, b.dealer), "Invalid deal");
  return H2(d);
}
function manifest2(c, deals) {
  context2(c);
  check2(Array.isArray(deals) && deals.length === c.dealers.length, "Missing mandatory deal");
  deals.forEach((d, i) => {
    verifyDeal2(c, d);
    check2(d.body.dealer === c.dealers[i], "Wrong dealer order");
  });
  return H2(["safecloud-beacon-manifest-v1", c, deals]);
}
function receive2(c, d, packet, secretKey, id3) {
  const dh = verifyDeal2(c, d), i = c.custodians.findIndex((m) => m.id === id3);
  check2(i >= 0 && exact5(packet, ["id", "kem", "nonce", "cipher"]) && packet.id === id3 && bytes3(packet.kem, 1568) && bytes3(packet.nonce, 12) && bytes3(packet.cipher, 82), "Invalid packet");
  const ss = ml_kem1024.decapsulate(unhex4(packet.kem), secretKey);
  try {
    const value = hex5(gcm(ss, unhex4(packet.nonce), canon2(["safecloud-beacon-packet-v1", dh, id3])).decrypt(unhex4(packet.cipher)));
    check2(num(value) < P && H2(["share", d.body.context, d.body.dealer, id3, value]) === d.body.shares[i], "Invalid share");
    return value;
  } finally {
    ss.fill(0);
  }
}
async function reveal2(c, deals, d, signer, value) {
  const root = manifest2(c, deals), dh = verifyDeal2(c, d), i = c.custodians.findIndex((m) => m.id === signer.id);
  check2(i >= 0 && deals.some((x) => H2(x) === dh) && bytes3(value, 66) && num(value) < P && H2(["share", d.body.context, d.body.dealer, signer.id, value]) === d.body.shares[i], "Invalid reveal");
  const body = { protocol: "safecloud-beacon-reveal-v1", manifest: root, deal: dh, custodian: signer.id, value };
  return { body, signature: await signer.sign(body) };
}
function derive2(c, deals, reveals, expectedManifest) {
  const root = manifest2(c, deals);
  check2(root === expectedManifest, "Unpinned manifest");
  check2(Array.isArray(reveals) && reveals.length <= c.dealers.length * c.custodians.length, "Invalid reveal count");
  const groups = new Map(deals.map((d) => [H2(d), /* @__PURE__ */ new Map()]));
  for (const r of reveals) {
    const b = r?.body, i = c.custodians.findIndex((m) => m.id === b?.custodian), g = groups.get(b?.deal), d = deals.find((x) => H2(x) === b?.deal);
    check2(exact5(r, ["body", "signature"]) && exact5(b, ["protocol", "manifest", "deal", "custodian", "value"]) && b.protocol === "safecloud-beacon-reveal-v1" && b.manifest === root && i >= 0 && g && !g.has(i) && bytes3(b.value, 66) && num(b.value) < P && signed2(b, r.signature, c.custodians[i].publicKey) && H2(["share", d.body.context, d.body.dealer, b.custodian, b.value]) === d.body.shares[i], "Invalid or duplicate reveal");
    g.set(i, num(b.value));
  }
  const secrets = deals.map((d) => {
    const points = [...groups.get(H2(d))].sort((a, b) => a[0] - b[0]).map(([i, y]) => [BigInt(i + 1), y]);
    check2(points.length >= c.threshold, "Missing mandatory shares");
    const basis = points.slice(0, c.threshold), s = interpolate(basis, 0n);
    check2(s < 1n << 256n && points.every(([x, y]) => interpolate(basis, x) === y), "Inconsistent polynomial");
    const secret = s.toString(16).padStart(64, "0");
    check2(H2(["secret", d.body.context, d.body.dealer, secret]) === d.body.secret, "Secret commitment mismatch");
    return secret;
  });
  return hex5(sha2563(canon2(["safecloud-beacon-seed-v1", root, c.previousSeed, c.epoch, secrets])));
}
var P, enc2, hex5, unhex4, bytes3, random2, canon2, H2, mod2, field, num, check2, exact5;
P = (1n << 521n) - 1n;
enc2 = new TextEncoder();
hex5 = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
unhex4 = (s) => Uint8Array.from(s.match(/../g), (x) => parseInt(x, 16));
bytes3 = (s, n) => typeof s === "string" && s.length === 2 * n && /^[0-9a-f]+$/.test(s);
random2 = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
canon2 = (x) => enc2.encode(Hash_default.canonicalize(x));
H2 = (x) => hex5(sha5123(canon2(x)));
mod2 = (x) => (x % P + P) % P;
field = (x) => x.toString(16).padStart(132, "0");
num = (x) => BigInt("0x" + x);
check2 = (x, m) => {
      if (!x) throw Error(m);
    };
exact5 = (o, k) => o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length === k.length && k.every((x) => Object.hasOwn(o, x));
export { custodyKey2 as custodyKey, deal2 as deal, derive2 as derive, manifest2 as manifest, receive2 as receive, reveal2 as reveal };
