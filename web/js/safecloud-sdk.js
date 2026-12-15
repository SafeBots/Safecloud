/* Safecloud 5 browser API. Keep the private Client and Streams origins separate. */
(function(root){
'use strict';
const P=root.SafecloudIdentityProtocol;
const utf8=new TextEncoder();
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const bytes=text=>Uint8Array.from(text.match(/../g),v=>parseInt(v,16));
const sha=text=>crypto.subtle.digest('SHA-256',utf8.encode(text));
const ensure=(ok,why)=>{if(!ok)throw Error(why);};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function signed(pub,digest,sig) {
    ensure(P.hex(pub,64)&&P.hex(sig,128),'Invalid signature encoding');
    const key=await crypto.subtle.importKey('raw',bytes(pub),'Ed25519',false,['verify']);
    ensure(await crypto.subtle.verify('Ed25519',key,bytes(sig),digest),'Signature rejected');
}
async function verifyClaim(c,sub,fields,at) {
    ensure(P.exact(c,['ocp','iss','sub','nbf','exp','stm','sig'])&&c.ocp===1&&c.sub===sub&&
        /^data:key\/ed25519;hex,[a-f0-9]{64}$/.test(c.iss)&&P.exact(c.stm,fields)&&
        Number.isSafeInteger(c.nbf)&&Number.isSafeInteger(c.exp)&&c.nbf<=at&&at<c.exp&&c.exp-c.nbf<=300&&
        P.hex(c.stm.nonce,64)&&P.hex(c.stm.sessionId,64),'Invalid author statement');
    await signed(c.iss.slice(-64),await sha(root.OCP.canonicalize(c)),c.sig);
    return c.stm;
}
async function verifyMessage(message,{publisherId,streamName,receiptKey,audience},cursor) {
    ensure(P.exact(message,['publisherId','streamName','byUserId','ordinal','version','type','content','instructions',
        'insertedTime','prev_hash','hash','sig','intent','grant']),'Invalid Streams message');
    const {sig,hash,...body}=message;
    const {ordinal,prev_hash,intent,grant,byUserId,version,type,content,instructions}=body;
    ensure(P.resource(publisherId,streamName)&&P.user(byUserId)&&publisherId===body.publisherId&&
        streamName===body.streamName&&Number.isSafeInteger(ordinal)&&ordinal>=1&&Number.isSafeInteger(version)&&
        version>ordinal&&[type,content,instructions].every(s=>typeof s==='string')&&
        (ordinal===1?prev_hash==='':P.hex(prev_hash,64)),'Wrong stream binding');
    if(cursor)ensure(ordinal===cursor.after+1&&prev_hash===cursor.hash,'Gap or fork in stream');
    const digest=await sha('safecloud:streams:message:v1:'+P.canonical(body));
    ensure(hex(digest)===hash,'Changed Streams message');
    await signed(receiptKey,digest,sig);
    const at=Math.floor(Date.parse(body.insertedTime)/1000);
    const m=await verifyClaim(intent,'safecloud:identity:intent',P.intentFields,at);
    ensure(m.byUserId===byUserId && m.publisherId===publisherId && m.streamName===streamName &&
        m.operation==='stream.message' && m.audience===audience && m.expectedVersion===version-1 &&
        m.payloadHash===hex(await sha(P.canonical({type,content,instructions}))),'Wrong author intent');
    if(grant!==null) {
        const g=await verifyClaim(grant,'safecloud:identity:delegate',P.grantFields,at);
        ensure(g.byUserId===publisherId && byUserId!==publisherId && g.publisherId===publisherId &&
            g.streamName===streamName && g.operation===m.operation && g.audience===audience &&
            g.delegateUserId===byUserId && g.delegateKey===intent.iss.slice(-64) &&
            g.delegateSessionId===m.sessionId && grant.exp>=intent.exp,'Wrong delegation');
    }
    return {after:ordinal,hash};
}
async function login({credentialId,scope,receiptKey}) {
    ensure(root.isSecureContext && P && root.SafecloudIdentity && root.OCP && P.hex(receiptKey,64),
        'Load the identity dependencies and supply a pinned Streams receipt key');
    const session=await root.SafecloudIdentity.login(credentialId,scope);
    const {publisherId,streamName}=session.session.scope;
    const resource=Object.freeze({publisherId,streamName,receiptKey,audience:session.session.audience});
    const api=session.streams;
    const open=new Set();
    let closed=false;
    async function read() {
        const {stream}=await api.read();
        ensure(stream.publisherId===publisherId&&stream.name===streamName&&Number.isSafeInteger(stream.version),
            'Mismatched stream');
        return stream;
    }
    async function query({cursor={after:0,hash:''},limit=32,type,byUserId}={}) {
        ensure(Number.isSafeInteger(limit)&&limit>=1&&limit<=32 && Number.isSafeInteger(cursor.after)&&cursor.after>=0&&
            (cursor.after?P.hex(cursor.hash,64):cursor.hash===''),'Supply a verified cursor and a page size from 1 to 32');
        const page=await api.messages(cursor.after,limit);
        ensure(page.publicKeyHex===receiptKey&&page.signatureProfile==='safecloud:streams:message:v1'&&
            Array.isArray(page.messages)&&page.messages.length<=limit,'Unrecognized Streams receipt key or profile');
        const messages=[];
        for(const row of page.messages) {
            cursor=await verifyMessage(row,resource,cursor);
            if((type===undefined||type===row.type)&&(byUserId===undefined||byUserId===row.byUserId))messages.push(row);
        }
        return {messages,cursor,more:page.messages.length===limit};
    }
    async function mutate(operation,payload,version,grant=null) {
        const value=structuredClone(payload);
        const intent=await session.intent({publisherId,streamName,operation,payload:value,expectedVersion:version,grant});
        const result=await api.execute(intent,value,grant);
        ensure(result.executed===true&&result.publisherId===publisherId&&result.streamName===streamName&&
            result.byUserId===session.session.userId&&result.version===(version??0)+1,'Unexpected mutation result');
        if(operation==='stream.message') {
            await verifyMessage(result.message,resource);
            ensure(result.message.intent.stm.sessionId===session.session.sessionId &&
                result.message.intent.sig===intent.sig && result.message.intent.stm.nonce===intent.stm.nonce &&
                result.message.intent.stm.payloadHash===hex(await sha(P.canonical(value))),'Unrelated message receipt');
        }
        return result;
    }
    // Only commutative appends and joining a subscription are automatically
    // retried after an explicit version conflict. Never retry uncertain POSTs.
    async function append(operation,value,opts={}) {
        for(let n=0;;n++) {
            const version=opts.version??(await read()).version;
            try {return await mutate(operation,value,version,opts.grant);}
            catch(err) {
                if(n>=4||opts.version!==undefined||err.status!==409)throw err;
                await wait(16*(n+1));
            }
        }
    }
    const post=({type,content,instructions=''},opts)=>append('stream.message',{type,content,instructions},opts);
    async function watch(onSnapshot,{onError=()=>{},onStatus=()=>{},onEphemeral=()=>{},onFinal=()=>{},
        cursor={after:0,hash:''},join=true}={}) {
        ensure(!closed&&typeof onSnapshot==='function','Closed stream');
        if(join)await append('stream.subscribe',{});
        const socket=api.connect();
        let stopped=false,tail=Promise.resolve(),poll=null;
        function stop(){
            if(stopped)return;
            stopped=true;clearInterval(poll);open.delete(stop);socket.disconnect();
        }
        function error(e) {
            if(stopped)return;
            if(e.status===401||e.status===403)stop();
            onError(e);
        }
        // Sockets are hints. Only verified, contiguous HTTP history is
        // delivered to application callbacks. This closes reconnect gaps.
        function sync() {
            const next=tail.then(async()=>{
                for(let page=0;!stopped;page++) {
                    ensure(page<512,'Stream catch-up limit exceeded');
                    const chunk=await query({cursor});
                    if(stopped)return;
                    if(chunk.messages.length)await onSnapshot(chunk.messages,{...chunk.cursor});
                    cursor=chunk.cursor;
                    if(!chunk.more)return;
                }
            });
            tail=next.catch(error);return next;
        }
        function hint(){sync().catch(()=>{});}
        socket.io.reconnection(true);
        socket.on('connect',()=>{onStatus('connected');hint();});
        socket.on('Streams/message',hint);
        socket.on('Streams/final',event=>{onFinal(event);hint();});
        socket.on('Streams/ephemeral',onEphemeral);
        socket.on('disconnect',reason=>{
            if(stopped)return;
            onStatus('offline');
            if(reason==='io server disconnect')error(Object.assign(Error('Subscription ended'),{status:403}));
        });
        socket.on('connect_error',e=>{
            if(e.message==='Not authorized')error(Object.assign(Error('Subscription denied'),{status:403}));
            else if(!stopped)onStatus('offline');
        });
        open.add(stop);
        poll=setInterval(()=>{if(!stopped&&navigator.onLine)hint();},15000);
        try {await sync();}
        catch(e){stop();throw e;}
        return Object.freeze({stop,sync,cursor:()=>({...cursor}),connected:()=>socket.connected&&!stopped,
            ephemeral:async payload=>{
                ensure(!stopped&&socket.connected,'No live subscription');
                const r=await socket.timeout(4000).emitWithAck('Streams/ephemeral',{payload});
                ensure(r?.ok,'Ephemeral operation denied');
            }});
    }
    async function logout() {
        if(closed)return;
        closed=true;for(const stop of [...open])stop();
        return session.logout();
    }
    return Object.freeze({resource,userId:session.session.userId,expires:session.session.exp,
        session:structuredClone(session.session),read,query,watch,post,logout,access:api.access,
        create:({type,title,content='',attributes={},readLevel=0,writeLevel=0,adminLevel=0,inheritAccess=[]})=>
            mutate('stream.create',{type,title,content,attributes,readLevel,writeLevel,adminLevel,inheritAccess},null),
        update:(changes,version)=>mutate('stream.update',changes,version),
        setAccess:(rule,version)=>mutate('stream.access',rule,version),
        leave:version=>mutate('stream.unsubscribe',{},version),
        delegate:(target,operation,{seconds}={})=>session.delegate(target,{publisherId,streamName,operation,seconds}),
        revokeGrant:session.revokeGrant});
}
const connectApp=()=>{
    ensure(root.SafecloudActivity,'Open this app on its approved Client or Jet origin');
    return root.SafecloudActivity.connect();
};
const listPackages=options=>root.SafecloudActivity.listPackages(options);
const directory=options=>root.SafecloudJetDirectory.read(options);
root.SafecloudSDK=Object.freeze({login,verifyMessage,connectApp,listPackages,directory});
})(globalThis);
