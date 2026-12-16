'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const P=require('../classes/Safecloud/JetPortal'),A=require('../classes/Safecloud/JetOperator');
function req(host,headers={},addr='127.0.0.1'){return{headers:{host,...headers},socket:{remoteAddress:addr}}}
test('proxy loopback is not local and public role remains public',()=>{
 assert.equal(P.local(req('localhost:8090')),true);assert.equal(P.local(req('jet1.safecloud.network')),false);assert.equal(P.local(req('localhost:8090',{'x-forwarded-for':'192.0.2.1'})),false);assert.equal(P.local(req('localhost:8090',{},'192.0.2.1')),false);
 for(const p of ['/Safecloud/admin/','/admin.html','/Safecloud/player/admin.html','/console/control-panel.html','/Streams/admin/status','/Safecloud/registerRootKey','/Safecloud/key','/safecloud/fragment']){
  let status=0,passed=false;P.guard({ui:{mode:'jet'},admin:{token:'x',localAccess:true}})({...req('localhost:8090'),path:p},{sendStatus:n=>status=n},()=>passed=true);assert.equal(status,404,p);assert.equal(passed,false,p);
 }
});
test('public and local welcome are separate, Drop page begins disabled',()=>{assert.match(P.welcome(false),/Launch a browser Drop/);assert.doesNotMatch(P.welcome(false),/and Earn Safebux/);assert.doesNotMatch(P.welcome(false),/control-panel\.html|\/Safecloud\/admin|Set up backup/);assert.match(P.welcome(true),/Open Client/);assert.match(P.drop(),/id="launch" disabled/);assert.match(P.drop(),/id="live" hidden/)});
test('aggregate metrics exclude offline and synthetic Drops and count acknowledgements',()=>{
 P.note('Safecloud/drop/put',{chunks:[{cid:'a',ciphertext:'YWJj'},{cid:'b',ciphertext:'YWJj'}]},{results:[{cid:'a',stored:true},{cid:'b',stored:false}]});P.note('Safecloud/drop/get',{}, {chunks:[{ciphertext:'YWJj'}]});
 const s=P.status({version:require('../package.json').version,jets:{drops:{a:{socket:{connected:true},storage:{GB:2},used:42},b:{offlineSince:1,socket:{connected:true}},c:{_local:true,socket:{}}}},signing:()=>true,payments:()=>false});assert.equal(s.drops,1);assert.equal(s.storedBytes,42);assert.equal(s.bytesPushed,3);assert.equal(s.bytesServed,3);assert.equal('hostname'in s,false);
});
test('WebAuthn exact challenge, RP ID, origin, UP+UV and credential signature',()=>{
 const {publicKey,privateKey}=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});const origin='https://jet1.safecloud.network',challenge='test-challenge',id='YQ',cred={id,publicKeySpki:publicKey.export({type:'spki',format:'der'}).toString('hex')};
 const hash=b=>crypto.createHash('sha256').update(b).digest();const make=(flags,orig=origin,ch=challenge,rp='jet1.safecloud.network')=>{const client=Buffer.from(JSON.stringify({type:'webauthn.get',challenge:ch,origin:orig,crossOrigin:false}));const auth=Buffer.alloc(37);hash(rp).copy(auth);auth[32]=flags;return{id,response:{clientDataJSON:client.toString('base64url'),authenticatorData:auth.toString('base64url'),signature:crypto.sign('sha256',Buffer.concat([auth,hash(client)]),privateKey).toString('base64url')}}};
 assert.equal(A.verify(make(5),challenge,origin,[cred]),true);assert.equal(A.verify(make(1),challenge,origin,[cred]),false);assert.equal(A.verify(make(5,'https://evil.example'),challenge,origin,[cred]),false);assert.equal(A.verify(make(5,origin,'wrong'),challenge,origin,[cred]),false);assert.equal(A.verify(make(5,origin,challenge,'wrong.example'),challenge,origin,[cred]),false);assert.equal(A.verify(make(5),challenge,origin,[]),false);
});
test('wallet persists across restarts without rewriting operator configuration',t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),W=require('../classes/Safecloud/JetWallet');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'safecloud-wallet-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const config=path.join(dir,'app.json'),wallet=path.join(dir,'jet-wallet.json');const original='{"Safecloud":{"ui":{"mode":"jet"}}}\n';fs.writeFileSync(config,original);
 const a=W.loadOrCreate(wallet);assert.match(a,/^0x[0-9a-f]{64}$/);assert.equal(W.loadOrCreate(wallet),a);assert.equal(fs.readFileSync(config,'utf8'),original);
 if(process.platform!=='win32')assert.equal(fs.statSync(wallet).mode&0o777,0o600);
 fs.writeFileSync(wallet,'broken');assert.throws(()=>W.loadOrCreate(wallet));assert.equal(fs.readFileSync(wallet,'utf8'),'broken');
});
