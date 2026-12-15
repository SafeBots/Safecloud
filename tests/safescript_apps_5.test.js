'use strict';
// These tests require the REAL pinned SafeScript runtime. Never substitute a mock here.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const S=require('../classes/Safecloud/Jets/SafeScriptRunner');
const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');const sign=s=>crypto.sign(null,Buffer.from(s),privateKey).toString('hex');
test('actual SafeScript execution, commits, restart, signature, rollback and CID checks',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'safecloud-app-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));fs.mkdirSync(path.join(dir,'objects'));
 const put=s=>{const c=S._cid(s);fs.writeFileSync(path.join(dir,'objects',c.slice(7)),s);return c};
 const header='/**\n * @env jet\n * @needs publicStore: PublicStore\n */\n';
 const inc=put(header+'var n=publicStore.get("count")||0; publicStore.put("count",n+1); return {count:n+1};');
 const read=put(header+'return {count:publicStore.get("count")||0};');
 const fail=put(header+'publicStore.put("count",999); throw new Error("rollback");');
 const forbidden=put('/**\n * @needs filesystem: Filesystem\n */\nreturn 1;');
 const loop=put('while(true) {}');const escape=put('return globalThis.process;');
 const badwrite=put(header+'publicStore.put("count",999); return true;');
 const handlers={'POST /inc':inc,'GET /read':read,'POST /fail':fail,'GET /forbidden':forbidden,'GET /loop':loop,'GET /escape':escape,'GET /badwrite':badwrite};
 const app=put(JSON.stringify({v:2,engine:'safescript',handlers}));
 const cfg={enabled:true,directory:dir,jetId:'test',signFn:sign,allowedApps:{[app]:{publicWrite:true,writeHandlers:['POST /inc','POST /fail']}}};S.init(cfg);
 const first=await S.executeByRoute(app,'POST','/inc',{});assert.deepEqual(first.envelope.payload,{count:1});assert.equal(first.receipt.revision,1);const {signature,...unsigned}=first.receipt;assert.equal(S._cid(S._canon(unsigned)),first.receiptCid);assert.ok(crypto.verify(null,Buffer.from(S._canon(unsigned)),publicKey,Buffer.from(signature,'hex')));
 for(const name of ['POST /fail','GET /forbidden','GET /loop','GET /escape','GET /badwrite']){await assert.rejects(S.executeByName(app,name,{}));assert.equal(S.getChainHead(app),first.receiptCid)}
 S.init(cfg);const second=await S.executeByRoute(app,'GET','/read',{});assert.deepEqual(second.envelope.payload,{count:1});assert.equal(second.receipt.prevReceiptCid,first.receiptCid);
 await assert.rejects(S.executeByName('sha256:'+'0'.repeat(64),'GET /read',{}));
 fs.writeFileSync(path.join(dir,'objects',inc.slice(7)),'return 999;');await assert.rejects(S.executeByName(app,'POST /inc',{}),/CID mismatch/);
});

test('actual SafeScript authorized route and signed quote; restart rejects replay and priced route cannot execute',async t=>{
 const OCP=require('../web/js/ocp');
 const keys=crypto.generateKeyPairSync('ed25519');
 const seed=keys.privateKey.export({format:'der',type:'pkcs8'}).subarray(-32).toString('hex');
 const pub=keys.publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('hex');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'safecloud-auth-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));fs.mkdirSync(path.join(dir,'objects'));
 const put=s=>{const c=S._cid(s);fs.writeFileSync(path.join(dir,'objects',c.slice(7)),s);return c};
 const src=put('/**\n * @env jet\n * @needs publicStore: PublicStore\n */\nvar n=publicStore.get("count")||0; publicStore.put("count",n+1);return {count:n+1};');
 const app=put(JSON.stringify({v:2,engine:'safescript',handlers:{'POST /inc':src,'POST /paid':src}}));
 const cfg={enabled:true,directory:dir,jetId:'jet-test',signFn:sign,allowedApps:{[app]:{publicWrite:false,writeHandlers:['POST /inc'],authorizedHandlers:{'POST /inc':[pub]},computePrices:{'POST /paid':'100'}}}};S.init(cfg);
 const now=Math.floor(Date.now()/1000);const claim=await OCP.sign({iss:'data:key/ed25519;hex,'+pub,sub:'safecloud:app:invoke',nbf:now-1,exp:now+120,stm:{appCid:app,handler:'POST /inc',handlerCid:src,inputHash:S._cid(S._canon({body:null,params:{}})),jetId:'jet-test',nonce:'aa'.repeat(16)}},seed);
 await assert.rejects(S.executeByName(app,'POST /inc',{}),/claim/);
 await assert.rejects(S.executeByName(app,'POST /inc',{body:1,claim}),/scope/);
 const result=await S.executeByName(app,'POST /inc',{claim});assert.deepEqual(result.envelope.payload,{count:1});assert.match(result.receipt.authorization,/^sha256:[a-f0-9]{64}$/);
 S.init(cfg);await assert.rejects(S.executeByName(app,'POST /inc',{claim}),/already committed/);
 const q=await S.quoteByName(app,'POST /paid',{});assert.equal(q.quote.priceWei,'100');assert.equal(q.quote.settlement,'unavailable');assert.equal(q.quoteCid,S._cid(S._canon(q.quote)));assert.ok(crypto.verify(null,Buffer.from(S._canon(q.quote)),publicKey,Buffer.from(q.signature,'hex')));
 await assert.rejects(S.executeByName(app,'POST /paid',{}),/Paid compute/);assert.equal(S.getChainHead(app),result.receiptCid);
});
