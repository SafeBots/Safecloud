// Recovered from the verified Turn 16 bundled module; see recovery/reconstruct-runtime.cjs.
"use strict";
    var crypto2 = require("node:crypto");
    var OCP = require("../../../web/js/ocp.js");
    var P3 = require("../../../web/js/identity-protocol.js");
    var { verify: verifyPasskey } = require("../JetOperator.js");
    var { hex: hex6, exact: exact6, user, resource, version, operations } = P3;
    var rnd = () => crypto2.randomBytes(32).toString("hex");
    var now = () => Math.floor(Date.now() / 1e3);
    var hash3 = (v) => crypto2.createHash("sha256").update(v).digest("hex");
    var keyFor = (k) => crypto2.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(k, "hex")]), format: "der", type: "spki" });
    var err2 = (status, message3) => Object.assign(Error(message3), { status });
    var deny = () => {
      throw err2(403, "Not authorized");
    };
    var bad = () => {
      throw err2(400, "Invalid identity request");
    };
    var MAX_SESSIONS = 256;
    var MAX_CHALLENGES = 256;
    var MAX_NONCES = 2048;
    var MAX_TTL = 300;
    function b64(s, max) {
      return typeof s === "string" && s.length > 0 && s.length <= max && /^[A-Za-z0-9_-]+$/.test(s) && Buffer.from(s, "base64url").toString("base64url") === s;
    }
    function scopeOk(s) {
      return exact6(s, ["publisherId", "streamName", "operations"]) && resource(s.publisherId, s.streamName) && Array.isArray(s.operations) && s.operations.length > 0 && s.operations.length <= operations.length && new Set(s.operations).size === s.operations.length && s.operations.every((x) => operations.includes(x));
    }
    function sameResource(a, b) {
      return a.publisherId === b.publisherId && a.streamName === b.streamName;
    }
    function permits(s, stm) {
      return sameResource(s.scope, stm) && s.scope.operations.includes(stm.operation);
    }
    function parseConfig(cfg) {
      const u = new URL(cfg.origin);
      const loop = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
      if (u.origin !== cfg.origin || u.username || u.password || !(u.protocol === "https:" || u.protocol === "http:" && loop && cfg.allowLoopbackHttp === true) || !Array.isArray(cfg.users) ||
          (!cfg.users.length && !(cfg.vault===true && u.protocol==="https:")) || cfg.users.length > 256) throw Error("Invalid identity configuration");
      const sites = new Map([[u.host,u]]);
      const alternates=cfg.origins===undefined?[]:cfg.origins;
      if (!Array.isArray(alternates) || alternates.length>15 || (alternates.length && u.protocol!=='https:'))
        throw Error("Invalid identity origins");
      for(const name of alternates) {
        const site=new URL(require('../JetDomains').originOf(name));
        if(sites.has(site.host))throw Error('Duplicate identity origin');
        sites.set(site.host,site);
      }
      const credentials = /* @__PURE__ */ new Map(), ids = /* @__PURE__ */ new Set(), passkeyKeys = /* @__PURE__ */ new Set();
      for (const entry of cfg.users) {
        if (!exact6(entry, ["userId", "credentials", "scopes"]) || !user(entry.userId) || ids.has(entry.userId) || !Array.isArray(entry.credentials) || !entry.credentials.length || entry.credentials.length > 16 || !Array.isArray(entry.scopes) || !entry.scopes.length || entry.scopes.length > 64 || !entry.scopes.every(scopeOk)) throw Error("Invalid identity enrollment");
        ids.add(entry.userId);
        for (const c of entry.credentials) {
          if (!exact6(c, ["id", "publicKeySpki"]) && !exact6(c, ["id", "publicKeySpki","origin"]) || !b64(c.id, 2048) || !hex6(c.publicKeySpki, 182) || credentials.has(c.id) || passkeyKeys.has(c.publicKeySpki)) throw Error("Invalid or duplicate passkey");
          const k = crypto2.createPublicKey({ key: Buffer.from(c.publicKeySpki, "hex"), format: "der", type: "spki" });
          if (k.asymmetricKeyType !== "ec" || k.asymmetricKeyDetails.namedCurve !== "prime256v1") throw Error("Expected ES256 passkey");
          passkeyKeys.add(c.publicKeySpki);
          const origin=Object.hasOwn(c,'origin') ? c.origin : u.origin;
          if (![...sites.values()].some(x=>x.origin===origin)) throw Error("Passkey must have an approved identity origin");
          credentials.set(c.id, { origin,userId: entry.userId, credential: { ...c }, scopes: structuredClone(entry.scopes) });
        }
      }
      const ttl = cfg.sessionSeconds ?? 900;
      if (!Number.isSafeInteger(ttl) || ttl < 30 || ttl > 3600) throw Error("Invalid session duration");
      return { u, loop, credentials, ttl, sites };
    }
    function createService(cfg = {},appDir) {
      if (cfg.enabled !== true) return null;
      const { u, loop, credentials, ttl, sites } = parseConfig(cfg), audience = u.origin + "/Safecloud/identity";
      const audiences = [...sites.values()].map(site=>site.origin+'/Safecloud/identity');
      const siteOf=req=>sites.get(req.headers.host);
      const challenges = /* @__PURE__ */ new Map(), sessions = /* @__PURE__ */ new Map(), tokens = /* @__PURE__ */ new Map();
      let closed = false;
      function drop(s) {
        sessions.delete(s.sessionId);
        tokens.delete(s.tokenHash);
        s.nonces.clear();
        s.revoked.clear();
      }
      function prune(t) {
        for (const [k, c] of challenges) if (c.exp <= t) challenges.delete(k);
        for (const s of sessions.values()) if (s.exp <= t) drop(s);
      }
      function active(s, t = now()) {
        return !closed && !!s && sessions.get(s.sessionId) === s && s.exp > t;
      }
      const vault=cfg.vault===true?require('./Vault').create(appDir,active):null;
      function authenticate(header,req) {
        prune(now());
        if (closed || typeof header !== "string" || !/^Bearer [a-f0-9]{64}$/.test(header)) throw err2(401, "Session required");
        const s = tokens.get(hash3(header.slice(7)));
        if (!active(s) || s.origin!==siteOf(req)?.origin) throw err2(401, "Session required");
        return s;
      }
      function options(body,site) {
        const t = now();
        prune(t);
        if (closed) deny();
        if (!exact6(body, ["credentialId", "signingKey", "scope"]) || !b64(body.credentialId, 2048) || !hex6(body.signingKey, 64) || !scopeOk(body.scope)) bad();
        const entry = credentials.get(body.credentialId);
        if (!entry || site.origin!==entry.origin || !entry.scopes.some((s) => sameResource(s, body.scope) && body.scope.operations.every((op) => s.operations.includes(op)))) deny();
        if (challenges.size >= MAX_CHALLENGES) throw err2(429, "Challenge capacity reached");
        const challenge = crypto2.randomBytes(32).toString("base64url");
        challenges.set(challenge, { entry, signingKey: body.signingKey, scope: structuredClone(body.scope), exp: t + 120 });
        return { ...(vault?{vault:true}:{}),challenge, rpId: site.hostname, userVerification: "required", timeout: 6e4, allowCredentials: [{ id: body.credentialId, type: "public-key" }] };
      }
      function login(body,site) {
        const t = now();
        prune(t);
        if (closed) deny();
        if (!exact6(body, ["id", "response", "keyProof"]) || !b64(body.id, 2048) || !hex6(body.keyProof, 128) || !exact6(body.response, ["clientDataJSON", "authenticatorData", "signature"]) || !b64(body.response.clientDataJSON, 8192) || !b64(body.response.authenticatorData, 8192) || !b64(body.response.signature, 512)) bad();
        let c;
        try {
          c = JSON.parse(Buffer.from(body.response.clientDataJSON, "base64url")).challenge;
        } catch (_) {
          bad();
        }
        const pending = challenges.get(c);
        challenges.delete(c);
        if (!pending || pending.exp <= t || pending.entry.origin!==site.origin || pending.entry.credential.id !== body.id || !verifyPasskey(body, c, site.origin, [pending.entry.credential]) || !crypto2.verify(null, Buffer.from(P3.loginMessage(c)), keyFor(pending.signingKey), Buffer.from(body.keyProof, "hex"))) deny();
        if (sessions.size >= MAX_SESSIONS) throw err2(429, "Session capacity reached");
        const token = rnd(), s = { origin:site.origin, credentialId:body.id, sessionId: rnd(), tokenHash: hash3(token), userId: pending.entry.userId, signingKey: pending.signingKey, scope: pending.scope, exp: t + ttl, nonces: /* @__PURE__ */ new Map(), revoked: /* @__PURE__ */ new Set() };
        sessions.set(s.sessionId, s);
        tokens.set(s.tokenHash, s);
        return { ...publicSession(s), token };
      }
      function publicSession(s) {
        return { sessionId: s.sessionId, userId: s.userId, signingKey: s.signingKey, scope: structuredClone(s.scope), exp: s.exp, audience:s.origin+'/Safecloud/identity' };
      }
      function envelope(c, sub, fields, s, t) {
        if (!exact6(c, ["ocp", "iss", "sub", "nbf", "exp", "stm", "sig"]) || c.ocp !== 1 || c.sub !== sub || c.iss !== "data:key/ed25519;hex," + s.signingKey || !hex6(c.sig, 128) || !Number.isSafeInteger(c.nbf) || !Number.isSafeInteger(c.exp) || c.nbf > t || c.exp <= t || c.exp > s.exp || c.exp - c.nbf > MAX_TTL || !exact6(c.stm, fields)) deny();
        const m = c.stm;
        if (m.audience !== s.origin+'/Safecloud/identity' || m.sessionId !== s.sessionId || m.byUserId !== s.userId || !hex6(m.nonce, 64) || !resource(m.publisherId, m.streamName) || !permits(s, m)) deny();
        return m;
      }
      async function verified(c, s) {
        const v = await OCP.verify(c);
        if (!v.ok || v.pub !== s.signingKey || !active(s)) deny();
      }
      async function authorize(s, body, commit) {
        if (!active(s)) deny();
        if (!exact6(body, ["intent", "payload", "grant"])) bad();
        const t = now(), c = body.intent, m = envelope(c, "safecloud:identity:intent", P3.intentFields, s, t);
        if (!hex6(m.payloadHash, 64) || !version(m.expectedVersion) || hash3(P3.canonical(body.payload)) !== m.payloadHash) deny();
        await verified(c, s);
        let issuer = null, g = null;
        if (m.publisherId !== s.userId && (body.grant !== null || !commit)) {
          g = body.grant;
          issuer = sessions.get(g?.stm?.sessionId);
          if (!active(issuer) || issuer.origin!==s.origin) deny();
          const a = envelope(g, "safecloud:identity:delegate", P3.grantFields, issuer, t);
          if (issuer.userId !== m.publisherId || a.delegateUserId !== s.userId || a.delegateSessionId !== s.sessionId || a.delegateKey !== s.signingKey || !sameResource(a, m) || a.operation !== m.operation || c.exp > g.exp || issuer.revoked.has(a.nonce)) deny();
          await verified(g, issuer);
        } else if (body.grant !== null) deny();
        const end = now();
        if (!active(s, end) || c.exp <= end || issuer && (!active(issuer, end) || g.exp <= end || issuer.revoked.has(g.stm.nonce))) deny();
        for (const [n, e] of s.nonces) if (e <= end) s.nonces.delete(n);
        if (s.nonces.has(m.nonce)) throw err2(409, "Intent replay");
        if (s.nonces.size >= MAX_NONCES) throw err2(429, "Replay capacity reached");
        const receipt2 = { accepted: true, executed: false, byUserId: s.userId, publisherId: m.publisherId, streamName: m.streamName, intent: structuredClone(c), grant: g ? structuredClone(g) : null };
        const result = commit ? commit({ ...receipt2, acceptedAt: end }) : receipt2;
        s.nonces.set(m.nonce, c.exp);
        return result;
      }
      const accept = (s, body) => authorize(s, body, null);
      function execute(s, body, commit) {
        if (typeof commit !== "function") throw Error("Synchronous executor required");
        return authorize(s, body, commit);
      }
      function requestAllowed(req, { allowMissingOrigin = false } = {}) {
        const h = req.headers, forwarded = Object.keys(h).some((k) => /^(forwarded$|x-forwarded-|x-real-ip$|cf-|via$)/i.test(k));
        const site=siteOf(req);
        if (closed || !site || (h.origin!==site.origin && !(allowMissingOrigin && h.origin===undefined))) return false;
        const directLocal=["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
        const directHttp = loop && site.protocol === "http:" && directLocal && !forwarded;
        const tlsProxy = cfg.allowLoopbackTlsProxy===true && directLocal && h["x-forwarded-proto"]==="https";
        return !!(site.protocol === "https:" && (req.socket.encrypted && !forwarded || tlsProxy) || directHttp);
      }
      // Empty enrollment is useful only for collecting public records. No
      // credential becomes an account until the operator pins it in config.
      function accountPageAllowed(req) {
        return !!vault && siteOf(req)?.protocol==='https:' && requestAllowed(req,{allowMissingOrigin:true});
      }
      function revoke(s, body) {
        if (!active(s) || !exact6(body, ["nonce"]) || !hex6(body.nonce, 64)) bad();
        if (s.revoked.size >= MAX_NONCES && !s.revoked.has(body.nonce)) throw err2(429, "Revocation capacity reached");
        s.revoked.add(body.nonce);
        return { revoked: true };
      }
      function mount(app2, express2) {
        const base = "/Safecloud/identity", router = express2.Router({ caseSensitive: true, strict: true });
        let windowStart = 0, count = 0;
        router.use((req, res, next) => {
          res.removeHeader("Access-Control-Allow-Origin");
          res.removeHeader("Access-Control-Allow-Headers");
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("X-Content-Type-Options", "nosniff");
          res.setHeader("Referrer-Policy", "no-referrer");
          if (!requestAllowed(req)) return res.sendStatus(403);
          if (req.method !== "POST" || !req.is("application/json")) return res.sendStatus(415);
          const t = Date.now();
          if (t - windowStart >= 1e3) {
            windowStart = t;
            count = 0;
          }
          if (++count > 64) return res.sendStatus(429);
          next();
        });
        router.use(express2.json({ limit: "64kb", strict: true }));
        const route = (p, fn, auth = true) => router.post(p, async (req, res) => {
          try {
            res.json(await fn(auth ? authenticate(req.headers.authorization,req) : null, req.body,siteOf(req)));
          } catch (e) {
            res.status(e.status || 400).json({ error: e.status ? e.message : "Invalid identity request" });
          }
        });
        route("/options", (_, b,site) => options(b,site), false);
        route("/login", (_, b,site) => login(b,site), false);
        route("/session", (s, b) => {
          if (!exact6(b, [])) bad();
          return publicSession(s);
        });
        route("/logout", (s, b) => {
          if (!exact6(b, [])) bad();
          drop(s);
          return { revoked: true };
        });
        route("/revoke-grant", revoke);
        route("/intent", accept);
        if (vault) route("/vault",vault.handle);
        router.use((e, req, res, next) => res.status(e.status === 413 ? 413 : 400).json({ error: "Invalid identity request" }));
        app2.use(base, router);
      }
      function close() {
        if (closed) return;
        closed = true;
        vault?.close();
        challenges.clear();
        for (const s of sessions.values()) drop(s);
      }
      function activeClientCount() {
        prune(now());
        return new Set([...sessions.values()].map((s) => s.userId)).size;
      }
      return { mount, close, authenticate, accept, execute, active, permits, accountPageAllowed, requestAllowed, activeClientCount, audience, audiences };
    }
    module.exports = { createService };
