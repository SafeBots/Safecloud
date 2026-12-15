// Recovered from the verified Turn 16 bundled module; see recovery/reconstruct-runtime.cjs.
"use strict";
    var crypto2 = require("node:crypto");
    var fs2 = require("node:fs");
    var path2 = require("node:path");
    var net = require("node:net");
    var ZONE = "jet.safecloud.network";
    var MANAGED_ZONE = "safecloud.network";
    var NETWORK = "safecloud-public-v1";
    var VERSION = 1;
    var PROOF = "/Safecloud/api/jet-registration/proof";
    var MAX_BODY = 512 * 1024;
    var MAX_JETS = 512;
    var HEX = /^[0-9a-f]{64}$/;
    var SIG = /^[0-9a-f]{128}$/;
    var CH = ["v", "network", "registrar", "jet", "action", "ip", "nonce", "expires"];
    var ENTRY = ["jet", "hostname", "verifiedAt", "expires"];
    var SNAP = ["v", "network", "registrar", "generatedAt", "expires", "entries"];
    var actions = /* @__PURE__ */ new Set(["claim", "activate", "renew", "retire"]);
    function exact6(o, fields) {
      return !!o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length === fields.length && fields.every((k) => Object.hasOwn(o, k));
    }
    function key(s) {
      return typeof s === "string" && HEX.test(s);
    }
    function signature2(s) {
      return typeof s === "string" && SIG.test(s);
    }
    function time(t) {
      return Number.isSafeInteger(t) && t > 0;
    }
    function legacyHost(h) {
      return typeof h === "string" && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.jet\.safecloud\.network$/.test(h);
    }
    function managedHost(h) {
      return typeof h === "string" && /^[a-z0-9]{1,16}-[a-z0-9]{1,16}-[a-f0-9]{10}-jet\.safecloud\.network$/.test(h);
    }
    function host(h) {
      return managedHost(h) || legacyHost(h);
    }
    function publicIPv4(ip) {
      if (typeof ip !== "string" || net.isIP(ip) !== 4) return false;
      const [a, b, c] = ip.split(".").map(Number);
      return !(a === 0 || a === 10 || a === 127 || a >= 224 || a === 100 && b >= 64 && b <= 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && (b === 168 || b === 0 || b === 88 && c === 99) || a === 198 && (b === 18 || b === 19 || b === 51 && c === 100) || a === 203 && b === 0 && c === 113);
    }
    function observed(ip) {
      return typeof ip === "string" && ip.startsWith("::ffff:") ? ip.slice(7) : ip;
    }
    function material(seed) {
      if (!Buffer.isBuffer(seed) || seed.length !== 32) throw Error("Invalid seed");
      const privateKey = crypto2.createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
      return { privateKey, id: crypto2.createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(-32).toString("hex") };
    }
    function identity2(dir) {
      fs2.mkdirSync(dir, { recursive: true, mode: 448 });
      const st = fs2.lstatSync(dir);
      if (!st.isDirectory() || st.isSymbolicLink() || process.platform !== "win32" && st.mode & 63) throw Error("Registration directory must be private");
      const f = path2.join(dir, "seed");
      try {
        fs2.writeFileSync(f, crypto2.randomBytes(32), { flag: "wx", mode: 384 });
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
      }
      const s = fs2.lstatSync(f);
      if (!s.isFile() || s.isSymbolicLink() || s.size !== 32 || process.platform !== "win32" && s.mode & 63) throw Error("Unsafe registration seed");
      return material(fs2.readFileSync(f));
    }
    function bytes4(domain, values) {
      return Buffer.from(JSON.stringify(["safecloud-registration", domain, ...values]));
    }
    function sign3(k, domain, values) {
      return crypto2.sign(null, bytes4(domain, values), k.privateKey).toString("hex");
    }
    function verify4(id3, sig3, domain, values) {
      if (!key(id3) || !signature2(sig3)) return false;
      try {
        return crypto2.verify(null, bytes4(domain, values), crypto2.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(id3, "hex")]), format: "der", type: "spki" }), Buffer.from(sig3, "hex"));
      } catch (_) {
        return false;
      }
    }
    var vals = (o, fields) => fields.map((k) => o[k]);
    function challenge(k, jet, action, ip, now = Date.now()) {
      const c = { v: VERSION, network: NETWORK, registrar: k.id, jet, action, ip, nonce: crypto2.randomBytes(32).toString("hex"), expires: now + 12e4 };
      return { ...c, sig: sign3(k, "challenge", vals(c, CH)) };
    }
    function validChallenge(c, pin2, now = Date.now()) {
      return exact6(c, [...CH, "sig"]) && c.v === VERSION && c.network === NETWORK && c.registrar === pin2 && key(c.jet) && actions.has(c.action) && publicIPv4(c.ip) && key(c.nonce) && time(c.expires) && c.expires > now && c.expires <= now + 15e4 && verify4(pin2, c.sig, "challenge", vals(c, CH));
    }
    function intent(k, c) {
      return sign3(k, "intent", vals(c, CH));
    }
    function validIntent(c, sig3) {
      return verify4(c.jet, sig3, "intent", vals(c, CH));
    }
    function proof(k, c) {
      return { v: VERSION, protocol: "safecloud-jet-registration-v1", jet: k.id, sig: sign3(k, "proof", [...vals(c, CH), "safecloud-jet-registration-v1"]) };
    }
    function validProof(c, p) {
      return exact6(p, ["v", "protocol", "jet", "sig"]) && p.v === VERSION && p.protocol === "safecloud-jet-registration-v1" && p.jet === c.jet && verify4(c.jet, p.sig, "proof", [...vals(c, CH), p.protocol]);
    }
    var RECEIPT2 = ["jet", "hostname", "state", "expires"];
    function receipt2(k, c, r) {
      return { record: r, sig: sign3(k, "receipt", [...vals(c, CH), ...vals(r, RECEIPT2)]) };
    }
    function validReceipt(c, r, pin2) {
      return exact6(r, ["record", "sig"]) && exact6(r.record, RECEIPT2) && r.record.jet === c.jet && host(r.record.hostname) && ["pending", "active", "retired", "offline"].includes(r.record.state) && time(r.record.expires) && verify4(pin2, r.sig, "receipt", [...vals(c, CH), ...vals(r.record, RECEIPT2)]);
    }
    function snapshot(k, entries, now = Date.now()) {
      const s = { v: VERSION, network: NETWORK, registrar: k.id, generatedAt: now, expires: now + 3e5, entries };
      return { ...s, sig: sign3(k, "directory", [...vals(s, SNAP.slice(0, -1)), entries.map((e) => vals(e, ENTRY))]) };
    }
    function validSnapshot(s, pin2, now = Date.now()) {
      if (!exact6(s, [...SNAP, "sig"]) || s.v !== VERSION || s.network !== NETWORK || s.registrar !== pin2 || !time(s.generatedAt) || s.generatedAt > now + 3e4 || !time(s.expires) || s.expires <= now || s.expires !== s.generatedAt + 3e5 || !Array.isArray(s.entries) || s.entries.length > MAX_JETS) return false;
      const ids = /* @__PURE__ */ new Set(), hosts = /* @__PURE__ */ new Set();
      for (const e of s.entries) {
        if (!exact6(e, ENTRY) || !key(e.jet) || !host(e.hostname) || !time(e.verifiedAt) || e.verifiedAt > s.generatedAt || !time(e.expires) || e.expires <= s.generatedAt || e.expires > e.verifiedAt + 36e5 || ids.has(e.jet) || hosts.has(e.hostname)) return false;
        ids.add(e.jet);
        hosts.add(e.hostname);
      }
      return verify4(pin2, s.sig, "directory", [...vals(s, SNAP.slice(0, -1)), s.entries.map((e) => vals(e, ENTRY))]);
    }
    function enabled(cfg) {
      return ["public", "hybrid"].includes(cfg?.network?.mode) && (!cfg.network.networkId || cfg.network.networkId === NETWORK) && (!cfg.swarm?.networkId || cfg.swarm.networkId === "safecloud:jet:v1") && cfg.ui?.mode !== "local";
    }
    // A public operator that supplies a registrar URL and a pin has opted
    // into managed naming. Explicit false always wins. No implicit registrar.
    function managed(cfg) {
      const o=cfg?.jetRegistration;
      return !!(enabled(cfg) && o && (o.enabled===true || (o.enabled===undefined &&
          cfg.network.mode==='public' && o.registrarUrl && o.registrarKey)));
    }
    function atomic(file, data) {
      const tmp = file + "." + crypto2.randomBytes(8).toString("hex");
      try {
        fs2.writeFileSync(tmp, data, { flag: "wx", mode: 384 });
        fs2.renameSync(tmp, file);
      } finally {
        try {
          fs2.unlinkSync(tmp);
        } catch (_) {
        }
      }
    }
    module.exports = { ZONE, MANAGED_ZONE, managedHost, legacyHost, NETWORK, VERSION, PROOF, MAX_BODY, MAX_JETS, exact: exact6, key, host, publicIPv4, observed, material, identity: identity2, challenge, validChallenge, intent, validIntent, proof, validProof, receipt: receipt2, validReceipt, snapshot, validSnapshot, enabled, managed, atomic, actions };
