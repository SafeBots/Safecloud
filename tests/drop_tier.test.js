'use strict';
var DropTier = require('../classes/Safecloud/DropTier');

var pass = 0, fail = 0;
function check(name, cond) {
    if (cond) { pass++; process.stdout.write('  ✓ ' + name + '\n'); }
    else { fail++; process.stdout.write('  ✗ ' + name + '\n'); }
}
function section(name) { process.stdout.write('\n── ' + name + ' ──\n'); }

// ─── classify ───────────────────────────────────────────────────────────────

section('classify');

check('null → local', DropTier.classify(null) === 'local');
check('empty → local', DropTier.classify({}) === 'local');
check('with commitment → online', DropTier.classify({ commitment: { ocp: 1 } }) === 'online');
check('removable volume → detachable', DropTier.classify({ volumeMarker: { removable: true } }) === 'detachable');
check('non-removable volume → local', DropTier.classify({ volumeMarker: { removable: false } }) === 'local');
check('commitment overrides volume', DropTier.classify({ commitment: { ocp: 1 }, volumeMarker: { removable: true } }) === 'online');

// ─── TIERS constant ────────────────────────────────────────────────────────

section('TIERS');

check('LOCAL = "local"', DropTier.TIERS.LOCAL === 'local');
check('ONLINE = "online"', DropTier.TIERS.ONLINE === 'online');
check('DETACHABLE = "detachable"', DropTier.TIERS.DETACHABLE === 'detachable');

// ─── getBondRequirement ─────────────────────────────────────────────────────

section('getBondRequirement');

check('0 bytes → 0', DropTier.getBondRequirement(0) === 0);
check('negative → 0', DropTier.getBondRequirement(-100) === 0);
check('1 GB → 1 SBUX', DropTier.getBondRequirement(1073741824) === 1);
check('10 GB → 10 SBUX', DropTier.getBondRequirement(10737418240) === 10);
check('1.5 GB → 2 SBUX (ceil)', DropTier.getBondRequirement(1610612736) === 2);
check('500 MB → 1 SBUX (ceil)', DropTier.getBondRequirement(536870912) === 1);

// ─── createCommitment ───────────────────────────────────────────────────────

section('createCommitment');

var privKey = 'a'.repeat(64);
var claim = DropTier.createCommitment({
    dropId: 'drop-1',
    capacity: 10737418240, // 10 GB
    pricePerGBMonth: 5,
    duration: 2592000000,
    privateKey: privKey
});

check('ocp = 1', claim.ocp === 1);
check('act = drop:commit', claim.act === 'drop:commit');
check('has iss', typeof claim.iss === 'string' && claim.iss.indexOf('data:key/ed25519;hex,') === 0);
check('has sig', typeof claim.sig === 'string' && claim.sig.length > 0);
check('stm.dropId', claim.stm.dropId === 'drop-1');
check('stm.capacity', claim.stm.capacity === 10737418240);
check('stm.price', claim.stm.price === 5);
check('stm.bondRequired = 10', claim.stm.bondRequired === 10);
check('has iat', typeof claim.iat === 'number');
check('has exp', typeof claim.exp === 'number' && claim.exp > claim.iat);

// Errors
var threw = false;
try { DropTier.createCommitment({}); } catch (e) { threw = true; }
check('throws without dropId', threw);

threw = false;
try { DropTier.createCommitment({ dropId: 'x' }); } catch (e) { threw = true; }
check('throws without capacity', threw);

threw = false;
try { DropTier.createCommitment({ dropId: 'x', capacity: 100 }); } catch (e) { threw = true; }
check('throws without privateKey', threw);

// ─── verifyCommitment ───────────────────────────────────────────────────────

section('verifyCommitment');

var v = DropTier.verifyCommitment(claim);
check('valid = true', v.valid === true);
check('dropId matches', v.dropId === 'drop-1');
check('capacity matches', v.capacity === 10737418240);
check('pricePerGBMonth matches', v.pricePerGBMonth === 5);
check('bondRequired = 10', v.bondRequired === 10);
check('has expires', typeof v.expires === 'number');

// Invalid claims
var v2 = DropTier.verifyCommitment(null);
check('null claim → invalid', v2.valid === false);

var v3 = DropTier.verifyCommitment({ ocp: 1, act: 'wrong' });
check('wrong act → invalid', v3.valid === false);

var v4 = DropTier.verifyCommitment({ ocp: 1, act: 'drop:commit', stm: {} });
check('missing dropId → invalid', v4.valid === false);

var expired = JSON.parse(JSON.stringify(claim));
expired.exp = 1000;
var v5 = DropTier.verifyCommitment(expired);
check('expired → invalid', v5.valid === false);

// ─── getSLA ─────────────────────────────────────────────────────────────────

section('getSLA');

var slaOnline = DropTier.getSLA('online');
check('online: uptimePercent = 99', slaOnline.uptimePercent === 99);
check('online: maxResponseMs = 60000', slaOnline.maxResponseMs === 60000);
check('online: slashable = true', slaOnline.slashable === true);

var slaLocal = DropTier.getSLA('local');
check('local: slashable = false', slaLocal.slashable === false);

var slaDet = DropTier.getSLA('detachable');
check('detachable: slashable = false', slaDet.slashable === false);

// ─── Done ───────────────────────────────────────────────────────────────────

process.stdout.write('\n' + '='.repeat(50) + '\n');
process.stdout.write('DropTier: ' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
