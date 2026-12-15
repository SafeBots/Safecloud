'use strict';
// Mount this endpoint inside the trusted Client. It never exposes a generic
// signing or NSM service. The grant consumer is trusted host code.
const https=require('node:https');
const crypto=require('node:crypto');
const Trust=require('../../classes/Safecloud/Activities/Trust');
const {check,exact,isCid,snapshot}=require('../../classes/Safecloud/Activities/Values');
const Wrap=require('../../classes/Safecloud/Keys/SafeBoxDelegate');
const NSM=require('./nsm.cjs');

async function read(req) {
    check(req.method==='POST' && req.headers['content-type']==='application/json' &&
        (req.url===Trust.route || req.url===Trust.delegationRoute),'Invalid provider request');
    const chunks=[];
    let size=0;
    for await (const chunk of req) {
        check((size+=chunk.length)<=4096,'Request too large');
        chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function createProvider({policy:spec,signer,endpoint,cert,key,clientCA,ownerKey,current,receive}) {
    const policy=snapshot(spec,131072),url=new URL(endpoint),tlsKey=Trust.spki(cert);
    const hardware=policy.trust==='attested'&&policy.environment==='safebox';
    check(url.protocol==='https:' && url.origin===endpoint && policy.role==='client' &&
        (hardware || (policy.trust==='operator'&&policy.environment==='server')) &&
        isCid(ownerKey) && clientCA && typeof current==='function' && typeof receive==='function',
        'Invalid trusted Client configuration');
    const pending=new Map();
    let active=0;
    function forget(scope) {
        const session=pending.get(scope);
        if(session) {
            pending.delete(scope);
            clearTimeout(session.timer);
        }
        return session;
    }
    function same(head) {
        const pin=current();
        check(exact(pin,['version','root']) && pin.version===head.version && pin.root===head.root,
            'Provider checkpoint changed');
    }
    async function begin(socket,challenge) {
        check(active+pending.size<=32,'Provider at capacity');
        const head=snapshot(current());
        const ecdh=crypto.createECDH('prime256v1');
        const box=ecdh.generateKeys('hex');
        const reply=Trust.responseData({socket,challenge,policy,signer,box,current:()=>head,endpoint,tlsKey});
        const {statement}=reply;
        const evidence=hardware?(await NSM.attest(reply)).toString('base64'):null;
        const scope=statement.stm.binding,expires=statement.exp*1000;
        same(head);
        check(!socket.destroyed && Date.now()<expires && !pending.has(scope),'Session unavailable');
        const timer=setTimeout(()=>forget(scope),expires-Date.now());
        timer.unref();
        pending.set(scope,{ecdh,expires,head,timer});
        return {statement,evidence};
    }
    async function grant(message) {
        check(exact(message,['scope','delegation']) && isCid(message.scope) &&
            typeof message.delegation==='string' && message.delegation.length<=2048,'Invalid key message');
        const {scope}=message;
        const bytes=Buffer.from(message.delegation,'base64');
        check(bytes.toString('base64')===message.delegation,'Invalid encoding');
        // Consume before any callback. On a lost reply request a new session
        // and reconcile the operation through the application's own journal.
        const session=forget(scope);
        check(session && Date.now()<session.expires,'Missing or expired delegation');
        same(session.head);
        const opened=Wrap.verify(bytes,session.ecdh);
        try {
            const expiry=Date.parse(opened.expiry);
            check(opened.scope===scope && opened.key.length===32 && Number.isFinite(expiry) &&
                expiry<=session.expires && expiry>Date.now(),'Delegation outside approved scope');
            const confirmation=Trust.confirmation(opened.key,scope);
            await receive(opened.key,Object.freeze({scope,expiry,policy,head:session.head}));
            check(Date.now()<expiry,'Expired delegation');
            return {scope,confirmation};
        } finally {opened.key.fill(0);}
    }
    const server=https.createServer({cert,key,ca:clientCA,requestCert:true,rejectUnauthorized:true,
        minVersion:'TLSv1.3',maxVersion:'TLSv1.3',requestTimeout:10000,headersTimeout:8000},async(req,res)=>{
        active++;
        try {
            check(active<=32 && req.socket.authorized && Trust.spki(req.socket.getPeerCertificate().raw)===ownerKey,
                'Client identity denied');
            const body=await read(req);
            const result=req.url===Trust.route?await begin(req.socket,body):await grant(body);
            res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
            res.end(JSON.stringify(result));
        } catch {
            res.writeHead(403,{'content-type':'application/json','cache-control':'no-store','connection':'close'});
            res.end('{"error":"Session denied"}');
        } finally {active--;}
    });
    server.maxConnections=64;
    server.on('close',()=>{for(const scope of pending.keys())forget(scope);});
    return server;
}
module.exports={createProvider};
