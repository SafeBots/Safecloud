'use strict';

var crypto     = require('crypto');
var GroupEpoch = require('../classes/Safecloud/GroupEpoch');

var pass = 0, fail = 0;
function check(name, cond) {
    if (cond) { pass++; console.log('  ✓ ' + name); }
    else      { fail++; console.log('  ✗ ' + name); }
}
function section(name) { console.log('\n── ' + name + ' ──'); }

// ─── Owner governance setup ─────────────────────────────────────────────────

section('Owner governance — setup');

var ownerKey = crypto.randomBytes(32).toString('hex');
var ge = new GroupEpoch({
    governanceModel: 'owner',
    owner: ownerKey,
    chainLength: 100
});

var epoch0 = ge.currentEpoch();
check('initial epoch is 0', epoch0.epochNum === 0);
check('initial participants empty', epoch0.participants.length === 0);
check('governanceHash is a string', typeof epoch0.governanceHash === 'string');
check('governanceHash is 64 hex chars', epoch0.governanceHash.length === 64);

// ─── addMember (O(1)) ───────────────────────────────────────────────────────

section('addMember (O(1))');

var aliceKey = crypto.randomBytes(32).toString('hex');
var bobKey   = crypto.randomBytes(32).toString('hex');

var addResult = ge.addMember('alice', aliceKey);
check('addMember returns bootstrap', !!addResult.bootstrap);
check('addMember returns epochNum', addResult.epochNum === 0);
check('bootstrap has forwardSeed', typeof addResult.bootstrap.forwardSeed === 'string');
check('bootstrap has backwardSeed', typeof addResult.bootstrap.backwardSeed === 'string');
check('bootstrap has startIndex', addResult.bootstrap.startIndex === 0);
check('bootstrap has governanceHash', typeof addResult.bootstrap.governanceHash === 'string');

ge.addMember('bob', bobKey);
var afterAdd = ge.currentEpoch();
check('2 active participants after adding alice and bob', afterAdd.participants.length === 2);
check('alice in participants', afterAdd.participants.indexOf('alice') >= 0);
check('bob in participants', afterAdd.participants.indexOf('bob') >= 0);

// Duplicate add throws
var threwDup = false;
try { ge.addMember('alice', aliceKey); } catch (e) { threwDup = true; }
check('adding duplicate active member throws', threwDup);

// ─── isActive ───────────────────────────────────────────────────────────────

section('isActive');

check('alice is active', ge.isActive('alice'));
check('bob is active', ge.isActive('bob'));
check('unknown user is not active', !ge.isActive('charlie'));

// ─── removeMember (O(1)) ────────────────────────────────────────────────────

section('removeMember (O(1))');

var removeResult = ge.removeMember('bob');
check('removeMember returns { removed: true }', removeResult.removed === true);
check('bob is no longer active', !ge.isActive('bob'));
check('alice is still active', ge.isActive('alice'));
check('1 active participant after removal', ge.currentEpoch().participants.length === 1);

// Remove unknown throws
var threwUnknown = false;
try { ge.removeMember('nobody'); } catch (e) { threwUnknown = true; }
check('removing unknown member throws', threwUnknown);

// ─── messageKey ─────────────────────────────────────────────────────────────

section('messageKey');

var mk0 = ge.messageKey(0, 'conv-1', 'alice');
check('messageKey returns Buffer', Buffer.isBuffer(mk0));
check('messageKey is 32 bytes', mk0.length === 32);

var mk1 = ge.messageKey(1, 'conv-1', 'alice');
check('different index → different key', !mk0.equals(mk1));

var mk0b = ge.messageKey(0, 'conv-1', 'alice');
check('same params → same key (deterministic)', mk0.equals(mk0b));

// ─── advanceIndex ───────────────────────────────────────────────────────────

section('advanceIndex');

check('initial messageIndex is 0', ge.getMessageIndex() === 0);
ge.advanceIndex();
check('after advance, messageIndex is 1', ge.getMessageIndex() === 1);
ge.advanceIndex();
ge.advanceIndex();
check('after 3 advances, messageIndex is 3', ge.getMessageIndex() === 3);

// ─── Late-joining ───────────────────────────────────────────────────────────

section('Late-joining');

var charlieKey = crypto.randomBytes(32).toString('hex');
ge.advanceIndex(); // index = 4
ge.advanceIndex(); // index = 5
var lateAdd = ge.addMember('charlie', charlieKey);
check('late joiner bootstrap startIndex = 5', lateAdd.bootstrap.startIndex === 5);
check('late joiner gets remaining length', lateAdd.bootstrap.remainingLength > 0);
check('late joiner remainingLength < full chain', lateAdd.bootstrap.remainingLength < 100);

// ─── getBootstrap ───────────────────────────────────────────────────────────

section('getBootstrap');

var boot = ge.getBootstrap('charlie');
check('getBootstrap returns epochNum', boot.epochNum === 0);
check('getBootstrap returns startIndex', boot.startIndex === 5);
check('getBootstrap has forwardSeed', typeof boot.forwardSeed === 'string');
check('getBootstrap has backwardSeed', typeof boot.backwardSeed === 'string');

var boot2 = ge.getBootstrap('charlie', 3);
check('getBootstrap with override startIndex = 3', boot2.startIndex === 3);

// ─── transitionEpoch (O(N)) ─────────────────────────────────────────────────

section('transitionEpoch (O(N))');

var preTransKey = ge.messageKey(5, 'conv-1', 'alice');

var newOwner = crypto.randomBytes(32).toString('hex');
var transition = ge.transitionEpoch(newOwner, 'ownership transfer');

check('transition returns new epochNum', transition.epochNum === 1);
check('transition returns distributions', typeof transition.distributions === 'object');
check('alice gets distribution', !!transition.distributions['alice']);
check('charlie gets distribution', !!transition.distributions['charlie']);
check('bob (removed) does NOT get distribution', !transition.distributions['bob']);

var postTransKey = ge.messageKey(5, 'conv-1', 'alice');
check('messageKey changes after transition', !preTransKey.equals(postTransKey));

check('currentEpoch is now 1', ge.currentEpoch().epochNum === 1);

// Distribution has chain data
var aliceDist = transition.distributions['alice'];
check('distribution has forwardSeed', typeof aliceDist.forwardSeed === 'string');
check('distribution has backwardSeed', typeof aliceDist.backwardSeed === 'string');
check('distribution has epochNum', aliceDist.epochNum === 1);

// ─── epochHistory ───────────────────────────────────────────────────────────

section('epochHistory');

var history = ge.epochHistory();
check('history has 2 entries (epoch 0 and 1)', history.length === 2);
check('epoch 0 has endTime set', history[0].endTime !== null);
check('epoch 1 has no endTime yet', history[1].endTime === null);
check('epoch 0 reason is "initial"', history[0].reason === 'initial');
check('epoch 1 reason is "ownership transfer"', history[1].reason === 'ownership transfer');
check('epoch 0 has governanceHash', typeof history[0].governanceHash === 'string');

// ─── Multiple epoch transitions ─────────────────────────────────────────────

section('Multiple epochs');

ge.transitionEpoch(null, 'security event');
check('epoch is now 2', ge.currentEpoch().epochNum === 2);

ge.transitionEpoch(null, 'max length reached');
check('epoch is now 3', ge.currentEpoch().epochNum === 3);

var fullHistory = ge.epochHistory();
check('history has 4 entries', fullHistory.length === 4);

// Keys differ across epochs
var key_e1 = ge.messageKey(0, 'c', 's');
ge.transitionEpoch(null, 'test');
var key_e4 = ge.messageKey(0, 'c', 's');
check('same index, different epoch → different key', !key_e1.equals(key_e4));

// ─── Quorum governance ──────────────────────────────────────────────────────

section('Quorum governance');

var admin1 = crypto.randomBytes(32).toString('hex');
var admin2 = crypto.randomBytes(32).toString('hex');
var admin3 = crypto.randomBytes(32).toString('hex');

var qge = new GroupEpoch({
    governanceModel: 'quorum',
    admins: [
        { pubKey: admin1, name: 'Admin 1' },
        { pubKey: admin2, name: 'Admin 2' },
        { pubKey: admin3, name: 'Admin 3' }
    ],
    threshold: 2,
    chainLength: 50
});

check('quorum governance model', qge.getGovernance().model === 'quorum');

// Request transition
var gov = qge.getGovernance();
var tid = gov.requestTransition(admin1, 'routine rotation');
check('requestTransition returns id', typeof tid === 'string');

// Not enough signatures yet
check('1 signature < threshold', !gov.canTransition(tid));

// Second signature
gov.signTransition(tid, admin2);
check('2 signatures >= threshold', gov.canTransition(tid));

// Non-admin throws
var threwNonAdmin = false;
try { gov.requestTransition('not-an-admin', 'hack'); } catch (e) { threwNonAdmin = true; }
check('non-admin requestTransition throws', threwNonAdmin);

// ─── DAO governance (stub) ──────────────────────────────────────────────────

section('DAO governance (stub)');

var approved = false;
var dge = new GroupEpoch({
    governanceModel: 'dao',
    votingContract: {
        isApproved: function () { return approved; }
    },
    chainLength: 50
});

check('dao governance model', dge.getGovernance().model === 'dao');
check('canTransition false when not approved', !dge.getGovernance().canTransition('p1'));
approved = true;
check('canTransition true when approved', dge.getGovernance().canTransition('p1'));

// ─── getActiveMembers ───────────────────────────────────────────────────────

section('getActiveMembers');

var ge3 = new GroupEpoch({ governanceModel: 'owner', owner: 'o1', chainLength: 20 });
ge3.addMember('x', 'kx');
ge3.addMember('y', 'ky');
ge3.addMember('z', 'kz');
check('3 active members', ge3.getActiveMembers().length === 3);
ge3.removeMember('y');
check('2 active after removing y', ge3.getActiveMembers().length === 2);
check('y not in active list', ge3.getActiveMembers().indexOf('y') < 0);

// ─── getParticipant ─────────────────────────────────────────────────────────

section('getParticipant');

var p = ge3.getParticipant('x');
check('getParticipant returns object', p !== null);
check('participant has publicKey', p.publicKey === 'kx');
check('participant has joinedEpoch', p.joinedEpoch === 0);
check('participant has active flag', p.active === true);

var pRemoved = ge3.getParticipant('y');
check('removed participant still exists', pRemoved !== null);
check('removed participant active = false', pRemoved.active === false);

check('unknown participant returns null', ge3.getParticipant('nobody') === null);

// ═════════════════════════════════════════════════════════════════════════════

console.log('\n══════════════════════════════════════════════════');
console.log('GroupEpoch: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
