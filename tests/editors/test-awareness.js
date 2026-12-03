'use strict';
/**
 * Tests for Editors × Safecloud Task 4: SafecloudAwareness — encrypted
 * cursor/presence sync.
 *
 * Covers:
 *   - create() with valid / invalid args
 *   - setCursor, setSelection, setTyping, clearLocal
 *   - encryptState / decryptState round-trip
 *   - Multiple participants
 *   - onChange listeners
 *   - removeClient, pruneStale
 *   - getPresenceSummary, getActiveCount
 *   - Deterministic cursor colors
 *   - Cross-participant encrypt/decrypt
 */

let pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log(`  ${cond ? '✓' : '✗ FAIL:'} ${name}${!cond && detail ? ' — ' + detail : ''}`);
}
function section(t) { console.log('\n── ' + t + ' ──'); }

const SafecloudAwareness = require('../../classes/Safecloud/Editors/SafecloudAwareness');
const crypto = require('crypto');

// ── Mock SharedFolder ───────────────────────────────────────────────────────

function mockSharedFolder() {
    var folderKey = crypto.randomBytes(32);
    return {
        deriveKey: function (purpose) {
            return crypto.createHmac('sha256', folderKey).update(purpose).digest();
        },
        encrypt: function (buf, key, iv) {
            var cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
            var enc = Buffer.concat([cipher.update(buf), cipher.final()]);
            var tag = cipher.getAuthTag();
            return Buffer.concat([enc, tag]);
        },
        decrypt: function (buf, key, iv) {
            var decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
            var ciphertext = buf.slice(0, buf.length - 16);
            var tag = buf.slice(buf.length - 16);
            decipher.setAuthTag(tag);
            return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        }
    };
}

// ── Tests ───────────────────────────────────────────────────────────────────

section('create — valid instantiation');

(function () {
    var sf = mockSharedFolder();
    var aw = SafecloudAwareness.create(sf, 'alice', 'Alice M.');

    check('returns object', typeof aw === 'object');
    check('color is a hex string', typeof aw.color === 'string' && aw.color.startsWith('#'));
    check('userId is alice', aw.userId === 'alice');
    check('getLocalState() returns object', typeof aw.getLocalState() === 'object');
    check('localState has user.id', aw.getLocalState().user.id === 'alice');
    check('localState has user.name', aw.getLocalState().user.name === 'Alice M.');
    check('localState has user.color', aw.getLocalState().user.color === aw.color);
    check('localState.cursor starts null', aw.getLocalState().cursor === null);
    check('localState.typing starts false', aw.getLocalState().typing === false);
    check('getStates() starts empty', Object.keys(aw.getStates()).length === 0);
    check('getActiveCount() starts 0', aw.getActiveCount() === 0);
})();

section('create — validation');

(function () {
    var sf = mockSharedFolder();

    try {
        SafecloudAwareness.create(null, 'alice', 'Alice');
        check('null sharedFolder should throw', false);
    } catch (e) {
        check('null sharedFolder throws', true);
    }

    try {
        SafecloudAwareness.create(sf, '', 'Alice');
        check('empty userId should throw', false);
    } catch (e) {
        check('empty userId throws', true);
    }

    // No userName — should use userId
    var aw = SafecloudAwareness.create(sf, 'bob');
    check('missing userName falls back to userId', aw.getLocalState().user.name === 'bob');
})();

// ── State setters ───────────────────────────────────────────────────────────

section('setCursor / setSelection / setTyping');

(function () {
    var sf = mockSharedFolder();
    var aw = SafecloudAwareness.create(sf, 'alice', 'Alice');

    aw.setCursor(42, 5);
    check('setCursor sets index', aw.getLocalState().cursor.index === 42);
    check('setCursor sets length', aw.getLocalState().cursor.length === 5);

    aw.setCursor(10);
    check('setCursor without length defaults to 0', aw.getLocalState().cursor.length === 0);

    aw.setSelection(5, 20);
    check('setSelection anchor', aw.getLocalState().selection.anchor === 5);
    check('setSelection head', aw.getLocalState().selection.head === 20);

    aw.setTyping(true);
    check('setTyping true', aw.getLocalState().typing === true);

    aw.setTyping(false);
    check('setTyping false', aw.getLocalState().typing === false);

    aw.setCursor(99);
    aw.setSelection(1, 2);
    aw.setTyping(true);
    aw.clearLocal();
    check('clearLocal nulls cursor', aw.getLocalState().cursor === null);
    check('clearLocal nulls selection', aw.getLocalState().selection === null);
    check('clearLocal sets typing false', aw.getLocalState().typing === false);
})();

// ── Encrypt / decrypt round-trip ────────────────────────────────────────────

section('encryptState / decryptState round-trip');

(function () {
    var sf = mockSharedFolder();
    var alice = SafecloudAwareness.create(sf, 'alice', 'Alice');
    var bob   = SafecloudAwareness.create(sf, 'bob', 'Bob');

    alice.setCursor(42, 0);
    alice.setTyping(true);

    var encrypted = alice.encryptState();
    check('encryptState returns Buffer', Buffer.isBuffer(encrypted));
    check('encrypted is non-empty', encrypted.length > 0);

    // Bob decrypts Alice's state
    var decrypted = bob.decryptState(encrypted, 'alice-client-1');
    check('decryptState returns object', typeof decrypted === 'object');
    check('decrypted cursor index matches', decrypted.cursor.index === 42);
    check('decrypted typing matches', decrypted.typing === true);
    check('decrypted user.id matches', decrypted.user.id === 'alice');

    // Bob's remote states should contain Alice
    var states = bob.getStates();
    check('bob has alice in remoteStates', !!states['alice-client-1']);
    check('getActiveCount is 1', bob.getActiveCount() === 1);
})();

// ── Multiple participants ───────────────────────────────────────────────────

section('multiple participants');

(function () {
    var sf = mockSharedFolder();
    var alice   = SafecloudAwareness.create(sf, 'alice', 'Alice');
    var bob     = SafecloudAwareness.create(sf, 'bob', 'Bob');
    var charlie = SafecloudAwareness.create(sf, 'charlie', 'Charlie');

    // Alice sends cursor
    alice.setCursor(10);
    var aliceEnc = alice.encryptState();

    // Bob sends cursor
    bob.setCursor(20);
    var bobEnc = bob.encryptState();

    // Charlie receives both
    charlie.decryptState(aliceEnc, 'alice-1');
    charlie.decryptState(bobEnc, 'bob-1');

    check('charlie sees 2 remotes', charlie.getActiveCount() === 2);

    var summary = charlie.getPresenceSummary();
    check('presence summary has 2 entries', summary.length === 2);

    var aliceSummary = summary.find(s => s.userId === 'alice');
    var bobSummary   = summary.find(s => s.userId === 'bob');
    check('alice in summary', !!aliceSummary);
    check('bob in summary',   !!bobSummary);
    check('alice name correct', aliceSummary.name === 'Alice');
    check('bob name correct',   bobSummary.name === 'Bob');
})();

// ── onChange listeners ──────────────────────────────────────────────────────

section('onChange / offChange listeners');

(function () {
    var sf = mockSharedFolder();
    var aw = SafecloudAwareness.create(sf, 'alice', 'Alice');

    var calls = [];
    function listener(clientId, state, all) {
        calls.push({ clientId: clientId, state: state });
    }

    aw.onChange(listener);

    // Create another participant and have them send state
    var bob = SafecloudAwareness.create(sf, 'bob', 'Bob');
    bob.setCursor(5);
    var bobEnc = bob.encryptState();
    aw.decryptState(bobEnc, 'bob-1');

    check('listener called on decryptState', calls.length === 1);
    check('listener got correct clientId', calls[0].clientId === 'bob-1');
    check('listener got state', calls[0].state.user.id === 'bob');

    // Remove listener
    aw.offChange(listener);
    aw.decryptState(bobEnc, 'bob-2');
    check('listener not called after offChange', calls.length === 1);
})();

section('onChange — listener error does not break');

(function () {
    var sf = mockSharedFolder();
    var aw = SafecloudAwareness.create(sf, 'alice', 'Alice');

    var goodCalls = 0;
    aw.onChange(function () { throw new Error('bad listener'); });
    aw.onChange(function () { goodCalls++; });

    var bob = SafecloudAwareness.create(sf, 'bob', 'Bob');
    bob.setCursor(1);
    aw.decryptState(bob.encryptState(), 'bob-1');

    check('second listener still fires despite first throwing', goodCalls === 1);
})();

// ── removeClient ────────────────────────────────────────────────────────────

section('removeClient');

(function () {
    var sf = mockSharedFolder();
    var aw = SafecloudAwareness.create(sf, 'alice', 'Alice');

    var bob = SafecloudAwareness.create(sf, 'bob', 'Bob');
    bob.setCursor(1);
    aw.decryptState(bob.encryptState(), 'bob-1');

    check('bob in states before remove', aw.getActiveCount() === 1);

    var removedClientId = null;
    aw.onChange(function (cid, state) {
        if (state === null) removedClientId = cid;
    });

    aw.removeClient('bob-1');
    check('bob removed from states', aw.getActiveCount() === 0);
    check('listener notified with null state', removedClientId === 'bob-1');
})();

// ── pruneStale ──────────────────────────────────────────────────────────────

section('pruneStale');

(function () {
    var sf = mockSharedFolder();
    var aw = SafecloudAwareness.create(sf, 'alice', 'Alice');

    // Inject a stale remote state manually via decryptState
    var bob = SafecloudAwareness.create(sf, 'bob', 'Bob');
    bob.setCursor(1);
    var enc = bob.encryptState();
    aw.decryptState(enc, 'bob-1');

    // Manually age the state
    aw.getStates()['bob-1'].lastActive = Date.now() - 200000; // 200s ago

    var pruned = aw.pruneStale(120000); // 2 min threshold
    check('pruneStale returns removed IDs', pruned.length === 1 && pruned[0] === 'bob-1');
    check('stale client removed', aw.getActiveCount() === 0);
})();

(function () {
    var sf = mockSharedFolder();
    var aw = SafecloudAwareness.create(sf, 'alice', 'Alice');

    var bob = SafecloudAwareness.create(sf, 'bob', 'Bob');
    bob.setCursor(1);
    aw.decryptState(bob.encryptState(), 'bob-1');

    // State is fresh, should not be pruned
    var pruned = aw.pruneStale(120000);
    check('fresh client not pruned', pruned.length === 0);
    check('fresh client remains', aw.getActiveCount() === 1);
})();

// ── Deterministic colors ────────────────────────────────────────────────────

section('deterministic cursor colors');

(function () {
    var sf = mockSharedFolder();

    var aw1 = SafecloudAwareness.create(sf, 'alice', 'Alice');
    var aw2 = SafecloudAwareness.create(sf, 'alice', 'Alice');
    check('same userId → same color', aw1.color === aw2.color);

    var aw3 = SafecloudAwareness.create(sf, 'bob', 'Bob');
    // Different user might get same color (small palette), but let's check the method works
    check('colorForUser instance method', typeof aw1.colorForUser('charlie') === 'string');
    check('colorForUser starts with #', aw1.colorForUser('charlie').startsWith('#'));

    // Static method
    check('static colorForUser', SafecloudAwareness.colorForUser('alice') === aw1.color);
    check('static colorForUser consistency', SafecloudAwareness.colorForUser('alice') === SafecloudAwareness.colorForUser('alice'));
})();

// ── CURSOR_COLORS palette ───────────────────────────────────────────────────

section('CURSOR_COLORS palette');

(function () {
    check('palette has 15 colors', SafecloudAwareness.CURSOR_COLORS.length === 15);
    check('all colors are hex strings', SafecloudAwareness.CURSOR_COLORS.every(
        c => typeof c === 'string' && c.startsWith('#') && c.length === 7
    ));
})();

// ── getPresenceSummary ──────────────────────────────────────────────────────

section('getPresenceSummary');

(function () {
    var sf = mockSharedFolder();
    var aw = SafecloudAwareness.create(sf, 'alice', 'Alice');

    // Empty when no remotes
    check('empty when no remotes', aw.getPresenceSummary().length === 0);

    // Add two participants
    var bob = SafecloudAwareness.create(sf, 'bob', 'Bob');
    bob.setCursor(5);
    bob.setTyping(true);
    aw.decryptState(bob.encryptState(), 'bob-1');

    var charlie = SafecloudAwareness.create(sf, 'charlie', 'Charlie');
    charlie.setCursor(10);
    aw.decryptState(charlie.encryptState(), 'charlie-1');

    var summary = aw.getPresenceSummary();
    check('summary has 2 entries', summary.length === 2);

    var bobS = summary.find(s => s.userId === 'bob');
    check('bob typing in summary', bobS && bobS.typing === true);
    check('bob has color in summary', bobS && typeof bobS.color === 'string');
    check('bob has lastActive', bobS && typeof bobS.lastActive === 'number');

    var charlieS = summary.find(s => s.userId === 'charlie');
    check('charlie not typing', charlieS && charlieS.typing === false);
})();

// ── Summary ─────────────────────────────────────────────────────────────────

console.log(`\n${'═'.repeat(50)}`);
console.log(`Awareness: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
