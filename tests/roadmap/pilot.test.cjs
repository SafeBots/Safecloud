'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createLifecycle,peerURL}=require('../../classes/Safecloud/Intercloud/lifecycle');
const load=()=>require('../../classes/Safecloud/Intercloud').load().then(x=>x.Pilot);
test('canonical signed public observation is scoped, fresh and pinned',async()=>{
 const P=await load(),a=await P.createPilot(),b=await P.createPilot(),n=P.nonce(),boot=P.nonce();
 try{const o=await a.observe(n,b.id,boot);assert.equal(await P.verifyObservation(o,a.publicKey,n,b.id,boot),true);
 assert.equal(await P.verifyObservation(o,b.publicKey,n,b.id,boot),false);
 assert.equal(await P.verifyObservation(o,a.publicKey,P.nonce(),b.id,boot),false);
 assert.equal(await P.verifyObservation(o,a.publicKey,n,'verifier',boot),false);
 assert.equal(await P.verifyObservation(o,a.publicKey,n,b.id,P.nonce()),false);
 assert.equal(await P.verifyObservation({...o,privateState:'not allowed'},a.publicKey,n,b.id,boot),false);
 const changed=structuredClone(o);changed.attestation.stateHash='sha256:'+'0'.repeat(64);assert.equal(await P.verifyObservation(changed,a.publicKey,n,b.id,boot),false);
 const altered=structuredClone(o);altered.signature[0]^=1;assert.equal(await P.verifyObservation(altered,a.publicKey,n,b.id,boot),false);
 a.close();await assert.rejects(a.observe(n,b.id,boot));}finally{a.close();b.close()}
});
test('disabled and malformed config fail closed; identity persists with private file permissions',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-pilot-unit-'));try{
 const disabled=createLifecycle({},dir);await disabled.start();assert.equal(disabled.status().state,'disabled');assert.equal(fs.existsSync(path.join(dir,'local')),false);disabled.close();
 const invalid=createLifecycle({enabled:true,peers:[{publicKey:'invalid'}]},dir);await invalid.start();assert.equal(invalid.status().state,'error');invalid.close();
 const a=createLifecycle({enabled:true},dir);await a.start();assert.equal(a.status().state,'running');const id=a.status().identity;a.close();
 const b=createLifecycle({enabled:true},dir);await b.start();assert.equal(b.status().identity,id);b.close();
 assert.equal(fs.statSync(path.join(dir,'local/intercloud-pilot.seed')).mode&0o777,0o600);
 assert.throws(()=>peerURL('http://example.com'));assert.throws(()=>peerURL('https://example.com/path'));assert.throws(()=>peerURL('https://user@example.com'));assert.equal(peerURL('http://localhost:1234'),'http://localhost:1234');
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
