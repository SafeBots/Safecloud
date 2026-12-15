'use strict';
// A signed statement of the service's authorization decision at the time
// of execution. It binds the exact OCP bytes, including nested field order.
// Independent verifiers still have to pin and trust the identity/ACL service.
const S=require('../DB/Signed');
const crypto=require('node:crypto');
const P=require('../../../web/js/identity-protocol');
const {READ_LEVEL:R,WRITE_LEVEL:W,ADMIN_LEVEL:A}=require('./Levels');
const sub='safecloud:streams:decision:v1';
const hash=x=>S.digest(x).toString('hex');
const fields=['version','intentHash','grantHash','messageHash','levels'];
function ensure(v,why) { if (!v) throw Error('Invalid Streams '+why); }
function issue(key,receipt,payload,version,levels,message) {
    const {intent,grant,acceptedAt:t}=receipt;
    if (!Number.isSafeInteger(t)) return null; // legacy local store
    ensure(intent.stm.payloadHash===hash(P.canonical(payload)),'payload');
    const stm={version,intentHash:hash(JSON.stringify(intent)),grantHash:hash(JSON.stringify(grant)),
        messageHash:message?.hash??null,levels};
    return JSON.stringify(S.sign(key,sub,stm,{nbf:t,exp:t+1}));
}
function verify(event,{publisherId,streamName,audience,receiptKey},version) {
    if (Array.isArray(audience)) {
        ensure(audience.includes(event?.intent?.stm?.audience),'pinned audience');
        audience=event.intent.stm.audience;
    }
    ensure(P.exact(event,['intent','grant','payload','message','decision']),'event');
    const {intent,grant,payload,message,decision}=event;
    const now=decision?.nbf;
    ensure(Number.isSafeInteger(now) && now>0 && decision.exp===now+1,'decision time');
    const d=S.verify(decision,{sub,issuer:receiptKey,fields,now,maxAge:1});
    const m=S.verify(intent,{sub:'safecloud:identity:intent',issuer:intent.iss.slice(-64),fields:P.intentFields,now});
    ensure(P.resource(publisherId,streamName) && P.user(m.byUserId) && S.hex(m.nonce) && S.hex(m.sessionId) &&
        m.publisherId===publisherId && m.streamName===streamName && typeof audience==='string' &&
        audience.length>0 && m.audience===audience && m.payloadHash===hash(P.canonical(payload)) &&
        d.intentHash===hash(JSON.stringify(intent)) && d.grantHash===hash(JSON.stringify(grant)) &&
        d.version===version && Number.isSafeInteger(version) && version>0 &&
        m.expectedVersion===(version===1?null:version-1) && (version===1)===(m.operation==='stream.create'),'intent binding');
    if (grant!==null) {
        const g=S.verify(grant,{sub:'safecloud:identity:delegate',issuer:grant.iss.slice(-64),fields:P.grantFields,now});
        ensure(g.byUserId===publisherId && g.operation===m.operation && g.audience===audience &&
            g.publisherId===publisherId && g.streamName===streamName && g.delegateSessionId===m.sessionId &&
            g.delegateUserId===m.byUserId && g.delegateKey===intent.iss.slice(-64) &&
            S.hex(g.nonce) && S.hex(g.sessionId) && grant.exp>=intent.exp && m.byUserId!==publisherId,'delegation');
    }
    const a=d.levels;
    ensure(P.exact(a,['readLevel','writeLevel','adminLevel']) &&
        Object.values(a).every(n=>Number.isInteger(n)&&n>=0&&n<=40),'levels');
    const allow={
        'stream.create':m.byUserId===publisherId,
        'stream.update':a.writeLevel>=W.edit && (Object.hasOwn(payload,'title') || m.byUserId===publisherId),
        'stream.access':a.adminLevel>=A.manage,
        'stream.message':a.writeLevel>=W.post && a.readLevel>=R.messages,
        'stream.subscribe':a.writeLevel>=W.join && a.readLevel>=R.messages,
        'stream.unsubscribe':true
    };
    ensure(Object.hasOwn(allow,m.operation) && allow[m.operation],'authorization');
    if (m.operation==='stream.message') {
        ensure(P.exact(message,['publisherId','streamName','ordinal','version','byUserId','type','content','instructions',
            'insertedTime','prev_hash','intent','grant','hash','sig']),'message shape');
        const {sig,hash:digest,...body}=message;
        ensure(d.messageHash===digest && digest===hash('safecloud:streams:message:v1:'+P.canonical(body)) &&
            P.hex(sig,128) && crypto.verify(null,Buffer.from(digest,'hex'),S.keyFromHex(receiptKey),Buffer.from(sig,'hex')) &&
            body.publisherId===publisherId && body.streamName===streamName && body.version===version &&
            body.byUserId===m.byUserId && JSON.stringify(body.intent)===JSON.stringify(intent) &&
            JSON.stringify(body.grant)===JSON.stringify(grant) &&
            ['type','content','instructions'].every(k=>body[k]===payload[k]),'signed message');
    } else ensure(message===null && d.messageHash===null,'unexpected message');
    return m;
}
module.exports={issue,verify,hash};
