// Recovered from the verified Turn 16 bundled module; see recovery/reconstruct-runtime.cjs.
"use strict";
    var fs2 = require("node:fs");
    var path2 = require("node:path");
    var crypto2 = require("node:crypto");
    var load = () => require("../Intercloud.js").load().then((x) => x.Pilot);
    function peerURL(value) {
      const u = new URL(value);
      if (u.username || u.password || u.pathname !== "/" || u.search || u.hash || !(u.protocol === "https:" || u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))) throw Error("Peer URL must be an HTTPS origin or loopback HTTP origin");
      return u.origin;
    }
    function seedAt(dir) {
      const d = path2.join(dir, "local");
      fs2.mkdirSync(d, { recursive: true, mode: 448 });
      const file = path2.join(d, "intercloud-pilot.seed");
      try {
        fs2.writeFileSync(file, crypto2.randomBytes(32), { flag: "wx", mode: 384 });
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
      }
      const fd = fs2.openSync(file, fs2.constants.O_RDONLY | (fs2.constants.O_NOFOLLOW || 0));
      try {
        const s = fs2.fstatSync(fd);
        if (!s.isFile() || s.size !== 32 || process.platform !== "win32" && s.mode & 63) throw Error("Unsafe pilot seed file");
        return new Uint8Array(fs2.readFileSync(fd));
      } finally {
        fs2.closeSync(fd);
      }
    }
    function parsePeers(P3, config) {
      const peers = config.peers || [];
      if (!Array.isArray(peers) || peers.length > 32) throw Error("At most 32 explicitly pinned peers");
      const ids = /* @__PURE__ */ new Set();
      return peers.map((x) => {
        const { id: id3 } = P3.pin(x.publicKey);
        if (ids.has(id3)) throw Error("Duplicate peer");
        ids.add(id3);
        return { id: id3, publicKey: x.publicKey, url: x.url ? peerURL(x.url) : null, verifiedAt: null, online: false };
      });
    }
    function createLifecycle(config = {}, dir, role = "jet") {
      let P3, pilot, evidence, peers = [], phase = config.enabled === true ? "starting" : "disabled", error = null, timer, stopped = false, polling = false, serving = false;
      const abort = new AbortController(), replay = /* @__PURE__ */ new Map(), boot = crypto2.randomBytes(32).toString("hex");
      const interval = Math.max(1e3, Math.min(6e4, Number(config.intervalMs) || 5e3));
      let accepted = 0, verified = 0, rejected = 0, windowStart = 0, requests = 0;
      function status() {
        return { mode: "public-probe-only", role, state: phase, boot, identity: pilot?.id || null, publicKey: pilot?.publicKey || null, peers: peers.map(({ id: id3, online, verifiedAt, url }) => ({ id: id3, online: online && !!verifiedAt && Date.now() - verifiedAt < Math.max(3e4, 3 * interval), verifiedAt, ...role === "client" ? { url } : {} })), accepted, verified, rejected, evidenceCount: evidence?.count() || 0, relayEvidenceCount: evidence?.relayCount() || 0, finality: false, error };
      }
      async function poll() {
        if (stopped || polling || phase !== "running") return;
        polling = true;
        try {
          for (const p of peers) {
            if (stopped) break;
            if (!p.url) continue;
            try {
              const v = await P3.contact(p.url, p.publicKey, { pilot, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5e3)]) });
              if (stopped) break;
              if (evidence) await evidence.record(v.observation);
              if (stopped) break;
              p.verifiedAt = v.verifiedAt;
              p.online = true;
              verified++;
              if (evidence && config.knowledgeExchange === true) {
                try {
                  const batch = await P3.contactKnowledge(p.url, p.publicKey, { pilot, boot: v.boot, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5e3)]) });
                  if (!stopped) await evidence.importWindows(batch);
                } catch (_) {
                }
              }
            } catch (_) {
              p.online = false;
            }
          }
        } finally {
          polling = false;
        }
      }
      async function start() {
        if (phase !== "starting") return;
        try {
          P3 = await load();
          if (stopped) return;
          peers = parsePeers(P3, config);
          if (role === "jet") {
            const seed = seedAt(dir);
            try {
              pilot = await P3.createPilot(seed);
            } finally {
              seed.fill(0);
            }
          }
          if (stopped) {
            pilot?.close();
            return;
          }
          if (peers.some((p) => p.id === pilot?.id)) throw Error("Cannot pin self");
          if (pilot) evidence = await require("./evidence.js").openEvidence(P3, dir, pilot, peers);
          if (stopped) {
            evidence?.close();
            pilot?.close();
            return;
          }
          phase = "running";
          timer = setInterval(() => void poll(), interval);
          timer.unref();
          void poll();
        } catch (e) {
          pilot?.close();
          pilot = null;
          phase = "error";
          error = e.message;
        }
      }
      function close() {
        stopped = true;
        phase = "stopped";
        clearInterval(timer);
        abort.abort();
        evidence?.close();
        pilot?.close();
        replay.clear();
        for (const p of peers) p.online = false;
      }
      async function observation(req, res) {
        res.setHeader("Cache-Control", "no-store");
        if (phase !== "running" || !pilot) return res.status(503).json({ error: "Pilot disabled or unavailable" });
        const now = Date.now();
        if (now - windowStart >= 1e3) {
          windowStart = now;
          requests = 0;
        }
        if (++requests > 12 || serving) return res.status(429).json({ error: "Pilot busy" });
        serving = true;
        try {
          if (req.method === "GET") {
            if (!P3.isNonce(req.query.challenge) || Object.keys(req.query).length !== 1) return res.status(400).json({ error: "Invalid challenge" });
            return res.json(await pilot.observe(req.query.challenge, "verifier", boot));
          }
          const o = req.body, p = peers.find((x) => x.id === o?.attestation?.watcherId);
          if (!p || !P3.isNonce(o?.challenge) || !await P3.verifyObservation(o, p.publicKey, o.challenge, pilot.id, boot)) {
            rejected++;
            return res.status(403).json({ error: "Unverified observation" });
          }
          for (const [key2, expiry] of replay) if (expiry < now) replay.delete(key2);
          const key = p.id + ":" + o.challenge;
          if (replay.has(key)) {
            rejected++;
            return res.status(409).json({ error: "Replay" });
          }
          if (replay.size >= 512) return res.status(429).json({ error: "Replay window full" });
          if (evidence) await evidence.record(o);
          const answer = await pilot.observe(o.challenge, p.id, boot);
          replay.set(key, now + 2 * P3.TTL);
          p.verifiedAt = Date.now();
          p.online = true;
          accepted++;
          return res.json(answer);
        } catch (_) {
          return res.status(503).json({ error: "Observation temporarily unavailable" });
        } finally {
          serving = false;
        }
      }
      async function knowledge(req, res) {
        res.setHeader("Cache-Control", "no-store");
        if (phase !== "running" || !pilot || !evidence || config.knowledgeExchange !== true) return res.status(503).json({ error: "Knowledge exchange unavailable" });
        const now = Date.now();
        if (now - windowStart >= 1e3) {
          windowStart = now;
          requests = 0;
        }
        if (++requests > 12 || serving) return res.status(429).json({ error: "Pilot busy" });
        serving = true;
        try {
          const r = req.body, p = peers.find((x) => x.id === r?.body?.sender);
          if (!p || !await P3.verifyKnowledgeRequest(r, p.publicKey, pilot.id, boot)) return res.status(403).json({ error: "Unverified request" });
          for (const [key2, expiry] of replay) if (expiry < now) replay.delete(key2);
          const key = "knowledge:" + p.id + ":" + r.body.challenge;
          if (replay.has(key)) return res.status(409).json({ error: "Replay" });
          if (replay.size >= 512) return res.status(429).json({ error: "Replay window full" });
          const answer = await pilot.knowledgeResponse(r.body, evidence.exportWindows());
          replay.set(key, now + 2 * P3.TTL);
          return res.json(answer);
        } catch (_) {
          return res.status(503).json({ error: "Knowledge temporarily unavailable" });
        } finally {
          serving = false;
        }
      }
      function mount(app2, express2) {
        app2.get("/intercloud", (req, res) => {
          res.setHeader("Cache-Control", "no-store");
          res.json(status());
        });
        app2.get("/intercloud/observation", observation);
        app2.post("/intercloud/observation", express2.json({ limit: "64kb", strict: true }), observation);
        app2.post("/intercloud/evidence", express2.json({ limit: "32kb", strict: true }), knowledge);
      }
      return { start, close, status, mount, poll };
    }
    module.exports = { createLifecycle, peerURL };
