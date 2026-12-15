// Recovered from the verified Turn 16 bundled module; see recovery/reconstruct-runtime.cjs.
"use strict";
    var path2 = require("node:path");
    var crypto2 = require("node:crypto");
    var S = require("./beacon-store.js");
    var LIMIT = 8 * 1024 * 1024;
    var exact6 = (o, keys) => o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
    var check3 = (ok, msg2) => {
      if (!ok) throw Error(msg2);
    };
    function create(config, dir, host) {
      if (config?.enabled !== true) return null;
      check3(["127.0.0.1", "::1"].includes(host), "Beacon requires explicit loopback listener");
      check3(typeof config.context === "string" && /^[a-f0-9]{128}$/.test(config.context), "Pin exact beacon context");
      check3(Array.isArray(config.peers) && config.peers.length <= 9, "Invalid beacon peers");
      const origins = [...new Set(config.peers.map((s) => {
        const u = new URL(s);
        check3(u.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(u.hostname) && u.port && !u.username && !u.password && u.pathname === "/" && !u.search && !u.hash, "Beacon requires loopback peers");
        return u.origin;
      }))];
      const custodyDir = path2.join(dir, "local", "beacon-" + config.context);
      const base = "/intercloud/beacon";
      let controlAt = 0, controlCount = 0;
      let state = "starting", stopped = false, busy = false, timer, store, token, B3, P3, c, info, knowledge, seed = null, failure = null;
      const peerSeen = /* @__PURE__ */ new Map(), cache = /* @__PURE__ */ new Map();
      let local = null, lastDerivation = null;
      function verified(kind, value, fn) {
        const key = kind + ":" + crypto2.createHash("sha512").update(JSON.stringify(value)).digest("hex");
        if (cache.has(key)) return cache.get(key);
        const result = fn();
        if (cache.size >= 512) cache.delete(cache.keys().next().value);
        cache.set(key, result);
        return result;
      }
      const dealHash = (d) => verified("deal", d, () => B3.verifyDeal(c, d));
      const rootFor = (entries) => verified("manifest", entries, () => B3.manifest(c, entries));
      const voteFor = (root, v) => verified("vote", [root, v], () => B3.verifyVote(c, root, v));
      const empty = () => ({
        context: config.context,
        receipts: [],
        proposal: null,
        votes: [],
        reveals: []
      });
      const leader = () => c.custodians[0].id;
      const receiptKey = (x) => x.deal.body.dealer + ":" + x.receipt.body.custodian;
      const revealKey = (x) => x.body.deal + ":" + x.body.custodian;
      function certificate2(k) {
        if (!k.proposal || k.votes.length < info.q) return null;
        const cert = {
          entries: k.proposal.entries,
          votes: k.votes
        };
        verified("certificate", cert, () => B3.certificate(c, cert));
        return cert;
      }
      function merge(k, incoming) {
        check3(exact6(incoming, ["context", "receipts", "proposal", "votes", "reveals"]) && incoming.context === info.id && Array.isArray(incoming.receipts) && incoming.receipts.length <= info.n * c.dealers.length && Array.isArray(incoming.votes) && incoming.votes.length <= info.n && Array.isArray(incoming.reveals) && incoming.reveals.length <= info.n * c.dealers.length, "Invalid gossip envelope");
        const out = B3.bounded(k), known = new Set(out.receipts.map(receiptKey));
        for (const x of incoming.receipts) {
          check3(exact6(x, ["deal", "receipt"]), "Invalid receipt envelope");
          verified("receipt", x, () => B3.verifyReceipt(c, x.deal, x.receipt));
          const key = receiptKey(x);
          if (!known.has(key)) {
            known.add(key);
            out.receipts.push(x);
          }
        }
        if (incoming.proposal !== null) {
          check3(exact6(incoming.proposal, ["entries", "vote"]), "Invalid manifest proposal");
          const root = rootFor(incoming.proposal.entries);
          check3(voteFor(root, incoming.proposal.vote) === leader(), "Manifest proposal must be signed by pinned coordinator");
          if (out.proposal) check3(rootFor(out.proposal.entries) === root, "Competing coordinator proposal");
          else out.proposal = incoming.proposal;
        }
        if (out.proposal) {
          const root = rootFor(out.proposal.entries), votes = new Map(out.votes.map((v) => [v.body.custodian, v]));
          for (const v of [out.proposal.vote, ...incoming.votes]) {
            const id3 = voteFor(root, v);
            if (!votes.has(id3)) votes.set(id3, v);
          }
          out.votes = [...votes.values()].sort((a, b) => a.body.custodian.localeCompare(b.body.custodian));
        } else check3(incoming.votes.length === 0, "Votes without proposal");
        if (incoming.reveals.length) {
          check3(Date.now() >= c.revealAt, "Premature reveal gossip");
          const cert = certificate2(out);
          check3(cert, "Reveals without certificate");
          const reveals = new Map(out.reveals.map((r) => [revealKey(r), r]));
          for (const r of incoming.reveals) {
            verified("reveal", [rootFor(cert.entries), r], () => B3.verifyReveal(c, cert, r));
            const key = revealKey(r);
            if (!reveals.has(key)) reveals.set(key, r);
          }
          out.reveals = [...reveals.values()];
        }
        return B3.bounded(out);
      }
      async function persist(k) {
        if (JSON.stringify(k) === JSON.stringify(knowledge)) return;
        await store.saveGossip(k);
        knowledge = k;
      }
      async function localArtifacts() {
        const snapshot = store.publicState();
        const incoming = {
          ...empty(),
          receipts: snapshot.receipts
        };
        if (snapshot.manifest) {
          if (store.id === leader()) incoming.proposal = snapshot.manifest;
          if (incoming.proposal || knowledge.proposal) incoming.votes = [snapshot.manifest.vote];
        }
        await persist(merge(knowledge, incoming));
        local = snapshot;
      }
      function qualified() {
        const groups = /* @__PURE__ */ new Map();
        for (const x of knowledge.receipts) {
          const h = dealHash(x.deal);
          if (!groups.has(h)) groups.set(h, {
            deal: x.deal,
            receipts: []
          });
          groups.get(h).receipts.push(x.receipt);
        }
        const entries = [...groups.values()].filter((e) => e.receipts.length >= info.q).sort((a, b) => c.dealers.indexOf(a.deal.body.dealer) - c.dealers.indexOf(b.deal.body.dealer));
        return entries;
      }
      async function advance() {
        if (!local || local.manifest && knowledge.proposal && !knowledge.votes.some((v) => v.body.custodian === store.id)) await localArtifacts();
        const now = Date.now();
        if (now < c.freezeAt) {
          if (!knowledge.proposal && store.id === leader() && now >= c.freezeAt - 2e4) {
            const entries = qualified();
            if (entries.length > c.dealerFaults) {
              await store.vote(entries);
              local = null;
              await localArtifacts();
            }
          }
          if (knowledge.proposal && !knowledge.votes.some((v) => v.body.custodian === store.id)) {
            await store.vote(knowledge.proposal.entries);
            local = null;
            await localArtifacts();
          }
        }
        const cert = certificate2(knowledge);
        if (cert && Date.now() >= c.revealAt) {
          for (const e of cert.entries) {
            const dh = dealHash(e.deal);
            if (!local.receipts.some((x) => dealHash(x.deal) === dh) || knowledge.reveals.some((r2) => r2.body.deal === dh && r2.body.custodian === store.id)) continue;
            const r = await store.reveal(cert, e.deal);
            await persist(merge(knowledge, {
              ...empty(),
              reveals: [r]
            }));
          }
          const version = crypto2.createHash("sha256").update(JSON.stringify([cert, knowledge.reveals])).digest("hex");
          if (lastDerivation !== version) {
            try {
              seed = B3.derive(c, cert, knowledge.reveals, info.id);
            } catch (_) {
              seed = null;
            }
            lastDerivation = version;
          }
        }
      }
      async function poll() {
        if (stopped || busy || state !== "running") return;
        busy = true;
        try {
          const results = await Promise.all(origins.map(async (origin) => {
            try {
              const k = await P3.readWire(await fetch(origin + base + "/" + info.id + "/knowledge", {
                redirect: "error",
                cache: "no-store",
                signal: AbortSignal.timeout(1500)
              }), LIMIT);
              return {
                origin,
                k,
                digest: crypto2.createHash("sha256").update(JSON.stringify(k)).digest("hex")
              };
            } catch (_) {
              return null;
            }
          }));
          if (stopped) return;
          for (const x of results) if (x && peerSeen.get(x.origin) !== x.digest) {
            try {
              await persist(merge(knowledge, x.k));
              peerSeen.set(x.origin, x.digest);
            } catch (_) {
            }
          }
          await advance();
          failure = null;
        } catch (e) {
          failure = "Local beacon operation rejected";
        } finally {
          busy = false;
          if (stopped) dispose();
        }
      }
      function dispose() {
        if (store) {
          store.close();
          store = null;
        }
        token?.fill(0);
        token = null;
      }
      async function start() {
        try {
          const loaded = await require("../Intercloud.js").load();
          B3 = loaded.ReplicatedBeacon;
          P3 = loaded.Pilot;
          store = await S.open(custodyDir);
          token = S.readToken(custodyDir);
          c = store.contextData();
          info = B3.context(c);
          check3(store.networkReady && info.id === config.context, "Wrong or legacy custody store");
          check3(config.requireCertifiedContext !== true || store.certifiedContext, "Certified future context required");
          knowledge = empty();
          const saved = store.readGossip();
          if (saved) knowledge = merge(knowledge, saved);
          if (stopped) {
            dispose();
            return;
          }
          state = "running";
          timer = setInterval(() => void poll(), 500);
          timer.unref();
          void poll();
        } catch (e) {
          state = "error";
          failure = "Beacon initialization rejected";
          console.error("[Intercloud beacon] " + e.message);
          dispose();
        }
      }
      function close() {
        stopped = true;
        state = "stopped";
        clearInterval(timer);
        if (!busy) dispose();
      }
      function mount(app2, express2) {
        function guard(req, res, next) {
          res.setHeader("Cache-Control", "no-store");
          const expected = (host === "::1" ? "[::1]" : host) + ":" + req.socket.localPort;
          if (req.get("host") !== expected || req.get("origin") || req.get("forwarded") || req.get("x-forwarded-for") || req.get("x-forwarded-host") || req.get("x-forwarded-proto")) return res.status(403).json({
            error: "Direct loopback only"
          });
          next();
        }
        app2.get(base, guard, (req, res) => res.json({
          state,
          mode: "pinned-replicated-beacon",
          context: config.context,
          epoch: c?.epoch ?? null,
          custodian: store?.id ?? null,
          receiptCount: knowledge?.receipts.length ?? 0,
          voteCount: knowledge?.votes.length ?? 0,
          revealCount: knowledge?.reveals.length ?? 0,
          seed: Date.now() >= (c?.revealAt ?? Infinity) ? seed : null,
          failure
        }));
        function scope(req, res, next) {
          if (state !== "running") return res.status(503).json({
            error: "Beacon unavailable"
          });
          if (req.params.context !== info.id) return res.status(404).json({
            error: "Unknown context"
          });
          next();
        }
        app2.get(base + "/:context/knowledge", guard, scope, (req, res) => res.json(Date.now() < c.revealAt ? {
          ...knowledge,
          reveals: []
        } : knowledge));
        app2.get(base + "/:context/transcript", guard, scope, (req, res) => {
          if (Date.now() < c.revealAt || !seed) return res.status(409).json({
            error: "Beacon not reconstructed"
          });
          res.json({
            context: c,
            certificate: certificate2(knowledge),
            reveals: knowledge.reveals,
            seed
          });
        });
        function control(req, res, next) {
          const h = req.get("authorization") || "";
          if (!token || !/^Bearer [a-f0-9]{64}$/.test(h) || !crypto2.timingSafeEqual(Buffer.from(h.slice(7), "hex"), token)) return res.status(403).json({
            error: "Custody control authorization required"
          });
          if (!req.is("application/json")) return res.status(415).json({
            error: "JSON required"
          });
          const now = Date.now();
          if (now - controlAt >= 1e3) {
            controlAt = now;
            controlCount = 0;
          }
          if (++controlCount > 16) return res.status(429).json({
            error: "Custody rate limit"
          });
          next();
        }
        app2.post(base + "/:context/deal", guard, scope, control, express2.json({
          limit: "128kb",
          strict: true
        }), async (req, res) => {
          if (busy) return res.status(409).json({
            error: "Custody busy; retry"
          });
          busy = true;
          try {
            check3(exact6(req.body, ["deal", "packet"]), "Invalid custody submission");
            const receipt2 = await store.accept(req.body.deal, req.body.packet);
            local = null;
            await localArtifacts();
            res.json(receipt2);
          } catch (_) {
            res.status(409).json({
              error: "Custody request rejected"
            });
          } finally {
            busy = false;
            if (stopped) dispose();
          }
        });
      }
      return {
        start,
        close,
        mount
      };
    }
    module.exports = {
      create
    };
