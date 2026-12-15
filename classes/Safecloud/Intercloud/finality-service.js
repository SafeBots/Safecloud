// Recovered from the verified Turn 16 bundled module; see recovery/reconstruct-runtime.cjs.
"use strict";
    var store = require("./finality-store.js");
    var crypto2 = require("node:crypto");
    function create(config, dir, host) {
      if (config?.enabled !== true) return null;
      if (!["127.0.0.1", "::1"].includes(host)) throw Error("Finality pilot requires an explicit loopback listener");
      const peers = config.gossipPeers ?? [];
      if (!Array.isArray(peers) || peers.length > 16) throw Error("Invalid finality gossip peers");
      const origins = [...new Set(peers.map((value) => {
        const u = new URL(value);
        if (u.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(u.hostname) || !u.port || u.username || u.password || u.pathname !== "/" || u.search || u.hash) throw Error("Finality gossip requires loopback origins");
        return u.origin;
      }))];
      let timer = null, polling = false;
      let state = "starting", opened = null, stopped = false, token = null;
      const limits = /* @__PURE__ */ new Map();
      async function start() {
        try {
          token = Buffer.from(store.readToken(dir), "hex");
          const o = await store.open(dir, config);
          if (stopped) {
            o.close();
            return;
          }
          opened = o;
          state = "running";
          if ([...o.scopes.values()].some((s) => s.endorsed)) {
            timer = setInterval(poll, 1e3);
            timer.unref();
          }
        } catch (e) {
          state = "error";
          console.error("[Intercloud finality] " + e.message);
        }
      }
      async function poll() {
        if (stopped || polling || state !== "running") return;
        polling = true;
        try {
          const { Pilot: P3 } = await require("../Intercloud.js").load();
          const read = async (url) => P3.readWire(await fetch(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(2500) }), 512 * 1024);
          for (const [id3, s] of opened.scopes) {
            if (!s.endorsed || stopped) continue;
            try {
              const k = s.knowledge();
              if (k.package) await s.merge(k);
            } catch (_) {
            }
            if (s.recoveryEnabled) try {
              const r = s.recovery();
              if (r.decision) await s.mergeRecovery(r);
            } catch (_) {
            }
            for (const origin of origins) {
              if (stopped) break;
              try {
                const base = origin + "/intercloud/finality/" + id3;
                const k = await read(base + "/knowledge");
                const slot = s.status().slot;
                if (k.slot > slot + 1) {
                  await s.commit(await read(base + "/certificates/" + (slot + 1)));
                } else if (k.slot === slot + 1) await s.merge(k);
                if (s.recoveryEnabled) {
                  const r = await read(base + "/recovery");
                  if (r.slot === s.status().slot + 1 && r.decision) await s.mergeRecovery(r);
                }
              } catch (_) {
              }
            }
          }
        } finally {
          polling = false;
        }
      }
      function close() {
        stopped = true;
        state = "stopped";
        clearInterval(timer);
        opened?.close();
        token?.fill(0);
      }
      function mount(app2, express2) {
        const base = "/intercloud/finality";
        app2.get(base, (req, res) => {
          res.setHeader("Cache-Control", "no-store");
          res.json({
            state,
            mode: "scoped-certificate-pilot",
            activities: opened ? [...opened.scopes.keys()] : []
          });
        });
        const get = (req, res) => {
          res.setHeader("Cache-Control", "no-store");
          if (state !== "running") {
            res.status(503).json({
              error: "Finality unavailable"
            });
            return null;
          }
          const s = opened.scopes.get(req.params.activity);
          if (!s) {
            res.status(404).json({
              error: "Unknown Activity"
            });
            return null;
          }
          return s;
        };
        app2.get(base + "/:activity", (req, res) => {
          const s = get(req, res);
          if (s) try {
            res.json(s.status());
          } catch (_) {
            res.status(503).json({ error: "Finality scope temporarily unavailable" });
          }
        });
        app2.get(base + "/:activity/certificates/:slot", (req, res) => {
          const s = get(req, res);
          if (!s) return;
          const n = Number(req.params.slot);
          const c = Number.isSafeInteger(n) && n >= 1 && n <= 64 ? s.certificate(n) : null;
          if (!c) return res.status(404).json({
            error: "Unknown certificate"
          });
          res.json(c);
        });
        app2.get(base + "/:activity/knowledge", (req, res) => {
          const s = get(req, res);
          if (!s) return;
          if (!s.endorsed) return res.status(404).json({ error: "Endorsement profile not enabled" });
          try {
            res.json(s.knowledge());
          } catch (_) {
            res.status(503).json({ error: "Knowledge temporarily unavailable" });
          }
        });
        app2.get(base + "/:activity/recovery", (req, res) => {
          const s = get(req, res);
          if (!s) return;
          if (!s.recoveryEnabled) return res.status(404).json({ error: "Recovery profile not enabled" });
          try {
            res.json(s.recovery());
          } catch (_) {
            res.status(503).json({ error: "Recovery temporarily unavailable" });
          }
        });
        function control(req, res, next) {
          const h = req.get("authorization") || "";
          if (state !== "running" || !token) return res.status(503).json({
            error: "Finality unavailable"
          });
          if (req.get("origin") || req.get("forwarded") || req.get("x-forwarded-for") || req.get("x-forwarded-host") || req.get("x-forwarded-proto") || !/^Bearer [a-f0-9]{64}$/.test(h) || !crypto2.timingSafeEqual(Buffer.from(h.slice(7), "hex"), token)) return res.status(403).json({
            error: "Finality control authorization required"
          });
          next();
        }
        for (const phase of ["prepare", "confirm", "commit", "observe", "endorse", "publish", "seal", "context"]) app2.post(base + "/:activity/" + phase, control, express2.json({
          limit: "512kb",
          strict: true
        }), async (req, res) => {
          const s = get(req, res);
          if (!s) return;
          if (!req.is("application/json")) return res.status(415).json({
            error: "JSON required"
          });
          const now = Date.now();
          let l = limits.get(req.params.activity);
          if (!l || now - l.at >= 1e3) {
            l = {
              at: now,
              n: 0
            };
            limits.set(req.params.activity, l);
          }
          if (++l.n > 16) return res.status(429).json({
            error: "Finality rate limit"
          });
          try {
            let v;
            if (phase === "context") v = await s.certifyContext(req.body);
            else if (phase === "observe") v = await s.observe(req.body);
            else if (phase === "endorse") {
              if (!req.body || Object.keys(req.body).length !== 3 || !req.body.proposal || !req.body.prepare || !req.body.endorsement) throw Error("Invalid endorsement submission");
              v = await s.merge({ slot: req.body.proposal.slot, proposals: [req.body.proposal], package: req.body, votes: [] });
            } else if (phase === "publish" || phase === "seal") {
              const decision = phase === "publish" ? { kind: "publish", certificate: req.body } : { kind: "seal", proposal: req.body };
              v = await s.mergeRecovery({ slot: phase === "publish" ? req.body?.proposal?.slot : req.body?.slot, decision, votes: [] });
            } else if (phase === "commit") v = await s.commit(req.body);
            else if (phase === "prepare") v = await s.vote(req.body, phase);
            else {
              if (!req.body || Object.keys(req.body).length !== 2 || !req.body.proposal || !req.body.prepare) throw Error("Invalid confirmation request");
              v = await s.vote(req.body.proposal, phase, req.body.prepare);
            }
            return res.json(v);
          } catch (e) {
            return res.status(409).json({
              error: "Finality request rejected"
            });
          }
        });
      }
      return {
        start,
        close,
        mount,
        status: () => state
      };
    }
    module.exports = {
      create
    };
