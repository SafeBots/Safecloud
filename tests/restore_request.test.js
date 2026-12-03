'use strict';
var RestoreRequest = require('../classes/Safecloud/RestoreRequest');

var pass = 0, fail = 0;
function check(name, cond) {
    if (cond) { pass++; process.stdout.write('  ✓ ' + name + '\n'); }
    else { fail++; process.stdout.write('  ✗ ' + name + '\n'); }
}
function section(name) { process.stdout.write('\n── ' + name + ' ──\n'); }

// ─── create ─────────────────────────────────────────────────────────────────

section('create');

var rr = new RestoreRequest({
    drops: { d1: { bond: 1000 }, d2: { bond: 500 }, d3: { bond: 200 } },
    replicationFactor: 3
});

var req = rr.create(['cid-a', 'cid-b'], { 'cid-a': ['d1', 'd2'], 'cid-b': ['d1', 'd3'] });
check('has requestId', typeof req.requestId === 'string' && req.requestId.length > 0);
check('has deadline', typeof req.deadline === 'number');
check('deadline > now', req.deadline > Date.now());
check('drops for cid-a', req.drops['cid-a'].length === 2);
check('drops for cid-b', req.drops['cid-b'].length === 2);

// Error
var threw = false;
try { rr.create([]); } catch (e) { threw = true; }
check('throws for empty cids', threw);

threw = false;
try { rr.create(null); } catch (e) { threw = true; }
check('throws for null cids', threw);

// ─── onDropResponse ─────────────────────────────────────────────────────────

section('onDropResponse');

var rr2 = new RestoreRequest({ drops: { d1: { bond: 1000 } } });
var req2 = rr2.create(['cid-x', 'cid-y', 'cid-z'], { 'cid-x': ['d1'], 'cid-y': ['d1'], 'cid-z': ['d1'] });

var resp1 = rr2.onDropResponse(req2.requestId, 'd1', ['cid-x']);
check('1 resolved', resp1.resolved.length === 1);
check('2 pending', resp1.pending.length === 2);
check('cid-x resolved', resp1.resolved[0] === 'cid-x');

var resp2 = rr2.onDropResponse(req2.requestId, 'd1', ['cid-y', 'cid-z']);
check('all resolved', resp2.resolved.length === 3);
check('0 pending', resp2.pending.length === 0);

// Unknown requestId
threw = false;
try { rr2.onDropResponse('nonexistent', 'd1', ['cid-x']); } catch (e) { threw = true; }
check('throws for unknown requestId', threw);

// ─── isComplete ─────────────────────────────────────────────────────────────

section('isComplete');

check('complete after all resolved', rr2.isComplete(req2.requestId) === true);

var rr3 = new RestoreRequest({ drops: { d1: { bond: 100 } } });
var req3 = rr3.create(['cid-a'], { 'cid-a': ['d1'] });
check('not complete before response', rr3.isComplete(req3.requestId) === false);
check('unknown requestId → false', rr3.isComplete('nope') === false);

// ─── getProgress ────────────────────────────────────────────────────────────

section('getProgress');

var rr4 = new RestoreRequest({ drops: { d1: { bond: 100 }, d2: { bond: 100 } } });
var req4 = rr4.create(['c1', 'c2', 'c3'], { 'c1': ['d1'], 'c2': ['d1'], 'c3': ['d2'] });
rr4.onDropResponse(req4.requestId, 'd1', ['c1']);
var prog = rr4.getProgress(req4.requestId);
check('total = 3', prog.total === 3);
check('resolved = 1', prog.resolved === 1);
check('pending = 2', prog.pending === 2);
check('failed = 0', prog.failed === 0);

check('null for unknown', rr4.getProgress('nope') === null);

// ─── checkTimeout — primary ─────────────────────────────────────────────────

section('checkTimeout — primary');

var rr5 = new RestoreRequest({ drops: { d1: { bond: 1000 }, d2: { bond: 500 } } });
var req5 = rr5.create(['c1', 'c2'], { 'c1': ['d1'], 'c2': ['d2'] });

// Simulate time passing beyond primary deadline (5 min)
var futureTime = Date.now() + 300001;
var to1 = rr5.checkTimeout(req5.requestId, futureTime);
check('timedOut has drops', to1.timedOut.length > 0);
check('slashAmount > 0', to1.slashAmount > 0);

// d1 bond should be slashed 10%
check('d1 bond reduced', rr5._drops.d1.bond < 1000);
check('d1 bond = 900 (10% of 1000)', rr5._drops.d1.bond === 900);

// d2 bond slashed 10%
check('d2 bond = 450 (10% of 500)', rr5._drops.d2.bond === 450);

// ─── checkTimeout — final ───────────────────────────────────────────────────

section('checkTimeout — final');

var finalTime = Date.now() + 3600001;
var to2 = rr5.checkTimeout(req5.requestId, finalTime);
check('final slash applied', to2.slashAmount > 0);
check('d1 bond = 0 after final', rr5._drops.d1.bond === 0);
check('d2 bond = 0 after final', rr5._drops.d2.bond === 0);

// ─── checkTimeout — no slash if resolved ────────────────────────────────────

section('checkTimeout — resolved not slashed');

var rr6 = new RestoreRequest({ drops: { d1: { bond: 1000 } } });
var req6 = rr6.create(['c1'], { 'c1': ['d1'] });
rr6.onDropResponse(req6.requestId, 'd1', ['c1']);
var to3 = rr6.checkTimeout(req6.requestId, Date.now() + 400000);
check('no slash when resolved', to3.slashAmount === 0);
check('no timedOut when resolved', to3.timedOut.length === 0);
check('bond unchanged', rr6._drops.d1.bond === 1000);

// ─── checkTimeout — unknown requestId ───────────────────────────────────────

section('checkTimeout — errors');

threw = false;
try { rr6.checkTimeout('nonexistent'); } catch (e) { threw = true; }
check('throws for unknown requestId', threw);

// ─── Done ───────────────────────────────────────────────────────────────────

process.stdout.write('\n' + '='.repeat(50) + '\n');
process.stdout.write('RestoreRequest: ' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
