'use strict';
// Validate the exact Linux request shape independently of an NSM device.
const {execFileSync,spawnSync}=require('node:child_process');
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const {decodeCBOR,encodeCBOR}=require('../../classes/Safecloud/Attestation/util/cbor');
const {fields,document}=require('../../examples/providers/nsm.cjs');
const pub=crypto.createECDH('prime256v1').generateKeys();
const nonce=crypto.randomBytes(32),userData=crypto.randomBytes(32);
const input=fields({nonce,userData,publicKey:pub});
const helper='dist/nitro/safecloud-nsm';
const expected={Attestation:{user_data:userData,nonce,public_key:pub}};
const encoded=execFileSync(helper,['--request'],{input});
assert.deepEqual(decodeCBOR(encoded),expected);
assert.deepEqual(encodeCBOR(expected),encoded);
for(const data of [input.subarray(1),Buffer.concat([input,nonce]),Buffer.alloc(129)]) {
    const result=spawnSync(helper,['--request'],{input:data});
    assert.equal(result.status,2);
    assert.equal(result.stdout.length,0);
}
assert.throws(()=>fields({nonce,publicKey:pub,userData:Buffer.alloc(33)}));
assert.throws(()=>document(encodeCBOR({Error:'InternalError'})));
assert.throws(()=>document(encodeCBOR({Attestation:{document:'invalid'}})));
assert.throws(()=>document(Buffer.alloc(12289)));
console.log('PASS Linux NSM request ABI, bounded input and output, command restricted to Attestation');
