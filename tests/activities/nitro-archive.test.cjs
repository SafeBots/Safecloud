'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const Nitro = require('../../classes/Safecloud/Attestation/providers/Nitro');
const TrustStore = require('../../classes/Safecloud/Attestation/TrustStore');
const Trust = require('../../classes/Safecloud/Activities/Trust');

test('archived Nitro COSE validates only at its historic date and cannot authorize a Safecloud session', t => {
    const doc = fs.readFileSync(path.join(__dirname, 'fixtures/nitro/attestation.cose'));
    assert.equal(crypto.createHash('sha256').update(doc).digest('hex'),
        '19b71700ef369a55ad201e09843c7cfcbaecd2a07917e77cafa42fb227d582b7');
    const root = TrustStore.nitroRoot();
    const verify = bytes => Nitro.verify(bytes, root, {strict:true});
    const expired = () => assert.throws(() => verify(doc), /outside validity window/);
    expired();
    const issued = 1736179625472;
    t.mock.timers.enable({apis:['Date'], now:issued});
    try {
        const claims = verify(doc);
        assert.equal(claims.moduleId, 'i-0bee92034f3d60691-enc01943c5eaab3ad6a');
        assert.equal(claims.timestamp, issued);
        assert.equal(claims.publicKey.length, 294);
        assert.equal(claims.nonce, null);
        assert.equal(claims.userData, null);
        const measured = Object.entries(claims.pcrs).filter(([,value]) => !value.equals(Buffer.alloc(48)));
        assert.deepEqual(measured.map(([k]) => k), ['0','1','2','3','4']);
        assert.ok(measured.every(([,value]) => value.length === 48));
        assert.equal(claims.pcrs[0].toString('hex'),
            '8bb159f202bb95d6d4d98e0e103918246cea734f1d57cd263e4fd56075ed53f6fa8c68854817a32749a241e11874c26b');
        const changed = Buffer.from(doc);
        changed[changed.length - 1] ^= 1;
        assert.throws(() => verify(changed), /signature verification failed/);
        // Even with the correct measurements, key and time, there is no
        // authenticated association with a Safecloud challenge or TLS channel.
        assert.throws(() => Trust.verifyNitro(doc, {
            started: issued, nonce:crypto.randomBytes(32).toString('hex'),
            expected:'sha256:' + crypto.randomBytes(32).toString('hex'),
            box:claims.publicKey.toString('hex'),
            pcrs:Object.fromEntries(measured.map(([k,v]) => [k,v.toString('hex')]))
        }), /unbound Nitro evidence/);
    } finally {
        t.mock.timers.reset();
    }
    expired();
});
