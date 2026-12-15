'use strict';

// OCP v1 signs SHA-256 of the canonical top-level claim. Nested order is
// preserved byte for byte, including when a verified claim is journaled.
const crypto = require('node:crypto');
const OCP = require('../../../web/js/ocp');
const seconds = () => Math.floor(Date.now()/1000);
const randomId = () => crypto.randomBytes(32).toString('hex');
const digest = data => crypto.createHash('sha256').update(data).digest();
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function exact(value, fields) {
    return value && typeof value === 'object' && !Array.isArray(value) &&
        Object.keys(value).length === fields.length && fields.every(k => Object.hasOwn(value,k));
}
function publicKey(key) {
    const k = key.type === 'public' ? key : crypto.createPublicKey(key);
    if (k.asymmetricKeyType !== 'ed25519') throw Error('Expected Ed25519 key');
    return k.export({format:'der',type:'spki'}).subarray(-32).toString('hex');
}
function keyFromHex(key) {
    if (!hex(key)) throw Error('Invalid signing identity');
    return crypto.createPublicKey({key:Buffer.from('302a300506032b6570032100'+key,'hex'),format:'der',type:'spki'});
}
function sign(key, sub, stm, {nbf=seconds(),exp=nbf+60}={}) {
    const claim = {ocp:1, iss:'data:key/ed25519;hex,'+publicKey(key), sub, nbf, exp, stm};
    return {...claim, sig:crypto.sign(null,digest(OCP.canonicalize(claim)),key).toString('hex')};
}
function verify(claim, {sub, issuer, fields, now=seconds(), maxAge=300}) {
    if (!hex(issuer) || !exact(claim,['ocp','iss','sub','nbf','exp','stm','sig']) || claim.ocp !== 1 ||
        claim.iss !== 'data:key/ed25519;hex,'+issuer || claim.sub !== sub ||
        !Number.isSafeInteger(claim.nbf) || !Number.isSafeInteger(claim.exp) ||
        claim.nbf > now || claim.exp <= now || claim.exp - claim.nbf > maxAge ||
        typeof claim.sig !== 'string' || !/^[a-f0-9]{128}$/.test(claim.sig) ||
        !exact(claim.stm, fields) ||
        !crypto.verify(null,digest(OCP.canonicalize(claim)),keyFromHex(issuer),Buffer.from(claim.sig,'hex'))) {
        throw Error('Invalid or expired OCP authorization');
    }
    return claim.stm;
}
module.exports = {publicKey, keyFromHex, sign, verify, seconds, randomId, digest, exact, hex};
