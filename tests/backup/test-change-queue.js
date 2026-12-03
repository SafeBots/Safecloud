'use strict';
/**
 * Tests for Safecloud/Backup/ChangeQueue — debounced change batching.
 */

let pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log(`  ${cond ? '✓' : '✗ FAIL:'} ${name}${!cond && detail ? ' — ' + detail : ''}`);
}
function section(t) { console.log('\n── ' + t + ' ──'); }

const ChangeQueue = require('../../classes/Safecloud/Backup/ChangeQueue');

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

(async function () {

    // ── Debounce: coalesce same path ─────────────────────────────────────────

    section('Debounce coalescing');

    var batches1 = [];
    var cq1 = new ChangeQueue({ debounceMs: 100 });
    cq1.on('batch', function (batch) { batches1.push(batch); });

    cq1.push('change', '/a/file.txt');
    cq1.push('change', '/a/file.txt');
    cq1.push('change', '/a/file.txt');

    await sleep(200); // wait for debounce

    check('multiple changes to same file → single event in batch',
        batches1.length === 1 && batches1[0].length === 1,
        'batches=' + batches1.length + ' events=' + (batches1[0] ? batches1[0].length : 0));

    check('coalesced event has last eventType',
        batches1[0] && batches1[0][0].eventType === 'change');

    check('coalesced event has correct path',
        batches1[0] && batches1[0][0].filePath === '/a/file.txt');

    cq1.destroy();

    // ── Different files in same window ───────────────────────────────────────

    section('Different files in same window');

    var batches2 = [];
    var cq2 = new ChangeQueue({ debounceMs: 100 });
    cq2.on('batch', function (batch) { batches2.push(batch); });

    cq2.push('add', '/a/one.txt');
    cq2.push('add', '/a/two.txt');
    cq2.push('change', '/a/three.txt');

    await sleep(200);

    check('different files → separate events in one batch',
        batches2.length === 1 && batches2[0].length === 3,
        'batches=' + batches2.length + ' events=' + (batches2[0] ? batches2[0].length : 0));

    var paths = batches2[0].map(function (e) { return e.filePath; }).sort();
    check('all three paths present',
        paths[0] === '/a/one.txt' && paths[1] === '/a/three.txt' && paths[2] === '/a/two.txt');

    cq2.destroy();

    // ── Flush forces immediate ───────────────────────────────────────────────

    section('Flush');

    var batches3 = [];
    var cq3 = new ChangeQueue({ debounceMs: 5000 }); // very long debounce
    cq3.on('batch', function (batch) { batches3.push(batch); });

    cq3.push('change', '/flush/test.txt');
    cq3.flush();

    // Flush is synchronous, batch should be emitted immediately
    await sleep(50); // tiny wait for event loop

    check('flush forces immediate batch emission',
        batches3.length === 1,
        'batches=' + batches3.length);

    check('flushed batch has correct content',
        batches3[0] && batches3[0][0].filePath === '/flush/test.txt');

    cq3.destroy();

    // ── Pause / Resume ───────────────────────────────────────────────────────

    section('Pause / Resume');

    var batches4 = [];
    var cq4 = new ChangeQueue({ debounceMs: 50 });
    cq4.on('batch', function (batch) { batches4.push(batch); });

    cq4.pause();
    cq4.push('change', '/paused/file.txt');

    await sleep(150); // well past debounce time

    check('paused: no batch emitted', batches4.length === 0);

    cq4.resume();
    await sleep(100); // give time for the pending batch to fire

    check('resume: pending batch emitted',
        batches4.length === 1,
        'batches=' + batches4.length);

    cq4.destroy();

    // ── Destroy cleans up ────────────────────────────────────────────────────

    section('Destroy');

    var batches5 = [];
    var cq5 = new ChangeQueue({ debounceMs: 100 });
    cq5.on('batch', function (batch) { batches5.push(batch); });

    cq5.push('change', '/destroy/test.txt');
    cq5.destroy();

    await sleep(200);

    check('destroy prevents pending batch from firing',
        batches5.length === 0);

    // push after destroy should not throw
    var noThrow = true;
    try { cq5.push('change', '/destroy/after.txt'); } catch (e) { noThrow = false; }
    check('push after destroy does not throw', noThrow);

    // ── Rapid changes ────────────────────────────────────────────────────────

    section('Rapid changes');

    var batches6 = [];
    var cq6 = new ChangeQueue({ debounceMs: 100 });
    cq6.on('batch', function (batch) { batches6.push(batch); });

    // Simulate rapid saves (IDE auto-save)
    for (var i = 0; i < 20; i++) {
        cq6.push('change', '/rapid/editor-file.txt');
    }

    await sleep(200);

    check('20 rapid changes to same file → single event',
        batches6.length === 1 && batches6[0].length === 1,
        'batches=' + batches6.length + ' events=' + (batches6[0] ? batches6[0].length : 0));

    cq6.destroy();

    // ── Separate batches for separate windows ────────────────────────────────

    section('Separate debounce windows');

    var batches7 = [];
    var cq7 = new ChangeQueue({ debounceMs: 50 });
    cq7.on('batch', function (batch) { batches7.push(batch); });

    cq7.push('add', '/window/first.txt');
    await sleep(100); // first batch fires

    cq7.push('add', '/window/second.txt');
    await sleep(100); // second batch fires

    check('changes in separate windows → separate batches',
        batches7.length === 2,
        'batches=' + batches7.length);

    check('first batch has first file',
        batches7[0] && batches7[0][0].filePath === '/window/first.txt');
    check('second batch has second file',
        batches7[1] && batches7[1][0].filePath === '/window/second.txt');

    cq7.destroy();

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);

})().catch(function (err) {
    console.error('Test error:', err);
    process.exit(1);
});
