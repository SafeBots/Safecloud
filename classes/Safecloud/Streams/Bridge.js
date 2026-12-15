'use strict';

const path=require('node:path');
const P=require('../../../web/js/identity-protocol');
const Receipt=require('./Receipt');
const {ProofLog,agrees,tip}=require('../Intercloud/ProofLog');
const {readKey}=require('../DB/DatabaseManager');
const load=()=>require('../Intercloud').load();
const purpose='safecloud.stream.v1';
function check(ok,message) { if (!ok) throw Error(message); }
function streamActivity(I,id) {
    return new I.Activity({id,initialState:{version:0,lastMessage:'',count:0},
        validator:(a,s)=>s.version+1===a.payload.version,
        reducer:(s,a)=>({version:a.payload.version,lastMessage:a.payload.messageHash??s.lastMessage,
            count:s.count+Number(a.payload.messageHash!==null)})});
}
function project(I,activity,event,pin,version,previous) {
    const m=Receipt.verify(event,pin,version);
    const digest=Receipt.hash(JSON.stringify(event.decision));
    const action=new I.Action({type:purpose,prev:previous,ts:event.decision.nbf,nonce:m.nonce,
        payload:{version,digest,messageHash:event.message?.hash??null}});
    if (activity) {
        const msg=event.message;
        if (msg) check(msg.ordinal===activity.state.count+1 && msg.prev_hash===activity.state.lastMessage,
            'Out-of-order Streams message');
        check(activity.append(action).success,'InterActivity stream order mismatch');
    }
    return {version,previous,head:action.hash(),digest};
}
function sameProjection(a,b) {
    return P.exact(a,['version','previous','head','digest']) && P.canonical(a)===P.canonical(b);
}

// pin comes from the subscriber's trusted provisioning channel. It must
// never be taken from this HTTP response. Check against an independent tip
// before releasing irreversible work. A certificate alone has no freshness.
async function verifyStream(proof,pin,expected) {
    const I=await load(),{anchor,genesis}=pin;
    const {certificates,opening,events,version}=proof;
    check(expected && !anchor.endorserKey && !anchor.recoveryMembers,'Independent finality head required');
    check(Array.isArray(certificates) && certificates.length>0 &&
        certificates.every((x,i)=>x.proposal.kind==='record' && x.proposal.record.body.sequence===i+1),
        'Invalid or empty stream proof');
    const status=await I.Certificates.verifyChain(anchor,genesis,certificates);
    check(agrees(status,expected),'Stale or divergent stream certificate');
    const all=version===null;
    check((all || Number.isSafeInteger(version)&&version>=1&&version<=certificates.length) &&
        Array.isArray(events) && events.length===(all?certificates.length:1) &&
        Array.isArray(opening) && opening.length===events.length,'Missing stream event');
    const activity=all?streamActivity(I,anchor.activity):null;
    const nonces=new Set();
    for (const [i,event] of events.entries()) {
        const v=all?i+1:version,commitment=certificates[v-1].proposal.record.body.commitment;
        const o=opening[i];
        check(I.Commitments.verifyOpening(anchor.activity,commitment,o),'Invalid private stream opening');
        const envelope=JSON.parse(o.json);
        check(P.exact(envelope,['v','purpose','data']) && envelope.purpose===purpose && envelope.v===1 &&
            typeof envelope.data==='string','Wrong stream commitment');
        const record=JSON.parse(envelope.data);
        const projected=project(I,activity,event,pin,v,activity?activity.headHash:record.previous);
        check(sameProjection(record,projected),'Unbound Streams decision');
        const nonce=event.intent.stm.sessionId+event.intent.stm.nonce;
        check(!nonces.has(nonce),'Duplicate stream nonce');
        nonces.add(nonce);
    }
    return {tip:tip(status),events:structuredClone(events),fullHistory:all,head:activity?.headHash??null};
}

class Bridge {
    constructor({config,store,root,audience,notify}) {
        const {publisherId,streamName,anchor,receiptKey,delivery}=config;
        check(P.resource(publisherId,streamName) && /^sha256:[a-f0-9]{64}$/.test(anchor?.activity) &&
            receiptKey===store.publicKey && ['final-only','provisional'].includes(delivery),
            'Invalid Streams witness configuration');
        this.pin={publisherId,streamName,audience,receiptKey};
        this.delivery=delivery;
        this.store=store;
        this.config=config;
        this.notify=notify;
        this.dir=path.join(root,'local','stream-proofs',anchor.activity.slice(7));
        this.retryMs=500;
        this.wake();
    }
    event(version) {
        const {publisherId,streamName}=this.pin;
        return this.store.event(publisherId,streamName,version);
    }
    async open() {
        const {anchor,genesis,peers,keyFile,authorFile}=this.config;
        const I=this.I=await load();
        check(keyFile!==authorFile,'Separate journal and signing keys required');
        const seed=readKey(authorFile);
        try { this.author=await I.Commitments.createAuthor(seed); }
        finally { seed.fill(0); }
        let log;
        try {
            const key=readKey(keyFile);
            try { log=await ProofLog.open({dir:this.dir,key,author:this.author,anchor,genesis,peers,purpose}); }
            finally { key.fill(0); }
            const activity=streamActivity(I,anchor.activity);
            for (const record of log.values()) {
                const v=activity.state.version+1;
                const projected=project(I,activity,this.event(v),this.pin,v,activity.headHash);
                check(sameProjection(record,projected),'Certified stream differs from local journal');
            }
            this.log=log;
            this.tip=log.tip();
            this.activity=activity;
        } catch (err) { log?.close();this.author.close();throw err; }
    }
    status() {
        return {delivery:this.delivery,blocked:!!this.blocked,finalized:this.activity?.state.version??0,
            tip:this.tip??null,receiptKey:this.pin.receiptKey};
    }
    checkAdmission() {
        const fail=()=>{throw Object.assign(Error('Streams witness unavailable'),{status:503});};
        if (!this.log || this.closed) fail();
        if (this.event(this.I.Certificates.MAX_SLOTS)) fail();
    }
    proof(actor,version) {
        const {publisherId,streamName}=this.pin;
        const deny=()=>{throw Object.assign(Error('Not authorized'),{status:403});};
        const all=version===null;
        if (actor!==publisherId) {
            if (all) deny();
            this.store.messages(actor,publisherId,streamName,0,1); // current read permission
        }
        const n=this.status().finalized;
        if (!n || !all && (!Number.isSafeInteger(version) || version<1 || version>n))
            throw Object.assign(Error('Not finalized'),{status:409});
        const history=this.log.history().slice(0,n);
        const selected=all?history:[history[version-1]];
        const events=selected.map((_,i)=>this.event(all?i+1:version));
        if (actor!==publisherId && !events[0].message) deny();
        return {certificates:history.map(x=>x.certificate),opening:selected.map(x=>x.opening),events,version};
    }
    wake(delay=0) {
        if (this.closed) return;
        if (this.busy) { this.again=true;return; }
        clearTimeout(this.timer);
        this.timer=setTimeout(()=>this.drain(),delay);
        this.timer.unref();
    }
    async drain() {
        this.busy=true;
        try {
            if (!this.log) await this.open();
            // ProofLog repairs missed certificate delivery on an exact pending retry.
            while (!this.closed) {
                const version=this.activity.state.version+1;
                const event=this.event(version);
                if (!event) break;
                // Check the proposed link without modifying local state while
                // an interrupted quorum is still waiting for exact retry.
                if (event.message) check(event.message.ordinal===this.activity.state.count+1 &&
                    event.message.prev_hash===this.activity.state.lastMessage,'Invalid message link');
                const record=project(this.I,null,event,this.pin,version,this.activity.headHash);
                const {tip}=await this.log.append(record);
                project(this.I,this.activity,event,this.pin,version,this.activity.headHash);
                this.tip=tip;
                this.blocked=false;
                if (!this.closed) this.notify(event,{version,tip});
            }
            this.retryMs=500;
            this.blocked=false;
        } catch (_) {
            this.blocked=true; // never log the payload or any bearer material
            this.retryMs=Math.min(this.retryMs*2,10000);
        } finally {
            this.busy=false;
            if (this.closed) this.release();
            else if (this.blocked || this.again) this.wake(this.blocked?this.retryMs:0);
            this.again=false;
        }
    }
    release() { this.log?.close();this.author?.close(); }
    close() { this.closed=true;clearTimeout(this.timer);if (!this.busy) this.release(); }
}
module.exports={Bridge,verifyStream};
