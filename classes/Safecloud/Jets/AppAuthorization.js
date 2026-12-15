'use strict';
// Narrow invocation profile for the bundled OCP v1 Ed25519 verifier.
// Grants are intentionally limited to already-approved public-state apps.
const OCP = require('../../../web/js/ocp');
const crypto = require('node:crypto');
const MAX_TTL = 300;
const MAX_LIVE = 256;
const HEX = /^[a-f0-9]{64}$/;
const CID = /^sha256:[a-f0-9]{64}$/;
const NONCE = /^[a-f0-9]{32}$/;
const own = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
function exactKeys(o, fields) {
 return o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === fields.length && fields.every(k => own(o,k));
}
function parseClaim(raw) {
 if (typeof raw === 'string') {
  if (Buffer.byteLength(raw)>4096) throw Error('Invocation claim size limit');
  raw = JSON.parse(raw);
 }
 if (!exactKeys(raw,['ocp','iss','sub','nbf','exp','stm','sig']) || raw.ocp!==1 || raw.sub!=='safecloud:app:invoke' || typeof raw.iss!=='string' || !/^data:key\/ed25519;hex,[a-f0-9]{64}$/.test(raw.iss) || typeof raw.sig!=='string' || !/^[a-f0-9]{128}$/.test(raw.sig)) throw Error('Invalid invocation claim');
 const s = raw.stm;
 if (!exactKeys(s,['appCid','handler','handlerCid','inputHash','jetId','nonce']) || ![s.appCid,s.handlerCid,s.inputHash].every(v=>typeof v==='string'&&CID.test(v)) || typeof s.handler!=='string'||!s.handler.length||s.handler.length>256 || typeof s.jetId!=='string'||!s.jetId.length||s.jetId.length>128 || typeof s.nonce!=='string'||!NONCE.test(s.nonce)) throw Error('Invalid invocation scope');
 return raw;
}
function parseHeader(header) {
 if(typeof header!=='string'||!header.length||header.length>5500||! /^[A-Za-z0-9_-]+$/.test(header)) throw Error('Invalid invocation header');
 const buf=Buffer.from(header,'base64url');
 if(buf.toString('base64url')!==header)throw Error('Noncanonical invocation header');
 return parseClaim(buf.toString('utf8'));
}
// The replay map is persisted alongside the app state, not in a separate DB.
function liveClaims(prior, now) {
 if(prior===undefined) return {};
 if(!prior||typeof prior!=='object'||Array.isArray(prior)||Object.keys(prior).length>MAX_LIVE) throw Error('Invalid invocation replay state');
 const live={};
 for(const [key,expiry] of Object.entries(prior)) {
  if(!HEX.test(key)||!Number.isSafeInteger(expiry))throw Error('Invalid invocation replay state');
  if(expiry>=now)live[key]=expiry;
 }
 return live;
}
async function authorize({claim,keys,scope,prior,now=Math.floor(Date.now()/1000)}) {
 if(!Number.isSafeInteger(now)||!Array.isArray(keys)||!keys.length||keys.length>256||!keys.every(k=>typeof k==='string'&&HEX.test(k)))throw Error('Invalid invocation policy');
 const c=parseClaim(claim);
 if(!Number.isSafeInteger(c.nbf)||!Number.isSafeInteger(c.exp)||c.nbf>now||c.exp<=now||c.exp-c.nbf>MAX_TTL||c.exp<=c.nbf)throw Error('Invocation claim expired or invalid time window');
 if(!scope||!scope.jetId)throw Error('Invocation audience unavailable');
 for(const k of ['appCid','handler','handlerCid','inputHash','jetId'])if(c.stm[k]!==scope[k])throw Error('Invocation scope mismatch');
 const issuer=c.iss.slice(-64);
 if(!keys.includes(issuer))throw Error('Invocation issuer not authorized');
 const checked=await OCP.verify(c);
 if(!checked.ok||checked.pub!==issuer)throw Error('Invalid invocation signature');
 const replay=liveClaims(prior,now);
 const replayKey=crypto.createHash('sha256').update(issuer+':'+c.stm.nonce).digest('hex');
 if(own(replay,replayKey))throw Error('Invocation already committed');
 if(Object.keys(replay).length>=MAX_LIVE)throw Error('Invocation replay capacity reached');
 replay[replayKey]=c.exp;
 // Commit only with successful state transition. Never pass raw grants into an isolate.
 return {replay,commitment:'sha256:'+crypto.createHash('sha256').update(OCP.canonicalize(c)).update(c.sig).digest('hex')};
}
module.exports={authorize,parseHeader,liveClaims};
