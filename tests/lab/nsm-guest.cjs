'use strict';
// A transport test. All COSE output from this virtual device is untrusted.
const assert=require('node:assert/strict'),fs=require('node:fs'),crypto=require('node:crypto');
const {once}=require('node:events');
const {attest}=require('../../examples/providers/nsm.cjs');
const {createProvider}=require('../../examples/providers/provider.cjs');
const {parseCOSESign1}=require('../../classes/Safecloud/Attestation/util/cose');
const {decodeCBOR}=require('../../classes/Safecloud/Attestation/util/cbor');
const {cid}=require('../../classes/Safecloud/Activities/Values');
const S=require('../../classes/Safecloud/DB/Signed');
const Trust=require('../../classes/Safecloud/Activities/Trust');
const AWS=require('../../classes/Safecloud/Attestation/TrustStore').nitroRoot();
const pins={0:'1'.repeat(96),1:'2'.repeat(96),2:'3'.repeat(96)};
const tls=name=>({key:fs.readFileSync(name+'.key'),cert:fs.readFileSync(name+'.crt')});
async function main() {
    assert.ok(fs.statSync('/dev/nsm').isCharacterDevice());
    const request={nonce:crypto.randomBytes(32),userData:crypto.randomBytes(32),
        publicKey:crypto.createECDH('prime256v1').generateKeys()};
    const started=Date.now(),doc=await attest(request);
    const decoded=decodeCBOR(parseCOSESign1(doc).payload);
    assert.equal(decoded.module_id,'safecloud-emulator');
    assert.deepEqual(decoded.nonce,request.nonce);
    assert.deepEqual(decoded.user_data,request.userData);
    assert.deepEqual(decoded.public_key,request.publicKey);
    console.log('PASS /dev/nsm round trip with actual Linux driver, 32-byte nonce, binding and P-256 public point');
    assert.ok(Array.isArray(decoded.cabundle) && !decoded.cabundle.some(der=>der.equals(AWS)));
    const invalid={message:'nitro: unsupported attestation profile'};
    assert.throws(()=>Trust.verifyNitro(doc,{nonce:request.nonce.toString('hex'),
        expected:'sha256:'+request.userData.toString('hex'),box:request.publicKey.toString('hex'),
        pcrs:pins,started}),invalid);
    const signer=crypto.generateKeyPairSync('ed25519').privateKey;
    const policy={role:'client',trust:'attested',environment:'safebox',package:cid('guest-package'),
        type:'counter',activity:'lab',visibility:'private',grants:{}};
    const endpoint='https://127.0.0.1:18443',owner=tls('owner'),host=tls('host');
    const current=()=>({version:1,root:cid('checkpoint')});
    let granted=0;
    const service=createProvider({policy,signer,endpoint,current,...host,clientCA:owner.cert,
        ownerKey:Trust.spki(owner.cert),receive:()=>{granted++;}});
    service.listen(18443,'127.0.0.1');await once(service,'listening');
    try {
        await assert.rejects(Trust.connect({policy,issuer:S.publicKey(signer),endpoint,
            tlsKey:Trust.spki(host.cert),certificate:host.cert,identity:owner,pcrs:pins,current}),invalid);
        assert.equal(granted,0);
        console.log('PASS fresh mTLS session rejected simulated evidence against the pinned AWS root, no grant issued');
    } finally {await new Promise(resolve=>service.close(resolve));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
