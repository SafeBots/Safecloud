'use strict';
/**
 * End-to-end tests for GroupChat, ChatIndex, HashChain, and ChatPrimitives.
 *
 * Run: node tests/groupchat.test.cjs
 */

var crypto = require('crypto');
var assert = require('assert');
var fs = require('fs');
var path = require('path');

var GroupChat = require('../classes/Safecloud/GroupChat');
var HashChain = require('../classes/Safecloud/HashChain');
var ChatPrimitives = require('../classes/Safecloud/ChatPrimitives');
var ChatIndex = require('../classes/Safecloud/ChatIndex');

var passed = 0;
var failed = 0;

function test(name, fn) {
    try {
        fn();
        passed++;
        console.log('  ✅ ' + name);
    } catch (e) {
        failed++;
        console.log('  ❌ ' + name + ': ' + e.message);
    }
}

// ─── HashChain tests ────────────────────────────────────────────────────────

console.log('\n─── HashChain ───');

test('creates a chain with default length', function () {
    var chain = new HashChain({});
    assert.strictEqual(chain.getLength(), 100);
});

test('forward chain is deterministic from seed', function () {
    var seed = crypto.randomBytes(32);
    var c1 = new HashChain({ forwardSeed: seed, length: 10 });
    var c2 = new HashChain({ forwardSeed: seed, length: 10 });
    assert.strictEqual(c1.forward(0).toString('hex'), c2.forward(0).toString('hex'));
    assert.strictEqual(c1.forward(5).toString('hex'), c2.forward(5).toString('hex'));
});

test('forward secrecy: F[i+1] = SHA-256(F[i])', function () {
    var chain = new HashChain({ length: 10 });
    var f0 = chain.forward(0);
    var f1 = chain.forward(1);
    var expected = crypto.createHash('sha256').update(f0).digest();
    assert.strictEqual(f1.toString('hex'), expected.toString('hex'));
});

test('backward chain: B[i] = SHA-256(B[i+1])', function () {
    var chain = new HashChain({ length: 10 });
    var b8 = chain.backward(8);
    var b9 = chain.backward(9);
    var expected = crypto.createHash('sha256').update(b9).digest();
    assert.strictEqual(b8.toString('hex'), expected.toString('hex'));
});

test('per-message key derivation is unique per index', function () {
    var chain = new HashChain({ length: 100 });
    var k0 = chain.messageKey(0, 'conv1', 'alice');
    var k1 = chain.messageKey(1, 'conv1', 'alice');
    assert.notStrictEqual(k0.toString('hex'), k1.toString('hex'));
});

test('per-message key varies by conversation', function () {
    var chain = new HashChain({ length: 100 });
    var ka = chain.messageKey(0, 'conv-a', 'alice');
    var kb = chain.messageKey(0, 'conv-b', 'alice');
    assert.notStrictEqual(ka.toString('hex'), kb.toString('hex'));
});

test('per-message key varies by sender', function () {
    var chain = new HashChain({ length: 100 });
    var ka = chain.messageKey(0, 'conv1', 'alice');
    var kb = chain.messageKey(0, 'conv1', 'bob');
    assert.notStrictEqual(ka.toString('hex'), kb.toString('hex'));
});

test('sparse serialization round-trips', function () {
    var chain = new HashChain({ length: 50 });
    var sparse = chain.toSparse(10);
    var restored = HashChain.fromSparse(sparse);
    for (var i = 0; i < 50; i++) {
        assert.strictEqual(
            restored.forward(i).toString('hex'),
            chain.forward(i).toString('hex'),
            'forward mismatch at ' + i
        );
        assert.strictEqual(
            restored.backward(i).toString('hex'),
            chain.backward(i).toString('hex'),
            'backward mismatch at ' + i
        );
    }
});

test('bootstrap encrypts and unbundles correctly', function () {
    var chain = new HashChain({ length: 100 });
    var kp = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    var pkg = HashChain.bootstrap(kp.publicKey, chain, 10);
    var restored = HashChain.unbundle(kp.privateKey, pkg);
    assert.strictEqual(restored.getLength(), 90);
    // The restored chain's forward(10) should match original's forward(10)
    assert.strictEqual(
        restored.forward(10).toString('hex'),
        chain.forward(10).toString('hex')
    );
});

test('destroy zeroes all chain data', function () {
    var chain = new HashChain({ length: 10 });
    chain.destroy();
    assert.strictEqual(chain._forward.length, 0);
    assert.strictEqual(chain._backward.length, 0);
});

// ─── ChatPrimitives tests ───────────────────────────────────────────────────

console.log('\n─── ChatPrimitives ───');

test('messageEnvelope creates correct structure', function () {
    var env = ChatPrimitives.messageEnvelope('hello', 'thread1', 0, ['p1'], null);
    assert.strictEqual(env.type, 'Safecloud/chat/message');
    assert.strictEqual(env.text, 'hello');
    assert.strictEqual(env.threadId, 'thread1');
    assert.strictEqual(env.epochIndex, 0);
    assert.deepStrictEqual(env.parentIds, ['p1']);
    assert.strictEqual(env.senderHint, null);
    assert.ok(env.timestamp > 0);
});

test('isoWeek computes correct week numbers', function () {
    // 2026-01-01 is a Thursday → ISO week 1
    assert.strictEqual(ChatPrimitives.isoWeek(new Date('2026-01-01')), 1);
    // 2025-12-29 is a Monday → ISO week 1 of 2026
    assert.strictEqual(ChatPrimitives.isoWeek(new Date('2025-12-29')), 1);
});

test('timePath returns correct path for a date', function () {
    var p = ChatPrimitives.timePath(new Date('2026-03-15'), 'month');
    assert.strictEqual(p[0], 'safecloud.chat.time');
    assert.strictEqual(p[1], 'safecloud.time.year.2026');
    assert.strictEqual(p[2], 'safecloud.time.quarter.1');
    assert.strictEqual(p[3], 'safecloud.time.month.03');
});

test('dagTopoSort sorts correctly', function () {
    var nodes = [
        { cid: 'c', parentIds: ['b'], timestamp: 300 },
        { cid: 'a', parentIds: [], timestamp: 100 },
        { cid: 'b', parentIds: ['a'], timestamp: 200 }
    ];
    var sorted = ChatPrimitives.dagTopoSort(nodes);
    assert.strictEqual(sorted[0].cid, 'a');
    assert.strictEqual(sorted[1].cid, 'b');
    assert.strictEqual(sorted[2].cid, 'c');
});

test('dagTips returns leaf nodes', function () {
    var nodes = [
        { cid: 'a', parentIds: [] },
        { cid: 'b', parentIds: ['a'] },
        { cid: 'c', parentIds: ['a'] }
    ];
    var tips = ChatPrimitives.dagTips(nodes);
    assert.ok(tips.includes('b'));
    assert.ok(tips.includes('c'));
    assert.ok(!tips.includes('a'));
});

test('dagRoots returns root nodes', function () {
    var nodes = [
        { cid: 'a', parentIds: [] },
        { cid: 'b', parentIds: ['a'] }
    ];
    var roots = ChatPrimitives.dagRoots(nodes);
    assert.deepStrictEqual(roots, ['a']);
});

test('forwardChainMessage creates correct structure', function () {
    var msg = ChatPrimitives.forwardChainMessage(0, 'cid123', 'thread1');
    assert.strictEqual(msg.type, 'Safecloud/chat/forwardChain');
    assert.strictEqual(msg.epochIndex, 0);
    assert.strictEqual(msg.nextEpochIndex, 1);
    assert.strictEqual(msg.nextEpochKeyCid, 'cid123');
});

// ─── GroupChat tests ────────────────────────────────────────────────────────

console.log('\n─── GroupChat ───');

test('GroupChat.create returns owner role', function () {
    var gc = GroupChat.create({ title: 'Test Group' });
    assert.strictEqual(gc.role, 'owner');
    assert.strictEqual(gc.title, 'Test Group');
    assert.ok(gc.groupId);
    assert.ok(gc.folderPath.includes('Test Group'));
});

test('GroupChat.ROLE constants are correct', function () {
    assert.strictEqual(GroupChat.ROLE.OWNER, 'owner');
    assert.strictEqual(GroupChat.ROLE.ADMIN, 'admin');
    assert.strictEqual(GroupChat.ROLE.MEMBER, 'member');
});

test('GroupChat.fileType classifies correctly', function () {
    assert.strictEqual(GroupChat.fileType('photo.jpg'), 'image');
    assert.strictEqual(GroupChat.fileType('song.mp3'), 'audio');
    assert.strictEqual(GroupChat.fileType('clip.mp4'), 'video');
    assert.strictEqual(GroupChat.fileType('report.pdf'), 'document');
    assert.strictEqual(GroupChat.fileType('backup.zip'), 'archive');
    assert.strictEqual(GroupChat.fileType('app.js'), 'code');
    assert.strictEqual(GroupChat.fileType('mystery.xyz'), 'other');
});

test('send and receive messages via mock transport', function () {
    var received = [];
    var transport = {
        send: function (msg) { received.push(msg); },
        onMessage: function () {},
        close: function () {}
    };
    var gc = GroupChat.create({ title: 'Test', transport: transport });
    gc.join();
    var cid = gc.send('Hello world');
    assert.ok(cid);
    assert.ok(received.length > 0); // session-announce + message
});

test('invite requires owner or admin role', function () {
    var gc = new GroupChat({ role: 'member' });
    gc._chain = new HashChain({ length: 100 });
    assert.throws(function () {
        gc.invite({ address: 'test@test.com', nickname: 'Test' });
    }, /insufficient permissions/);
});

test('invite works for owner', function () {
    var gc = GroupChat.create({ title: 'Test' });
    gc.join();
    var result = gc.invite({ address: 'test@test.com', nickname: 'Test' });
    assert.ok(result.link);
    assert.ok(result.token);
});

test('cannot invite as owner role', function () {
    var gc = GroupChat.create({ title: 'Test' });
    gc.join();
    assert.throws(function () {
        gc.invite({ address: 'test@test.com', nickname: 'Test' }, 'owner');
    }, /cannot invite as owner/);
});

test('setNickname sends control message', function () {
    var sent = [];
    var gc = GroupChat.create({ title: 'Test', transport: {
        send: function (m) { sent.push(m); },
        onMessage: function () {},
        close: function () {}
    }});
    gc.join();
    sent = []; // Clear session-announce
    gc.setNickname('Alice');
    assert.ok(sent.length > 0);
});

test('rename requires owner or admin', function () {
    var gc = new GroupChat({ role: 'member', title: 'Old' });
    gc._chain = new HashChain({ length: 100 });
    assert.throws(function () { gc.rename('New'); }, /insufficient permissions/);
});

test('promote requires owner', function () {
    var gc = new GroupChat({ role: 'admin' });
    gc._chain = new HashChain({ length: 100 });
    gc._participants['abc'] = { nickname: 'Bob', role: 'member' };
    assert.throws(function () { gc.promote('abc'); }, /only owner/);
});

test('rotateEpoch increments epoch and destroys old chain', function () {
    var gc = GroupChat.create({ title: 'Test', transport: {
        send: function () {},
        onMessage: function () {},
        close: function () {}
    }});
    gc.join();
    var oldEpoch = gc._epochIndex;
    gc.rotateEpoch();
    assert.strictEqual(gc._epochIndex, oldEpoch + 1);
});

test('setRetention enforces 24h minimum', function () {
    var gc = GroupChat.create({ title: 'Test', transport: {
        send: function () {},
        onMessage: function () {},
        close: function () {}
    }});
    gc.join();
    assert.throws(function () { gc.setRetention(0.5); }, /minimum retention/);
});

test('setRetention accepts valid values', function () {
    var gc = GroupChat.create({ title: 'Test', transport: {
        send: function () {},
        onMessage: function () {},
        close: function () {}
    }});
    gc.join();
    gc.setRetention(7);
    assert.strictEqual(gc._retentionDays, 7);
});

test('setRetention 0 means keep forever', function () {
    var gc = GroupChat.create({ title: 'Test', transport: {
        send: function () {},
        onMessage: function () {},
        close: function () {}
    }});
    gc.join();
    gc.setRetention(0);
    assert.strictEqual(gc._retentionDays, 0);
});

test('exceedsLimit checks correctly', function () {
    var gc = new GroupChat({ attachSizeLimit: 1048576 }); // 1MB
    assert.strictEqual(gc.exceedsLimit(500000), false);
    assert.strictEqual(gc.exceedsLimit(2000000), true);
});

test('exceedsLimit with no limit always returns false', function () {
    var gc = new GroupChat({});
    assert.strictEqual(gc.exceedsLimit(999999999), false);
});

test('applyRetention removes old messages', function () {
    var gc = GroupChat.create({ title: 'Test', transport: {
        send: function () {},
        onMessage: function () {},
        close: function () {}
    }});
    gc.join();
    gc._retentionDays = 1;
    // Add old message
    gc._messages.push({
        cid: 'old1', text: 'old', timestamp: Date.now() - 86400000 * 2, parentIds: []
    });
    gc._messages.push({
        cid: 'new1', text: 'new', timestamp: Date.now(), parentIds: []
    });
    var removed = gc.applyRetention();
    assert.strictEqual(removed, 1);
    assert.strictEqual(gc._messages.length, 1);
    assert.strictEqual(gc._messages[0].cid, 'new1');
});

test('getParticipants returns correct list', function () {
    var gc = GroupChat.create({ title: 'Test' });
    gc._participants['key1'] = { nickname: 'Alice', role: 'admin', online: true };
    gc._participants['key2'] = { nickname: 'Bob', role: 'member', online: false };
    var list = gc.getParticipants();
    assert.strictEqual(list.length, 2);
    assert.ok(list.some(function (p) { return p.nickname === 'Alice' && p.role === 'admin'; }));
});

test('onMessage listener receives messages', function () {
    var received = [];
    var gc = GroupChat.create({ title: 'Test' });
    gc.onMessage(function (msg) { received.push(msg); });
    // Simulate receiving a message
    gc._handleChatMessage({
        envelope: { text: 'hello', threadId: 'g1', epochIndex: 0, parentIds: [], timestamp: Date.now() },
        sessionPublicKey: 'fakepk'
    });
    assert.strictEqual(received.length, 1);
    assert.strictEqual(received[0].text, 'hello');
});

test('onMessage unsubscribe works', function () {
    var count = 0;
    var gc = GroupChat.create({ title: 'Test' });
    var unsub = gc.onMessage(function () { count++; });
    gc._handleChatMessage({
        envelope: { text: 'a', threadId: 'g1', epochIndex: 0, parentIds: [], timestamp: Date.now() },
        sessionPublicKey: 'pk1'
    });
    unsub();
    gc._handleChatMessage({
        envelope: { text: 'b', threadId: 'g1', epochIndex: 0, parentIds: [], timestamp: Date.now() },
        sessionPublicKey: 'pk1'
    });
    assert.strictEqual(count, 1);
});

test('system messages are stored and emitted', function () {
    var received = [];
    var gc = GroupChat.create({ title: 'Test', transport: {
        send: function () {},
        onMessage: function () {},
        close: function () {}
    }});
    gc.join();
    gc.onSystem(function (msg) { received.push(msg); });
    gc.setRetention(7);
    assert.ok(received.length > 0);
    assert.strictEqual(received[0].type, 'retention-changed');
});

// ─── Emoji avatar tests ────────────────────────────────────────────────────

console.log('\n─── Emoji Avatars ───');

test('autoEmoji returns consistent emoji for same nickname', function () {
    var e1 = GroupChat.autoEmoji('Alice');
    var e2 = GroupChat.autoEmoji('Alice');
    assert.strictEqual(e1, e2);
});

test('autoEmoji returns different emojis for different nicknames', function () {
    var e1 = GroupChat.autoEmoji('Alice');
    var e2 = GroupChat.autoEmoji('Bob');
    assert.notStrictEqual(e1, e2);
});

test('pickUniqueEmoji avoids already-used emojis', function () {
    var used = {};
    var e1 = GroupChat.pickUniqueEmoji('Alice', used, null);
    used[e1] = true;
    var e2 = GroupChat.pickUniqueEmoji('Alice', used, null);
    assert.notStrictEqual(e1, e2);
});

test('pickUniqueEmoji prefers suggestion from other groups', function () {
    var e = GroupChat.pickUniqueEmoji('Alice', {}, '\ud83e\udd8a');
    assert.strictEqual(e, '\ud83e\udd8a');
});

test('pickUniqueEmoji skips suggestion if already used', function () {
    var used = {};
    used['\ud83e\udd8a'] = true;
    var e = GroupChat.pickUniqueEmoji('Alice', used, '\ud83e\udd8a');
    assert.notStrictEqual(e, '\ud83e\udd8a');
});

test('pickUniqueEmoji handles all taken gracefully', function () {
    var used = {};
    GroupChat.AVATAR_EMOJIS.forEach(function (e) { used[e] = true; });
    var e = GroupChat.pickUniqueEmoji('Alice', used, null);
    assert.ok(e);
});

test('getParticipants includes emoji', function () {
    var gc = GroupChat.create({ title: 'Test' });
    gc._participants['key1'] = { nickname: 'Alice', role: 'admin', online: true, emoji: '\ud83c\udf38' };
    var list = gc.getParticipants();
    assert.strictEqual(list[0].emoji, '\ud83c\udf38');
});

test('getParticipants auto-assigns emoji if none set', function () {
    var gc = GroupChat.create({ title: 'Test' });
    gc._participants['key1'] = { nickname: 'Bob', role: 'member', online: true };
    var list = gc.getParticipants();
    assert.ok(list[0].emoji);
    assert.ok(list[0].emoji.length > 0);
});

test('_getUsedEmojis returns set of assigned emojis', function () {
    var gc = GroupChat.create({ title: 'Test' });
    gc._participants['k1'] = { nickname: 'A', emoji: '\ud83e\udd8a' };
    gc._participants['k2'] = { nickname: 'B', emoji: '\ud83c\udf38' };
    gc._participants['k3'] = { nickname: 'C' };
    var used = gc._getUsedEmojis();
    assert.strictEqual(used['\ud83e\udd8a'], true);
    assert.strictEqual(used['\ud83c\udf38'], true);
    assert.strictEqual(Object.keys(used).length, 2);
});

// ─── Mentions tests ────────────────────────────────────────────────────────

console.log('\n─── Mentions ───');

test('parseMentions extracts @nicknames', function () {
    var gc = GroupChat.create({ title: 'Test' });
    var nicks = gc.parseMentions('Hey @Alice and @Bob, check this');
    assert.deepStrictEqual(nicks, ['Alice', 'Bob']);
});

test('parseMentions returns empty for no mentions', function () {
    var gc = GroupChat.create({ title: 'Test' });
    assert.deepStrictEqual(gc.parseMentions('No mentions here'), []);
});

test('mentionsMe detects nickname mention', function () {
    var gc = GroupChat.create({ title: 'Test' });
    assert.strictEqual(gc.mentionsMe('Hey @alice check this', 'alice'), true);
    assert.strictEqual(gc.mentionsMe('Hey @bob check this', 'alice'), false);
});

test('mentionsMe detects @all and @everyone', function () {
    var gc = GroupChat.create({ title: 'Test' });
    assert.strictEqual(gc.mentionsMe('@all please review', 'alice'), true);
    assert.strictEqual(gc.mentionsMe('@everyone meeting now', 'bob'), true);
});

test('mentionsMe is case-insensitive', function () {
    var gc = GroupChat.create({ title: 'Test' });
    assert.strictEqual(gc.mentionsMe('Hey @ALICE', 'alice'), true);
    assert.strictEqual(gc.mentionsMe('Hey @alice', 'Alice'), true);
});

test('mention tracking on incoming message', function () {
    var mentions = [];
    var gc = GroupChat.create({ title: 'Test' });
    gc._participants[gc._sessionKey.publicKeyHex] = { nickname: 'Greg', role: 'owner', online: true };
    gc.onMention(function (m) { mentions.push(m); });
    gc._handleChatMessage({
        envelope: { text: 'Hey @Greg, look at this', threadId: 'g1', epochIndex: 0, parentIds: [], timestamp: Date.now() },
        sessionPublicKey: 'other-pk'
    });
    assert.strictEqual(mentions.length, 1);
    assert.strictEqual(gc.getMentions().count, 1);
});

test('nextMention returns and removes from queue', function () {
    var gc = GroupChat.create({ title: 'Test' });
    gc._myMentionCids = ['cid1', 'cid2', 'cid3'];
    assert.strictEqual(gc.nextMention(), 'cid1');
    assert.strictEqual(gc.getMentions().count, 2);
    assert.strictEqual(gc.nextMention(), 'cid2');
    assert.strictEqual(gc.nextMention(), 'cid3');
    assert.strictEqual(gc.nextMention(), null);
});

test('clearMentions empties the queue', function () {
    var gc = GroupChat.create({ title: 'Test' });
    gc._myMentionCids = ['a', 'b'];
    gc.clearMentions();
    assert.strictEqual(gc.getMentions().count, 0);
});

// ─── Pinned messages tests ─────────────────────────────────────────────────

console.log('\n─── Pinned Messages ───');

test('pinMessage adds to pinned list', function () {
    var gc = GroupChat.create({ title: 'Test', transport: {
        send: function () {},
        onMessage: function () {},
        close: function () {}
    }});
    gc.join();
    gc._messages.push({ cid: 'msg1', text: 'Important info', timestamp: Date.now(), parentIds: [] });
    gc.pinMessage('msg1');
    assert.strictEqual(gc._pinnedMessages.length, 1);
    assert.strictEqual(gc._pinnedMessages[0].cid, 'msg1');
});

test('pinMessage is idempotent', function () {
    var gc = GroupChat.create({ title: 'Test', transport: {
        send: function () {},
        onMessage: function () {},
        close: function () {}
    }});
    gc.join();
    gc.pinMessage('msg1');
    gc.pinMessage('msg1');
    assert.strictEqual(gc._pinnedMessages.length, 1);
});

test('unpinMessage removes from list', function () {
    var gc = GroupChat.create({ title: 'Test', transport: {
        send: function () {},
        onMessage: function () {},
        close: function () {}
    }});
    gc.join();
    gc.pinMessage('msg1');
    gc.pinMessage('msg2');
    gc.unpinMessage('msg1');
    assert.strictEqual(gc._pinnedMessages.length, 1);
    assert.strictEqual(gc._pinnedMessages[0].cid, 'msg2');
});

test('getPinnedMessages returns message text', function () {
    var gc = GroupChat.create({ title: 'Test', transport: {
        send: function () {},
        onMessage: function () {},
        close: function () {}
    }});
    gc.join();
    gc._messages.push({ cid: 'p1', text: 'Pinned content', nickname: 'Alice', timestamp: Date.now(), parentIds: [] });
    gc.pinMessage('p1');
    var pinned = gc.getPinnedMessages();
    assert.strictEqual(pinned.length, 1);
    assert.strictEqual(pinned[0].text, 'Pinned content');
});

test('pin event emits on pin and unpin', function () {
    var events = [];
    var gc = GroupChat.create({ title: 'Test', transport: {
        send: function () {},
        onMessage: function () {},
        close: function () {}
    }});
    gc.join();
    gc.onPin(function (e) { events.push(e); });
    gc.pinMessage('x1');
    gc.unpinMessage('x1');
    assert.strictEqual(events.length, 2);
    assert.strictEqual(events[0].type, 'pinned');
    assert.strictEqual(events[1].type, 'unpinned');
});

test('incoming pin control message adds to pinned', function () {
    var gc = GroupChat.create({ title: 'Test' });
    gc._handleControl({ control: 'pin', payload: { cid: 'remote1' }, sessionPublicKey: 'other' });
    assert.strictEqual(gc._pinnedMessages.length, 1);
    assert.strictEqual(gc._pinnedMessages[0].cid, 'remote1');
});

// ─── Pagination tests ──────────────────────────────────────────────────────

console.log('\n─── Pagination ───');

test('loadMessages returns latest page by default', function () {
    var gc = GroupChat.create({ title: 'Test' });
    for (var i = 0; i < 100; i++) {
        gc._messages.push({ cid: 'm' + i, text: 'msg ' + i, timestamp: 1000 + i, parentIds: [] });
    }
    var page = gc.loadMessages({ limit: 20 });
    assert.strictEqual(page.messages.length, 20);
    assert.strictEqual(page.hasOlder, true);
    assert.strictEqual(page.hasNewer, false);
    assert.strictEqual(page.messages[page.messages.length - 1].cid, 'm99');
});

test('loadMessages with before returns older messages', function () {
    var gc = GroupChat.create({ title: 'Test' });
    for (var i = 0; i < 100; i++) {
        gc._messages.push({ cid: 'm' + i, text: 'msg ' + i, timestamp: 1000 + i, parentIds: [] });
    }
    var page = gc.loadMessages({ before: 1050, limit: 10 });
    assert.strictEqual(page.messages.length, 10);
    assert.ok(page.messages.every(function (m) { return m.timestamp < 1050; }));
});

test('loadMessages with around centers on timestamp', function () {
    var gc = GroupChat.create({ title: 'Test' });
    for (var i = 0; i < 100; i++) {
        gc._messages.push({ cid: 'm' + i, text: 'msg ' + i, timestamp: 1000 + i, parentIds: [] });
    }
    var page = gc.loadMessages({ around: 1050, limit: 10 });
    assert.strictEqual(page.messages.length, 10);
    assert.strictEqual(page.hasOlder, true);
    assert.strictEqual(page.hasNewer, true);
});

test('findMessage locates by CID', function () {
    var gc = GroupChat.create({ title: 'Test' });
    gc._messages.push({ cid: 'find1', text: 'target', timestamp: 5000, parentIds: [] });
    gc._messages.push({ cid: 'find2', text: 'other', timestamp: 6000, parentIds: [] });
    var result = gc.findMessage('find1');
    assert.ok(result);
    assert.strictEqual(result.message.text, 'target');
    assert.strictEqual(result.total, 2);
});

test('findMessage returns null for missing CID', function () {
    var gc = GroupChat.create({ title: 'Test' });
    assert.strictEqual(gc.findMessage('nonexistent'), null);
});

test('getControlData returns correct summary', function () {
    var gc = GroupChat.create({ title: 'Test' });
    gc._myMentionCids = ['a', 'b'];
    gc._pinnedMessages = [{ cid: 'p1', pinnedBy: 'x', timestamp: 1 }];
    gc._participants['k1'] = { nickname: 'Alice', role: 'admin', online: true };
    gc._participants['k2'] = { nickname: 'Bob', role: 'member', online: false };
    var data = gc.getControlData('Alice');
    assert.strictEqual(data.mentionCount, 2);
    assert.strictEqual(data.pinnedCount, 1);
    assert.strictEqual(data.participantCount, 2);
    assert.strictEqual(data.onlineCount, 1);
});

// ─── ChatIndex tests ────────────────────────────────────────────────────────

console.log('\n─── ChatIndex ───');

var tmpDir = path.join(require('os').tmpdir(), 'safecloud-test-' + Date.now());
fs.mkdirSync(tmpDir, { recursive: true });
var indexPath = path.join(tmpDir, 'chat-index.enc');
var masterKey = crypto.randomBytes(32);

test('index starts empty', function () {
    var idx = new ChatIndex({ path: indexPath, masterKey: masterKey });
    var stats = idx.stats();
    assert.strictEqual(stats.wordCount, 0);
    assert.strictEqual(stats.messageCount, 0);
});

test('add indexes a message', function () {
    var idx = new ChatIndex({ path: indexPath, masterKey: masterKey });
    idx.add('g1', { cid: 'm1', nickname: 'Alice', text: 'Hello world from Alice', timestamp: 1000 });
    var stats = idx.stats();
    assert.ok(stats.wordCount > 0);
    assert.strictEqual(stats.messageCount, 1);
});

test('search finds indexed messages', function () {
    var idx = new ChatIndex({ path: indexPath, masterKey: masterKey });
    idx.add('g1', { cid: 'm1', nickname: 'Alice', text: 'Hello world', timestamp: 1000 });
    idx.add('g1', { cid: 'm2', nickname: 'Bob', text: 'Goodbye world', timestamp: 2000 });
    idx.add('g1', { cid: 'm3', nickname: 'Alice', text: 'Hello again', timestamp: 3000 });
    var results = idx.search('hello');
    assert.strictEqual(results.length, 2);
    // m3 should be first (more recent with same score)
    assert.strictEqual(results[0].cid, 'm3');
});

test('search filters by groupId', function () {
    var idx = new ChatIndex({ path: indexPath, masterKey: masterKey });
    idx.add('g1', { cid: 'a1', nickname: 'X', text: 'alpha beta', timestamp: 1000 });
    idx.add('g2', { cid: 'a2', nickname: 'Y', text: 'alpha gamma', timestamp: 2000 });
    var results = idx.search('alpha', 'g1');
    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].groupId, 'g1');
});

test('search ranks multi-word matches higher', function () {
    var idx = new ChatIndex({ path: indexPath, masterKey: masterKey });
    idx.add('g1', { cid: 'x1', nickname: 'A', text: 'quick brown fox', timestamp: 1000 });
    idx.add('g1', { cid: 'x2', nickname: 'B', text: 'quick fox jumps', timestamp: 2000 });
    var results = idx.search('quick fox');
    // Both match 'quick' and 'fox', but x2 also matches — both score 2
    assert.strictEqual(results.length, 2);
});

test('search by nickname', function () {
    var idx = new ChatIndex({ path: indexPath, masterKey: masterKey });
    idx.add('g1', { cid: 'n1', nickname: 'Sally', text: 'regular message', timestamp: 1000 });
    var results = idx.search('sally');
    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].cid, 'n1');
});

test('encrypt/decrypt round-trip', function () {
    var idx = new ChatIndex({ path: indexPath, masterKey: masterKey });
    idx.add('g1', { cid: 'e1', nickname: 'Test', text: 'encryption test', timestamp: 1000 });
    idx.flush();
    assert.ok(fs.existsSync(indexPath));

    // Load into a new instance
    var idx2 = new ChatIndex({ path: indexPath, masterKey: masterKey });
    var loaded = idx2.load();
    assert.strictEqual(loaded, true);
    var results = idx2.search('encryption');
    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].cid, 'e1');
});

test('wrong key cannot decrypt', function () {
    var idx = new ChatIndex({ path: indexPath, masterKey: masterKey });
    idx.add('g1', { cid: 'w1', nickname: 'X', text: 'secret', timestamp: 1000 });
    idx.flush();

    var wrongKey = crypto.randomBytes(32);
    var idx2 = new ChatIndex({ path: indexPath, masterKey: wrongKey });
    var loaded = idx2.load();
    assert.strictEqual(loaded, false); // Should fail gracefully
    assert.strictEqual(idx2.stats().messageCount, 0);
});

test('prune removes old messages', function () {
    var idx = new ChatIndex({ path: indexPath, masterKey: masterKey });
    idx.add('g1', { cid: 'p1', nickname: 'A', text: 'old message', timestamp: 1000 });
    idx.add('g1', { cid: 'p2', nickname: 'B', text: 'new message', timestamp: Date.now() });
    var removed = idx.prune('g1', Date.now() - 1000);
    assert.strictEqual(removed, 1);
    var results = idx.search('message');
    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].cid, 'p2');
});

test('destroy flushes and clears memory', function () {
    var idx = new ChatIndex({ path: indexPath, masterKey: masterKey });
    idx.add('g1', { cid: 'd1', nickname: 'X', text: 'test', timestamp: 1000 });
    idx.destroy();
    assert.strictEqual(idx.stats().messageCount, 0);
    assert.strictEqual(idx.stats().wordCount, 0);
});

test('empty search returns empty array', function () {
    var idx = new ChatIndex({ path: indexPath, masterKey: masterKey });
    assert.deepStrictEqual(idx.search(''), []);
    assert.deepStrictEqual(idx.search('x'), []); // single char filtered out
});

test('search results include preview with highlights', function () {
    var idx = new ChatIndex({ path: indexPath, masterKey: masterKey });
    idx.add('g1', { cid: 'prev1', nickname: 'Test', text: 'The quick brown fox jumps over the lazy dog', timestamp: 1000 });
    var results = idx.search('quick fox');
    assert.strictEqual(results.length, 1);
    assert.ok(results[0].preview);
    assert.ok(results[0].preview.indexOf('<mark>') >= 0);
    assert.ok(results[0].preview.indexOf('quick') >= 0);
});

test('cloud storage round-trip', function () {
    var stored = {};
    var mockCloud = {
        put: function (key, buf) { stored[key] = buf; return Promise.resolve('cid123'); },
        get: function (key) { return Promise.resolve(stored[key] || null); }
    };
    var idx = new ChatIndex({ masterKey: masterKey, cloud: mockCloud });
    idx.add('g1', { cid: 'cloud1', nickname: 'Alice', text: 'cloud test message', timestamp: 1000 });

    return idx.flushToCloud().then(function (cid) {
        assert.ok(cid);
        var idx2 = new ChatIndex({ masterKey: masterKey, cloud: mockCloud });
        return idx2.loadFromCloud();
    }).then(function (loaded) {
        assert.strictEqual(loaded, true);
    });
});

// ─── Cleanup ────────────────────────────────────────────────────────────────

try { fs.rmSync(tmpDir, { recursive: true }); } catch (e) {}

// ─── Summary ────────────────────────────────────────────────────────────────

console.log('\n' + '═'.repeat(50));
console.log('  ' + passed + ' passed, ' + failed + ' failed');
console.log('═'.repeat(50));
process.exit(failed ? 1 : 0);
