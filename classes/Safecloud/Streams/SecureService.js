// Recovered from the verified Turn 16 bundled module; see recovery/reconstruct-runtime.cjs.
"use strict";
    var P3 = require("../../../web/js/identity-protocol.js");
    var Store = require("./SecureStore.js");
    var basePaths = ["/Streams", "/action.php/Streams"];
    var namespace = "/streams-v1";
    var error = (status, message3) => Object.assign(Error(message3), { status });
    var deny = () => {
      throw error(403, "Not authorized");
    };
    var bad = () => {
      throw error(400, "Invalid Streams request");
    };
    var resource = (x) => P3.resource(x.publisherId, x.streamName);
    function create(cfg, identity2, dir, listenHost2) {
      if (cfg?.enabled !== true) return null;
      if (!identity2 || !["127.0.0.1", "::1", "localhost"].includes(listenHost2)) throw Error("Secure Streams pilot requires identity and a loopback listener");
      const store = Store.open(dir, { allowAnonymousRead: cfg.allowAnonymousRead === true, backend: cfg.backend ?? "sqlite" });
      const rateLimit = cfg.rateLimit || 96;
      let ns, closed = false, timer, windowStart = 0, count = 0;
      const sockets = /* @__PURE__ */ new Map();
      const scope = (s, p, n, operation) => !!s && identity2.active(s) && identity2.permits(s, { publisherId: p, streamName: n, operation });
      const live = (s, p, n) => !closed && scope(s, p, n, "stream.read") && scope(s, p, n, "stream.subscribe") && store.canReceive(s.userId, p, n);
      function sweep() {
        for (const [socket, s] of sockets) {
          if (!live(s, s.scope.publisherId, s.scope.streamName)) socket.disconnect();
        }
      }
      function publish(event, p, n, data, exclude) {
        for (const [socket, s] of sockets) {
          if (socket === exclude || s.scope.publisherId !== p || s.scope.streamName !== n) continue;
          if (!live(s, p, n)) {
            socket.disconnect();
            continue;
          }
          // Finality may immediately follow a message. Volatile delivery
          // would silently discard that second packet on a busy transport.
          if (event === "Streams/ephemeral") socket.volatile.emit(event, data);
          else if (socket.conn.writeBuffer.length >= 32) socket.disconnect();
          else socket.emit(event, data);
        }
      }
      const bridges = new Map();
      const bridgeFor = (p,n) => bridges.get(JSON.stringify([p,n]));
      const proofs = cfg.witnesses ?? [];
      if (!Array.isArray(proofs) || proofs.length > 8 || proofs.length && cfg.backend !== "safedb")
        throw Error("Streams witnessing requires SafeDB and up to eight pinned scopes");
      const used = new Set();
      for (const config of proofs) {
        const {publisherId:p, streamName:n} = config;
        if (bridgeFor(p,n) || used.has(config.anchor.activity)) throw Error("Duplicate Streams witness scope");
        used.add(config.anchor.activity);
        const bridge = new (require("./Bridge").Bridge)({
          config, store, root:dir, audience:identity2.audiences?.length>1?identity2.audiences:identity2.audience,
          notify(event,status) {
            if (config.delivery === "final-only" && event.message) publish("Streams/message",p,n,event.message);
            publish("Streams/final",p,n,{...status,publisherId:p,streamName:n,ordinal:event.message?.ordinal??null});
          }
        });
        bridges.set(JSON.stringify([p,n]),bridge);
      }
      function mount(app2, express2) {
        const router = express2.Router({ caseSensitive: true, strict: true });
        router.use((req, res, next) => {
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("X-Content-Type-Options", "nosniff");
          res.setHeader("Referrer-Policy", "no-referrer");
          if (closed || !identity2.requestAllowed(req, { allowMissingOrigin: req.method === "GET" })) return res.sendStatus(403);
          const t = Date.now();
          if (t - windowStart >= 1e3) {
            windowStart = t;
            count = 0;
          }
          if (++count > rateLimit) return res.sendStatus(429);
          if (req.method !== "GET" && (req.method !== "POST" && req.method !== "PATCH" || !req.is("application/json"))) return res.sendStatus(415);
          next();
        });
        router.use(express2.json({ limit: "64kb", strict: true }));
        const route = (method, url, fn) => router[method](url, async (req, res) => {
          try {
            const result = await fn(req);
            res.json({ slots: result, timestamp: Date.now() / 1e3 });
          } catch (e) {
            res.status(e.status || 500).json({ error: e.status ? e.message : "Streams request failed" });
          }
        });
        function readActor(req, p, n, anonymous = true) {
          if (req.headers.authorization === void 0 && anonymous && cfg.allowAnonymousRead === true) return "";
          const s = identity2.authenticate(req.headers.authorization,req);
          if (!scope(s, p, n, "stream.read")) deny();
          return s.userId;
        }
        function read(req, kind) {
          const b = req.method === "GET" ? req.query : req.body;
          const keys = kind === "messages" ? ["publisherId", "streamName", "after", "limit"] : ["publisherId", "streamName"];
          if (!P3.exact(b, keys) || !resource(b)) bad();
          const { publisherId: p, streamName: n } = b, user = readActor(req, p, n, kind !== "access");
          if (kind === "stream") return { stream: store.read(user, p, n) };
          if (kind === "access") return store.acl(user, p, n);
          const number = (x) => req.method === "GET" && typeof x === "string" && /^(0|[1-9][0-9]{0,9})$/.test(x) ? Number(x) : x;
          const bridge = bridgeFor(p,n);
          let messages = store.messages(user, p, n, number(b.after), number(b.limit));
          if (bridge?.delivery === "final-only") {
            const version = bridge.status().finalized;
            messages = messages.filter(m=>m.version<=version);
          }
          return { messages, publicKeyHex: store.publicKey, signatureProfile: "safecloud:streams:message:v1" };
        }
        for (const kind of ["stream", "messages", "access"]) {
          route("get", "/" + kind, (req) => read(req, kind));
          route("post", "/read/" + kind, (req) => read(req, kind));
        }
        route("get", "/message", (req) => read(req, "messages"));
        function proof(req,history) {
          const b = req.query;
          const versioned = history && Object.hasOwn(b,"version");
          const keys = ["publisherId","streamName",...(versioned?["version"]:[])];
          if (!P3.exact(b,keys) || !resource(b) || versioned && !/^[1-9][0-9]{0,4}$/.test(b.version)) bad();
          const {publisherId:p,streamName:n} = b;
          const actor = readActor(req,p,n,false);
          store.read(actor,p,n);
          const bridge = bridgeFor(p,n);
          if (!bridge) throw error(404,"No configured witness");
          return history ? bridge.proof(actor,versioned?Number(b.version):null) : bridge.status();
        }
        route("get","/proof",req=>proof(req,true));
        route("get","/finality",req=>proof(req,false));
        function mutation(operation) {
          return async (req) => {
            const s = identity2.authenticate(req.headers.authorization,req), b = req.body;
            if (b?.intent?.stm?.operation !== operation) bad();
            const bridge = bridgeFor(s.scope.publisherId,s.scope.streamName);
            const result = await identity2.execute(s, b, (receipt2) => {
              bridge?.checkAdmission();
              return store.mutate(receipt2, b.payload);
            });
            sweep();
            bridge?.wake();
            if (bridge) result.finality = {state:"provisional",delivery:bridge.delivery};
            if (result.message && bridge?.delivery !== "final-only")
              publish("Streams/message", result.publisherId, result.streamName, result.message);
            return result;
          };
        }
        route("post", "/stream", mutation("stream.create"));
        route("patch", "/stream", mutation("stream.update"));
        for (const name of ["message", "subscribe", "unsubscribe", "access"]) route("post", "/" + name, mutation("stream." + name));
        router.use((req, res) => res.sendStatus(404));
        router.use((e, req, res, next) => res.status(e.status === 413 ? 413 : 400).json({ error: "Invalid Streams request" }));
        for (const base of basePaths) app2.use(base, router);
      }
      function attach(io2) {
        ns = io2.of(namespace);
        ns.use((socket, next) => {
          try {
            if (closed || sockets.size >= 128 || !identity2.requestAllowed(socket.request) || !P3.exact(socket.handshake.auth, ["token"]) || socket.conn.transport.name !== "websocket") deny();
            const s = identity2.authenticate("Bearer " + socket.handshake.auth.token,socket.request), { publisherId: p, streamName: n } = s.scope;
            if (!live(s, p, n)) deny();
            socket.data.streamSession = s;
            next();
          } catch (_) {
            next(Error("Not authorized"));
          }
        });
        ns.on("connection", (socket) => {
          const s = socket.data.streamSession, { publisherId: p, streamName: n } = s.scope;
          if (sockets.size >= 128 || !live(s, p, n)) {
            socket.disconnect();
            return;
          }
          sockets.set(socket, s);
          socket.on("disconnect", () => sockets.delete(socket));
          let start = Date.now(), events2 = 0;
          socket.on("Streams/ephemeral", (data, ack) => {
            const reply = (ok) => {
              if (typeof ack === "function") ack({ ok });
            };
            try {
              const t = Date.now();
              if (t - start >= 1e3) {
                start = t;
                events2 = 0;
              }
              if (++events2 > 20) {
                socket.disconnect();
                return reply(false);
              }
              if (!live(s, p, n)) {
                socket.disconnect();
                return reply(false);
              }
              if (!scope(s, p, n, "stream.ephemeral") || !store.canSend(s.userId, p, n) || !P3.exact(data, ["payload"]) || Buffer.byteLength(P3.canonical(data.payload)) > 4096) return reply(false);
              publish("Streams/ephemeral", p, n, { publisherId: p, streamName: n, byUserId: s.userId, payload: data.payload }, socket);
              reply(true);
            } catch (_) {
              reply(false);
            }
          });
        });
        timer = setInterval(sweep, 500);
        timer.unref();
      }
      function close() {
        closed = true;
        clearInterval(timer);
        for (const socket of sockets.keys()) socket.disconnect();
        sockets.clear();
        for (const bridge of bridges.values()) bridge.close();
        store.close();
      }
      return { mount, attach, close };
    }
    module.exports = { create };
