// Recovered from the verified Turn 16 bundled module; see recovery/reconstruct-runtime.cjs.
"use strict";
    var fs2 = require("node:fs");
    var path2 = require("node:path");
    var crypto2 = require("node:crypto");
    var { DatabaseSync } = require("node:sqlite");
    var P3 = require("../../../web/js/identity-protocol.js");
    var { READ_LEVEL: R, WRITE_LEVEL: W2, ADMIN_LEVEL: A } = require("./Levels.js");
    var fail2 = (status, message3) => {
      throw Object.assign(Error(message3), { status });
    };
    var denied = () => fail2(403, "Not authorized");
    var bad = () => fail2(400, "Invalid Streams request");
    var hash3 = (s) => crypto2.createHash("sha256").update(s).digest("hex");
    var level = (n) => Number.isInteger(n) && n >= 0 && n <= 40;
    var axes = ["readLevel", "writeLevel", "adminLevel"];
    var levels = (x) => axes.map((k) => x[k]);
    var empty = () => ({ readLevel: 0, writeLevel: 0, adminLevel: 0 });
    var full = () => ({ readLevel: 40, writeLevel: 40, adminLevel: 40 });
    var merge = (a, b, caps = [40, 40, 40]) => axes.forEach((k, i) => a[k] = Math.max(a[k], Math.min(b[k], caps[i])));
    var text = (v, max) => typeof v === "string" && Buffer.byteLength(v) <= max;
    var resource = (x) => P3.resource(x.publisherId, x.streamName);
    var exact6 = P3.exact;
    var maxJournal = 8192;
    var schema = `
CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS streams_stream (
 publisherId TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
 title TEXT NOT NULL, content TEXT NOT NULL, attributes TEXT NOT NULL,
 readLevel INTEGER NOT NULL, writeLevel INTEGER NOT NULL, adminLevel INTEGER NOT NULL,
 inheritAccess TEXT NOT NULL, version INTEGER NOT NULL, messageCount INTEGER NOT NULL DEFAULT 0,
 insertedTime TEXT NOT NULL, updatedTime TEXT NOT NULL,
 PRIMARY KEY(publisherId,name));
CREATE TABLE IF NOT EXISTS streams_access (
 publisherId TEXT NOT NULL, streamName TEXT NOT NULL, ofUserId TEXT NOT NULL,
 readLevel INTEGER NOT NULL, writeLevel INTEGER NOT NULL, adminLevel INTEGER NOT NULL,
 grantedByUserId TEXT NOT NULL, PRIMARY KEY(publisherId,streamName,ofUserId),
 FOREIGN KEY(publisherId,streamName) REFERENCES streams_stream(publisherId,name));
CREATE TABLE IF NOT EXISTS streams_subscription (
 publisherId TEXT NOT NULL, streamName TEXT NOT NULL, ofUserId TEXT NOT NULL,
 PRIMARY KEY(publisherId,streamName,ofUserId),
 FOREIGN KEY(publisherId,streamName) REFERENCES streams_stream(publisherId,name));
CREATE TABLE IF NOT EXISTS streams_message (
 publisherId TEXT NOT NULL, streamName TEXT NOT NULL, ordinal INTEGER NOT NULL,
 version INTEGER NOT NULL, byUserId TEXT NOT NULL, type TEXT NOT NULL,
 content TEXT NOT NULL, instructions TEXT NOT NULL, insertedTime TEXT NOT NULL,
 prev_hash TEXT NOT NULL, hash TEXT NOT NULL, sig TEXT NOT NULL,
 intent TEXT NOT NULL, grant TEXT NOT NULL,
 PRIMARY KEY(publisherId,streamName,ordinal),
 FOREIGN KEY(publisherId,streamName) REFERENCES streams_stream(publisherId,name));
CREATE TABLE IF NOT EXISTS streams_intent (
 sessionId TEXT NOT NULL, nonce TEXT NOT NULL, publisherId TEXT NOT NULL,
 streamName TEXT NOT NULL, version INTEGER NOT NULL, intent TEXT NOT NULL,
 payload TEXT NOT NULL, grant TEXT NOT NULL, authority TEXT NOT NULL,
 PRIMARY KEY(sessionId,nonce), UNIQUE(publisherId,streamName,version));`;
    function open(dir, { allowAnonymousRead = false, backend = "sqlite" } = {}) {
      const folder = path2.join(dir, "local", "secure-streams-v1");
      fs2.mkdirSync(folder, { recursive: true, mode: 448 });
      if (!fs2.lstatSync(folder).isDirectory()) throw Error("Invalid secure Streams directory");
      fs2.chmodSync(folder, 448);
      const Adapter = require("./SafeDBStore");
      const release = require("../DB/WriterLock").acquire(folder, {requireOS:backend === "safedb"});
      let db;
      try {
        if (backend === "safedb") db = Adapter.factory(schema).open(dir);
        else if (backend === "sqlite") {
          if (Adapter.isActivated(dir)) throw Error("SafeDB activated; refusing SQLite fallback");
          const file = path2.join(folder, "streams.sqlite");
          if (fs2.existsSync(file) && !fs2.lstatSync(file).isFile()) throw Error("Invalid secure Streams database");
          db = new DatabaseSync(file);
          fs2.chmodSync(file, 384);
        } else throw Error("Unknown secure Streams backend");
      } catch(e) { try { if(db)db.close(); } finally { release(); } throw e; }
      const close = () => { try { db.close(); } finally { release(); } };
      let privateKey, publicKey;
      const stmt = (sql) => db.prepare(sql);
      const get = (sql, ...args) => stmt(sql).get(...args);
      const all2 = (sql, ...args) => stmt(sql).all(...args);
      const run = (sql, ...args) => stmt(sql).run(...args);
      function transaction(fn) {
        db.exec("BEGIN IMMEDIATE");
        try {
          const r = fn();
          db.exec("COMMIT");
          return r;
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
      }
      try {
        if (backend === "sqlite") {
          db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;");
          transaction(() => {
            db.exec(schema);
            let key = get("SELECT value FROM meta WHERE name='signingKey'");
            if (!key) {
              if (get("SELECT count(*) AS n FROM streams_intent").n) throw Error("Missing Streams signing key");
              key = { value: crypto2.generateKeyPairSync("ed25519").privateKey.export({ format: "der", type: "pkcs8" }).toString("hex") };
              run("INSERT INTO meta VALUES (?,?)", "signingKey", key.value);
              run("INSERT INTO meta VALUES (?,?)", "schema", "secure-streams-v1");
            }
          });
        }
        if (get("SELECT value FROM meta WHERE name='schema'")?.value !== "secure-streams-v1") throw Error("Unknown secure Streams schema");
        const key = get("SELECT value FROM meta WHERE name='signingKey'");
        if (!key) throw Error("Missing Streams signing key");
        privateKey = crypto2.createPrivateKey({ key: Buffer.from(key.value, "hex"), format: "der", type: "pkcs8" });
        if (privateKey.asymmetricKeyType !== "ed25519") throw Error("Invalid Streams signing key");
        publicKey = crypto2.createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
      } catch (e) { close(); throw e; }
      function stream(p, n) {
        return get("SELECT * FROM streams_stream WHERE publisherId=? AND name=?", p, n);
      }
      function resolve(user, s, trail = /* @__PURE__ */ new Set(), budget = { n: 0 }) {
        if (!s) return { levels: empty(), direct: false };
        if (user && user === s.publisherId) return { levels: full(), direct: true };
        const key = JSON.stringify([s.publisherId, s.name]);
        if (trail.has(key) || trail.size >= 8 || ++budget.n > 64) denied();
        const result = { readLevel: s.readLevel, writeLevel: user ? s.writeLevel : 0, adminLevel: 0 };
        if (!user) return { levels: result, direct: false };
        const direct = get("SELECT * FROM streams_access WHERE publisherId=? AND streamName=? AND ofUserId=?", s.publisherId, s.name, user);
        if (direct) return { levels: Object.fromEntries(axes.map((k) => [k, direct[k]])), direct: true };
        const next = new Set(trail).add(key);
        let inherited = null;
        for (const [p, n, caps] of JSON.parse(s.inheritAccess)) {
          const parent = resolve(user, stream(p, n), next, budget);
          if (parent.direct) {
            const capped = Object.fromEntries(axes.map((k, i) => [k, Math.min(parent.levels[k], caps[i])]));
            if (inherited) for (const k of axes) inherited[k] = Math.min(inherited[k], capped[k]);
            else inherited = capped;
          } else merge(result, parent.levels, caps);
        }
        return inherited ? { levels: inherited, direct: true } : { levels: result, direct: false };
      }
      const effective = (user, s) => resolve(user, s).levels;
      function access(user, s, axis, min) {
        if (!s || !user && !allowAnonymousRead) denied();
        const a = effective(user, s);
        if (a[axis] < min) denied();
        return a;
      }
      function policy(p, n, x) {
        if (!levels(x).every(level) || x.adminLevel !== 0 || !Array.isArray(x.inheritAccess) || x.inheritAccess.length > 4) bad();
        const seen = /* @__PURE__ */ new Set();
        for (const entry of x.inheritAccess) {
          if (!Array.isArray(entry) || entry.length !== 3 || entry[0] !== p || !P3.stream(entry[1]) || !Array.isArray(entry[2]) || entry[2].length !== 3 || !entry[2].every(level) || seen.has(entry[1]) || !stream(p, entry[1])) bad();
          seen.add(entry[1]);
        }
        function visit(name, trail, budget) {
          if (trail.has(name) || trail.size >= 8 || ++budget.n > 64) bad();
          const node = name === n ? x : stream(p, name);
          if (!node) bad();
          const children = name === n ? x.inheritAccess : JSON.parse(node.inheritAccess);
          for (const e of children) visit(e[1], new Set(trail).add(name), budget);
        }
        visit(n, /* @__PURE__ */ new Set(), { n: 0 });
        for (const row of all2("SELECT name FROM streams_stream WHERE publisherId=?", p)) visit(row.name, /* @__PURE__ */ new Set(), { n: 0 });
      }
      function content(x) {
        if (!text(x.title, 512) || !text(x.content, 8192) || !x.attributes || typeof x.attributes !== "object" || Array.isArray(x.attributes) || !text(P3.canonical(x.attributes), 8192)) bad();
      }
      function view(s, a) {
        const { publisherId, name, type, title, content: content2, attributes, version, messageCount, insertedTime, updatedTime } = s;
        return { publisherId, name, type, title, content: content2, ...a.readLevel >= R.fields ? { attributes: JSON.parse(attributes) } : {}, version, messageCount, insertedTime, updatedTime, ...a };
      }
      function read(user, p, n) {
        const s = stream(p, n), a = access(user, s, "readLevel", R.content);
        return view(s, a);
      }
      function decodeMessage(m) {
        return { ...m, intent: JSON.parse(m.intent), grant: JSON.parse(m.grant) };
      }
      function messages(user, p, n, after, limit) {
        const s = stream(p, n);
        access(user, s, "readLevel", R.messages);
        if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 32) bad();
        return all2("SELECT * FROM streams_message WHERE publisherId=? AND streamName=? AND ordinal>? ORDER BY ordinal LIMIT ?", p, n, after, limit).map(decodeMessage);
      }
      function acl(user, p, n) {
        const s = stream(p, n);
        access(user, s, "adminLevel", A.manage);
        return { policy: { readLevel: s.readLevel, writeLevel: s.writeLevel, adminLevel: s.adminLevel, inheritAccess: JSON.parse(s.inheritAccess) }, access: all2("SELECT * FROM streams_access WHERE publisherId=? AND streamName=? ORDER BY ofUserId", p, n) };
      }
      function subscribed(user, p, n) {
        return !!get("SELECT 1 FROM streams_subscription WHERE publisherId=? AND streamName=? AND ofUserId=?", p, n, user);
      }
      function canReceive(user, p, n) {
        try {
          const a = access(user, stream(p, n), "readLevel", R.messages);
          return !!user && a.writeLevel >= W2.join && subscribed(user, p, n);
        } catch (_) {
          return false;
        }
      }
      function canSend(user, p, n) {
        return canReceive(user, p, n) && effective(user, stream(p, n)).writeLevel >= W2.ephemeral;
      }
      function mutate(receipt2, payload) {
        return transaction(() => {
          const { intent, grant, byUserId: user, publisherId: p, streamName: n } = receipt2, m = intent.stm;
          if (!resource(m) || m.byUserId !== user || m.publisherId !== p || m.streamName !== n) bad();
          if (get("SELECT 1 FROM streams_intent WHERE sessionId=? AND nonce=?", m.sessionId, m.nonce)) fail2(409, "Intent replay");
          if (get("SELECT count(*) AS n FROM streams_intent").n >= maxJournal) fail2(429, "Streams pilot journal capacity reached");
          const s = stream(p, n), owner = user === p, at = (/* @__PURE__ */ new Date()).toISOString();
          let v, message3 = null, a = empty();
          if (m.operation === "stream.create") {
            if (!owner) denied();
            if (s || m.expectedVersion !== null) fail2(409, "Version conflict");
            if (!exact6(payload, ["type", "title", "content", "attributes", "readLevel", "writeLevel", "adminLevel", "inheritAccess"]) || !text(payload.type, 128) || !payload.type) bad();
            content(payload);
            policy(p, n, payload);
            if (get("SELECT count(*) AS n FROM streams_stream").n >= 256) fail2(429, "Stream capacity reached");
            v = 1;
            a = full();
            run("INSERT INTO streams_stream VALUES (?,?,?,?,?,?,?,?,?,?,?,0,?,?)", p, n, payload.type, payload.title, payload.content, P3.canonical(payload.attributes), ...levels(payload), P3.canonical(payload.inheritAccess), v, at, at);
          } else {
            if (!s) denied();
            a = effective(user, s);
            v = s.version + 1;
            switch (m.operation) {
              case "stream.update":
                if (a.writeLevel < W2.edit) denied();
                break;
              case "stream.access":
                if (a.adminLevel < A.manage) denied();
                break;
              case "stream.message":
                if (a.writeLevel < W2.post || a.readLevel < R.messages) denied();
                break;
              case "stream.subscribe":
                if (a.writeLevel < W2.join || a.readLevel < R.messages) denied();
                break;
              case "stream.unsubscribe":
                if (!subscribed(user, p, n)) denied();
                break;
              // a user may leave their own existing subscription
              default:
                bad();
            }
            if (m.expectedVersion !== s.version) fail2(409, "Version conflict");
            switch (m.operation) {
              case "stream.update":
                if (exact6(payload, ["title", "content", "attributes"])) {
                  content(payload);
                  run("UPDATE streams_stream SET title=?,content=?,attributes=? WHERE publisherId=? AND name=?", payload.title, payload.content, P3.canonical(payload.attributes), p, n);
                } else if (exact6(payload, ["readLevel", "writeLevel", "adminLevel", "inheritAccess"])) {
                  if (!owner) denied();
                  policy(p, n, payload);
                  run("UPDATE streams_stream SET readLevel=?,writeLevel=?,adminLevel=?,inheritAccess=? WHERE publisherId=? AND name=?", ...levels(payload), P3.canonical(payload.inheritAccess), p, n);
                } else bad();
                break;
              case "stream.access": {
                const remove = exact6(payload, ["ofUserId", "remove"]) && payload.remove === true;
                if (!remove && (!exact6(payload, ["ofUserId", ...axes]) || !levels(payload).every(level)) || !P3.user(payload.ofUserId) || payload.ofUserId === p) bad();
                const old = get("SELECT * FROM streams_access WHERE publisherId=? AND streamName=? AND ofUserId=?", p, n, payload.ofUserId);
                if (!owner && (remove || payload.ofUserId === user || payload.adminLevel !== 0 || old?.adminLevel > 0 || payload.readLevel > a.readLevel || payload.writeLevel > a.writeLevel || effective(payload.ofUserId, s).adminLevel >= A.manage)) denied();
                if (remove) run("DELETE FROM streams_access WHERE publisherId=? AND streamName=? AND ofUserId=?", p, n, payload.ofUserId);
                else run("INSERT INTO streams_access VALUES (?,?,?,?,?,?,?) ON CONFLICT(publisherId,streamName,ofUserId) DO UPDATE SET readLevel=excluded.readLevel,writeLevel=excluded.writeLevel,adminLevel=excluded.adminLevel,grantedByUserId=excluded.grantedByUserId", p, n, payload.ofUserId, ...levels(payload), user);
                break;
              }
              case "stream.message": {
                if (!exact6(payload, ["type", "content", "instructions"]) || !text(payload.type, 128) || !payload.type || !text(payload.content, 8192) || !text(payload.instructions, 4096)) bad();
                if (s.type === "Safecloud/room") require("./Room").validate(s,payload,all2);
                const ordinal = s.messageCount + 1, prev_hash = ordinal === 1 ? "" : get("SELECT hash FROM streams_message WHERE publisherId=? AND streamName=? AND ordinal=?", p, n, ordinal - 1)?.hash;
                if (prev_hash === void 0) throw Error("Broken message history");
                // OCP v1 signs nested member order. Preserve it in storage; receipt hashing remains recursively canonical.
                const fields = { publisherId: p, streamName: n, ordinal, version: v, byUserId: user, ...payload, insertedTime: at, prev_hash, intent, grant };
                const digest4 = hash3("safecloud:streams:message:v1:" + P3.canonical(fields)), sig3 = crypto2.sign(null, Buffer.from(digest4, "hex"), privateKey).toString("hex");
                run("INSERT INTO streams_message VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)", p, n, ordinal, v, user, payload.type, payload.content, payload.instructions, at, prev_hash, digest4, sig3, JSON.stringify(intent), JSON.stringify(grant));
                run("UPDATE streams_stream SET messageCount=? WHERE publisherId=? AND name=?", ordinal, p, n);
                message3 = { ...fields, hash: digest4, sig: sig3 };
                break;
              }
              case "stream.subscribe":
              case "stream.unsubscribe":
                if (!exact6(payload, [])) bad();
                if (m.operation === "stream.subscribe") run("INSERT OR IGNORE INTO streams_subscription VALUES (?,?,?)", p, n, user);
                else run("DELETE FROM streams_subscription WHERE publisherId=? AND streamName=? AND ofUserId=?", p, n, user);
                break;
            }
            run("UPDATE streams_stream SET version=?,updatedTime=? WHERE publisherId=? AND name=?", v, at, p, n);
          }
          const decision = require('./Receipt').issue(privateKey, receipt2, payload, v, a, message3);
          run("INSERT INTO streams_intent VALUES (?,?,?,?,?,?,?,?,?)", m.sessionId, m.nonce, p, n, v, JSON.stringify(intent), P3.canonical(payload), JSON.stringify(grant), P3.canonical({ byUserId: user, owner, levels: a, previousVersion: s?.version ?? null, ...(decision ? {decision} : {}) }));
          return { accepted: true, executed: true, byUserId: user, publisherId: p, streamName: n, version: v, message: message3 };
        });
      }
      // Internal read port for the trusted proof publisher. No raw SQL or
      // unfiltered history is exposed on the HTTP or socket interface.
      function event(p, n, version) {
        const r = get("SELECT * FROM streams_intent WHERE publisherId=? AND streamName=? AND version=?", p, n, version);
        if (!r) return null;
        const decision = JSON.parse(r.authority).decision;
        if (!decision) throw Error("Legacy record has no original service decision");
        const intent = JSON.parse(r.intent);
        const message = intent.stm.operation === "stream.message"
          ? decodeMessage(get("SELECT * FROM streams_message WHERE publisherId=? AND streamName=? AND version=?", p, n, version))
          : null;
        return {intent, grant: JSON.parse(r.grant), payload: JSON.parse(r.payload), message, decision: JSON.parse(decision)};
      }
      return { read, messages, acl, canReceive, canSend, mutate, event, publicKey, close };
    }
    module.exports = { open, schema };
