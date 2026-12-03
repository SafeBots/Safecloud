'use strict';
var AntiEclipse = require('../classes/Safecloud/AntiEclipse');

var pass = 0, fail = 0;
function check(name, cond) {
    if (cond) { pass++; process.stdout.write('  ✓ ' + name + '\n'); }
    else { fail++; process.stdout.write('  ✗ ' + name + '\n'); }
}
function section(name) { process.stdout.write('\n── ' + name + ' ──\n'); }

// ─── constructor ────────────────────────────────────────────────────────────

section('constructor');

var ae = new AntiEclipse({ jetCount: 3, penaltyAmount: 50 });
check('creates instance', ae instanceof AntiEclipse);
check('no reports initially', ae.getReportCount('drop-1') === 0);

// ─── incorporateReport ──────────────────────────────────────────────────────

section('incorporateReport');

ae.incorporateReport('jet-1', 'drop-1', 'pass', []);
check('1 report recorded', ae.getReportCount('drop-1') === 1);

ae.incorporateReport('jet-2', 'drop-1', 'pass', []);
ae.incorporateReport('jet-3', 'drop-1', 'pass', []);
check('3 reports recorded', ae.getReportCount('drop-1') === 3);

// Errors
var threw = false;
try { ae.incorporateReport(null, 'drop-1', 'pass'); } catch (e) { threw = true; }
check('throws without jetId', threw);

threw = false;
try { ae.incorporateReport('jet-1', null, 'pass'); } catch (e) { threw = true; }
check('throws without dropId', threw);

threw = false;
try { ae.incorporateReport('jet-1', 'drop-1', 'maybe'); } catch (e) { threw = true; }
check('throws for invalid result', threw);

// ─── detectInconsistency — all agree ────────────────────────────────────────

section('detectInconsistency — consistent');

var r1 = ae.detectInconsistency('drop-1');
check('consistent when all pass', r1.consistent === true);
check('no dissenters', r1.dissenting.length === 0);
check('majority = pass', r1.majority === 'pass');

// ─── detectInconsistency — one dissenter ────────────────────────────────────

section('detectInconsistency — one dissenter');

var ae2 = new AntiEclipse({ jetCount: 3 });
ae2.incorporateReport('jet-1', 'drop-x', 'pass', []);
ae2.incorporateReport('jet-2', 'drop-x', 'pass', []);
ae2.incorporateReport('jet-3', 'drop-x', 'pass', []);
ae2.incorporateReport('jet-4', 'drop-x', 'fail', [{ jetId: 'jet-1', result: 'pass' }]);

var r2 = ae2.detectInconsistency('drop-x');
check('inconsistent', r2.consistent === false);
check('1 dissenter', r2.dissenting.length === 1);
check('dissenter is jet-4', r2.dissenting[0] === 'jet-4');
check('majority = pass', r2.majority === 'pass');

// ─── detectInconsistency — majority fail ────────────────────────────────────

section('detectInconsistency — majority fail');

var ae3 = new AntiEclipse({ jetCount: 3 });
ae3.incorporateReport('jet-1', 'drop-y', 'fail', []);
ae3.incorporateReport('jet-2', 'drop-y', 'fail', []);
ae3.incorporateReport('jet-3', 'drop-y', 'fail', []);
ae3.incorporateReport('jet-4', 'drop-y', 'pass', []);

var r3 = ae3.detectInconsistency('drop-y');
check('inconsistent', r3.consistent === false);
check('dissenter is jet-4 (pass minority)', r3.dissenting[0] === 'jet-4');
check('majority = fail', r3.majority === 'fail');

// ─── detectInconsistency — insufficient reports ─────────────────────────────

section('detectInconsistency — insufficient');

var ae4 = new AntiEclipse({ jetCount: 3 });
ae4.incorporateReport('jet-1', 'drop-z', 'pass', []);
ae4.incorporateReport('jet-2', 'drop-z', 'fail', []);

var r4 = ae4.detectInconsistency('drop-z');
check('consistent (insufficient data)', r4.consistent === true);
check('majority = insufficient', r4.majority === 'insufficient');

// ─── detectInconsistency — unknown drop ─────────────────────────────────────

section('detectInconsistency — unknown');

var r5 = ae.detectInconsistency('drop-unknown');
check('consistent for unknown', r5.consistent === true);
check('majority = unknown', r5.majority === 'unknown');

// ─── getConsensus ───────────────────────────────────────────────────────────

section('getConsensus');

var c1 = ae2.getConsensus('drop-x');
check('status = inconsistent', c1.status === 'inconsistent');
check('reportCount = 4', c1.reportCount === 4);
check('agreeCount = 3', c1.agreeCount === 3);
check('dissentCount = 1', c1.dissentCount === 1);

var c2 = ae.getConsensus('drop-nonexistent');
check('no_reports for unknown', c2.status === 'no_reports');
check('reportCount = 0', c2.reportCount === 0);

// ─── penalizeDissenter ──────────────────────────────────────────────────────

section('penalizeDissenter');

var ae5 = new AntiEclipse({ penaltyAmount: 75 });
var p1 = ae5.penalizeDissenter('jet-bad');
check('penalized = true', p1.penalized === true);
check('amount = 75', p1.amount === 75);
check('total = 75', p1.total === 75);

var p2 = ae5.penalizeDissenter('jet-bad');
check('cumulative: total = 150', p2.total === 150);

check('getPenalty = 150', ae5.getPenalty('jet-bad') === 150);
check('getPenalty for unknown = 0', ae5.getPenalty('jet-good') === 0);

var p3 = ae5.penalizeDissenter(null);
check('null jetId → not penalized', p3.penalized === false);

// ─── clearReports ───────────────────────────────────────────────────────────

section('clearReports');

ae2.clearReports('drop-x');
check('reports cleared', ae2.getReportCount('drop-x') === 0);
check('consensus after clear', ae2.getConsensus('drop-x').status === 'no_reports');

// ─── Done ───────────────────────────────────────────────────────────────────

process.stdout.write('\n' + '='.repeat(50) + '\n');
process.stdout.write('AntiEclipse: ' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
