'use strict';

// Linux scheduling regression. Use a freshly built packaged Jet from this
// checkout. The test stops and continues only the child that it creates.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout: pause} = require('node:timers/promises');
const {Scheduler} = require('../../classes/Safecloud/Activities/Scheduler');

const root = path.resolve(__dirname, '../..');
const native = path.join(root, 'dist/native/safecloud-jet');
const source = fs.readFileSync(path.join(root, 'examples/activities/counter/validate.safe'), 'utf8');
const clock = new Int32Array(new SharedArrayBuffer(4));
const interval = 160;
const samples = 220;

async function main() {
    assert.equal(process.platform, 'linux', 'Use an isolated Linux development host');
    fs.accessSync(native, fs.constants.X_OK);
    const pool = new Scheduler({workers: 1, native});
    const log = [];
    try {
        assert.equal(pool.phaseMs, 2000);
        await pool.schedule('delay-trial', async worker => {
            async function call(delay = -1) {
                const start = performance.now();
                const result = worker.phase('VALIDATE', source, {input: {delta: 1}})
                    .then(value => ({value}), error => ({error: error.message}))
                    .then(outcome => ({...outcome, ms: +(performance.now() - start).toFixed(3)}));
                // For a warm worker this lets phase() send the input first.
                await Promise.resolve();
                if (delay >= 0) {
                    const child = worker.proc;
                    assert.ok(child && child.pid > 1 && child.exitCode === null);
                    assert.equal(child.spawnfile, '/usr/bin/setpriv');
                    assert.ok(child.spawnargs.includes(native));
                    assert.ok(child.spawnargs.includes('--activity-worker'));
                    Atomics.wait(clock, 0, 0, delay);
                    assert.ok(child.kill('SIGSTOP'));
                    try {
                        await pause(interval);
                    } finally {
                        child.kill('SIGCONT');
                    }
                }
                const row = await result;
                log.push({delay, ...row});
                return row;
            }
            for (let i = 0; i < 35; i++) assert.equal((await call()).value, true);
            const warm = log.slice(-30).map(entry => entry.ms).sort((a, b) => a - b);
            const median = warm[Math.floor(warm.length / 2)];
            // Vary the point of suspension around the normal completion time.
            // Exact overlap with any individual VM step varies by scheduler.
            for (let i = 0; i < samples; i++) {
                const factor = 0.58 + ((i * 97) % 271) / 271 * 0.79;
                await call(+(factor * median).toFixed(3));
            }
            for (let i = 0; i < 15; i++) assert.equal((await call()).value, true);
        });
    } finally {
        await pool.close();
    }
    const failures = log.filter(row => row.value !== true);
    console.log(JSON.stringify({phase: 'VALIDATE', phaseMs: pool.phaseMs, interval,
        ordinary: log.length - samples, paused: samples, failures}, null, 2));
    assert.deepEqual(failures, []);
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
