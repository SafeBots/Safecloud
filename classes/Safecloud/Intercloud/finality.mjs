// Recovered from verified Turn 16 esbuild output; original source formatting unavailable.
import {Crypto as Crypto_default,Hash as Hash_default} from '../../../upstream/intercloud/src/index.js';
import {FORMAT,isNonce,nonce,pin} from './pilot.mjs';
import {restoreProjection} from './commitments.mjs';
import {assignment,context} from './replicated-beacon.mjs';

function quorum2(n) {
  if (!int(n, 4, MAX_MEMBERS)) fail("Invalid roster size");
  return Math.floor(2 * n / 3) + 1;
}
function memberList(members) {
  if (!Array.isArray(members)) fail("Invalid roster members");
  quorum2(members.length);
  let last = "";
  for (const m of members) {
    if (!exact4(m, ["id", "publicKey"]) || pin(m.publicKey).id !== m.id || m.id <= last) fail("Unsorted, duplicate or invalid member");
    last = m.id;
  }
  return members;
}
function rosterBody(b) {
  if (!exact4(b, ["protocol", "activity", "epoch", "previousRoster", "activationSlot", "previousHead", "seed", "members", ...Object.hasOwn(b || {}, "endorserKey") ? ["endorserKey"] : [], ...Object.hasOwn(b || {}, "pool") ? ["pool"] : [], ...Object.hasOwn(b || {}, "recovery") ? ["recovery"] : [], ...Object.hasOwn(b || {}, "beaconPolicy") ? ["beaconPolicy"] : [], ...Object.hasOwn(b || {}, "beacon") ? ["beacon"] : [], ...Object.hasOwn(b || {}, "rolling") ? ["rolling"] : [], ...Object.hasOwn(b || {}, "contextVotes") ? ["contextVotes"] : []]) || b.protocol !== ROSTER || !digest3(b.activity) || !int(b.epoch, 0, MAX_SLOTS) || !int(b.activationSlot, 0, MAX_SLOTS) || !isNonce(b.seed)) fail("Invalid roster body");
  if (b.epoch === 0 ? b.previousRoster !== null || b.activationSlot !== 0 || b.previousHead !== null : !digest3(b.previousRoster) || b.activationSlot < 1 || (b.activationSlot === 1 ? b.previousHead !== null : !digest3(b.previousHead))) fail("Invalid roster activation");
  if (Object.hasOwn(b, "endorserKey")) pin(b.endorserKey);
  if (Object.hasOwn(b, "recovery") && (!b.endorserKey || !digest3(b.recovery))) fail("Invalid recovery profile");
  if (Object.hasOwn(b, "beaconPolicy") && !digest3(b.beaconPolicy)) fail("Invalid beacon policy");
  if (Object.hasOwn(b, "rolling") && (b.rolling !== true || !b.beaconPolicy)) fail("Invalid rolling profile");
  if (Object.hasOwn(b, "beacon") && (!b.beacon || !b.beaconPolicy || b.epoch < 1 || !b.rolling && b.epoch !== 1 || b.pool)) fail("Invalid beacon roster");
  if (Object.hasOwn(b, "contextVotes") !== !!(b.rolling && b.epoch > 1) || b.contextVotes && !Array.isArray(b.contextVotes)) fail("Invalid context certificate");
  memberList(b.members);
  if (Object.hasOwn(b, "pool")) {
    const pool = poolBody(b.pool?.body);
    if (!exact4(b.pool, ["body", "signature"]) || pool.epoch !== b.epoch || pool.seed !== b.seed || Hash_default.canonicalize(selectMembers(pool, b.activity, b.members.length)) !== Hash_default.canonicalize(b.members)) fail("Invalid deterministic swarm assignment");
  }
  return b;
}
function anchorOK(a) {
  if (!exact4(a, ["activity", "authorityKey", "authorKey", "genesisHash", ...Object.hasOwn(a || {}, "endorserKey") ? ["endorserKey"] : [], ...Object.hasOwn(a || {}, "recoveryMembers") ? ["recoveryMembers"] : [], ...Object.hasOwn(a || {}, "beaconPolicy") ? ["beaconPolicy"] : []]) || !digest3(a.activity) || !digest3(a.genesisHash)) fail("Invalid trust anchor");
  pin(a.authorityKey);
  pin(a.authorKey);
  if (Object.hasOwn(a, "endorserKey")) pin(a.endorserKey);
  if (Object.hasOwn(a, "recoveryMembers")) {
    if (!a.endorserKey) fail("Recovery requires recipient endorsement");
    memberList(a.recoveryMembers);
    if (a.recoveryMembers.some((m) => [a.authorityKey, a.authorKey, a.endorserKey].includes(m.publicKey))) fail("Recovery roles must be independent");
  }
  if (Object.hasOwn(a, "beaconPolicy")) {
    const p = a.beaconPolicy;
    if (!a.recoveryMembers || !exact4(p, ["context", "network", "size", ...Object.hasOwn(p || {}, "rolling") ? ["rolling"] : []]) || Object.hasOwn(p, "rolling") && p.rolling !== true || !/^[a-f0-9]{128}$/.test(p.context) || !/^[a-z0-9-]{1,64}$/.test(p.network)) fail("Invalid beacon policy");
    quorum2(p.size);
  }
  return a;
}
async function signedOK(body, sig3, key) {
  return signature(sig3) && await Crypto_default.verify(msg(body), unhex3(sig3), pin(key).key, FORMAT);
}
async function verifyRoster(r, anchor, predecessor = null) {
  if (!exact4(r, ["body", "signature"])) fail("Invalid signed roster");
  const b = rosterBody(r.body);
  const cacheKey = hash2(["safecloud-verified-roster-cache-v1", hash2(r), hash2(anchor), predecessor ? rosterId(predecessor) : null]);
  if (verifiedRosters.has(cacheKey)) return b;
  if (b.activity !== anchor.activity || b.endorserKey !== anchor.endorserKey) fail("Unauthenticated roster");
  const policy = anchor.beaconPolicy;
  if (b.beaconPolicy !== (policy ? hash2(policy) : void 0) || b.rolling !== policy?.rolling) fail("Beacon policy mismatch");
  if (policy && b.epoch > 0) {
    if (!policy.rolling && b.epoch !== 1 || !b.beacon || b.pool || r.signature !== null) fail("Verified beacon required; future context not provisioned");
    const t = b.beacon;
    if (!exact4(t, ["context", "certificate", "reveals", "seed"]) || t.context.network !== policy.network || t.context.epoch !== b.epoch + 1) fail("Invalid beacon transcript");
    const expected = b.epoch === 1 ? policy.context : await verifyContextCertificate(anchor, predecessor, t.context, b.contextVotes);
    const assigned = assignment(t.context, t.certificate, t.reveals, expected, b.activity, policy.size);
    if (assigned.seed !== t.seed || b.seed !== assigned.seed || Hash_default.canonicalize(b.members) !== Hash_default.canonicalize(assigned.members)) fail("Beacon assignment mismatch");
  } else {
    if (Object.hasOwn(b, "beacon") || !await signedOK(b, r.signature, anchor.authorityKey)) fail("Unauthenticated roster");
  }
  if (b.recovery !== (anchor.recoveryMembers ? hash2(anchor.recoveryMembers) : void 0) || anchor.recoveryMembers?.some((m) => b.members.some((n) => n.id === m.id))) fail("Recovery profile mismatch or overlapping roster");
  if (b.pool && !await signedOK(b.pool.body, b.pool.signature, anchor.authorityKey)) fail("Unauthenticated epoch pool");
  if (verifiedRosters.size >= 64) verifiedRosters.delete(verifiedRosters.values().next().value);
  verifiedRosters.add(cacheKey);
  return b;
}
function poolBody(b) {
  if (!exact4(b, ["protocol", "epoch", "seed", "members"]) || b.protocol !== POOL || !int(b.epoch, 0, MAX_SLOTS) || !isNonce(b.seed) || !Array.isArray(b.members) || !int(b.members.length, 4, 32)) fail("Invalid epoch pool");
  let last = "";
  for (const m of b.members) {
    if (!exact4(m, ["id", "publicKey"]) || pin(m.publicKey).id !== m.id || m.id <= last) fail("Invalid pool member");
    last = m.id;
  }
  return b;
}
function selectMembers(pool, activity, size) {
  quorum2(size);
  if (!digest3(activity) || size > pool.members.length) fail("Invalid swarm assignment size");
  return pool.members.map((m) => ({ m, rank: hash2(["safecloud-epoch-assignment-v1", pool.epoch, pool.seed, activity, m.id]) })).sort((a, b) => a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.m.id < b.m.id ? -1 : 1).slice(0, size).map((x) => x.m).sort((a, b) => a.id < b.id ? -1 : 1);
}
async function issueEpochPool(signer, epoch, keys) {
  if (!Array.isArray(keys) || keys.length > 32) fail("Invalid eligible pool");
  const members = keys.map((publicKey) => ({ id: pin(publicKey).id, publicKey })).sort((a, b) => a.id < b.id ? -1 : 1);
  const body = poolBody({ protocol: POOL, epoch, seed: nonce(), members });
  return { body, signature: await signer.sign(body) };
}
async function issueShuffledRoster(signer, input, pool, size) {
  const x = bounded2(input), p = bounded2(pool), b = poolBody(p.body);
  if (!exact4(p, ["body", "signature"]) || !await signedOK(b, p.signature, signer.publicKey) || b.epoch !== x.epoch || !exact4(x, ["activity", "epoch", "previousRoster", "activationSlot", "previousHead", ...Object.hasOwn(x, "endorserKey") ? ["endorserKey"] : [], ...Object.hasOwn(x, "recovery") ? ["recovery"] : []])) fail("Invalid shuffle request");
  const body = rosterBody({ protocol: ROSTER, ...x, seed: b.seed, members: selectMembers(b, x.activity, size), pool: p });
  return { body, signature: await signer.sign(body) };
}
async function createSigner(seed = Crypto_default.generateSecret(32)) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) fail("Invalid signer seed");
  const kp = await Crypto_default.deriveKeypair(seed, FORMAT), publicKey = hex4(kp.publicKey), id3 = pin(publicKey).id;
  let closed = false;
  return Object.freeze({
    id: id3,
    publicKey,
    close() {
      closed = true;
      kp.privateKey.fill(0);
    },
    async sign(body) {
      if (closed) fail("Signer closed");
      const s = hex4(await Crypto_default.sign(msg(body), kp.privateKey, FORMAT));
      if (closed) fail("Signer closed");
      return s;
    }
  });
}
async function issueRoster(signer, input) {
  const x = bounded2(input);
  if (!exact4(x, ["activity", "epoch", "previousRoster", "activationSlot", "previousHead", "members", ...Object.hasOwn(x || {}, "endorserKey") ? ["endorserKey"] : [], ...Object.hasOwn(x || {}, "recovery") ? ["recovery"] : []])) fail("Invalid roster request");
  if (!Array.isArray(x.members)) fail("Invalid roster members");
  x.members = x.members.map((publicKey) => ({
    id: pin(publicKey).id,
    publicKey
  })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  memberList(x.members);
  const body = rosterBody({
    protocol: ROSTER,
    ...x,
    seed: nonce()
  });
  return {
    body,
    signature: await signer.sign(body)
  };
}
async function issueBeaconGenesis(signer, input, context3, size, rolling = false) {
  if (typeof rolling !== "boolean") fail("Invalid rolling flag");
  const c = bounded2(context3), policy = { context: context(c).id, network: c.network, size, ...rolling ? { rolling: true } : {} };
  quorum2(size);
  if (c.epoch !== 2 || size > c.watchers.length || !exact4(input, ["activity", "members", "endorserKey", "recovery"])) fail("Invalid beacon genesis");
  const members = input.members.map((publicKey) => ({ id: pin(publicKey).id, publicKey })).sort((a, b) => a.id < b.id ? -1 : 1);
  const body = rosterBody({ protocol: ROSTER, activity: input.activity, epoch: 0, previousRoster: null, activationSlot: 0, previousHead: null, seed: c.previousSeed, members, endorserKey: input.endorserKey, recovery: input.recovery, beaconPolicy: hash2(policy), ...rolling ? { rolling: true } : {} });
  return { genesis: { body, signature: await signer.sign(body) }, policy };
}
function rosterId(r) {
  if (r?.body?.rolling !== true || !r.body.beacon) return hash2(r);
  const { beacon: beacon2, contextVotes, ...body } = r.body;
  return hash2(["safecloud-rolling-roster-v1", body, context(beacon2.context).id]);
}
function proposalId(p) {
  if (p?.kind !== "epoch" || p.nextRoster?.body?.rolling !== true) return hash2(p);
  return hash2(["safecloud-rolling-proposal-v1", { ...p, nextRoster: rosterId(p.nextRoster) }]);
}
function contextBody(anchor, previous, c, signer) {
  const policy = anchor.beaconPolicy, old = previous?.body, info = context(c);
  if (!policy?.rolling || !old?.rolling || old.epoch < 1 || old.epoch >= MAX_SLOTS || old.activity !== anchor.activity || old.beaconPolicy !== hash2(policy) || !old.beacon || c.network !== policy.network || c.epoch !== old.epoch + 2 || c.previousSeed !== old.seed || c.freezeAt <= old.beacon.context.revealAt || c.watchers.length < policy.size || c.watchers.some((m) => anchor.recoveryMembers.some((r) => r.id === m.id))) fail("Invalid future beacon context");
  if (!anchor.recoveryMembers.some((m) => m.id === signer)) fail("Not a context recovery witness");
  return { protocol: "safecloud-beacon-context-v1", activity: anchor.activity, policy: hash2(policy), previousRoster: rosterId(previous), epoch: c.epoch, context: info.id, signer };
}
async function signContext(signer, anchor, previous, c) {
  c = bounded2(c);
  const body = contextBody(anchor, previous, c, signer.id);
  if (Date.now() >= c.freezeAt) fail("Context certification window closed");
  const signature2 = await signer.sign(body);
  if (Date.now() >= c.freezeAt) fail("Context certification window closed");
  return { body, signature: signature2 };
}
async function verifyContextVote(anchor, previous, c, vote2) {
  if (!exact4(vote2, ["body", "signature"])) fail("Invalid context vote");
  const body = contextBody(anchor, previous, c, vote2.body?.signer), m = anchor.recoveryMembers.find((m2) => m2.id === body.signer);
  if (Hash_default.canonicalize(vote2.body) !== Hash_default.canonicalize(body) || !await signedOK(body, vote2.signature, m.publicKey)) fail("Invalid context vote signature");
  return m.id;
}
async function verifyContextCertificate(anchor, previous, c, votes) {
  if (!Array.isArray(votes) || votes.length < quorum2(anchor.recoveryMembers.length) || votes.length > anchor.recoveryMembers.length) fail("Insufficient context quorum");
  let last = "";
  for (const v of votes) {
    const id3 = await verifyContextVote(anchor, previous, c, v);
    if (id3 <= last) fail("Duplicate or unordered context vote");
    last = id3;
  }
  return context(c).id;
}
function beaconRoster(status, policy, transcript, contextVotes) {
  const t = bounded2(transcript), old = status.roster.body;
  if (!policy.rolling && old.epoch !== 0 || old.beaconPolicy !== hash2(policy) || t.context.previousSeed !== old.seed || t.context.epoch !== old.epoch + 2 || t.context.network !== policy.network || (old.epoch > 0 ? !Array.isArray(contextVotes) : contextVotes !== void 0)) fail("Invalid beacon transition");
  const expected = old.epoch === 0 ? policy.context : context(t.context).id;
  const a = assignment(t.context, t.certificate, t.reveals, expected, status.activity, policy.size);
  if (a.seed !== t.seed) fail("Beacon seed mismatch");
  const body = rosterBody({ protocol: ROSTER, activity: status.activity, epoch: old.epoch + 1, previousRoster: status.rosterHash, activationSlot: status.slot + 1, previousHead: status.previous, seed: a.seed, members: a.members, endorserKey: old.endorserKey, recovery: old.recovery, beaconPolicy: old.beaconPolicy, beacon: t, ...policy.rolling ? { rolling: true } : {}, ...old.epoch > 0 ? { contextVotes: sortedVotes(contextVotes) } : {} });
  return bounded2({ body, signature: null });
}
function memberOrder(roster) {
  const b = rosterBody(roster.body);
  return b.members.map((m) => ({
    id: m.id,
    rank: hash2(["safecloud-epoch-order-v1", b.activity, b.epoch, b.seed, m.id])
  })).sort((a, b2) => a.rank < b2.rank ? -1 : a.rank > b2.rank ? 1 : a.id < b2.id ? -1 : 1).map((m) => m.id);
}
function proposalShape(p) {
  if (!exact4(p, ["protocol", "activity", "epoch", "roster", "slot", "previous", "kind", "record", "nextRoster", ...Object.hasOwn(p || {}, "carry") ? ["carry"] : []]) || p.protocol !== PROPOSAL || !digest3(p.activity) || !int(p.epoch, 0, MAX_SLOTS) || !digest3(p.roster) || !int(p.slot, 1, MAX_SLOTS) || (p.slot === 1 ? p.previous !== null : !digest3(p.previous)) || !(["record", "reject"].includes(p.kind) && p.record && p.nextRoster === null || p.kind === "epoch" && p.record === null && p.nextRoster)) fail("Invalid proposal");
  if (Object.hasOwn(p, "carry") && (p.kind !== "epoch" || !Array.isArray(p.carry) || p.carry.length > 2)) fail("Invalid seal carry");
  return p;
}
function proposal(status, kind, value) {
  return proposalShape({
    protocol: PROPOSAL,
    activity: status.activity,
    epoch: status.epoch,
    roster: status.rosterHash,
    slot: status.slot + 1,
    previous: status.previous,
    kind,
    record: kind === "epoch" ? null : value,
    nextRoster: kind === "epoch" ? value : null
  });
}
function recoveryRoster(keys) {
  if (!Array.isArray(keys)) fail("Invalid recovery keys");
  return memberList(keys.map((publicKey) => ({ id: pin(publicKey).id, publicKey })).sort((a, b) => a.id < b.id ? -1 : 1));
}
function sealProposal(status, nextRoster, carry = []) {
  return proposalShape({ ...proposal(status, "epoch", nextRoster), carry: bounded2(carry).sort((a, b) => a.body.commitment < b.body.commitment ? -1 : 1) });
}
function voteBody(p, signer, phase, prepare) {
  if (!digest3(signer) || !["prepare", "confirm"].includes(phase) || (phase === "prepare" ? prepare !== null : !digest3(prepare))) fail("Invalid vote context");
  return {
    protocol: VOTE,
    phase,
    signer,
    activity: p.activity,
    epoch: p.epoch,
    roster: p.roster,
    slot: p.slot,
    previous: p.previous,
    proposal: proposalId(p),
    prepare
  };
}
async function signVote(signer, p, phase, prepare = null) {
  const body = voteBody(proposalShape(bounded2(p)), signer.id, phase, prepare);
  return {
    body,
    signature: await signer.sign(body)
  };
}
async function checkVote(v, p, roster, phase, prepare) {
  if (!exact4(v, ["body", "signature"]) || !v.body || !digest3(v.body.signer)) fail("Invalid vote");
  const m = roster.body.members.find((m2) => m2.id === v.body.signer);
  const expected = voteBody(p, v.body.signer, phase, prepare);
  if (!m || !exact4(v.body, Object.keys(expected)) || Hash_default.canonicalize(v.body) !== Hash_default.canonicalize(expected) || !await signedOK(v.body, v.signature, m.publicKey)) fail("Invalid or non-member vote");
  return m.id;
}
function sortedVotes(votes) {
  if (!Array.isArray(votes) || votes.length > MAX_MEMBERS) fail("Invalid votes");
  return votes.slice().sort((a, b) => a.body.signer < b.body.signer ? -1 : a.body.signer > b.body.signer ? 1 : 0);
}
function prepareCertificate(votes) {
  return {
    votes: sortedVotes(votes)
  };
}
function finalCertificate(p, prepare, votes, endorsement) {
  return {
    proposal: p,
    prepare,
    confirmations: sortedVotes(votes),
    ...endorsement === void 0 ? {} : { endorsement }
  };
}
async function checkVotes(votes, p, roster, phase, prepare) {
  const n = roster.body.members.length;
  if (!Array.isArray(votes) || votes.length < quorum2(n) || votes.length > n) fail("Insufficient strict quorum");
  let last = "";
  for (const v of votes) {
    const id3 = await checkVote(v, p, roster, phase, prepare);
    if (id3 <= last) fail("Duplicate or unordered voter");
    last = id3;
  }
}
async function checkPrepare(c, p, roster) {
  if (!exact4(c, ["votes"])) fail("Invalid prepare certificate");
  await checkVotes(c.votes, p, roster, "prepare", null);
  return hash2(c);
}
function endorsementBody(p, prepare) {
  if (p.kind !== "record") fail("Only records can be endorsed");
  return {
    protocol: ENDORSE,
    activity: p.activity,
    epoch: p.epoch,
    roster: p.roster,
    slot: p.slot,
    proposal: proposalId(p),
    prepare: hash2(prepare)
  };
}
async function endorse(signer, verifier, p, prepare) {
  p = bounded2(p);
  prepare = bounded2(prepare);
  await verifier.checkPrepare(p, prepare);
  if (verifier.status().roster.body.endorserKey !== signer.publicKey) fail("Not the pinned recipient");
  const body = endorsementBody(p, prepare);
  return { body, signature: await signer.sign(body) };
}
async function confirmationContext(s, p, prepare, endorsement) {
  const h = await checkPrepare(prepare, p, s.roster);
  if (s.anchor.endorserKey && p.kind === "record") {
    const expected = endorsementBody(p, prepare);
    if (!exact4(endorsement, ["body", "signature"]) || Hash_default.canonicalize(endorsement.body) !== Hash_default.canonicalize(expected) || !await signedOK(expected, endorsement.signature, s.anchor.endorserKey)) fail("Valid recipient endorsement required");
    return hash2(["safecloud-endorsement-ack-v1", h, hash2(endorsement)]);
  }
  if (endorsement !== void 0) fail("Unexpected endorsement");
  return h;
}
function conflictPair(a, b) {
  if (!a?.body || !b?.body || a.body.commitment === b.body.commitment) fail("Not a commitment conflict");
  return [a, b].sort((x, y) => x.body.commitment < y.body.commitment ? -1 : 1);
}
function publicState(s) {
  return {
    activity: s.anchor.activity,
    epoch: s.roster.body.epoch,
    slot: s.slot,
    previous: s.previous,
    rosterHash: rosterId(s.roster),
    roster: structuredClone(s.roster),
    sequence: s.records.length,
    projectionHead: s.projectionHead,
    quorum: quorum2(s.roster.body.members.length),
    memberOrder: memberOrder(s.roster),
    ...s.anchor.recoveryMembers ? { recoveryQuorum: quorum2(s.anchor.recoveryMembers.length), carried: structuredClone(s.carried) } : {}
  };
}
async function candidate(s, p) {
  proposalShape(p);
  if (p.activity !== s.anchor.activity || p.epoch !== s.roster.body.epoch || p.roster !== rosterId(s.roster) || p.slot !== s.slot + 1 || p.previous !== s.previous) fail("Proposal does not extend verified head");
  let roster = s.roster, records = s.records, projectionHead = s.projectionHead, rejected = s.rejected, carried = s.carried;
  if (p.kind === "epoch") {
    const b = await verifyRoster(p.nextRoster, s.anchor, s.roster);
    if (s.roster.body.pool && !b.pool || b.epoch !== p.epoch + 1 || b.previousRoster !== p.roster || b.activationSlot !== p.slot || b.previousHead !== p.previous || b.seed === s.roster.body.seed) fail("Invalid epoch transition");
    if (b.beacon && b.beacon.context.previousSeed !== s.roster.body.seed) fail("Beacon predecessor mismatch");
    if (Object.hasOwn(p, "carry")) {
      if (!s.anchor.recoveryMembers || !(b.pool || b.beacon)) fail("Recovery seal requires authenticated shuffle");
      let last = "";
      for (const r of p.carry) {
        const projection = await restoreProjection(s.anchor.activity, s.anchor.authorKey, s.records);
        await projection.append(r);
        if (r.body.commitment <= last || rejected.includes(r.body.commitment)) fail("Invalid carried commitment");
        last = r.body.commitment;
      }
      if (!carried.every((r) => p.carry.some((x) => x.body.commitment === r.body.commitment))) fail("Seal omits previously carried evidence");
      carried = p.carry;
    } else if (carried.length) fail("Resolve carried evidence before ordinary handoff");
    roster = p.nextRoster;
  } else if (p.kind === "reject") {
    if (!s.anchor.endorserKey || !Array.isArray(p.record) || p.record.length !== 2 || p.record[0]?.body?.commitment >= p.record[1]?.body?.commitment) fail("Invalid conflict pair");
    for (const r of p.record) {
      const projection = await restoreProjection(s.anchor.activity, s.anchor.authorKey, s.records);
      await projection.append(r);
      if (rejected.includes(r.body.commitment)) fail("Previously rejected commitment");
    }
    rejected = [...rejected, ...p.record.map((r) => r.body.commitment)];
    carried = [];
  } else {
    if (rejected.includes(p.record?.body?.commitment)) fail("Previously rejected commitment");
    const projection = await restoreProjection(s.anchor.activity, s.anchor.authorKey, s.records);
    await projection.append(p.record);
    records = projection.records();
    projectionHead = projection.head().previous;
    carried = [];
  }
  return {
    ...s,
    slot: p.slot,
    previous: proposalId(p),
    roster,
    records,
    projectionHead,
    rejected,
    carried
  };
}
function enforceCarry(s, p) {
  if (p.kind === "record" && s.carried.length && (s.carried.length !== 1 || s.carried[0].body.commitment !== p.record.body.commitment)) fail("Record conflicts with carried evidence");
  if (p.kind === "reject" && !s.carried.every((r) => p.record.some((x) => x.body.commitment === r.body.commitment))) fail("Rejection omits carried evidence");
}
async function baseCertified(s, c) {
  if (!exact4(c, ["proposal", "prepare", "confirmations", ...s.anchor.endorserKey && c?.proposal?.kind === "record" ? ["endorsement"] : []]) || Object.hasOwn(c.proposal, "carry")) fail("Invalid swarm certificate");
  const next = await candidate(s, c.proposal);
  enforceCarry(s, c.proposal);
  const prepare = await confirmationContext(s, c.proposal, c.prepare, c.endorsement);
  await checkVotes(c.confirmations, c.proposal, s.roster, "confirm", prepare);
  return next;
}
function decisionProposal(d) {
  if (exact4(d, ["kind", "certificate"]) && d.kind === "publish") return proposalShape(d.certificate?.proposal);
  if (exact4(d, ["kind", "proposal"]) && d.kind === "seal" && Object.hasOwn(d.proposal || {}, "carry")) return proposalShape(d.proposal);
  fail("Invalid recovery decision");
}
function recoveryBody(d, signer) {
  const p = decisionProposal(d);
  if (!digest3(signer)) fail("Invalid recovery signer");
  return { protocol: RECOVERY, kind: d.kind, signer, activity: p.activity, epoch: p.epoch, roster: p.roster, slot: p.slot, previous: p.previous, proposal: proposalId(p) };
}
function recoveryDecisionId(d) {
  return hash2([d.kind, proposalId(decisionProposal(d))]);
}
async function checkDecision(s, d) {
  if (!s.anchor.recoveryMembers) fail("Recovery profile not enabled");
  const p = decisionProposal(d);
  return d.kind === "publish" ? baseCertified(s, d.certificate) : candidate(s, p);
}
async function signRecovery(signer, d) {
  const body = recoveryBody(bounded2(d), signer.id);
  return { body, signature: await signer.sign(body) };
}
async function checkRecoveryVote(s, d, v) {
  if (!exact4(v, ["body", "signature"]) || !v.body) fail("Invalid recovery vote");
  const m = s.anchor.recoveryMembers.find((m2) => m2.id === v.body.signer), expected = recoveryBody(d, v.body.signer);
  if (!m || Hash_default.canonicalize(v.body) !== Hash_default.canonicalize(expected) || !await signedOK(expected, v.signature, m.publicKey)) fail("Invalid recovery witness signature");
  return m.id;
}
function recoveryCertificate(d, votes) {
  decisionProposal(d);
  return d.kind === "publish" ? { ...d.certificate, publication: sortedVotes(votes) } : { proposal: d.proposal, seal: sortedVotes(votes) };
}
async function certified(s, c) {
  if (!s.anchor.recoveryMembers) return baseCertified(s, c);
  let d, votes;
  if (exact4(c, ["proposal", "seal"])) {
    d = { kind: "seal", proposal: c.proposal };
    votes = c.seal;
  } else {
    if (!Object.hasOwn(c, "publication")) fail("Swarm certificate is provisional until recovery publication");
    const { publication, ...certificate2 } = c;
    d = { kind: "publish", certificate: certificate2 };
    votes = publication;
  }
  const next = await checkDecision(s, d), n = s.anchor.recoveryMembers.length;
  if (!Array.isArray(votes) || votes.length < quorum2(n) || votes.length > n) fail("Insufficient recovery quorum");
  let last = "";
  for (const v of votes) {
    const id3 = await checkRecoveryVote(s, d, v);
    if (id3 <= last) fail("Duplicate or unordered recovery witness");
    last = id3;
  }
  return next;
}
async function createVerifier(anchor, genesis, certificates = []) {
  const a = anchorOK(bounded2(anchor)), g = bounded2(genesis);
  if (hash2(g) !== a.genesisHash) fail("Genesis pin mismatch");
  const b = await verifyRoster(g, a);
  if (b.epoch !== 0) fail("Not a genesis roster");
  if (!Array.isArray(certificates) || certificates.length > MAX_SLOTS) fail("Invalid certificate history");
  let state = {
    anchor: a,
    roster: g,
    slot: 0,
    previous: null,
    records: [],
    projectionHead: null,
    rejected: [],
    carried: []
  }, busy = false;
  for (const c of certificates) state = await certified(state, bounded2(c));
  return Object.freeze({
    status: () => publicState(state),
    async checkProposal(p) {
      const s = state;
      return publicState(await candidate(s, bounded2(p)));
    },
    async checkPrepare(p, c) {
      const s = state, p2 = bounded2(p);
      await candidate(s, p2);
      return checkPrepare(bounded2(c), p2, s.roster);
    },
    async checkEndorsement(p, prepare, endorsement) {
      const s = state, p2 = bounded2(p);
      await candidate(s, p2);
      return confirmationContext(s, p2, bounded2(prepare), endorsement === void 0 ? void 0 : bounded2(endorsement));
    },
    async checkVote(v, p, phase, prepare = null) {
      const s = state, p2 = bounded2(p);
      await candidate(s, p2);
      return checkVote(bounded2(v), p2, s.roster, phase, prepare);
    },
    async checkRecoveryDecision(d) {
      return publicState(await checkDecision(state, bounded2(d)));
    },
    async checkRecoveryVote(d, v) {
      const s = state, d2 = bounded2(d);
      await checkDecision(s, d2);
      return checkRecoveryVote(s, d2, bounded2(v));
    },
    async checkCertificate(c) {
      return publicState(await certified(state, bounded2(c)));
    },
    async append(c) {
      if (busy) fail("Verifier busy");
      busy = true;
      try {
        state = await certified(state, bounded2(c));
        return publicState(state);
      } finally {
        busy = false;
      }
    }
  });
}
async function verifyChain(anchor, genesis, certificates) {
  return (await createVerifier(anchor, genesis, certificates)).status();
}
var ROSTER, PROPOSAL, VOTE, ENDORSE, RECOVERY, MAX_MEMBERS, MAX_SLOTS, MAX_WIRE2, exact4, digest3, hex4, unhex3, signature, msg, fail, bounded2, int, hash2, verifiedRosters, POOL;
ROSTER = "safecloud-epoch-roster-v1";
PROPOSAL = "safecloud-finality-proposal-v1";
VOTE = "safecloud-finality-vote-v1";
ENDORSE = "safecloud-recipient-endorsement-v1";
RECOVERY = "safecloud-recovery-witness-v1";
MAX_MEMBERS = 16;
MAX_SLOTS = 64;
MAX_WIRE2 = 512 * 1024;
exact4 = (o, keys) => !!o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
digest3 = (s) => typeof s === "string" && /^sha256:[a-f0-9]{64}$/.test(s);
hex4 = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
unhex3 = (s) => Uint8Array.from(s.match(/../g), (x) => parseInt(x, 16));
signature = (s) => typeof s === "string" && /^[a-f0-9]{6618}$/.test(s);
msg = (x) => new TextEncoder().encode(Hash_default.canonicalize(x));
fail = (s) => {
      throw Error(s);
    };
bounded2 = (x) => {
      const s = JSON.stringify(x);
      if (typeof s !== "string" || new TextEncoder().encode(s).length > MAX_WIRE2) fail("Finality message too large");
      return JSON.parse(s);
    };
int = (x, min, max) => Number.isSafeInteger(x) && x >= min && x <= max;
hash2 = (x) => Hash_default.hash(x);
verifiedRosters = /* @__PURE__ */ new Set();
POOL = "safecloud-epoch-pool-v1";
export { MAX_MEMBERS, MAX_SLOTS, MAX_WIRE2 as MAX_WIRE, beaconRoster, conflictPair, createSigner, createVerifier, endorse, finalCertificate, hash2 as hash, issueBeaconGenesis, issueEpochPool, issueRoster, issueShuffledRoster, memberOrder, prepareCertificate, proposal, proposalId, quorum2 as quorum, recoveryCertificate, recoveryDecisionId, recoveryRoster, rosterId, sealProposal, signContext, signRecovery, signVote, verifyChain, verifyContextCertificate, verifyContextVote };
