'use strict';
// Measured provider-side code. No file-based or software evidence source.
const {execFile} = require('node:child_process');
const path = require('node:path');
const {decodeCBOR} = require('../../classes/Safecloud/Attestation/util/cbor');
const {check,exact} = require('../../classes/Safecloud/Activities/Values');
const helper = path.resolve(__dirname, '../../dist/nitro/safecloud-nsm');

function fields({nonce,userData,publicKey}) {
    check(Buffer.isBuffer(nonce) && nonce.length===32 &&
        Buffer.isBuffer(userData) && userData.length===32 &&
        Buffer.isBuffer(publicKey) && publicKey.length===65 && publicKey[0]===4,
        'Invalid Nitro request fields');
    return Buffer.concat([nonce,userData,publicKey]);
}
function document(bytes) {
    check(Buffer.isBuffer(bytes) && bytes.length<=12288,'Oversized NSM response');
    const data=decodeCBOR(bytes);
    check(exact(data,['Attestation']) && exact(data.Attestation,['document']) &&
        Buffer.isBuffer(data.Attestation.document) && data.Attestation.document.length>0,
        'NSM did not return an attestation document');
    return data.Attestation.document;
}
async function attest(reply) {
    check(process.platform==='linux','Linux Nitro Secure Module required');
    const request=fields(reply);
    const result=await new Promise((resolve,reject)=>{
        const child=execFile(helper,[],{encoding:'buffer',timeout:5000,killSignal:'SIGKILL',
            maxBuffer:12288,env:{LC_ALL:'C'}},(err,stdout)=>{
            if(err) reject(Error('Nitro Secure Module unavailable',{cause:err}));
            else resolve(stdout);
        });
        child.stdin.on('error',reject);
        child.stdin.end(request);
    });
    return document(result);
}
module.exports={fields,document,attest};
