'use strict';
/**
 * Tests for Safecloud/Backup/Versioning — version retention strategies.
 */

let pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log(`  ${cond ? '✓' : '✗ FAIL:'} ${name}${!cond && detail ? ' — ' + detail : ''}`);
}
function section(t) { console.log('\n── ' + t + ' ──'); }

const Versioning = require('../../classes/Safecloud/Backup/Versioning');

var HOUR = 3600 * 1000;
var DAY  = 24 * HOUR;
var WEEK = 7 * DAY;

// ── Strategy: none ───────────────────────────────────────────────────────────

section('Strategy: none');

var vNone = new Versioning({ strategy: 'none' });

var versions = [
    { ordinal: 1, timestamp: Date.now() - 3 * DAY, manifestCid: 'cid-1' },
    { ordinal: 2, timestamp: Date.now() - 2 * DAY, manifestCid: 'cid-2' },
    { ordinal: 3, timestamp: Date.now() - 1 * DAY, manifestCid: 'cid-3' },
    { ordinal: 4, timestamp: Date.now(),            manifestCid: 'cid-4' }
];

var pruned = vNone.prune(versions);
check('none: prunes all but latest',
    pruned.length === 3,
    'pruned ' + pruned.length);
check('none: keeps only ordinal 4',
    !pruned.includes(4) && pruned.includes(1) && pruned.includes(2) && pruned.includes(3));

// ── Strategy: simple ─────────────────────────────────────────────────────────

section('Strategy: simple');

var vSimple = new Versioning({ strategy: 'simple', options: { keep: 3 } });

var simpleVersions = [];
for (var i = 1; i <= 10; i++) {
    simpleVersions.push({
        ordinal: i,
        timestamp: Date.now() - (10 - i) * HOUR,
        manifestCid: 'cid-' + i
    });
}

var simplePruned = vSimple.prune(simpleVersions);
check('simple(keep=3): prunes 7 of 10',
    simplePruned.length === 7,
    'pruned ' + simplePruned.length);
check('simple(keep=3): keeps last 3 (8,9,10)',
    !simplePruned.includes(8) && !simplePruned.includes(9) && !simplePruned.includes(10));
check('simple(keep=3): removes earlier ones',
    simplePruned.includes(1) && simplePruned.includes(5) && simplePruned.includes(7));

// Fewer than keep → no prune
var fewVersions = simpleVersions.slice(0, 2);
check('simple: fewer than keep → no prune',
    vSimple.prune(fewVersions).length === 0);

// ── Strategy: staggered ──────────────────────────────────────────────────────

section('Strategy: staggered');

var vStag = new Versioning({
    strategy: 'staggered',
    options: { hourly: 24, daily: 30, weekly: 52 }
});

// Generate versions: one per hour for 48 hours
var now = Date.now();
var hourlyVersions = [];
for (var h = 0; h < 48; h++) {
    hourlyVersions.push({
        ordinal: h + 1,
        timestamp: now - h * HOUR,
        manifestCid: 'cid-h' + h
    });
}

var stagPruned = vStag.prune(hourlyVersions);
// Within last 24h: keep all hourly (24 kept)
// 24-48h ago: keep one per day (so ~1 kept out of 24)
// So roughly 23 of the 24 older ones should be pruned
var keptCount = hourlyVersions.length - stagPruned.length;
check('staggered: keeps 24h of hourly versions',
    keptCount >= 24 && keptCount <= 26,
    'kept ' + keptCount + ' of ' + hourlyVersions.length);

// Add some daily/weekly versions
var longVersions = [];
for (var d = 0; d < 90; d++) {
    longVersions.push({
        ordinal: d + 1,
        timestamp: now - d * DAY,
        manifestCid: 'cid-d' + d
    });
}

var longPruned = vStag.prune(longVersions);
var longKept = longVersions.length - longPruned.length;
// 24h: ~1 (one per day, so 1 hourly bucket)
// 30d: 30 daily
// Beyond: weekly
// So roughly 30-35 kept out of 90
check('staggered over 90 days: reasonable retention',
    longKept >= 20 && longKept <= 45,
    'kept ' + longKept + ' of 90');

// ── Strategy: continuous ─────────────────────────────────────────────────────

section('Strategy: continuous');

var vCont = new Versioning({ strategy: 'continuous' });

var contPruned = vCont.prune(simpleVersions);
check('continuous: never prunes', contPruned.length === 0);

var contPruned2 = vCont.prune(longVersions);
check('continuous: never prunes even with 90 versions', contPruned2.length === 0);

// ── Edge cases ───────────────────────────────────────────────────────────────

section('Edge cases');

check('empty version list → no prune',
    vSimple.prune([]).length === 0);

var singleVersion = [{ ordinal: 1, timestamp: Date.now(), manifestCid: 'only' }];
check('single version: none strategy keeps it',
    vNone.prune(singleVersion).length === 0);
check('single version: simple strategy keeps it',
    vSimple.prune(singleVersion).length === 0);
check('single version: staggered strategy keeps it',
    vStag.prune(singleVersion).length === 0);

// ── shouldKeep ───────────────────────────────────────────────────────────────

section('shouldKeep');

var allTimestamps = simpleVersions.map(v => v.timestamp).sort((a, b) => b - a);

check('shouldKeep: latest version always kept',
    vSimple.shouldKeep(simpleVersions[9].timestamp, allTimestamps));

check('shouldKeep: continuous keeps everything',
    vCont.shouldKeep(simpleVersions[0].timestamp, allTimestamps));

// ── addVersion ───────────────────────────────────────────────────────────────

section('addVersion');

var vTrack = new Versioning({ strategy: 'simple', options: { keep: 2 } });
vTrack.addVersion(1, Date.now() - 3 * HOUR, 'a');
vTrack.addVersion(2, Date.now() - 2 * HOUR, 'b');
vTrack.addVersion(3, Date.now() - 1 * HOUR, 'c');

var tracked = vTrack.prune(vTrack._versions);
check('addVersion tracks internally',
    vTrack._versions.length === 3);
check('addVersion + prune: keeps last 2',
    tracked.length === 1 && tracked[0] === 1);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
