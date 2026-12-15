'use strict';
// Trust is a result of an authenticated exchange, never a flag in a
// provider's response. Only this module can mint a session handle.
const https=require('node:https'),tls=require('node:tls'),crypto=require('node:crypto');
const {check,hex,isCid,root,exact,cid,snapshot}=require('./Values');
const S=require('../DB/Signed');
const Nitro=require('../Attestation/providers/Nitro');
const TrustStore=require('../Attestation/TrustStore');
const Wrap=require('../Keys/SafeBoxDelegate');
const sessions=new WeakMap();
const subject='safecloud:provider:session:v1';
const fields=['binding','nonce','endpoint','audience','box','checkpoint'];
const route='/safecloud/session';
const delegationRoute='/safecloud/delegation';
const policyId=(spec,issuer)=>root('activity.authority',{routes:{},sources:{},resources:{},...spec,issuer},131072);
const spki=cert=>cid(new crypto.X509Certificate(cert).publicKey.export({type:'spki',format:'der'}));
function exporter(socket,nonce) {
    check(socket.encrypted && socket.getProtocol()==='TLSv1.3' && hex(nonce),'TLS 1.3 binding required');
    return socket.exportKeyingMaterial(32,'EXPORTER-Safecloud-Activity-v1',Buffer.from(nonce,'hex')).toString('hex');
}
function binding(challenge,channel,box) {
    check(hex(channel) && /^04[a-f0-9]{128}$/.test(box),'Missing endpoint key');
    const publicKey=crypto.ECDH.convertKey(Buffer.from(box,'hex'),'prime256v1');
    check(publicKey.toString('hex')===box,'Invalid workload wrapping key');
    return root('provider.binding',{challenge,channel,box});
}
function verifyNitro(doc,{nonce,expected,box,pcrs,started}) {
    check(Buffer.isBuffer(doc)&&doc.length>0&&doc.length<=16384 && hex(nonce)&&isCid(expected),
        'Expected a bounded Nitro document');
    const claims=Nitro.verify(doc,TrustStore.nitroRoot(),{strict:true});
    const now=Date.now();
    check(Number.isSafeInteger(started) && now-started<=30000 && started<=now &&
        claims.timestamp>=started-5000 && claims.timestamp<=now+5000 && claims.timestamp>=now-30000 &&
        typeof claims.moduleId==='string' && claims.moduleId.length>0 &&
        Buffer.isBuffer(claims.nonce) && claims.nonce.equals(Buffer.from(nonce,'hex')) &&
        Buffer.isBuffer(claims.publicKey) && claims.publicKey.equals(Buffer.from(box,'hex')) &&
        Buffer.isBuffer(claims.userData) && claims.userData.equals(Buffer.from(expected.slice(7),'hex')),
        'Stale or unbound Nitro evidence');
    check(pcrs && ['0','1','2'].every(i=>Object.hasOwn(pcrs,i)) && Object.entries(pcrs).every(([index,approved])=>
        /^(?:[0-9]|[12][0-9]|3[01])$/.test(index) && /^[a-f0-9]{96}$/.test(approved) &&
        approved!=='0'.repeat(96) && Buffer.isBuffer(claims.pcrs[index]) &&
        claims.pcrs[index].toString('hex')===approved),'Unapproved Nitro measurements');
    return {provider:'nitro',measurementRoot:root('provider.measurements',pcrs),timestamp:claims.timestamp};
}
function checkpoint(pin) {
    check(exact(pin,['version','root'])&&Number.isSafeInteger(pin.version)&&pin.version>=0&&isCid(pin.root),
        'Independent latest Activity checkpoint required');
    return root('provider.checkpoint',pin);
}
// Exact provider request. No redirects, custom certificate callbacks,
// document-supplied roots, ambient proxy credentials or test-mode bypasses.
function exchange({endpoint,tlsKey,certificate,identity},pathname,body) {
    return new Promise((resolve,reject)=>{
        const req=https.request(endpoint+pathname,{method:'POST',agent:false,minVersion:'TLSv1.3',rejectUnauthorized:true,
            ca:certificate||undefined,cert:identity?.cert,key:identity?.key,signal:AbortSignal.timeout(10000),
            checkServerIdentity:(host,cert)=>tls.checkServerIdentity(host,cert) ||
                (spki(cert.raw)!==tlsKey?Error('Provider TLS key mismatch'):undefined),
            headers:{'content-type':'application/json','accept':'application/json'}},res=>{
            try {
                check(res.statusCode===200 && res.socket.authorized &&
                    res.headers['content-type']?.startsWith('application/json'),'Provider unavailable');
                const channel=pathname===route?exporter(res.socket,body.nonce):null;
                const chunks=[];let size=0;
                res.on('data',chunk=>{
                    if((size+=chunk.length)>32768)res.destroy(Error('Evidence size limit'));
                    else chunks.push(chunk);
                });
                res.once('error',reject);
                res.once('end',()=>{
                    try {resolve({channel,response:JSON.parse(Buffer.concat(chunks).toString('utf8'))});}
                    catch(err){reject(err);}
                });
            } catch(err) {res.resume();reject(err);}
        });
        req.once('error',reject);
        req.end(JSON.stringify(body));
    });
}
async function connect({policy,issuer,endpoint,tlsKey,certificate,pcrs,current,identity}) {
    const u=new URL(endpoint);
    const attested=policy.trust==='attested';
    check(policy.role==='client' && isCid(policy.package) && (attested?policy.environment==='safebox':
        policy.trust==='operator'&&policy.environment==='server') && hex(issuer) && u.origin===endpoint &&
        u.protocol==='https:' && isCid(tlsKey) && typeof current==='function','Invalid provider policy');
    const audience=policyId(policy,issuer);
    const started=Date.now(),pin=checkpoint(current());
    const challenge={v:1,nonce:S.randomId(),session:S.randomId(),audience,executor:issuer,program:policy.package,
        endpoint,tlsKey,checkpoint:pin,profile:attested?'nitro':'operator'};
    if(identity!==undefined) check(exact(identity,['cert','key']) && Buffer.isBuffer(identity.cert) &&
        Buffer.isBuffer(identity.key),'Expected a Client TLS identity');
    const transport={endpoint,tlsKey,certificate,identity};
    const {channel,response}=await exchange(transport,route,challenge);
    check(exact(response,['statement','evidence']),'Invalid provider response');
    const m=S.verify(response.statement,{sub:subject,issuer,fields,maxAge:30});
    const expected=binding(challenge,channel,m.box);
    check(m.nonce===challenge.nonce && m.endpoint===endpoint && m.binding===expected && m.audience===audience &&
        m.checkpoint===pin && checkpoint(current())===pin,'Mismatched or stale provider session');
    let evidence=null;
    if(attested) {
        check(typeof response.evidence==='string' && response.evidence.length<=22000,'Hardware attestation required');
        const doc=Buffer.from(response.evidence,'base64');
        check(response.evidence===doc.toString('base64'),'Invalid evidence encoding');
        evidence=verifyNitro(doc,{nonce:challenge.nonce,expected,box:m.box,pcrs,started});
    } else check(response.evidence===null,'Expected explicit operator trust');
    const expires=Math.min(started+30000,response.statement.exp*1000);
    check(Date.now()<expires,'Expired provider session');
    const handle=snapshot({endpoint,audience,expires,profile:challenge.profile,evidence});
    sessions.set(handle,{issuer,attested,transport,box:m.box,started,expires,current,pin,audience,binding:expected,used:false});
    return handle;
}
function live(handle,policy,issuer) {
    const record=sessions.get(handle),now=Date.now();
    check(record && now>=record.started && now<record.expires && record.issuer===issuer &&
        record.audience===policyId(policy,issuer) && record.pin===checkpoint(record.current()),
        'Fresh workload-bound provider session required');
    return record;
}
function requireAttested(handle,policy,issuer) {
    check(live(handle,policy,issuer).attested,'Fresh hardware attestation required');
}
function release(handle,policy,issuer,key) {
    const session=live(handle,policy,issuer);
    check(!session.used && Buffer.isBuffer(key)&&key.length===32 &&
        (session.attested?policy.trust==='attested':policy.trust==='operator'),'Key release denied');
    const remaining=session.expires-Date.now()-1000;
    check(remaining>0,'Session expiring');
    session.used=true;
    return Wrap.delegate(key,Buffer.from(session.box,'hex'),{scope:session.binding,expiryHours:remaining/3600000});
}
// Confirm key possession on the authenticated endpoint. The confirmation is
// specific to this session. It says nothing about the result of a later job.
function confirmation(key,scope) {
    check(Buffer.isBuffer(key) && key.length===32 && isCid(scope),'Invalid delegation');
    return crypto.createHmac('sha256',key).update('Safecloud/delegation/v1\n'+scope).digest('hex');
}
async function deliver(handle,policy,issuer,key) {
    const session=live(handle,policy,issuer);
    check(session.transport.identity,'Client TLS identity required');
    const {delegation,expiry}=release(handle,policy,issuer,key);
    const scope=session.binding;
    const expected=confirmation(key,scope);
    const {response}=await exchange(session.transport,delegationRoute,{scope,delegation:delegation.toString('base64')});
    live(handle,policy,issuer);
    check(exact(response,['scope','confirmation']) && response.scope===scope && hex(response.confirmation) &&
        Date.now()<Date.parse(expiry) &&
        crypto.timingSafeEqual(Buffer.from(response.confirmation,'hex'),Buffer.from(expected,'hex')),
        'Provider did not confirm the delegation');
    return {scope,expiry};
}
function close(handle){sessions.delete(handle);}

// Run inside the approved TLS endpoint. An attested implementation must
// obtain doc from the NSM with these exact byte strings inside the enclave.
// The verifier always rechecks vendor signatures and measurement pins.
function responseData({socket,challenge,policy,signer,box,current,endpoint,tlsKey}) {
    const issuer=S.publicKey(signer);
    check(exact(challenge,['v','nonce','session','audience','executor','program','endpoint','tlsKey','checkpoint','profile']) &&
        challenge.v===1 && hex(challenge.nonce) && hex(challenge.session) && challenge.executor===issuer &&
        challenge.audience===policyId(policy,issuer) && challenge.endpoint===endpoint && challenge.tlsKey===tlsKey &&
        challenge.program===policy.package && challenge.checkpoint===checkpoint(current()) &&
        (challenge.profile==='nitro'?policy.trust==='attested':challenge.profile==='operator'&&policy.trust==='operator'),
        'Unapproved provider challenge');
    const value=binding(challenge,exporter(socket,challenge.nonce),box);
    const nbf=S.seconds();
    const statement=S.sign(signer,subject,{binding:value,nonce:challenge.nonce,endpoint,
        audience:challenge.audience,box,checkpoint:challenge.checkpoint},{nbf,exp:nbf+30});
    return {statement,nonce:Buffer.from(challenge.nonce,'hex'),userData:Buffer.from(value.slice(7),'hex'),
        publicKey:Buffer.from(box,'hex')};
}
module.exports={connect,requireAttested,release,deliver,close,spki,verifyNitro,responseData,route,
    confirmation,delegationRoute};
