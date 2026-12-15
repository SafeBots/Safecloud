'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const Auth=require('../classes/Safecloud/Jets/AppAuthorization'), P=require('../classes/Safecloud/Jets/ComputePayments'),OCP=require('../web/js/ocp');
const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');
const seed=privateKey.export({format:'der',type:'pkcs8'}).subarray(-32).toString('hex');
const pub=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('hex');
const hash=n=>'sha256:'+n.repeat(64);
const scope={appCid:hash('a'),handler:'POST /vote',handlerCid:hash('b'),inputHash:hash('c'),jetId:'jet-test'};
const now=Math.floor(Date.now()/1000);
function sign(overrides={},stmt={}){return OCP.sign({iss:'data:key/ed25519;hex,'+pub,sub:'safecloud:app:invoke',nbf:now-1,exp:now+120,stm:{...scope,nonce:'01'.repeat(16),...stmt},...overrides},seed)}
function verify(claim,opts={}){return Auth.authorize({claim,keys:[pub],scope,now,...opts})}
test('real OCP signature, strict header and exact invocation',async()=>{
 const claim=await sign();const header=Buffer.from(JSON.stringify(claim)).toString('base64url');const out=await verify(Auth.parseHeader(header));assert.match(out.commitment,/^sha256:[a-f0-9]{64}$/);assert.equal(Object.keys(out.replay).length,1);assert.throws(()=>Auth.parseHeader(header+'='));
});
test('reject forged signature, unauthorized issuer, wrong audience and input',async()=>{
 const c=await sign();await assert.rejects(verify({...c,sig:'0'.repeat(128)}),/signature/);await assert.rejects(verify(c,{keys:['0'.repeat(64)]}),/issuer/);
 for(const field of ['appCid','handler','handlerCid','inputHash','jetId'])await assert.rejects(verify(c,{scope:{...scope,[field]:'wrong'}}),/scope/);
 await assert.rejects(verify({...c,stm:{...c.stm,nonce:'02'.repeat(16)}}),/signature/);
});
test('require finite short expiry and reject malformed or missing claims',async()=>{
 for(const bounds of [{nbf:now+1},{exp:now},{exp:0},{exp:now+301},{exp:String(now+10)}])await assert.rejects(verify(await sign(bounds)),/time window/);
 await assert.rejects(verify(null),/claim/);await assert.rejects(verify(await sign({}, {extra:true})),/scope/);
});
test('reject duplicate nonce across signed requests; serialized replay state survives restart',async()=>{
 const c=await sign();const first=await verify(c);const prior=JSON.parse(JSON.stringify(first.replay));await assert.rejects(verify(c,{prior}),/already committed/);const second=await sign({}, {nonce:'02'.repeat(16)});const accepted=await verify(second,{prior});assert.equal(Object.keys(accepted.replay).length,2);assert.equal(Object.keys(prior).length,1);assert.deepEqual(Auth.liveClaims(accepted.replay,now+121),{});
});
test('fixed price is integer base units, never floating point or implicit wildcard',()=>{
 assert.equal(P.fixedPrice({},'POST /x'),'0');assert.equal(P.fixedPrice({computePrices:{'POST /x':'100'}},'POST /x'),'100');for(const bad of [1,-1,'-1','1.5','01','1e3','9'.repeat(79)])assert.throws(()=>P.fixedPrice({computePrices:{x:bad}},'x'));
});
const channel={line:'1',spent:'20',lastSigned:'50',lineMax:'100',sessionMax:'90',price:'10'};
test('watermark advances from highest signed total, not on-chain spent',()=>{
 assert.deepEqual(P.advance(channel),{max:'60',outstanding:'40',additional:'10'});assert.deepEqual(P.advance({...channel,spent:'60',lastSigned:'60'}),{max:'70',outstanding:'10',additional:'10'});
});
test('compute budget refuses line zero, uncapped limits, stale totals, overflow and overspend',()=>{
 for(const change of [{line:'0'},{lineMax:'0'},{sessionMax:'0'},{spent:'51'},{price:'41'},{lastSigned:'101'},{price:'0'},{price:'1.5'},{price:'9'.repeat(78)}])assert.throws(()=>P.advance({...channel,...change}));assert.throws(()=>P.advance({...channel,lastSigned:'90',price:'1'}),/budget/);
});
