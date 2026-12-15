// Recovered from the verified Turn 16 bundled module; see recovery/reconstruct-runtime.cjs.
"use strict";
    var fs2 = require("node:fs");
    var path2 = require("node:path");
    var crypto2 = require("node:crypto");
    var {
      DatabaseSync
    } = require("node:sqlite");
    var load = () => require("../Intercloud.js").load().then((x) => x.Certificates);
    var isDigest = (s) => typeof s === "string" && /^sha256:[a-f0-9]{64}$/.test(s);
    var fileFor = (dir, activity) => {
      if (!isDigest(activity)) throw Error("Invalid Activity ID");
      return path2.join(dir, "local", "finality-" + activity.slice(7) + ".sqlite");
    };
    var seedFile = (dir) => path2.join(dir, "local", "intercloud-finality.seed");
    var tokenFile = (dir) => path2.join(dir, "local", "intercloud-finality-control.token");
    function readControlToken(file) {
      const bytes4 = readSeed(file);
      try {
        return Buffer.from(bytes4).toString("hex");
      } finally {
        bytes4.fill(0);
      }
    }
    function readToken(dir) {
      return readControlToken(tokenFile(dir));
    }
    function provisionToken(dir) {
      const file = tokenFile(dir);
      if (fs2.existsSync(file)) {
        readToken(dir);
        return;
      }
      const fd = fs2.openSync(file, "wx", 384);
      try {
        fs2.writeFileSync(fd, crypto2.randomBytes(32));
        fs2.fsyncSync(fd);
      } finally {
        fs2.closeSync(fd);
      }
    }
    function safeFile(file, size) {
      const s = fs2.lstatSync(file);
      if (!s.isFile() || size !== void 0 && s.size !== size || process.platform !== "win32" && s.mode & 63) throw Error("Unsafe finality file");
      return file;
    }
    function readSeed(file) {
      const fd = fs2.openSync(safeFile(file, 32), fs2.constants.O_RDONLY | (fs2.constants.O_NOFOLLOW || 0));
      try {
        const s = fs2.fstatSync(fd);
        if (!s.isFile() || s.size !== 32 || process.platform !== "win32" && s.mode & 63) throw Error("Unsafe finality seed");
        return new Uint8Array(fs2.readFileSync(fd));
      } finally {
        fs2.closeSync(fd);
      }
    }
    async function signerAt(file) {
      const C2 = await load(), seed = readSeed(file);
      try {
        return await C2.createSigner(seed);
      } finally {
        seed.fill(0);
      }
    }
    async function createKey(file) {
      fs2.mkdirSync(path2.dirname(file), {
        recursive: true,
        mode: 448
      });
      const fd = fs2.openSync(file, "wx", 384);
      try {
        const seed = crypto2.randomBytes(32);
        try {
          fs2.writeFileSync(fd, seed);
          fs2.fsyncSync(fd);
        } finally {
          seed.fill(0);
        }
      } finally {
        fs2.closeSync(fd);
      }
      const s = await signerAt(file);
      try {
        return {
          id: s.id,
          publicKey: s.publicKey
        };
      } finally {
        s.close();
      }
    }
    function dbAt(file) {
      safeFile(file);
      const db = new DatabaseSync(file);
      try {
        db.exec("PRAGMA busy_timeout=0; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;");
        return db;
      } catch (e) {
        db.close();
        throw e;
      }
    }
    function configScopes(config) {
      if (!config || config.enabled !== true || !Array.isArray(config.activities) || config.activities.length < 1 || config.activities.length > 8) throw Error("Configure 1-8 finality Activities");
      const ids = /* @__PURE__ */ new Set();
      for (const s of config.activities) {
        if (!s || Object.keys(s).length !== 2 || !s.anchor || !s.genesis || !isDigest(s.anchor.activity) || ids.has(s.anchor.activity)) throw Error("Invalid finality scope");
        ids.add(s.anchor.activity);
      }
      return config.activities;
    }
    async function initialize(dir, config) {
      const C2 = await load(), signer = await signerAt(seedFile(dir));
      try {
        const scopes = configScopes(config);
        for (const s of scopes) {
          await C2.createVerifier(s.anchor, s.genesis);
          if (fs2.existsSync(fileFor(dir, s.anchor.activity))) throw Error("Finality store already exists; never reinitialize");
        }
        provisionToken(dir);
        for (const s of scopes) {
          const file = fileFor(dir, s.anchor.activity);
          fs2.closeSync(fs2.openSync(file, "wx", 384));
          const db = dbAt(file);
          try {
            db.exec(`BEGIN IMMEDIATE; CREATE TABLE meta (id INTEGER PRIMARY KEY CHECK(id=1), anchor TEXT NOT NULL, signer TEXT NOT NULL, slot INTEGER NOT NULL, head TEXT); CREATE TABLE certificates (slot INTEGER PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE pending (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);`);
            if (s.anchor.endorserKey) db.exec("CREATE TABLE knowledge (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL)");
            if (s.anchor.recoveryMembers) db.exec("CREATE TABLE recovery (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL)");
            if (s.anchor.beaconPolicy?.rolling) db.exec("CREATE TABLE contexts (epoch INTEGER PRIMARY KEY, data TEXT NOT NULL)");
            db.prepare("INSERT INTO meta VALUES(1,?,?,0,NULL)").run(C2.hash(s.anchor), signer.id);
            db.exec("COMMIT");
          } finally {
            db.close();
          }
        }
        return {
          id: signer.id,
          activities: scopes.map((s) => s.anchor.activity)
        };
      } finally {
        signer.close();
      }
    }
    var parse2 = (s) => JSON.parse(s);
    function cloneWire(C2, value) {
      const json = JSON.stringify(value);
      if (typeof json !== "string" || Buffer.byteLength(json) > C2.MAX_WIRE) throw Error("Finality message too large");
      return parse2(json);
    }
    async function openScope(C2, dir, scope, signer) {
      const db = dbAt(fileFor(dir, scope.anchor.activity));
      const endorsed = !!scope.anchor.endorserKey, recoveryEnabled = !!scope.anchor.recoveryMembers;
      const rolling = scope.anchor.beaconPolicy?.rolling === true;
      const recoveryMember = recoveryEnabled && scope.anchor.recoveryMembers.some((m) => m.id === signer.id);
      let verifier, closed = false, busy = false, broken = false;
      const readMeta = () => db.prepare("SELECT * FROM meta WHERE id=1").get();
      const pending = () => {
        const r = db.prepare("SELECT data FROM pending WHERE id=1").get();
        return r ? parse2(r.data) : null;
      };
      const metaOK = () => {
        const m = readMeta(), s = verifier.status();
        if (!m || m.anchor !== C2.hash(scope.anchor) || m.signer !== signer.id || m.slot !== s.slot || m.head !== s.previous) throw Error("Finality store head changed; restart required");
      };
      const emptyKnowledge = () => ({ slot: verifier.status().slot + 1, proposals: [], package: null, votes: [] });
      const knowledge = () => {
        if (!endorsed) throw Error("Endorsement profile not enabled");
        const row = db.prepare("SELECT data FROM knowledge WHERE id=1").get();
        return row ? parse2(row.data) : emptyKnowledge();
      };
      const saveKnowledge = (k) => db.prepare("INSERT INTO knowledge VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data").run(JSON.stringify(cloneWire(C2, k)));
      const exact6 = (o, keys) => !!o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
      const addObservation = (k, p) => {
        if (!k.proposals.some((x) => x.record.body.commitment === p.record.body.commitment) && k.proposals.length < 2) k.proposals.push(p);
        k.proposals.sort((a, b) => a.record.body.commitment < b.record.body.commitment ? -1 : 1);
      };
      async function verifyKnowledge(k) {
        if (!exact6(k, ["slot", "proposals", "package", "votes"]) || k.slot !== verifier.status().slot + 1 || !Array.isArray(k.proposals) || k.proposals.length > 2 || !Array.isArray(k.votes) || k.votes.length > C2.MAX_MEMBERS) throw Error("Invalid endorsement knowledge");
        let last = "";
        for (const p of k.proposals) {
          if (p.kind !== "record" || p.record?.body?.commitment <= last) throw Error("Invalid observation");
          await verifier.checkProposal(p);
          last = p.record.body.commitment;
        }
        if (!k.package) {
          if (k.package !== null || k.votes.length) throw Error("Missing endorsement package");
          return;
        }
        const b = k.package;
        if (!exact6(b, ["proposal", "prepare", "endorsement"]) || b.proposal.kind !== "record") throw Error("Invalid endorsement package");
        const context3 = await verifier.checkEndorsement(b.proposal, b.prepare, b.endorsement);
        last = "";
        for (const v of k.votes) {
          const id3 = await verifier.checkVote(v, b.proposal, "confirm", context3);
          if (id3 <= last) throw Error("Duplicate or unordered acknowledgement");
          last = id3;
        }
      }
      const recovery = () => {
        if (!recoveryEnabled) throw Error("Recovery profile not enabled");
        const row = db.prepare("SELECT data FROM recovery WHERE id=1").get();
        return row ? parse2(row.data) : { slot: verifier.status().slot + 1, decision: null, votes: [] };
      };
      const saveRecovery = (r) => db.prepare("INSERT INTO recovery VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data").run(JSON.stringify(cloneWire(C2, r)));
      async function verifyRecovery(r) {
        if (!exact6(r, ["slot", "decision", "votes"]) || r.slot !== verifier.status().slot + 1 || !Array.isArray(r.votes) || r.votes.length > scope.anchor.recoveryMembers.length) throw Error("Invalid recovery knowledge");
        if (r.decision === null) {
          if (r.votes.length) throw Error("Missing recovery decision");
          return;
        }
        await verifier.checkRecoveryDecision(r.decision);
        let last = "";
        for (const v of r.votes) {
          const id3 = await verifier.checkRecoveryVote(r.decision, v);
          if (id3 <= last) throw Error("Duplicate recovery vote");
          last = id3;
        }
      }
      async function verifyPending(p) {
        if (!p) return;
        if (Object.keys(p).length !== (Object.hasOwn(p, "endorsement") ? 5 : 4) || !Object.hasOwn(p, "proposal") || !Object.hasOwn(p, "prepare") || !Object.hasOwn(p, "vote1") || !Object.hasOwn(p, "vote2") || !p.vote1 && !p.vote2 || !!p.prepare !== !!p.vote2) throw Error("Invalid stored signing lock");
        await verifier.checkProposal(p.proposal);
        if (p.vote1 && await verifier.checkVote(p.vote1, p.proposal, "prepare") !== signer.id) throw Error("Invalid stored prepare vote");
        if (p.vote2) {
          const h = await verifier.checkEndorsement(p.proposal, p.prepare, p.endorsement);
          if (await verifier.checkVote(p.vote2, p.proposal, "confirm", h) !== signer.id) throw Error("Invalid stored confirm vote");
        }
      }
      try {
        if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok") throw Error("Finality store integrity failure");
        const rows = db.prepare("SELECT slot,data FROM certificates ORDER BY slot LIMIT ?").all(C2.MAX_SLOTS + 1);
        if (rows.length > C2.MAX_SLOTS || rows.some((r, i) => r.slot !== i + 1)) throw Error("Invalid stored history");
        if (rolling) {
          const locks = db.prepare("SELECT epoch,data FROM contexts ORDER BY epoch LIMIT ?").all(C2.MAX_SLOTS + 1);
          if (locks.length > C2.MAX_SLOTS) throw Error("Too many context locks");
          const byEpoch = new Map(locks.map((r) => [r.epoch, parse2(r.data)]));
          verifier = await C2.createVerifier(scope.anchor, scope.genesis);
          const verifyLock = async () => {
            const state = verifier.status(), epoch = state.epoch + 2, lock = byEpoch.get(epoch);
            if (!lock) return;
            if (!exact6(lock, ["context", "vote"]) || lock.context.epoch !== epoch || await C2.verifyContextVote(scope.anchor, state.roster, lock.context, lock.vote) !== signer.id) throw Error("Invalid stored context lock");
            byEpoch.delete(epoch);
          };
          await verifyLock();
          for (const row of rows) {
            await verifier.append(parse2(row.data));
            await verifyLock();
          }
          if (byEpoch.size) throw Error("Context lock lacks verified predecessor");
        } else verifier = await C2.createVerifier(scope.anchor, scope.genesis, rows.map((r) => parse2(r.data)));
        metaOK();
        await verifyPending(pending());
        if (endorsed) {
          const k = knowledge();
          await verifyKnowledge(k);
          const lock = pending();
          if (lock?.endorsement && (!k.package || C2.hash(k.package.endorsement) !== C2.hash(lock.endorsement) || !k.votes.some((v) => C2.hash(v) === C2.hash(lock.vote2)))) throw Error("Missing durable endorsement acknowledgement");
        }
        if (recoveryEnabled) {
          await verifyRecovery(recovery());
          if (!verifier.status().carried.every((r) => knowledge().proposals.some((p) => p.record.body.commitment === r.body.commitment))) throw Error("Missing carried evidence");
        }
      } catch (e) {
        db.close();
        throw e;
      }
      const status = () => {
        const s = verifier.status();
        return {
          ...s,
          signer: signer.id,
          canVote: !closed && !broken && s.roster.body.members.some((m) => m.id === signer.id),
          state: broken ? "error" : closed ? "stopped" : "running",
          locked: !!pending(),
          ...endorsed ? { endorsementProfile: true, conflictKnown: knowledge().proposals.length === 2, endorsementAcknowledgements: knowledge().votes.length } : {},
          ...recoveryEnabled ? { recoveryProfile: true, canRecover: recoveryMember && !closed && !broken, recoveryDecision: recovery().decision?.kind ?? null, recoveryAcknowledgements: recovery().votes.length } : {}
        };
      };
      async function exclusive(fn) {
        if (closed || broken || busy) throw Error("Finality scope unavailable or busy");
        busy = true;
        let transaction = false;
        try {
          db.exec("BEGIN IMMEDIATE");
          transaction = true;
          metaOK();
          const result = await fn();
          db.exec("COMMIT");
          transaction = false;
          return result;
        } catch (e) {
          if (transaction) try {
            db.exec("ROLLBACK");
          } catch (_) {
            broken = true;
          }
          throw e;
        } finally {
          busy = false;
          if (closed) db.close();
        }
      }
      async function certifyContext(context3) {
        context3 = cloneWire(C2, context3);
        return exclusive(async () => {
          if (!rolling || !recoveryMember) throw Error("Context certification not enabled for this witness");
          const state = verifier.status();
          if (context3.epoch !== state.epoch + 2 || state.epoch < 1) throw Error("Wrong context epoch");
          const row = db.prepare("SELECT data FROM contexts WHERE epoch=?").get(context3.epoch);
          if (row) {
            const lock = parse2(row.data);
            if (C2.hash(lock.context) !== C2.hash(context3)) throw Error("Different context durably locked");
            await C2.verifyContextVote(scope.anchor, state.roster, context3, lock.vote);
            return lock.vote;
          }
          const vote3 = await C2.signContext(signer, scope.anchor, state.roster, context3);
          db.prepare("INSERT INTO contexts VALUES(?,?)").run(context3.epoch, JSON.stringify({ context: context3, vote: vote3 }));
          return vote3;
        });
      }
      async function observe(proposal2) {
        proposal2 = cloneWire(C2, proposal2);
        return exclusive(async () => {
          if (!endorsed || proposal2.kind !== "record") throw Error("Expected endorsed record");
          await verifier.checkProposal(proposal2);
          const k = knowledge();
          addObservation(k, proposal2);
          saveKnowledge(k);
          return k;
        });
      }
      async function merge(input) {
        input = cloneWire(C2, input);
        const result = await exclusive(async () => {
          if (!endorsed) throw Error("Endorsement profile not enabled");
          await verifyKnowledge(input);
          const k = knowledge();
          if (!k.package && !k.proposals.length && !input.package && !input.proposals.length) return null;
          for (const p of input.proposals) addObservation(k, p);
          if (input.package) {
            addObservation(k, input.package.proposal);
            if (!k.package) k.package = input.package;
            if (C2.hash(k.package) === C2.hash(input.package)) {
              for (const v of input.votes) if (!k.votes.some((x) => x.body.signer === v.body.signer)) k.votes.push(v);
            }
          }
          const state = verifier.status(), b = k.package;
          let lock = pending();
          if (b && k.proposals.length === 1 && state.roster.body.members.some((m) => m.id === signer.id) && (!lock || C2.proposalId(lock.proposal) === C2.proposalId(b.proposal))) {
            const context3 = await verifier.checkEndorsement(b.proposal, b.prepare, b.endorsement);
            if (!lock) lock = { proposal: b.proposal, prepare: null, vote1: null, vote2: null };
            if (!lock.vote2) {
              lock.prepare = b.prepare;
              lock.endorsement = b.endorsement;
              lock.vote2 = await C2.signVote(signer, b.proposal, "confirm", context3);
              db.prepare("INSERT INTO pending VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data").run(JSON.stringify(lock));
            }
            if (lock.endorsement && C2.hash(lock.endorsement) === C2.hash(b.endorsement) && C2.hash(lock.prepare) === C2.hash(b.prepare) && !k.votes.some((v) => v.body.signer === signer.id)) k.votes.push(lock.vote2);
          }
          k.votes.sort((a, b2) => a.body.signer < b2.body.signer ? -1 : 1);
          await verifyKnowledge(k);
          saveKnowledge(k);
          return b && k.votes.length >= state.quorum ? C2.finalCertificate(b.proposal, b.prepare, k.votes, b.endorsement) : null;
        });
        if (result) {
          if (recoveryEnabled) await mergeRecovery({ slot: result.proposal.slot, decision: { kind: "publish", certificate: result }, votes: [] });
          else await commit(result);
        }
        return status();
      }
      async function mergeRecovery(input) {
        input = cloneWire(C2, input);
        const result = await exclusive(async () => {
          if (!recoveryEnabled) throw Error("Recovery profile not enabled");
          await verifyRecovery(input);
          if (!input.decision) return null;
          const state = verifier.status(), q = state.recoveryQuorum;
          if (input.votes.length >= q) return C2.recoveryCertificate(input.decision, input.votes);
          let r = recovery();
          if (r.decision && C2.recoveryDecisionId(r.decision) !== C2.recoveryDecisionId(input.decision)) {
            if (r.votes.some((v) => v.body.signer === signer.id) || !recoveryMember) throw Error("Different recovery decision durably locked");
            r = { slot: input.slot, decision: null, votes: [] };
          }
          if (!r.decision) r = { slot: input.slot, decision: input.decision, votes: [] };
          for (const v of input.votes) if (!r.votes.some((x) => x.body.signer === v.body.signer)) r.votes.push(v);
          const d = r.decision, p = d.kind === "seal" ? d.proposal : d.certificate.proposal;
          if (recoveryMember && !r.votes.some((v) => v.body.signer === signer.id)) {
            if (rolling && p.kind === "epoch" && Date.now() < p.nextRoster.body.beacon.context.revealAt) throw Error("Premature epoch seal");
            const known = knowledge().proposals.map((x) => x.record.body.commitment);
            const accepted = d.kind === "seal" ? p.carry.map((x) => x.body.commitment) : p.kind === "record" ? [p.record.body.commitment] : p.kind === "reject" ? p.record.map((x) => x.body.commitment) : [];
            if (!known.every((x) => accepted.includes(x))) throw Error("Recovery decision omits observed evidence");
            r.votes.push(await C2.signRecovery(signer, d));
          }
          r.votes.sort((a, b) => a.body.signer < b.body.signer ? -1 : 1);
          await verifyRecovery(r);
          saveRecovery(r);
          return r.votes.length >= q ? C2.recoveryCertificate(r.decision, r.votes) : null;
        });
        if (result) await commit(result);
        return status();
      }
      async function vote2(proposal2, phase, prepare = null) {
        proposal2 = cloneWire(C2, proposal2);
        if (prepare !== null) prepare = cloneWire(C2, prepare);
        if (Object.hasOwn(proposal2, "carry")) throw Error("Recovery seals require independent witnesses");
        if (endorsed && proposal2.kind === "record") {
          if (phase !== "prepare") throw Error("Use recipient endorsement route");
          await observe(proposal2);
        }
        return exclusive(async () => {
          const s = verifier.status();
          if (!s.roster.body.members.some((m) => m.id === signer.id)) throw Error("Not an active roster member");
          await verifier.checkProposal(proposal2);
          const h = phase === "confirm" ? await verifier.checkPrepare(proposal2, prepare) : null;
          let lock = pending();
          if (endorsed && proposal2.kind === "epoch" && knowledge().proposals.length) throw Error("Resolve observed pending records before epoch handoff");
          if (endorsed && proposal2.kind === "record" && knowledge().proposals.length === 2) throw Error("Both conflicting records rejected locally");
          if (endorsed && proposal2.kind === "reject") {
            if (lock?.proposal.kind === "record" && !lock.vote2) lock = null;
            const k = knowledge();
            for (const r of proposal2.record) addObservation(k, C2.proposal(s, "record", r));
            saveKnowledge(k);
          }
          if (lock && C2.proposalId(lock.proposal) !== C2.proposalId(proposal2)) throw Error("Conflicting proposal is durably locked");
          if (!lock) lock = {
            proposal: proposal2,
            prepare: null,
            vote1: null,
            vote2: null
          };
          const field2 = phase === "prepare" ? "vote1" : "vote2";
          if (lock[field2]) {
            if (phase === "confirm" && C2.hash(lock.prepare) !== h) throw Error("Different prepare certificate is locked");
            return lock[field2];
          }
          const v = await C2.signVote(signer, proposal2, phase, h);
          lock[field2] = v;
          if (phase === "confirm") lock.prepare = prepare;
          db.prepare("INSERT INTO pending VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data").run(JSON.stringify(lock));
          return v;
        });
      }
      async function commit(certificate2) {
        certificate2 = cloneWire(C2, certificate2);
        if (closed || broken || busy) throw Error("Finality scope unavailable or busy");
        busy = true;
        let transaction = false, committed = false;
        try {
          db.exec("BEGIN IMMEDIATE");
          transaction = true;
          metaOK();
          const slot = certificate2?.proposal?.slot, s = verifier.status();
          if (Number.isSafeInteger(slot) && slot >= 1 && slot <= s.slot) {
            const row = db.prepare("SELECT data FROM certificates WHERE slot=?").get(slot);
            if (!row) throw Error("Missing historical certificate");
            const old = parse2(row.data);
            if (C2.hash(old) !== C2.hash(certificate2)) {
              if (C2.proposalId(old.proposal) !== C2.proposalId(certificate2.proposal)) throw Error("Different historical proposal");
              const prior = db.prepare("SELECT data FROM certificates WHERE slot<? ORDER BY slot").all(slot).map((r) => parse2(r.data));
              const historical = await C2.createVerifier(scope.anchor, scope.genesis, prior);
              await historical.checkCertificate(certificate2);
            }
            db.exec("COMMIT");
            transaction = false;
            return s;
          }
          const next = await verifier.checkCertificate(certificate2);
          db.prepare("INSERT INTO certificates VALUES(?,?)").run(next.slot, JSON.stringify(certificate2));
          db.prepare("UPDATE meta SET slot=?,head=? WHERE id=1").run(next.slot, next.previous);
          if (endorsed) {
            db.exec("DELETE FROM knowledge");
            if (recoveryEnabled && next.carried.length) saveKnowledge({ slot: next.slot + 1, proposals: next.carried.map((r) => C2.proposal(next, "record", r)), package: null, votes: [] });
          }
          if (recoveryEnabled) db.exec("DELETE FROM recovery");
          db.exec("DELETE FROM pending; COMMIT");
          transaction = false;
          committed = true;
          return await verifier.append(certificate2);
        } catch (e) {
          if (transaction) try {
            db.exec("ROLLBACK");
          } catch (_) {
            broken = true;
          }
          if (committed) broken = true;
          throw e;
        } finally {
          busy = false;
          if (closed) db.close();
        }
      }
      return {
        status() {
          if (endorsed && busy) throw Error("Finality scope busy");
          return status();
        },
        vote: vote2,
        certifyContext,
        commit,
        endorsed,
        recoveryEnabled,
        mergeRecovery,
        recovery() {
          if (closed || broken || busy) throw Error("Recovery knowledge unavailable or busy");
          return recovery();
        },
        observe,
        merge,
        knowledge() {
          if (closed || broken || busy) throw Error("Finality knowledge unavailable or busy");
          return knowledge();
        },
        certificate(slot) {
          if (closed || broken || busy) return null;
          const r = db.prepare("SELECT data FROM certificates WHERE slot=?").get(slot);
          return r ? parse2(r.data) : null;
        },
        close() {
          if (closed) return;
          closed = true;
          if (!busy) db.close();
        }
      };
    }
    async function open(dir, config) {
      const C2 = await load(), signer = await signerAt(seedFile(dir)), scopes = /* @__PURE__ */ new Map();
      try {
        for (const s of configScopes(config)) scopes.set(s.anchor.activity, await openScope(C2, dir, s, signer));
        return {
          scopes,
          close() {
            for (const s of scopes.values()) s.close();
            signer.close();
          }
        };
      } catch (e) {
        for (const s of scopes.values()) s.close();
        signer.close();
        throw e;
      }
    }
    module.exports = {
      createKey,
      signerAt,
      seedFile,
      tokenFile,
      readToken,
      readControlToken,
      fileFor,
      initialize,
      open
    };
