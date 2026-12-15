'use strict';
// The same public transition runs in Node and in real Chromium. No mock
// InterActivity, crypto, hash chain or runtime is substituted.
module.exports = async function scenario(Inter) {
  const assert = (condition, message) => { if (!condition) throw Error(message); };
  const {Activity, Action, Crypto, Hash, InterActivityRuntime} = Inter;
  const secret = new Uint8Array(32).fill(7);
  const activity = new Activity({id: 'public-integration-counter', initialState: {count: 0}});
  const runtime = new InterActivityRuntime();
  const phases = [];
  for (const phase of Object.values(Inter.Phase)) runtime.use(phase, () => phases.push(phase));
  let events = 0;
  activity.onEvent(() => { events++; });
  runtime.register('increment', {
    when: ctx => ctx.read('count', ctx.state.count),
    validate: ctx => ctx.action.verify({all: true}),
    propose: ctx => ({count: ctx.reads.count + ctx.payload.by}),
    require: ctx => { if (ctx.proposal.count > 3) ctx.rollback('Public counter limit'); },
    commit: ctx => ctx.proposal,
    emit: ctx => ctx.emit('count.changed', {count: ctx.state.count})
  });
  const first = new Action({type: 'increment', payload: {by: 2}, prev: null,
    ts: 1796990400, nonce: new Uint8Array(16).fill(9)});
  await first.sign(secret);
  assert(await first.verify({all: true}), 'Actual signature must verify');
  const committed = await runtime.execute(first, activity);
  assert(committed.committed && !committed.error, 'Actual phase runtime must commit');
  assert(activity.state.count === 2 && activity.headIndex === 0, 'State and chain advance together');
  assert(phases.join(',') === 'WHEN,VALIDATE,PROPOSE,REQUIRE,EMIT', 'Phase order');
  assert(events === 1, 'Post-commit event');
  const head = activity.headHash;
  const next = Action.after(first, 'increment', {by: 2});
  await next.sign(secret);
  const rejected = await runtime.execute(next, activity);
  assert(rejected.rolledBack && rejected.rollbackPhase === 'REQUIRE', 'REQUIRE must reject');
  assert(activity.state.count === 2 && activity.headHash === head && activity.actions.length === 1, 'Rejected action leaves state and chain unchanged');
  assert(events === 1, 'Rollback emits no event');
  next.payload.by = 1;
  assert(!(await next.verify({all: true})), 'Changed payload invalidates original signature');
  const invalid = await runtime.execute(next, activity);
  assert(invalid.rollbackPhase === 'VALIDATE', 'Signature rejection occurs before propose');
  // Cross-platform AES-GCM and HKDF; Node validates browser ciphertext too.
  const key = Crypto.hkdf(secret, 'safecloud-turn1', 32);
  const packed = Crypto.encryptPacked('public fixture payload', key);
  assert(Crypto.decrypt(packed, key) === 'public fixture payload', 'AES-GCM round trip');
  const tampered = packed.slice(); tampered[tampered.length - 1] ^= 1;
  let refused = false;
  try { Crypto.decryptPacked(tampered, key); } catch (_) { refused = true; }
  assert(refused, 'AES-GCM rejects modified ciphertext');
  return {head, state: activity.state, action: first.toObject(), key: Array.from(key), packed: Array.from(packed),
    canonical: Hash.canonicalize({z: 1, a: ['public', 2]}), assertions: 13};
};
