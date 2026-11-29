'use strict';
var StorageMarket = require('../classes/Safecloud/StorageMarket');

var pass = 0, fail = 0;
function check(name, cond) {
    if (cond) { pass++; process.stdout.write('  ✓ ' + name + '\n'); }
    else { fail++; process.stdout.write('  ✗ ' + name + '\n'); }
}
function section(name) { process.stdout.write('\n── ' + name + ' ──\n'); }

var DROPS = {
    cheap1:  { capacity: 10e9, pricePerGBMonth: 1,  latencyMs: 50,  region: 'us-east', reputation: 0.95 },
    cheap2:  { capacity: 10e9, pricePerGBMonth: 2,  latencyMs: 80,  region: 'eu-west', reputation: 0.90 },
    mid1:    { capacity: 5e9,  pricePerGBMonth: 5,  latencyMs: 30,  region: 'us-east', reputation: 0.99 },
    pricey1: { capacity: 20e9, pricePerGBMonth: 10, latencyMs: 20,  region: 'ap-east', reputation: 0.98 },
    slow1:   { capacity: 50e9, pricePerGBMonth: 0.5,latencyMs: 8000,region: 'sa-east', reputation: 0.85 },
    bad1:    { capacity: 10e9, pricePerGBMonth: 3,  latencyMs: 100, region: 'eu-west', reputation: 0.50 }
};

// ─── constructor ────────────────────────────────────────────────────────────

section('constructor');

var sm = new StorageMarket({ drops: DROPS });
check('creates instance', sm instanceof StorageMarket);

var sm2 = new StorageMarket();
check('empty constructor works', sm2 instanceof StorageMarket);

// ─── addDrop / removeDrop ───────────────────────────────────────────────────

section('addDrop / removeDrop');

sm2.addDrop('d1', { capacity: 1e9, pricePerGBMonth: 2 });
check('added drop shows in list', sm2.listDrops().length === 1);
sm2.removeDrop('d1');
check('removed drop gone from list', sm2.listDrops().length === 0);

// ─── listDrops — sorting ────────────────────────────────────────────────────

section('listDrops — sorting');

var byPrice = sm.listDrops({ sortBy: 'price' });
check('sorted by price: cheapest first', byPrice[0].pricePerGBMonth <= byPrice[1].pricePerGBMonth);
check('6 drops listed', byPrice.length === 6);
check('slow1 is cheapest', byPrice[0].dropId === 'slow1');

var byLatency = sm.listDrops({ sortBy: 'latency' });
check('sorted by latency: lowest first', byLatency[0].latencyMs <= byLatency[1].latencyMs);
check('pricey1 has lowest latency', byLatency[0].dropId === 'pricey1');

var byRep = sm.listDrops({ sortBy: 'reputation' });
check('sorted by reputation: highest first', byRep[0].reputation >= byRep[1].reputation);
check('mid1 has highest reputation', byRep[0].dropId === 'mid1');

// ─── listDrops — filtering ─────────────────────────────────────────────────

section('listDrops — filtering');

var usEast = sm.listDrops({ region: 'us-east' });
check('region filter: us-east has 2', usEast.length === 2);

var highRep = sm.listDrops({ minReputation: 0.95 });
check('minReputation 0.95: 3 drops', highRep.length === 3);

var fast = sm.listDrops({ maxLatency: 100 });
check('maxLatency 100: 5 drops (excludes slow1)', fast.length === 5);

var big = sm.listDrops({ minCapacity: 15e9 });
check('minCapacity 15GB: 2 drops', big.length === 2);

// Combined
var combined = sm.listDrops({ region: 'us-east', minReputation: 0.95 });
check('combined: us-east + rep>0.95 = 2', combined.length === 2);

// ─── selectDrops ────────────────────────────────────────────────────────────

section('selectDrops');

var sel = sm.selectDrops(1e9, 3);
check('selects 3 drops', sel.length === 3);
check('returns dropId strings', typeof sel[0] === 'string');

// Geographic diversity
var regions = {};
for (var i = 0; i < sel.length; i++) {
    var d = DROPS[sel[i]];
    if (d && d.region) { regions[d.region] = true; }
}
check('geographic diversity: 2+ regions', Object.keys(regions).length >= 2);

// With large replication
var sel5 = sm.selectDrops(1e9, 5);
check('selects 5 drops', sel5.length === 5);

// ─── getCostEstimate ────────────────────────────────────────────────────────

section('getCostEstimate');

var est = sm.getCostEstimate(1, 3); // 1 GB — all drops have enough capacity
check('has monthly', typeof est.monthly === 'number' && est.monthly > 0);
check('annual = monthly * 12', est.annual === est.monthly * 12);
check('has perDrop', typeof est.perDrop === 'number');
check('drops array has entries', est.drops.length >= 2);
check('each drop has dropId', typeof est.drops[0].dropId === 'string');
check('each drop has monthly', typeof est.drops[0].monthly === 'number');

var est0 = new StorageMarket().getCostEstimate(10, 3);
check('empty market → 0 monthly', est0.monthly === 0);

// ─── migrateCold ────────────────────────────────────────────────────────────

section('migrateCold');

var manifests = [
    { cid: 'old-1', lastAccessed: Date.now() - 100 * 86400000, dropId: 'pricey1', sizeBytes: 1e9 },
    { cid: 'old-2', lastAccessed: Date.now() - 200 * 86400000, dropId: 'mid1',    sizeBytes: 2e9 },
    { cid: 'recent', lastAccessed: Date.now() - 5 * 86400000,  dropId: 'pricey1', sizeBytes: 1e9 }
];

var migration = sm.migrateCold(manifests, 30);
check('identifies cold data', migration.toMigrate.length >= 1);
check('recent data not migrated', migration.toMigrate.every(function (m) { return m.cid !== 'recent'; }));
check('migration has fromDrop', typeof migration.toMigrate[0].fromDrop === 'string');
check('migration has toDrop', typeof migration.toMigrate[0].toDrop === 'string');
check('migration has savings', typeof migration.toMigrate[0].savings === 'number');
check('toDrop is cheaper', migration.toMigrate[0].savings > 0);

// No cold data
var noMigration = sm.migrateCold([{ cid: 'x', lastAccessed: Date.now(), dropId: 'cheap1', sizeBytes: 1e9 }], 30);
check('no cold data → empty', noMigration.toMigrate.length === 0);

// ─── getMarketStats ─────────────────────────────────────────────────────────

section('getMarketStats');

var stats = sm.getMarketStats();
check('has avgPrice', typeof stats.avgPrice === 'number' && stats.avgPrice > 0);
check('has medianPrice', typeof stats.medianPrice === 'number' && stats.medianPrice > 0);
check('has totalCapacity', typeof stats.totalCapacity === 'number' && stats.totalCapacity > 0);
check('dropCount = 6', stats.dropCount === 6);

var emptyStats = new StorageMarket().getMarketStats();
check('empty market: avgPrice = 0', emptyStats.avgPrice === 0);
check('empty market: dropCount = 0', emptyStats.dropCount === 0);

// ─── Done ───────────────────────────────────────────────────────────────────

process.stdout.write('\n' + '='.repeat(50) + '\n');
process.stdout.write('StorageMarket: ' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
