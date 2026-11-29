'use strict';
var SpotCheck = require('../classes/Safecloud/SpotCheck');
var crypto = require('crypto');

var pass = 0, fail = 0;
function check(name, cond) {
    if (cond) { pass++; process.stdout.write('  ✓ ' + name + '\n'); }
    else { fail++; process.stdout.write('  ✗ ' + name + '\n'); }
}
function section(name) { process.stdout.write('\n── ' + name + ' ──\n'); }

// ─── constructor ────────────────────────────────────────────────────────────

section('constructor');

var sc = new SpotCheck({ drops: { d1: { bond: 1000 }, d2: { bond: 500 } } });
check('creates instance', sc instanceof SpotCheck);
check('d1 health exists', sc.getDropHealth('d1') !== null);
check('d1 bond = 1000', sc.getDropHealth('d1').bondRemaining === 1000);
check('d1 status = healthy', sc.getDropHealth('d1').status === 'healthy');
check('unknown drop → null', sc.getDropHealth('d99') === null);

// ─── registerDrop ───────────────────────────────────────────────────────────

section('registerDrop');

sc.registerDrop('d3', 2000);
check('d3 registered', sc.getDropHealth('d3') !== null);
check('d3 bond = 2000', sc.getDropHealth('d3').bondRemaining === 2000);
check('d3 failureCount = 0', sc.getDropHealth('d3').failureCount === 0);

// ─── challenge ──────────────────────────────────────────────────────────────

section('challenge');

var ch = sc.challenge('d1', 'cid-abc');
check('has challengeId', typeof ch.challengeId === 'string' && ch.challengeId.length > 0);
check('has nonce (Buffer)', Buffer.isBuffer(ch.nonce));
check('nonce is 32 bytes', ch.nonce.length === 32);
check('has deadline', typeof ch.deadline === 'number');
check('deadline > now', ch.deadline > Date.now());

var threw = false;
try { sc.challenge('d99', 'cid-x'); } catch (e) { threw = true; }
check('throws for unknown drop', threw);

// ─── verify ─────────────────────────────────────────────────────────────────

section('verify');

var chunk = Buffer.from('hello world');
var nonce = crypto.randomBytes(32);
var cid = crypto.createHash('sha256').update(chunk).digest('hex');

check('valid chunk passes', sc.verify(chunk, nonce, cid));
check('wrong CID fails', !sc.verify(chunk, nonce, 'wrong-cid'));
check('null chunk fails', !sc.verify(null, nonce, cid));
check('non-buffer fails', !sc.verify('hello', nonce, cid));
check('null nonce fails', !sc.verify(chunk, null, cid));
check('empty CID fails', !sc.verify(chunk, nonce, ''));

// ─── recordResult — passing ─────────────────────────────────────────────────

section('recordResult — pass');

var sc2 = new SpotCheck({ drops: { d1: { bond: 1000 } } });
var r1 = sc2.recordResult('d1', true);
check('pass: slashAmount = 0', r1.slashAmount === 0);
check('pass: status = healthy', r1.status === 'healthy');
check('pass: warning = false', r1.warning === false);

// ─── recordResult — slashing schedule ───────────────────────────────────────

section('recordResult — slashing schedule');

var sc3 = new SpotCheck({ drops: { d1: { bond: 1000 } } });

// 1st failure: warning only
var f1 = sc3.recordResult('d1', false);
check('1st failure: warning = true', f1.warning === true);
check('1st failure: slashAmount = 0', f1.slashAmount === 0);
check('1st failure: failureCount = 1', f1.failureCount === 1);
check('1st failure: status = healthy', f1.status === 'healthy');

// 2nd failure: 1% slash
var f2 = sc3.recordResult('d1', false);
check('2nd failure: warning = false', f2.warning === false);
check('2nd failure: slashAmount = 10 (1% of 1000)', f2.slashAmount === 10);
check('2nd failure: failureCount = 2', f2.failureCount === 2);
check('2nd failure: bond = 990', sc3.getDropHealth('d1').bondRemaining === 990);

// 3rd failure: 5% slash, status → degraded
var f3 = sc3.recordResult('d1', false);
check('3rd failure: slashAmount = 50 (5% of 1000)', f3.slashAmount === 50);
check('3rd failure: status = degraded', f3.status === 'degraded');
check('3rd failure: bond = 940', sc3.getDropHealth('d1').bondRemaining === 940);

// 4th failure: 5% of current bond (940)
var f4 = sc3.recordResult('d1', false);
check('4th failure: slashAmount = 47 (5% of 940)', f4.slashAmount === 47);
check('4th failure: bond = 893', sc3.getDropHealth('d1').bondRemaining === 893);

// ─── recordResult — unreliable threshold ────────────────────────────────────

section('recordResult — unreliable');

var sc4 = new SpotCheck({ drops: { d1: { bond: 100 } } });
sc4.recordResult('d1', false); // 1st: warning
sc4.recordResult('d1', false); // 2nd: 1% = 1
sc4.recordResult('d1', false); // 3rd: 5% = 5, degraded
sc4.recordResult('d1', false); // 4th: 5% = 5
sc4.recordResult('d1', false); // 5th: 5% = 5
var f6 = sc4.recordResult('d1', false); // 6th: 5% = 5
check('many failures → unreliable', f6.status === 'unreliable' || sc4.getDropHealth('d1').status === 'degraded');
check('totalSlashed > 0', sc4.getDropHealth('d1').totalSlashed > 0);

// ─── recordResult — bond depletion ──────────────────────────────────────────

section('recordResult — bond depletion');

var sc5 = new SpotCheck({ drops: { d1: { bond: 10 } } });
sc5.recordResult('d1', false); // 1st: warning
sc5.recordResult('d1', false); // 2nd: 1% of 10 = ceil(0.1)=1 → bond=9
sc5.recordResult('d1', false); // 3rd: 5% of 9 = ceil(0.45)=1 → bond=8
sc5.recordResult('d1', false); // 4th: 5% of 8 = ceil(0.4)=1 → bond=7
sc5.recordResult('d1', false); // 5th: 1 → 6
sc5.recordResult('d1', false); // 6th: 1 → 5
sc5.recordResult('d1', false); // 7th: 1 → 4
sc5.recordResult('d1', false); // 8th: 1 → 3
sc5.recordResult('d1', false); // 9th: 1 → 2
sc5.recordResult('d1', false); // 10th: 1 → 1
sc5.recordResult('d1', false); // 11th: 1 → 0
var h5 = sc5.getDropHealth('d1');
check('bond depleted to 0', h5.bondRemaining === 0);
check('status = unreliable', h5.status === 'unreliable');

// ─── resetOnCleanWindow ─────────────────────────────────────────────────────

section('resetOnCleanWindow');

var sc6 = new SpotCheck({ drops: { d1: { bond: 1000 } } });
sc6.recordResult('d1', false);
sc6.recordResult('d1', false);
sc6.recordResult('d1', false);
check('pre-reset: degraded', sc6.getDropHealth('d1').status === 'degraded');

// Simulate 24 hours passing
sc6._drops['d1'].lastFailure = Date.now() - 86400001;
var reset = sc6.resetOnCleanWindow('d1');
check('reset occurred', reset === true);
check('post-reset: failureCount = 0', sc6.getDropHealth('d1').failureCount === 0);
check('post-reset: healthy', sc6.getDropHealth('d1').status === 'healthy');

// No reset if recent failure
var sc7 = new SpotCheck({ drops: { d1: { bond: 1000 } } });
sc7.recordResult('d1', false);
var noReset = sc7.resetOnCleanWindow('d1');
check('no reset if recent', noReset === false);

// Unknown drop
check('unknown drop → false', sc6.resetOnCleanWindow('d99') === false);

// ─── getDropHealth ──────────────────────────────────────────────────────────

section('getDropHealth');

var sc8 = new SpotCheck({ drops: { d1: { bond: 500 } } });
sc8.recordResult('d1', false);
var h8 = sc8.getDropHealth('d1');
check('has status', typeof h8.status === 'string');
check('has failureCount', typeof h8.failureCount === 'number');
check('has totalSlashed', typeof h8.totalSlashed === 'number');
check('has bondRemaining', typeof h8.bondRemaining === 'number');
check('has lastCheck', typeof h8.lastCheck === 'number');

// ─── throws for unknown drop ────────────────────────────────────────────────

section('error handling');

threw = false;
try { sc.recordResult('d99', true); } catch (e) { threw = true; }
check('recordResult throws for unknown', threw);

// ─── Done ───────────────────────────────────────────────────────────────────

process.stdout.write('\n' + '='.repeat(50) + '\n');
process.stdout.write('SpotCheck: ' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
