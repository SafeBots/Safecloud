'use strict';
const {check,own,object,exact,root,hex,cid,canonical}=require('./Values');
const S=require('../DB/Signed');
const subject='safecloud:activity:event:v1',receipt='safecloud:activity:outcome:v1';
const eventFields=['id','kind','source','program','version','method','index','channel','target','recipient','package','operation','inputRoot'];
const ackFields=['id','eventHash','verdict','revision','root'];
const fingerprint=packet=>cid(JSON.stringify([packet.claim,canonical(packet.input,16384)]));
const identifier=fields=>root('activity.event',fields).slice(7);
const nonce=ack=>root('activity.outcome',[ack.stm.id,ack.stm.verdict]).slice(7);
function descriptor(policy,frame,event,index) {
    const {channel,payload}=event;
    check(own(policy.routes,channel),'Undeclared output channel');
    const route=policy.routes[channel];
    check(route.from.includes(frame.method),'Method cannot emit to channel');
    if(route.kind==='effect')canonical(payload,4096);
    const body={kind:route.kind,source:policy.activity,program:frame.package,version:frame.version,method:frame.method,
        index,channel,target:route.target,recipient:route.key,package:route.package,operation:route.method,
        inputRoot:root('activity.args',payload,16384)};
    return {id:identifier(body),...body};
}
function messages(key,policy,frame,out,now) {
    return out.events.map((event,index)=>{
        const stm=descriptor(policy,frame,event,index);
        const route=policy.routes[event.channel];
        const claim=S.sign(key,subject,stm,{nbf:now+(route.delay||0),exp:now+route.ttl});
        return {claim,input:event.payload};
    });
}
function parse(packet,issuer,now) {
    check(exact(packet,['claim','input']) && object(packet.input),'Malformed Activity event');
    const m=S.verify(packet.claim,{sub:subject,issuer,fields:eventFields,now,maxAge:86400});
    const {id,...fields}=m;
    check(hex(id) && id===identifier(fields) && m.inputRoot===root('activity.args',packet.input,16384) &&
        Number.isSafeInteger(m.version)&&m.version>=1 && Number.isSafeInteger(m.index)&&m.index>=0&&m.index<16,
        'Invalid Activity event');
    return m;
}
function inbound(policy,packet,now) {
    const ch=packet?.claim?.stm?.channel;
    check(typeof ch==='string' && own(policy.sources,ch),'No authorized source');
    const grant=policy.sources[ch];
    const m=parse(packet,grant.key,now);
    check(m.kind==='event' && m.source===grant.activity && m.program===grant.package &&
        grant.from.includes(m.method) && m.operation===grant.method && m.target===policy.activity &&
        m.recipient===policy.issuer,'Event scope denied');
    return m;
}
function outcome(key,packet,verdict,state,now) {
    const stm={id:packet.claim.stm.id,eventHash:fingerprint(packet),verdict,revision:state.version,root:state.root};
    return S.sign(key,receipt,stm,{nbf:now,exp:now+1});
}
function checkOutcome(packet,ack) {
    const {id,recipient,kind}=packet.claim.stm;
    const fields=kind==='effect'?[...ackFields,'data']:ackFields;
    const m=S.verify(ack,{sub:receipt,issuer:recipient,fields,now:ack.nbf,maxAge:1});
    if(kind==='effect') {
        check(object(m.data) && m.revision===packet.claim.stm.version &&
            m.root===root('activity.external',m.data,8192) && ack.nbf>=packet.claim.nbf &&
            (m.verdict==='expired'?ack.nbf>=packet.claim.exp:ack.nbf<packet.claim.exp),'Invalid effect result');
    }
    check(m.id===id && m.eventHash===fingerprint(packet) && Number.isSafeInteger(m.revision) &&
        m.revision>=0 && /^sha256:[a-f0-9]{64}$/.test(m.root) && ['applied','refused','expired'].includes(m.verdict),
        'Unverified Activity outcome');
    return m;
}
function callback(policy,packet,ack) {
    const v=checkOutcome(packet,ack);
    const rule=policy.routes[packet.claim.stm.channel];
    const method=v.verdict==='applied'?rule.confirm:rule.compensate;
    const effect=rule.kind==='effect';
    return {method,trigger:v.verdict==='applied'?rule.kind:'compensate',
        nonce:nonce(ack),actor:(effect?'service:':'activity:')+rule.target,
        input:{...packet.input,eventId:v.id,verdict:v.verdict,...effect?{external:v.data}:{}}};
}
module.exports={messages,descriptor,parse,inbound,outcome,checkOutcome,callback,fingerprint,subject,receipt,ackFields};
