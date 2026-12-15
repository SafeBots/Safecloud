/* Browser SDK for the opt-in Safecloud identity and scoped Streams pilot. */
(function(root){'use strict';
 const P=root.SafecloudIdentityProtocol,OCP=root.OCP,enc=new TextEncoder();
 const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
 const nonce=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
 const b64=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
 const dec=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(s.length/4)*4,'=')),c=>c.charCodeAt(0));
 const digest=async s=>crypto.subtle.digest('SHA-256',enc.encode(s));
 const base='/Safecloud/identity';
 async function post(path,body,token){const r=await fetch(base+path,{method:'POST',credentials:'omit',redirect:'error',cache:'no-store',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});if(!r.ok)throw Object.assign(Error('Identity request rejected ('+r.status+')'),{status:r.status});return r.json()}
// Optional app data vault. The Jet stores one wrapping per approved credential.
 // The short-lived pairing code commits to the recipient's origin and ECDH key.
 async function accountVault(session,credentialId,prf,request){
   const subtle=crypto.subtle;
   const encoded=items=>enc.encode(JSON.stringify(items));
   const hash=async items=>hex(await subtle.digest('SHA-256',encoded(items)));
   const scope=await hash(['safecloud:vault:v1',session.userId,session.scope.publisherId,session.scope.streamName]);
   const binding=await hash([location.origin,credentialId]);
   const local=await subtle.importKey('raw',prf,'HKDF',false,['deriveKey']);
   new Uint8Array(prf).fill(0);
   const kdf=(base,salt,info)=>subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:encoded(salt),info:encoded(info)},
       base,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
   const wrapKey=await kdf(local,[scope,binding],['safecloud:prf-wrap:v1',location.origin]);
   const pair=()=>subtle.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
   const pub=async key=>b64(await subtle.exportKey('raw',key.publicKey));
   const idFor=async raw=>hex(await subtle.digest('SHA-256',raw));
   const dataKey=raw=>subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
   const protect=async(key,value,aad)=>{
     const iv=crypto.getRandomValues(new Uint8Array(12));
     return {iv:b64(iv),sealed:b64(await subtle.encrypt({name:'AES-GCM',iv,additionalData:encoded(aad)},key,value))};
   };
   const open=(key,envelope,aad)=>subtle.decrypt({name:'AES-GCM',iv:dec(envelope.iv),additionalData:encoded(aad)},key,dec(envelope.sealed));
   const wrapContext=id=>['safecloud:vault:wrap:v1',scope,binding,id];
   let pending=null;
   async function read(){
     const d=await request({op:'read'});
     if(d.scope!==scope || d.binding!==binding || d.keyId!==null && !P.hex(d.keyId,64)) throw Error('Wrong vault context');
     return d;
   }
   async function useKey(d,fn){
     if(!d.envelope)throw Error('Link this passkey first');
     const raw=await open(wrapKey,d.envelope,wrapContext(d.keyId));
     try {
       if(raw.byteLength!==32 || await idFor(raw)!==d.keyId) throw Error('Vault identifier mismatch');
       return await fn(raw);
     } finally {new Uint8Array(raw).fill(0);}
   }
   async function status(){
     const d=await read();
     return {initialized:!!d.keyId,linked:!!d.envelope};
   }
   async function verify(){
     const d=await read();
     // A linked flag alone cannot prove this authenticator can unwrap the key.
     return useKey(d,()=>true);
   }
   async function initialize(){
     const d=await read();
     if(d.keyId)throw Error('A vault already exists for this stream');
     const raw=crypto.getRandomValues(new Uint8Array(32));
     try {
       const keyId=await idFor(raw);
       return await request({op:'create',keyId,envelope:await protect(wrapKey,raw,wrapContext(keyId))});
     } finally {raw.fill(0);}
   }
   const context=(id,label)=>{
     if(typeof label!=='string' || !label.length || label.length>256)throw Error('Choose a data label');
     return ['safecloud:vault:data:v1',scope,id,label];
   };
   async function seal(label,bytes){
     if(!(bytes instanceof Uint8Array) || bytes.length>32768)throw Error('Expected up to 32 KiB of application data');
     const d=await read();
     return useKey(d,async raw=>protect(await dataKey(raw),bytes,context(d.keyId,label)));
   }
   async function unseal(label,box){
     if(!P.exact(box,['iv','sealed']) || typeof box.iv!=='string' || box.iv.length!==16 ||
       typeof box.sealed!=='string'||box.sealed.length>43712)throw Error('Invalid sealed data');
     const d=await read();
     return useKey(d,async raw=>new Uint8Array(await open(await dataKey(raw),box,context(d.keyId,label))));
   }
   async function check(link,code,d){
     if(!Array.isArray(link) || link.length!==7 || link[0]!=='safecloud:pair:v1' || link[1]!==scope || link[2]!==d.keyId ||
       !P.hex(link[3],64) || new URL(link[4]).origin!==link[4] || !link[4].startsWith('https://') ||
       !Number.isSafeInteger(link[6]) || link[6]<=Date.now() || link[6]>Date.now()+330000 ||
       (await hash(link)).slice(0,24)!==code)throw Error('Invalid or expired linking code');
   }
   async function transport(privateKey,peer,context){
     const key=await subtle.importKey('raw',dec(peer),{name:'ECDH',namedCurve:'P-256'},false,[]);
     const bits=await subtle.deriveBits({name:'ECDH',public:key},privateKey,256);
     try {
       return await kdf(await subtle.importKey('raw',bits,'HKDF',false,['deriveKey']),[scope],context);
     } finally {new Uint8Array(bits).fill(0);}
   }
   async function requestLink(){
     const d=await read();
     if(location.protocol!=='https:' || !d.keyId || d.envelope)throw Error('This passkey cannot request linking');
     const keys=await pair(), publicKey=await pub(keys);
     const {code,link}=await request({op:'request',pub:publicKey});
     await check(link,code,d);
     if(link[3]!==binding || link[4]!==location.origin || link[5]!==publicKey)throw Error('Pairing request mismatch');
     pending={privateKey:keys.privateKey,link,code};
     return {code,expires:link[6],origin:link[4]};
   }
   async function approveLink(code,expectedOrigin){
     if(!P.hex(code,24) || location.protocol!=='https:')throw Error('Use an HTTPS address and a 24-digit code');
     const d=await read(),{link}=await request({op:'describe',code});
     await check(link,code,d);
     if(link[4]!==expectedOrigin || link[3]===binding) throw Error('Check the destination domain');
     const keys=await pair(), publicKey=await pub(keys);
     const info=['safecloud:transfer:v1',link,publicKey,location.origin];
     const key=await transport(keys.privateKey,link[5],info);
     const envelope=await useKey(d,raw=>protect(key,raw,info));
     return request({op:'approve',code,pub:publicKey,envelope});
   }
   async function finishLink(expectedOrigin){
     if(!pending)throw Error('Request a link first');
     const {link,code,privateKey}=pending;
     const d=await read();
     await check(link,code,d);
     const response=await request({op:'receive',code});
     if(response.origin!==expectedOrigin)throw Error('Check the source domain');
     const info=['safecloud:transfer:v1',link,response.pub,response.origin];
     const key=await transport(privateKey,response.pub,info);
     const raw=await open(key,response.envelope,info);
     try {
       if(raw.byteLength!==32 || await idFor(raw)!==d.keyId)throw Error('Linked vault mismatch');
       const result=await request({op:'finish',code,envelope:await protect(wrapKey,raw,wrapContext(d.keyId))});
       pending=null;
       return result;
     } finally {new Uint8Array(raw).fill(0);}
   }
   return Object.freeze({status,verify,initialize,requestLink,approveLink,finishLink,seal,unseal});
 }

 // A fresh Ed25519 pair occasionally fails with OperationError on WebKit.
 // Only key creation is safe to retry. Never repeat signing, consent or a request.
 async function newSigningPair() {
     for (let attempt = 1; ; attempt++) {
         try {
             return await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
         } catch (error) {
             if (error?.name !== 'OperationError' || attempt >= 4) throw error;
         }
     }
 }

 async function login(credentialId,scope){if(!P||!OCP||!window.isSecureContext)throw Error('Secure identity SDK context required');const key=await newSigningPair();const signingKey=hex(await crypto.subtle.exportKey('raw',key.publicKey));const opts=await post('/options',{credentialId,signingKey,scope});const useVault=opts.vault===true && scope.operations.includes('stream.read');
  delete opts.vault;
  if(useVault) opts.extensions={prf:{eval:{first:await digest('safecloud:account-vault:prf:v1:'+location.origin)}}};
  const challenge=opts.challenge;opts.challenge=dec(challenge);opts.allowCredentials.forEach(c=>c.id=dec(c.id));const a=await navigator.credentials.get({publicKey:opts});const keyProof=hex(await crypto.subtle.sign('Ed25519',key.privateKey,enc.encode(P.loginMessage(challenge))));const s=await post('/login',{id:a.id,response:{clientDataJSON:b64(a.response.clientDataJSON),authenticatorData:b64(a.response.authenticatorData),signature:b64(a.response.signature)},keyProof});const {token,...session}=s;
  if(session.signingKey!==signingKey||session.audience!==location.origin+base)throw Error('Session binding mismatch');let closed=false;
  async function claim(sub,fields,seconds,grant=null){
   if(closed)throw Error('Session closed');
   const nbf=Math.floor(Date.now()/1000);
   if(!Number.isSafeInteger(seconds)||seconds<1||seconds>300)throw Error('Invalid intent lifetime');
   // The owner may have logged in earlier. Never let a new intent outlast
   // the owner's grant, even when the actor's own session is still valid.
   const until=grant===null?session.exp:grant.exp;
   if(!Number.isSafeInteger(until))throw Error('Invalid grant expiry');
   const exp=Math.min(session.exp,nbf+seconds,until);
   if(exp<=nbf)throw Error('Invalid intent lifetime');
   const c={ocp:1,iss:'data:key/ed25519;hex,'+signingKey,sub,nbf,exp,
    stm:{audience:session.audience,sessionId:session.sessionId,byUserId:session.userId,...fields,nonce:nonce()}};
   c.sig=hex(await crypto.subtle.sign('Ed25519',key.privateKey,await digest(OCP.canonicalize(c))));
   return c;
  }
  async function intent({publisherId,streamName,operation,payload,expectedVersion=null,seconds=60,grant=null}){
   return claim('safecloud:identity:intent',{publisherId,streamName,operation,
    payloadHash:hex(await digest(P.canonical(payload))),expectedVersion},seconds,grant);
  }
  async function delegate(target,{publisherId,streamName,operation,seconds=120}){return claim('safecloud:identity:delegate',{delegateSessionId:target.sessionId,delegateUserId:target.userId,delegateKey:target.signingKey,publisherId,streamName,operation},seconds)}
  const resource={publisherId:session.scope.publisherId,streamName:session.scope.streamName};
  async function streamsRequest(path,body,method='POST'){if(closed)throw Error('Session closed');const r=await fetch('/Streams'+path,{method,credentials:'omit',redirect:'error',cache:'no-store',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body)});if(!r.ok)throw Object.assign(Error('Streams request rejected ('+r.status+')'),{status:r.status});return (await r.json()).slots}
  const paths={'stream.create':['/stream','POST'],'stream.update':['/stream','PATCH'],'stream.message':['/message','POST'],'stream.subscribe':['/subscribe','POST'],'stream.unsubscribe':['/unsubscribe','POST'],'stream.access':['/access','POST']};
  async function execute(signed,payload,grant=null){const route=paths[signed?.stm?.operation];if(!route)throw Error('Unknown Streams operation');return streamsRequest(route[0],{intent:signed,payload,grant},route[1])}
  const streams=Object.freeze({read:()=>streamsRequest('/read/stream',resource),messages:(after=0,limit=32)=>streamsRequest('/read/messages',{...resource,after,limit}),access:()=>streamsRequest('/read/access',resource),execute,mutate:async(operation,payload,expectedVersion,grant=null)=>execute(await intent({...resource,operation,payload,expectedVersion,grant}),payload,grant),connect:()=>{if(closed||typeof root.io!=='function')throw Error('Socket.IO client required');return root.io('/streams-v1',{transports:['websocket'],auth:{token},forceNew:true,reconnection:false})}});
  const prf=useVault && a.getClientExtensionResults().prf?.results?.first;
  const vault=prf && session.scope.publisherId===session.userId ? await accountVault(session,credentialId,prf,body=>{
    if(closed)throw Error('Session closed');
    return post('/vault',body,token);
  }):null;
  return Object.freeze({session:structuredClone(session),streams,vault,intent,delegate,submit:(intent,payload,grant=null)=>post('/intent',{intent,payload,grant},token),inspect:()=>post('/session',{},token),revokeGrant:grant=>post('/revoke-grant',{nonce:grant.stm.nonce},token),logout:async()=>{closed=true;return post('/logout',{},token)},privateKeyExtractable:key.privateKey.extractable});
 }
 root.SafecloudIdentity=Object.freeze({login});
})(globalThis);
