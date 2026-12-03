'use strict';

var OfflineQueue = require('../../classes/Safecloud/Editors/OfflineQueue');
var MemoryStorage = OfflineQueue.MemoryStorage;

var pass = 0, fail = 0;

function check(name, cond) {
    if (cond) { pass++; console.log('  ✓ ' + name); }
    else      { fail++; console.log('  ✗ ' + name); }
}

function section(name) { console.log('\n── ' + name + ' ──'); }

// ─── Mock helpers ───────────────────────────────────────────────────────────

function mockEncryptUpdate(update) {
    // Returns a fake CID based on content hash
    var sum = 0;
    for (var i = 0; i < update.length; i++) { sum += update[i]; }
    return Promise.resolve('cid-' + sum + '-' + update.length);
}

function mockStreams() {
    var posted = [];
    return {
        post: function (msg) {
            posted.push(msg);
            return Promise.resolve();
        },
        posted: posted
    };
}

function mockBrokenStreams() {
    return {
        post: function () {
            return Promise.reject(new Error('network error'));
        }
    };
}

function mockMergeUpdates(updates) {
    // Simple mock: concatenate all updates
    var totalLen = 0;
    for (var i = 0; i < updates.length; i++) { totalLen += updates[i].length; }
    var merged = new Uint8Array(totalLen);
    var offset = 0;
    for (var j = 0; j < updates.length; j++) {
        merged.set(updates[j], offset);
        offset += updates[j].length;
    }
    return merged;
}

function makeQueue(opts) {
    var streams = opts && opts.streams ? opts.streams : mockStreams();
    var q = new OfflineQueue({
        docId:         opts && opts.docId || 'test-doc',
        storage:       opts && opts.storage || new MemoryStorage(),
        encryptUpdate: opts && opts.encryptUpdate || mockEncryptUpdate,
        streams:       streams,
        mergeUpdates:  opts && opts.mergeUpdates || mockMergeUpdates
    });
    q._streams = streams;
    return q;
}

// ─── Tests ──────────────────────────────────────────────────────────────────

(function () {

    section('MemoryStorage — basic operations');
    var s = new MemoryStorage();
    s.put('a', 1);
    s.put('b', 2);
    s.put('c/1', 10);
    s.put('c/2', 20);
    check('put + get', s.get('a') === 1);
    check('get missing returns undefined', s.get('z') === undefined);
    check('count is 4', s.count() === 4);

    var all = s.getAll('c/');
    check('getAll prefix c/ has 2 keys', Object.keys(all).length === 2);
    check('getAll c/1 is 10', all['c/1'] === 10);
    check('getAll c/2 is 20', all['c/2'] === 20);

    s.delete('a');
    check('delete removes key', s.get('a') === undefined);
    check('count is 3 after delete', s.count() === 3);

    s.deleteAll('c/');
    check('deleteAll removes prefix', Object.keys(s.getAll('c/')).length === 0);
    check('count is 1 after deleteAll', s.count() === 1);
    check('b still exists', s.get('b') === 2);

    section('MemoryStorage — empty operations');
    var s2 = new MemoryStorage();
    check('getAll on empty returns empty', Object.keys(s2.getAll('x/')).length === 0);
    s2.delete('nonexistent'); // should not throw
    check('delete nonexistent is safe', true);
    s2.deleteAll('x/'); // should not throw
    check('deleteAll on empty is safe', true);

    section('constructor — validation');
    var threw = false;
    try { new OfflineQueue({}); } catch (e) { threw = true; }
    check('throws without docId', threw);

    threw = false;
    try { new OfflineQueue({ docId: 'x' }); } catch (e) { threw = true; }
    check('throws without storage', threw);

    threw = false;
    try { new OfflineQueue({ docId: 'x', storage: new MemoryStorage() }); }
    catch (e) { threw = true; }
    check('throws without encryptUpdate', threw);

    threw = false;
    try { new OfflineQueue({ docId: 'x', storage: new MemoryStorage(), encryptUpdate: mockEncryptUpdate }); }
    catch (e) { threw = true; }
    check('throws without streams', threw);

    threw = false;
    try {
        new OfflineQueue({
            docId: 'x', storage: new MemoryStorage(),
            encryptUpdate: mockEncryptUpdate,
            streams: mockStreams()
        });
    } catch (e) { threw = true; }
    check('throws without mergeUpdates', threw);

    section('constructor — valid');
    var q = makeQueue();
    check('isOnline defaults to true', q.isOnline === true);
    check('getPendingCount starts at 0', q.getPendingCount() === 0);
    check('getPendingSize starts at 0', q.getPendingSize() === 0);

    section('queueUpdate — online');
    var streams1 = mockStreams();
    var q1 = makeQueue({ streams: streams1 });

    q1.queueUpdate(Buffer.from([1, 2, 3])).then(function () {
        check('posted 1 message', streams1.posted.length === 1);
        check('message type is editors/update', streams1.posted[0].type === 'Safecloud/editors/update');
        check('message has cid', typeof streams1.posted[0].content === 'string');
        check('message has docId', streams1.posted[0].instructions.docId === 'test-doc');
        check('no pending after online post', q1.getPendingCount() === 0);

        return q1.queueUpdate(Buffer.from([4, 5]));
    }).then(function () {
        check('posted 2 messages total', streams1.posted.length === 2);

        section('queueUpdate — offline');
        var streams2 = mockStreams();
        var q2 = makeQueue({ streams: streams2 });
        q2.goOffline();

        check('isOnline is false after goOffline', q2.isOnline === false);

        return q2.queueUpdate(Buffer.from([10, 20, 30])).then(function () {
            check('nothing posted while offline', streams2.posted.length === 0);
            check('1 pending', q2.getPendingCount() === 1);
            check('pendingSize is 3', q2.getPendingSize() === 3);

            return q2.queueUpdate(Buffer.from([40, 50]));
        }).then(function () {
            check('still nothing posted', streams2.posted.length === 0);
            check('2 pending', q2.getPendingCount() === 2);
            check('pendingSize is 5', q2.getPendingSize() === 5);

            section('queueUpdate — empty update is no-op');
            return q2.queueUpdate(Buffer.alloc(0));
        }).then(function () {
            check('still 2 pending after empty update', q2.getPendingCount() === 2);

            section('flush — merges and posts');
            return q2.goOnline();
        }).then(function (result) {
            check('isOnline is true after goOnline', q2.isOnline === true);
            check('flush returned merged: true', result.merged === true);
            check('flush returned updateCount: 2', result.updateCount === 2);
            check('flush returned a cid', typeof result.cid === 'string');
            check('posted 1 merged message', streams2.posted.length === 1);
            check('message has offline: true', streams2.posted[0].instructions.offline === true);
            check('message has mergedCount: 2', streams2.posted[0].instructions.mergedCount === 2);
            check('queue cleared after flush', q2.getPendingCount() === 0);
            check('pendingSize is 0', q2.getPendingSize() === 0);

            section('flush — empty queue is no-op');
            return q2.flush();
        }).then(function (result) {
            check('flush empty: merged is false', result.merged === false);
            check('flush empty: updateCount is 0', result.updateCount === 0);
            check('flush empty: cid is null', result.cid === null);
            check('no additional posts', streams2.posted.length === 1);

            section('clear — discards without flushing');
            var streams3 = mockStreams();
            var q3 = makeQueue({ streams: streams3 });
            q3.goOffline();
            return q3.queueUpdate(Buffer.from([1])).then(function () {
                return q3.queueUpdate(Buffer.from([2]));
            }).then(function () {
                check('2 pending before clear', q3.getPendingCount() === 2);
                q3.clear();
                check('0 pending after clear', q3.getPendingCount() === 0);
                check('nothing posted', streams3.posted.length === 0);

                section('events — queued');
                var streams4 = mockStreams();
                var q4 = makeQueue({ streams: streams4 });
                q4.goOffline();
                var queuedEvents = [];
                q4.on('queued', function (e) { queuedEvents.push(e); });

                var flushingEvents4 = [];
                var flushedEvents4 = [];

                return q4.queueUpdate(Buffer.from([1, 2, 3])).then(function () {
                    check('queued event fired', queuedEvents.length === 1);
                    check('queued event has docId', queuedEvents[0].docId === 'test-doc');
                    check('queued event has size', queuedEvents[0].size === 3);
                    check('queued event has pending count', queuedEvents[0].pending === 1);

                    section('events — flushing and flushed');
                    q4.on('flushing', function (e) { flushingEvents4.push(e); });
                    q4.on('flushed', function (e) { flushedEvents4.push(e); });

                    return q4.goOnline();
                }).then(function () {
                    check('flushing event fired', flushingEvents4.length === 1);
                    check('flushing has updateCount', flushingEvents4[0].updateCount === 1);
                    check('flushed event fired', flushedEvents4.length === 1);
                    check('flushed has cid', typeof flushedEvents4[0].cid === 'string');

                    section('events — error on broken streams');
                    var q5 = makeQueue({ streams: mockBrokenStreams() });
                    q5.goOffline();
                    var errorEvents = [];
                    q5.on('error', function (e) { errorEvents.push(e); });

                    return q5.queueUpdate(Buffer.from([1])).then(function () {
                        return q5.flush().catch(function () {
                            // expected
                        });
                    }).then(function () {
                        check('error event fired', errorEvents.length === 1);
                        check('error has message', errorEvents[0].message === 'network error');
                        check('pending still there after failed flush', q5.getPendingCount() === 1);

                        section('single update — no merge needed');
                        var mergeCallCount = 0;
                        var streams6 = mockStreams();
                        var q6 = makeQueue({
                            streams: streams6,
                            mergeUpdates: function (u) {
                                mergeCallCount++;
                                return mockMergeUpdates(u);
                            }
                        });
                        q6.goOffline();
                        return q6.queueUpdate(Buffer.from([99])).then(function () {
                            return q6.flush();
                        }).then(function () {
                            check('single update does not call mergeUpdates', mergeCallCount === 0);
                            check('still posts the update', streams6.posted.length === 1);

                            section('multiple flushes');
                            var streams7 = mockStreams();
                            var q7 = makeQueue({ streams: streams7 });
                            q7.goOffline();
                            return q7.queueUpdate(Buffer.from([1, 2])).then(function () {
                                return q7.flush();
                            }).then(function () {
                                check('first flush posted', streams7.posted.length === 1);
                                return q7.queueUpdate(Buffer.from([3, 4]));
                            }).then(function () {
                                return q7.flush();
                            }).then(function () {
                                check('second flush posted', streams7.posted.length === 2);
                                check('queue empty after second flush', q7.getPendingCount() === 0);

                                // Done
                                console.log('\n' + '='.repeat(50) + '\n' +
                                    'Offline queue: ' + pass + ' passed, ' + fail + ' failed\n');
                                process.exit(fail ? 1 : 0);
                            });
                        });
                    });
                });
            });
        });
    }).catch(function (err) {
        console.error('UNEXPECTED ERROR:', err);
        process.exit(1);
    });

})();
