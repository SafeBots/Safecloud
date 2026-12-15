// Recovered from the verified Turn 16 bundled module; see recovery/reconstruct-runtime.cjs.
"use strict";
    var fs2 = require("node:fs");
    var path2 = require("node:path");
    var crypto2 = require("node:crypto");
    var MAX = 8 * 1024 * 1024;
    var WINDOW = 4;
    var MAX_RELAY = 16;
    var exact6 = (o, keys) => o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length === keys.split(",").length && keys.split(",").every((k) => Object.hasOwn(o, k));
    async function verifyWindow(P3, entries, peerKey, receiverKey) {
      if (!Array.isArray(entries) || !entries.length || entries.length > WINDOW) return false;
      const receiver = P3.pin(receiverKey).id, seen = /* @__PURE__ */ new Set();
      let previous = null;
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (!exact6(e, "observation,receipt") || !await P3.verifyHistorical(e.observation, peerKey) || !await P3.verifyReceipt(e.receipt, receiverKey)) return false;
        const o = e.observation, b = e.receipt.body, h = P3.evidenceHash(o);
        if (o.audience !== receiver || seen.has(h) || b.observation !== h || b.previous !== previous || b.sequence !== i + 1) return false;
        seen.add(h);
        previous = P3.evidenceHash(e.receipt);
      }
      return true;
    }
    async function openEvidence(P3, dir, pilot, peers) {
      const file = path2.join(dir, "local", "intercloud-evidence.json"), pins = new Map(peers.map((p) => [p.id, p.publicKey]));
      let windows = /* @__PURE__ */ Object.create(null), relays = /* @__PURE__ */ Object.create(null), tail = Promise.resolve(), closed = false, cursor = 0;
      const pair = (w) => w.observer + ":" + w.peer;
      async function validRelay(w) {
        return exact6(w, "observer,peer,entries") && w.observer !== w.peer && w.observer !== pilot.id && pins.has(w.observer) && pins.has(w.peer) && await verifyWindow(P3, w.entries, pins.get(w.peer), pins.get(w.observer));
      }
      try {
        const fd = fs2.openSync(file, fs2.constants.O_RDONLY | (fs2.constants.O_NOFOLLOW || 0));
        let data;
        try {
          const st = fs2.fstatSync(fd);
          if (!st.isFile() || st.size > MAX || process.platform !== "win32" && st.mode & 63) throw Error("Unsafe evidence file");
          data = JSON.parse(fs2.readFileSync(fd, "utf8"));
        } finally {
          fs2.closeSync(fd);
        }
        if (!(data.version === 1 && exact6(data, "version,receiver,windows") || data.version === 2 && exact6(data, "version,receiver,windows,relays")) || data.receiver !== pilot.id || !data.windows || typeof data.windows !== "object" || Array.isArray(data.windows) || Object.keys(data.windows).length > 32) throw Error("Invalid evidence store");
        for (const [id3, entries] of Object.entries(data.windows)) {
          if (!pins.has(id3)) continue;
          if (!await verifyWindow(P3, entries, pins.get(id3), pilot.publicKey)) throw Error("Unverified stored evidence");
          windows[id3] = entries;
        }
        if (data.version === 2) {
          if (!Array.isArray(data.relays) || data.relays.length > MAX_RELAY) throw Error("Invalid relay store");
          for (const w of data.relays) {
            if (!pins.has(w?.observer) || !pins.has(w?.peer)) continue;
            if (!await validRelay(w) || relays[pair(w)]) throw Error("Unverified stored relay evidence");
            relays[pair(w)] = w;
          }
        }
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
      function persist(next, remote) {
        const data = JSON.stringify({ version: 2, receiver: pilot.id, windows: next, relays: Object.values(remote) });
        if (Buffer.byteLength(data) > MAX) throw Error("Evidence limit");
        const tmp = file + "." + crypto2.randomBytes(12).toString("hex");
        let fd;
        try {
          fd = fs2.openSync(tmp, "wx", 384);
          fs2.writeFileSync(fd, data);
          fs2.fsyncSync(fd);
          fs2.closeSync(fd);
          fd = void 0;
          fs2.renameSync(tmp, file);
          if (process.platform !== "win32") {
            const d = fs2.openSync(path2.dirname(file), "r");
            try {
              fs2.fsyncSync(d);
            } finally {
              fs2.closeSync(d);
            }
          }
        } finally {
          if (fd !== void 0) fs2.closeSync(fd);
          try {
            fs2.unlinkSync(tmp);
          } catch (e) {
            if (e.code !== "ENOENT") throw e;
          }
        }
      }
      function serial(fn) {
        const run = tail.then(async () => {
          if (closed) throw Error("Evidence closed");
          return fn();
        });
        tail = run.catch(() => {
        });
        return run;
      }
      const rank = (w) => [Math.max(...w.entries.map((e) => e.observation.attestation.timestamp)), P3.evidenceHash(w)];
      function newer(a, b) {
        const x = rank(a), y = rank(b);
        return x[0] > y[0] || x[0] === y[0] && x[1] > y[1];
      }
      return {
        count: () => Object.values(windows).reduce((n, w) => n + w.length, 0),
        relayCount: () => Object.keys(relays).length,
        close() {
          closed = true;
        },
        exportWindows() {
          const all2 = [...Object.entries(windows).map(([peer, entries]) => ({ observer: pilot.id, peer, entries })), ...Object.values(relays)];
          if (!all2.length) return [];
          const n = Math.min(2, all2.length), out = Array.from({ length: n }, (_, i) => all2[(cursor + i) % all2.length]);
          cursor = (cursor + n) % all2.length;
          return structuredClone(out);
        },
        importWindows(batch) {
          return serial(async () => {
            if (!Array.isArray(batch) || batch.length > 2) throw Error("Invalid relay batch");
            const next = { ...relays };
            let changed = 0;
            for (const w of batch) {
              if (!exact6(w, "observer,peer,entries")) throw Error("Invalid relay envelope");
              if (w.observer === pilot.id || !pins.has(w.observer) || !pins.has(w.peer)) continue;
              if (!await validRelay(w)) throw Error("Invalid relay evidence");
              const key = pair(w);
              if (!next[key] || newer(w, next[key])) {
                next[key] = structuredClone(w);
                changed++;
              }
            }
            if (!changed) return 0;
            const retained = Object.values(next).sort((a, b) => newer(a, b) ? -1 : newer(b, a) ? 1 : 0).slice(0, MAX_RELAY), bounded3 = Object.fromEntries(retained.map((w) => [pair(w), w]));
            if (closed) throw Error("Evidence closed");
            persist(windows, bounded3);
            relays = bounded3;
            return changed;
          });
        },
        record(o) {
          return serial(async () => {
            const id3 = o?.attestation?.watcherId, key = pins.get(id3);
            if (!key || o.audience !== pilot.id || !await P3.verifyObservation(o, key, o.challenge, pilot.id, o.boot)) throw Error("Invalid live evidence");
            const h = P3.evidenceHash(o), old = windows[id3] || [];
            if (old.some((e) => P3.evidenceHash(e.observation) === h)) return false;
            const w = old.length === WINDOW ? [] : old.slice(), previous = w.length ? P3.evidenceHash(w.at(-1).receipt) : null;
            const receipt2 = await pilot.receipt(h, previous, w.length + 1);
            if (closed) throw Error("Evidence closed");
            w.push({ observation: structuredClone(o), receipt: receipt2 });
            const next = { ...windows, [id3]: w };
            persist(next, relays);
            windows = next;
            return true;
          });
        }
      };
    }
    module.exports = { openEvidence, verifyWindow };
