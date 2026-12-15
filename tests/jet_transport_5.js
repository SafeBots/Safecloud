'use strict';
const assert=require('node:assert/strict'),crypto=require('node:crypto');
// Standard raw CIDv1 (multicodec raw, SHA2-256), as used by real Drops.
function chunkCid(digest){const bytes=Buffer.concat([Buffer.from([1,0x55,0x12,0x20]),digest]);let bits=0,value=0,out='b';for(const byte of bytes){value=(value<<8)|byte;bits+=8;while(bits>=5){bits-=5;out+='abcdefghijklmnopqrstuvwxyz234567'[(value>>>bits)&31]}}if(bits)out+='abcdefghijklmnopqrstuvwxyz234567'[(value<<(5-bits))&31];return out}
const base=(process.argv[2]||'http://127.0.0.1:8090').replace(/\/$/,''),ns='/Safecloud/cloud',stored=new Map();
function conn(drop=false){return new Promise((resolve,reject)=>{
 const ws=new WebSocket(base.replace(/^http/,'ws')+'/socket.io/?EIO=4&transport=websocket');let seq=1;const pending=new Map();const fail=setTimeout(()=>reject(Error('handshake timeout')),5000);
 const c={close:()=>ws.close(),emit:(name,payload)=>new Promise((r,j)=>{const id=seq++;const timeout=setTimeout(()=>{pending.delete(id);j(Error('Ack timeout: '+name))},10000);pending.set(id,x=>{clearTimeout(timeout);r(x)});ws.send('42'+ns+','+id+JSON.stringify([name,payload]))})};
 ws.addEventListener('error',reject);ws.addEventListener('message',e=>{const m=String(e.data);if(m.startsWith('0')){ws.send('40'+ns+',');return}if(m==='2'){ws.send('3');return}if(m.startsWith('40'+ns+',')){clearTimeout(fail);resolve(c);return}let a=m.match(/^43\/Safecloud\/cloud,(\d+)(\[.*)$/s);if(a){const f=pending.get(+a[1]);if(f){pending.delete(+a[1]);f(JSON.parse(a[2]))}return}a=m.match(/^42\/Safecloud\/cloud,(\d+)(\[.*)$/s);if(!a)return;const [event,p]=JSON.parse(a[2]);let result;if(drop&&event==='Safecloud/drop/put'){for(const chunk of p.chunks)stored.set(chunk.cid,chunk);result={results:p.chunks.map(x=>({cid:x.cid,stored:true}))}}else if(drop&&event==='Safecloud/drop/get'){result={chunks:p.cids.map(x=>stored.get(x)||null)}}else if(drop&&event==='Safecloud/drop/challenge'){result=stored.get(p.cid)||null}else return;ws.send('43'+ns+','+a[1]+JSON.stringify([null,result]))});
})}
(async()=>{
 const health=await(await fetch(base+'/Safecloud/health')).json();assert.equal(health.signing,true);
 for(const p of ['/Safecloud/admin/','/admin.html','/console/control-panel.html','/Safecloud/registerRootKey','/Safecloud/player/admin.html','/Streams/admin/status','/Safecloud/key','/safecloud/fragment'])assert.equal((await fetch(base+p,{headers:{Host:'localhost:18765','X-Forwarded-For':'203.0.113.10'}})).status,404,p);
 const home=await(await fetch(base+'/Safecloud/')).text();assert.match(home,/Launch a browser Drop/);assert.doesNotMatch(home,/Open Client/);
 const browser=process.argv.includes('--browser-drop');
 const before=await(await fetch(base+'/Safecloud/api/status')).json();
 const drop=browser?null:await conn(true),author=await conn(),viewer=await conn();try{
 if(!browser){const reg=await drop.emit('Safecloud/drop/register',{dropId:'drop-test-5',storage:{GB:2},used:0,minPerChunkWei:'0'});console.log('REG',reg);assert.equal(reg[0],null);assert.equal(reg[1].dropId,'drop-test-5');}
 let s=await(await fetch(base+'/Safecloud/api/status')).json();assert.equal(s.drops,1);if(!browser)assert.equal(s.capacityBytes,2*1073741824);
 const denied=await author.emit('Safecloud/content/registerRootKey',{rootCid:'test',rootKey:'x'});assert.equal(denied[0].error.code,'Forbidden');
 const denied2=await author.emit('Safecloud/content/registerFragment',{rootCid:'test',fragment:'x'});assert.equal(denied2[0].error.code,'Forbidden');
 const rootCid=crypto.randomBytes(32).toString('hex');
 const key=crypto.randomBytes(32),iv=crypto.randomBytes(12),plaintext=Buffer.from('Safecloud real Jet socket round trip');const cipher=crypto.createCipheriv('aes-256-gcm',key,iv),ct=Buffer.concat([cipher.update(plaintext),cipher.final()]),tag=cipher.getAuthTag();const cid=chunkCid(crypto.createHash('sha256').update(ct).update(tag).digest());const chunk={cid,iv:iv.toString('base64'),ciphertext:ct.toString('base64'),tag:tag.toString('base64')};
 const put=await author.emit('Safecloud/subtree/put',{rootCid:rootCid,link:['track','data'],chunks:[chunk]});console.log('PUT',JSON.stringify(put));assert.equal(put[0],null);assert.ok(put[1].results[0].stored);if(!browser)assert.equal(stored.get(cid).ciphertext,chunk.ciphertext);
 const get=await viewer.emit('Safecloud/subtree/get',{rootCid:rootCid,link:['track','data'],cids:[cid]});console.log('GET',JSON.stringify(get));assert.equal(get[0],null);const item=get[1].chunks[0];const decipher=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(item.iv,'base64'));decipher.setAuthTag(Buffer.from(item.tag,'base64'));assert.deepEqual(Buffer.concat([decipher.update(Buffer.from(item.ciphertext,'base64')),decipher.final()]),plaintext);
 s=await(await fetch(base+'/Safecloud/api/status')).json();assert.equal(s.bytesPushed-before.bytesPushed,ct.length);assert.equal(s.bytesServed-before.bytesServed,ct.length);console.log('Real Jet transport + AES-GCM roundtrip + counters passed ('+(browser?'browser Drop':'protocol test Drop')+').');
 }finally{if(drop)drop.close();author.close();viewer.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
