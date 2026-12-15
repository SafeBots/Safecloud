'use strict';
// Exercise the optional live sections of the older storage suites with
// a private Client bucket and an rclone filesystem alias. Keep the child
// environments independent of any operator's storage accounts.
const assert = require('node:assert/strict');
const {execFileSync, spawnSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {cluster, command, native, until} = require('../support/cluster.cjs');

const lab = cluster('safecloud-storage-');
const file = name => path.join(lab.dir, name);
const options = ['--dir', file('db'), '--key-file', file('key'), '--bucket', 'local-test'];
function manage(action, ...args) {
    const [exe, params] = command('client', ['s3', action, ...options, ...args]);
    return JSON.parse(execFileSync(exe, params, {cwd: lab.dir, encoding: 'utf8', timeout: 30000}));
}
function test(script, settings) {
    const env = {PATH: process.env.PATH, HOME: lab.dir, TMPDIR: lab.dir,
        AWS_EC2_METADATA_DISABLED: 'true', ...settings};
    const result = spawnSync(process.execPath, [path.resolve(__dirname, '..', script)], {
        cwd: path.resolve(__dirname, '../..'), env, encoding: 'utf8', timeout: 120000
    });
    if (result.error) throw result.error;
    // Never echo a provider error containing request headers.
    assert.equal(result.status, 0, script + ' exited unsuccessfully');
    return result.stdout;
}

async function main() {
    assert.equal(manage('init').bucket, 'local-test');
    const config = file('test-access.json');
    manage('issue', '--role', 'write', '--ttl', '300', '--access-file', config);
    const user = JSON.parse(fs.readFileSync(config));
    const server = lab.processFor('client', ['s3', 'serve', ...options, '--port', '0'], lab.dir);
    const info = await until(() => JSON.parse(server.log.split('\n').find(line => line.startsWith('{"host"'))));
    assert.equal(info.host, '127.0.0.1');
    assert.ok(Number.isInteger(info.port) && info.port > 0);
    const s3 = test('storage_s3.test.js', {
        R2_ENDPOINT: 'http://127.0.0.1:' + info.port, R2_FORCE_PATH_STYLE: 'true',
        R2_BUCKET: user.bucket, R2_REGION: user.region,
        R2_ACCESS_KEY_ID: user.accessKeyId, R2_SECRET_ACCESS_KEY: user.secretAccessKey
    });
    const sdkChecks = (s3.match(/✓ live:/g) || []).length;
    assert.equal(sdkChecks, 9);
    await lab.stop(server);
    assert.equal(manage('revoke', '--id', user.accessKeyId).revoked, true);

    const bucket = file('Local Files');
    fs.mkdirSync(bucket);
    const output = test('storage_backends.test.js', {
        RCLONE_CONFIG: file('rclone.conf'), RCLONE_REMOTE: 'onlylocal',
        RCLONE_CONFIG_ONLYLOCAL_TYPE: 'alias', RCLONE_CONFIG_ONLYLOCAL_REMOTE: bucket,
        RCLONE_LOW_LEVEL_RETRIES: '1', RCLONE_RETRIES: '1'
    });
    for (let n = 64; n <= 71; n++) assert.ok(output.includes('PASS ' + n + ': Rclone '));
    const entries = fs.readdirSync(bucket, {recursive: true, withFileTypes: true});
    assert.ok(entries.some(e => e.isDirectory() && e.name.startsWith('safecloud-ci-test-')));
    assert.ok(entries.every(e => e.isDirectory()));
    console.log(JSON.stringify({native, sdkChecks, loopback: true, accessRevoked: true,
        rcloneChecks: 8, rcloneFilesLeft: 0, publicServices: false}));
}

main().catch(e => {
    console.error(e.message);
    process.exitCode = 1;
}).finally(() => lab.close());
