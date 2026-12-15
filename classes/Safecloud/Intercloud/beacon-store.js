// Recovered from the verified Turn 16 bundled module; see recovery/reconstruct-runtime.cjs.
"use strict";
    var crypto2 = require("node:crypto");
    var fs2 = require("node:fs");
    var path2 = require("node:path");
    var {
      DatabaseSync
    } = require("node:sqlite");
    var load = () => require("../Intercloud.js").load();
    var check3 = (ok, m) => {
      if (!ok) throw Error(m);
    };
    function read(file, max) {
      const fd = fs2.openSync(file, fs2.constants.O_RDONLY | (fs2.constants.O_NOFOLLOW || 0));
      try {
        const s = fs2.fstatSync(fd);
        check3(s.isFile() && !(s.mode & 63) && s.size <= max, "Unsafe beacon file");
        return fs2.readFileSync(fd);
      } finally {
        fs2.closeSync(fd);
      }
    }
    function write(file, data) {
      const fd = fs2.openSync(file, "wx", 384);
      try {
        fs2.writeFileSync(fd, data);
        fs2.fsyncSync(fd);
      } finally {
        fs2.closeSync(fd);
      }
    }
    function privateDir(dir) {
      const s = fs2.lstatSync(dir);
      check3(s.isDirectory() && !(s.mode & 63), "Unsafe beacon directory");
    }
    function dbAt(dir) {
      const file = path2.join(dir, "custody.sqlite");
      const s = fs2.lstatSync(file);
      check3(s.isFile() && !(s.mode & 63), "Unsafe or missing custody database");
      const db = new DatabaseSync(file);
      try {
        db.exec("PRAGMA busy_timeout=0; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;");
        return db;
      } catch (e) {
        db.close();
        throw e;
      }
    }
    async function keys(dir, c) {
      const P3 = await load(), B3 = P3.ReplicatedBeacon, seed = read(path2.join(dir, "sign.seed"), 32), kem = read(path2.join(dir, "kem.key"), 3168);
      let signer;
      try {
        check3(seed.length === 32 && kem.length === 3168, "Invalid key length");
        signer = await P3.Certificates.createSigner(seed);
        B3.checkKey(c, signer.id, kem);
        return {
          B: B3,
          signer,
          kem
        };
      } catch (e) {
        signer?.close();
        kem.fill(0);
        throw e;
      } finally {
        seed.fill(0);
      }
    }
    async function verifyAuthorization(P3, c, a) {
      check3(a && Object.keys(a).length === 4 && a.anchor && a.genesis && Array.isArray(a.history) && Array.isArray(a.votes), "Invalid context authorization");
      const v = await P3.Certificates.createVerifier(a.anchor, a.genesis, a.history);
      return P3.Certificates.verifyContextCertificate(a.anchor, v.status().roster, c, a.votes);
    }
    async function initialize(dir, c, seed, kem, authorization) {
      const P3 = await load(), B3 = P3.ReplicatedBeacon;
      c = B3.bounded(c);
      if (authorization !== void 0) {
        authorization = B3.bounded(authorization);
        await verifyAuthorization(P3, c, authorization);
      }
      const info = B3.context(c), signer = await P3.Certificates.createSigner(seed);
      try {
        B3.checkKey(c, signer.id, kem);
        check3(Date.now() < c.freezeAt, "Commitment window closed");
        fs2.mkdirSync(dir, {
          mode: 448
        });
        privateDir(dir);
        write(path2.join(dir, "context.json"), JSON.stringify(c));
        if (authorization !== void 0) write(path2.join(dir, "context-authorization.json"), JSON.stringify(authorization));
        write(path2.join(dir, "sign.seed"), seed);
        write(path2.join(dir, "kem.key"), kem);
        write(path2.join(dir, "control.token"), crypto2.randomBytes(32));
        write(path2.join(dir, "custody.sqlite"), "");
        const db = dbAt(dir);
        try {
          db.exec("BEGIN IMMEDIATE; CREATE TABLE meta (id INTEGER PRIMARY KEY CHECK(id=1), context TEXT NOT NULL, signer TEXT NOT NULL); CREATE TABLE deals (dealer TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE manifest (id INTEGER PRIMARY KEY CHECK(id=1), root TEXT NOT NULL, vote TEXT NOT NULL); CREATE TABLE certified (id INTEGER PRIMARY KEY CHECK(id=1), root TEXT NOT NULL); CREATE TABLE manifest_input (id INTEGER PRIMARY KEY CHECK(id=1), entries TEXT NOT NULL); CREATE TABLE gossip (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);");
          db.prepare("INSERT INTO meta VALUES(1,?,?)").run(info.id, signer.id);
          if (authorization !== void 0) {
            db.exec("CREATE TABLE authorization (id INTEGER PRIMARY KEY CHECK(id=1), digest TEXT NOT NULL)");
            db.prepare("INSERT INTO authorization VALUES(1,?)").run(P3.Certificates.hash(authorization));
          }
          db.exec("COMMIT");
        } finally {
          db.close();
        }
        const fd = fs2.openSync(dir, "r");
        try {
          fs2.fsyncSync(fd);
        } finally {
          fs2.closeSync(fd);
        }
        return {
          context: info.id,
          signer: signer.id
        };
      } finally {
        signer.close();
      }
    }
    async function open(dir) {
      privateDir(dir);
      const c = JSON.parse(read(path2.join(dir, "context.json"), 1024 * 1024));
      const {
        B: B3,
        signer,
        kem
      } = await keys(dir, c);
      let db;
      try {
        let saved = function(deal3) {
          const row = get.get(deal3.body.dealer);
          check3(row, "No durable custody");
          const x = JSON.parse(row.data);
          check3(B3.verifyDeal(c, x.deal) === B3.verifyDeal(c, deal3), "Conflicting dealer commitment");
          check3(B3.verifyReceipt(c, x.deal, x.receipt) === signer.id, "Wrong stored receipt");
          return x;
        };
        const info = B3.context(c);
        db = dbAt(dir);
        const meta = db.prepare("SELECT * FROM meta WHERE id=1").get();
        check3(meta?.context === info.id && meta.signer === signer.id, "Custody anchor mismatch");
        check3(db.prepare("PRAGMA quick_check").get().quick_check === "ok", "Corrupt custody database");
        const get = db.prepare("SELECT data FROM deals WHERE dealer=?"), put = db.prepare("INSERT INTO deals VALUES(?,?)"), getVote = db.prepare("SELECT * FROM manifest WHERE id=1"), putVote = db.prepare("INSERT INTO manifest VALUES(1,?,?)");
        const certifiedContext = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='authorization'").get();
        if (certifiedContext) {
          const a = JSON.parse(read(path2.join(dir, "context-authorization.json"), 8 * 1024 * 1024)), P3 = await load();
          check3(db.prepare("SELECT digest FROM authorization WHERE id=1").get()?.digest === P3.Certificates.hash(a), "Context authorization changed");
          await verifyAuthorization(P3, c, a);
        }
        const networkReady = db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('manifest_input','gossip')").get().n === 2;
        let busy = false, closed = false;
        async function tx(fn) {
          check3(!busy && !closed, "Custody busy/closed");
          busy = true;
          let started = false;
          try {
            db.exec("BEGIN IMMEDIATE");
            started = true;
            const out = await fn();
            db.exec("COMMIT");
            started = false;
            return out;
          } catch (e) {
            if (started) db.exec("ROLLBACK");
            throw e;
          } finally {
            busy = false;
          }
        }
        return Object.freeze({
          id: signer.id,
          context: info.id,
          contextData: () => B3.bounded(c),
          networkReady,
          certifiedContext,
          // Only signed public artifacts; never return a packet or key.
          publicState() {
            check3(!busy && !closed, "Custody busy/closed");
            const receipts = db.prepare("SELECT data FROM deals ORDER BY dealer").all().map((row) => {
              const {
                deal: deal3,
                receipt: receipt2
              } = JSON.parse(row.data);
              check3(B3.verifyReceipt(c, deal3, receipt2) === signer.id, "Invalid stored receipt");
              return {
                deal: deal3,
                receipt: receipt2
              };
            });
            const old = getVote.get();
            const input = networkReady ? db.prepare("SELECT entries FROM manifest_input WHERE id=1").get() : null;
            if (old && networkReady) {
              check3(input, "Missing manifest input");
              const entries = JSON.parse(input.entries);
              const vote2 = JSON.parse(old.vote);
              check3(B3.manifest(c, entries) === old.root && B3.verifyVote(c, old.root, vote2) === signer.id, "Invalid stored manifest vote");
              return {
                receipts,
                manifest: {
                  entries,
                  vote: vote2
                }
              };
            }
            return {
              receipts,
              manifest: null
            };
          },
          readGossip() {
            check3(networkReady && !busy && !closed, "Network custody unavailable");
            const row = db.prepare("SELECT data FROM gossip WHERE id=1").get();
            return row ? B3.bounded(JSON.parse(row.data)) : null;
          },
          async saveGossip(value) {
            check3(networkReady, "Network custody unavailable");
            value = B3.bounded(value);
            return tx(() => db.prepare("INSERT INTO gossip VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data").run(JSON.stringify(value)));
          },
          async accept(deal3, packet) {
            [deal3, packet] = B3.bounded([deal3, packet]);
            return tx(async () => {
              check3(Date.now() < c.freezeAt, "Commitment window closed");
              B3.verifyDeal(c, deal3);
              if (get.get(deal3.body.dealer)) return saved(deal3).receipt;
              B3.receive(c, deal3, packet, kem, signer.id);
              const receipt2 = await B3.receipt(c, deal3, signer);
              check3(Date.now() < c.freezeAt, "Commitment window closed");
              put.run(deal3.body.dealer, JSON.stringify({
                deal: deal3,
                packet,
                receipt: receipt2
              }));
              return receipt2;
            });
          },
          async vote(entries) {
            entries = B3.bounded(entries);
            return tx(async () => {
              check3(Date.now() < c.freezeAt, "Manifest window closed");
              const root = B3.manifest(c, entries), old = getVote.get();
              if (old) {
                check3(old.root === root, "Conflicting manifest lock");
                const v2 = JSON.parse(old.vote);
                check3(B3.verifyVote(c, root, v2) === signer.id, "Wrong stored vote");
                return v2;
              }
              const v = await B3.vote(c, entries, signer);
              check3(Date.now() < c.freezeAt, "Manifest window closed");
              putVote.run(root, JSON.stringify(v));
              if (networkReady) db.prepare("INSERT INTO manifest_input VALUES(1,?)").run(JSON.stringify(entries));
              return v;
            });
          },
          async reveal(cert, deal3) {
            [cert, deal3] = B3.bounded([cert, deal3]);
            return tx(async () => {
              check3(Date.now() >= c.revealAt, "Reveal window not open");
              const root = B3.certificate(c, cert), old = db.prepare("SELECT root FROM certified WHERE id=1").get();
              if (old) check3(old.root === root, "Conflicting certified manifest");
              else db.prepare("INSERT INTO certified VALUES(1,?)").run(root);
              const x = saved(deal3), values = B3.receive(c, x.deal, x.packet, kem, signer.id);
              return B3.reveal(c, cert, deal3, signer, values);
            });
          },
          close() {
            check3(!busy, "Custody busy");
            if (!closed) {
              closed = true;
              db.close();
              signer.close();
              kem.fill(0);
            }
          }
        });
      } catch (e) {
        db?.close();
        signer.close();
        kem.fill(0);
        throw e;
      }
    }
    module.exports = {
      initialize,
      open,
      readToken(dir) {
        privateDir(dir);
        const token = read(path2.join(dir, "control.token"), 32);
        check3(token.length === 32, "Invalid custody control token");
        return token;
      }
    };
