'use strict';
var OperatorNotify = require('../classes/Safecloud/OperatorNotify');

var pass = 0, fail = 0;
function check(name, cond) {
    if (cond) { pass++; process.stdout.write('  ✓ ' + name + '\n'); }
    else { fail++; process.stdout.write('  ✗ ' + name + '\n'); }
}
function section(name) { process.stdout.write('\n── ' + name + ' ──\n'); }

// ─── constructor ────────────────────────────────────────────────────────────

section('constructor');

var on = new OperatorNotify();
check('creates instance', on instanceof OperatorNotify);
check('0 registered', on.getRegisteredCount() === 0);
check('empty history', on.getHistory().length === 0);

// ─── register ───────────────────────────────────────────────────────────────

section('register');

var r1 = on.register('token-1');
check('registered = true', r1.registered === true);
check('deviceToken matches', r1.deviceToken === 'token-1');
check('all events by default', r1.events.length === 5);
check('count = 1', on.getRegisteredCount() === 1);

var r2 = on.register('token-2', ['spot_check_failure', 'bond_slashed']);
check('selective events', r2.events.length === 2);
check('count = 2', on.getRegisteredCount() === 2);

// Errors
var threw = false;
try { on.register(null); } catch (e) { threw = true; }
check('throws without token', threw);

threw = false;
try { on.register('token-3', ['invalid_event']); } catch (e) { threw = true; }
check('throws for invalid event type', threw);

// ─── unregister ─────────────────────────────────────────────────────────────

section('unregister');

var u1 = on.unregister('token-2');
check('unregistered = true', u1.unregistered === true);
check('count = 1', on.getRegisteredCount() === 1);

var u2 = on.unregister('token-nonexistent');
check('unregister unknown = false', u2.unregistered === false);

// ─── send — matching recipients ─────────────────────────────────────────────

section('send — matching');

on.register('token-a', ['spot_check_failure', 'bond_slashed']);
on.register('token-b', ['spot_check_failure']);
on.register('token-c', ['restore_request']);

on.send('spot_check_failure', { dropId: 'd1', reason: 'timeout' }).then(function (result) {
    check('sent = true', result.sent === true);
    // token-1 (all events) + token-a (spot_check_failure) + token-b (spot_check_failure) = 3
    check('recipients = 3 (1 + a + b match)', result.recipients === 3);

    return on.send('restore_request', { cids: ['c1'] });
}).then(function (result) {
    // token-1 (all events) + token-c (restore_request) = 2
    check('restore_request: recipients = 2 (1 + c)', result.recipients === 2);

    return on.send('bond_expiring', { dropId: 'd1' });
}).then(function (result) {
    // token-1 subscribed to all events only
    check('bond_expiring: recipients = 1 (token-1 only)', result.recipients === 1);

    return Promise.resolve();
}).then(function () {

    // ─── send — invalid event ───────────────────────────────────────

    section('send — invalid event');

    return on.send('invalid_event', {}).then(function () {
        check('should have rejected', false);
    }).catch(function (err) {
        check('rejects invalid event', err.message.indexOf('unknown event') !== -1);
    });
}).then(function () {

    // ─── send — no recipients ───────────────────────────────────────

    section('send — no recipients');

    var on2 = new OperatorNotify();
    return on2.send('spot_check_failure', { test: true });
}).then(function (result) {
    check('sent = false when no recipients', result.sent === false);
    check('recipients = 0', result.recipients === 0);
}).then(function () {

    // ─── getHistory ─────────────────────────────────────────────────

    section('getHistory');

    var hist = on.getHistory();
    check('history has entries', hist.length >= 3);
    check('entry has event', typeof hist[0].event === 'string');
    check('entry has timestamp', typeof hist[0].timestamp === 'number');
    check('entry has details', typeof hist[0].details === 'object');
    check('entry has sent', typeof hist[0].sent === 'boolean');
    check('entry has recipients', typeof hist[0].recipients === 'number');

    // Limited history
    var hist2 = on.getHistory(2);
    check('limit works', hist2.length === 2);

    // ─── getValidEvents ─────────────────────────────────────────────

    section('getValidEvents');

    var events = OperatorNotify.getValidEvents();
    check('5 valid events', events.length === 5);
    check('has spot_check_failure', events.indexOf('spot_check_failure') !== -1);
    check('has restore_request', events.indexOf('restore_request') !== -1);
    check('has bond_slashed', events.indexOf('bond_slashed') !== -1);
    check('has drop_degraded', events.indexOf('drop_degraded') !== -1);
    check('has bond_expiring', events.indexOf('bond_expiring') !== -1);

    // ─── Done ───────────────────────────────────────────────────────

    process.stdout.write('\n' + '='.repeat(50) + '\n');
    process.stdout.write('OperatorNotify: ' + pass + ' passed, ' + fail + ' failed\n');
    process.exit(fail ? 1 : 0);
}).catch(function (err) {
    process.stdout.write('ERROR: ' + err.message + '\n' + err.stack + '\n');
    process.exit(1);
});
