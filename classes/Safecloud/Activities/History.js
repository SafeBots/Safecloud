'use strict';
// Keep raw OCP order inside content hashes. An executor signature alone is
// insufficient for replay. Replay authenticates the original input and
// independently evaluates each committed transition with the pinned package.
const V=require('./Values'),S=require('../DB/Signed'),T=require('./Transition');
const Policy=require('./Policy'),Events=require('./Events');
const {check,own,exact,object,canonical,cid,root}=V;
const subject='safecloud:activity:commit:v1';
const fields=['authority','activity','version','previous','body','inputRoot','outputRoot','stateRoot','action'];
const bodyHash=body=>cid('safecloud.activity.body.v1\n'+JSON.stringify(body));
const recordHash=claim=>cid('safecloud.activity.record.v1\n'+JSON.stringify(claim));
const same=(a,b,n=T.maxFrame)=>canonical(a,n)===canonical(b,n);
const requestId=(actor,nonce)=>root('activity.request',[actor,nonce]).slice(7);

function first(policy,pack) {
    check(pack.cid===policy.package && own(pack.manifest.types,policy.type),'Wrong genesis package');
    const state=pack.manifest.types[policy.type].initial;
    const stateRoot=T.hashState(state),authority=Policy.audience(policy);
    return {version:0,package:pack.cid,state,stateRoot,action:null,
        root:root('activity.genesis',{authority,stateRoot})};
}
function entry(key,policy,prev,body) {
    const {frame,output,at}=body;
    const stm={authority:Policy.audience(policy),activity:policy.activity,version:frame.version,previous:prev.root,
        body:bodyHash(body),inputRoot:output.inputRoot,outputRoot:output.outputRoot,stateRoot:output.stateRoot,action:output.head};
    const claim=S.sign(key,subject,stm,{nbf:at,exp:at+1});
    return {body,claim};
}
function stateOf(record) {
    const {body:{frame,output},claim}=record;
    return {version:frame.version,package:frame.package,state:output.state,stateRoot:output.stateRoot,
        action:output.head,root:recordHash(claim)};
}
function migration(pack,prev,method,prior) {
    if (prior) check(pack.manifest.name===prior.manifest.name && pack.manifest.version===prior.manifest.version+1,
        'Invalid application upgrade');
    check(method==='migrate' && pack.manifest.previous===prev.package,'Invalid migration predecessor',409);
}
function authorize(policy,prev,body,pack) {
    const {auth,at,frame}=body;
    check(object(auth) && typeof auth.kind==='string');
    let method,input,nonce,actor,trigger;
    if (auth.kind==='request') {
        const m=Policy.authorize(policy,auth.request,at);
        if(own(policy.prices||{},m.method)) {
            check(exact(auth,['kind','request','payment']));
            require('./Compute').verifyReceipt(policy,auth.request,auth.payment,at);
        } else check(exact(auth,['kind','request']));
        check(m.expectedVersion===prev.version && m.package===frame.package);
        if(m.operation==='migrate') {
            migration(pack,prev,m.method);trigger='migration';
        } else {
            check(m.operation==='call' && m.package===prev.package);
            trigger='call';
        }
        ({method,actor,nonce}=m);input=auth.request.input;
        const resources=own(policy.resources,method)?policy.resources[method]:[];
        check(Object.keys(frame.resources).length===resources.length &&
            resources.every(k=>own(frame.resources,k) && policy.grants[actor].resources.includes(k)));
    } else {
        check(prev.package===frame.package && !Object.keys(frame.resources).length);
        if(auth.kind==='incoming') {
            check(exact(auth,['kind','packet']));
            const m=Events.inbound(policy,auth.packet,at);
            check(m.package===prev.package);
            actor='activity:'+m.source;nonce=m.id;input=auth.packet.input;method=m.operation;trigger='event';
        } else if(auth.kind==='outcome') {
            check(exact(auth,['kind','packet','ack']));
            const m=Events.parse(auth.packet,policy.issuer,auth.packet.claim.nbf);
            check(m.source===policy.activity && m.program===prev.package && m.version<=prev.version && auth.ack.nbf<=at);
            ({method,input,nonce,actor,trigger}=Events.callback(policy,auth.packet,auth.ack));
        } else {
            check(false,'Unsupported Activity input');
        }
        check(!own(policy.resources,method) && !own(policy.prices||{},method),'Internal method requires external authority');
    }
    check(frame.method===method && frame.actor===actor && frame.nonce===nonce && frame.trigger===trigger &&
        same(frame.input,input),'Activity input binding mismatch');
}
function verifyRecord(policy,prev,record,pack) {
    check(exact(record,['body','claim']) && exact(record.body,['frame','output','auth','at','outgoing']),'Invalid journal row');
    const {body,claim}=record;
    const {frame,output,at,outgoing}=body;
    check(Number.isSafeInteger(at) && at>0 && at===claim.nbf && claim.exp===at+1);
    const s=S.verify(claim,{sub:subject,issuer:policy.issuer,fields,now:at,maxAge:1});
    check(s.authority===Policy.audience(policy) && s.activity===policy.activity && s.version===prev.version+1 &&
        s.previous===prev.root && s.body===bodyHash(body) && s.inputRoot===output.inputRoot &&
        s.outputRoot===output.outputRoot && s.stateRoot===output.stateRoot && s.action===output.head &&
        frame.activity===policy.activity && frame.type===policy.type && frame.version===s.version && frame.previous===prev.action,
        'Activity journal discontinuity');
    T.validateFrame(pack,frame,prev.state);
    authorize(policy,prev,body,pack);
    check(exact(output,['inputRoot','outputRoot','stateRoot','head','events','state','result']) &&
        s.inputRoot===root('activity.input',frame,T.maxFrame) && s.stateRoot===T.hashState(output.state) &&
        s.outputRoot===root('activity.output',{state:output.state,events:output.events,result:output.result},T.maxFrame) &&
        Array.isArray(outgoing) && Array.isArray(output.events) && outgoing.length===output.events.length,
        'Invalid Activity output');
    for (const [i,packet] of outgoing.entries()) {
        const m=Events.parse(packet,policy.issuer,packet.claim.nbf),event=output.events[i];
        check(same(m,Events.descriptor(policy,frame,event,i)) && same(packet.input,event.payload) &&
            at+(policy.routes[m.channel].delay||0)===packet.claim.nbf && packet.claim.exp===at+policy.routes[m.channel].ttl,'Invalid outbox item');
    }
    return stateOf(record);
}

function books(policy,packages) {
    const initial=first(policy,packages.get(policy.package));
    const ids=new Set(),pending=new Map();
    function accept(prev,record) {
        const {frame,outgoing,auth}=record.body,pack=packages.get(frame.package);
        check(pack,'Missing pinned replay package');
        if(frame.trigger==='migration')migration(pack,prev,frame.method,packages.get(prev.package));
        const next=verifyRecord(policy,prev,record,pack);
        const key=requestId(frame.actor,frame.nonce);
        check(!ids.has(key),'Replayed operation');
        ids.add(key);
        if (auth.kind==='outcome') {
            const id=auth.packet.claim.stm.id;
            check(pending.get(id)===Events.fingerprint(auth.packet),'Unknown or repeated outbox response');
            pending.delete(id);
        }
        for (const packet of outgoing) pending.set(packet.claim.stm.id,Events.fingerprint(packet));
        return next;
    }
    return {initial,accept};
}

async function replay({policy,packages,records,expected,scheduler,trace}) {
    check(expected && Number.isSafeInteger(expected.version) && V.isCid(expected.root) &&
        Array.isArray(records) && expected.version===records.length,'Trusted Activity head required');
    const pins=new Map();
    for (const pack of packages) pins.set(pack.cid,require('./Package').verify(pack,pack.cid));
    const b=books(policy,pins);
    let state=b.initial;
    for(const record of records) {
        const next=b.accept(state,record);
        const {frame,output}=record.body;
        const actual=await scheduler.schedule(policy.activity,worker=>
            T.run(worker,pins.get(frame.package),frame,state.state,{trace}));
        check(same(actual,output),'Independent replay rejected Activity output',422);
        state=next;
    }
    check(expected.root===state.root,'Stale or divergent Activity head');
    return V.snapshot(state,T.maxFrame);
}
module.exports={first,stateOf,entry,verifyRecord,migration,books,replay,requestId,bodyHash,recordHash,same};
