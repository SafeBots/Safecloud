'use strict';
const http = require('node:http');
const {setTimeout: delay} = require('node:timers/promises');

// These are observations of a Jet on the guest's loopback interface. Work
// between observations can outlast an idle HTTP connection. Use a new socket
// for each observation so a previously closed connection cannot stand in
// for the state of the service. Do not retry or apply this to any writes.
function readGuestJSON(address, timeoutMs = 5500) {
    return new Promise((resolve, reject) => {
        const req = http.get(address, {
            agent: false,
            headers: {Connection: 'close'},
            signal: AbortSignal.timeout(timeoutMs)
        }, res => {
            res.on('error', reject);
            if (res.statusCode !== 200) {
                res.resume();
                reject(Error('HTTP ' + res.statusCode));
                return;
            }
            let body = '';
            res.setEncoding('utf8');
            res.on('data', part => { body += part; });
            res.on('end', () => {
                if (!res.complete) return reject(Error('Incomplete Jet response'));
                try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
            });
        });
        req.on('error', reject);
    });
}

// The guest may spend several heartbeat intervals certifying a checkpoint.
// Observe actual traffic in both directions before cutting the cable, then
// require new observations after reconnecting. Only a valid, unchanged
// status may be polled again. A failed read must surface immediately.
async function nextPeerObservation(readStatus, baseline, {timeoutMs = 150000, intervalMs = 450} = {}) {
    const until = performance.now() + timeoutMs;
    const validate = value => {
        if (!value?.boot || !value.peers?.[0]?.id || typeof value.peers[0].online !== 'boolean' ||
            !Number.isSafeInteger(value.verified) || value.verified < 0 ||
            !Number.isSafeInteger(value.accepted) || value.accepted < 0) {
            throw Error('Incomplete peer observation');
        }
    };
    validate(baseline);
    let previous = baseline;
    while (performance.now() < until) {
        const value = await readStatus();
        validate(value);
        if (value.boot !== baseline.boot || value.peers[0].id !== baseline.peers[0].id ||
            value.verified < previous.verified || value.accepted < previous.accepted) {
            throw Error('Peer, boot identifier or observation history changed');
        }
        if (value.peers[0].online && value.verified > baseline.verified &&
            value.accepted > baseline.accepted && performance.now() < until) return value;
        previous = value;
        await delay(intervalMs);
    }
    throw Error('Timed out waiting for fresh bidirectional peer observations');
}

module.exports = {readGuestJSON, nextPeerObservation};
