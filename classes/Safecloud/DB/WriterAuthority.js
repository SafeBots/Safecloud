'use strict';

const S=require('./Signed');
const {check}=require('./RemoteBlocks');
const {verify,identifier,pinOf}=require('./DBReplicator');
const {verifyHistory,tip}=require('../Intercloud/ProofLog');
const purpose='safecloud.writer.v1';
const promotion='safecloud.db.promote.v1';
const promotionFields=['activity','tenant','prior','epoch','writer','previous','slot'];
function initial({tenant,owner,writer,activity}) {
    check(S.hex(tenant)&&S.hex(owner)&&S.hex(writer)&&/^sha256:[a-f0-9]{64}$/.test(activity),'Invalid writer policy');
    return {tenant,owner,writer,activity,epoch:1,head:null,slot:0};
}
function reduce(current,event,live=false) {
    check(S.exact(event,['kind','claim']),'Invalid writer event');
    const {kind,claim}=event;
    const {tenant,owner,epoch,writer,head,activity}=current;
    const slot=current.slot+1, previous=head && identifier(head);
    if (kind==='publish') {
        const meta=verify(claim,{tenant,epoch,writer,keyEpoch:claim.stm.keyEpoch,head:identifier(claim)});
        check(meta.previous===previous,'Stale or forked checkpoint');
        if (head) {
            const old=head.stm;
            check(meta.commit>=old.commit && meta.revision>=old.revision && meta.keyEpoch>=old.keyEpoch &&
                (meta.epoch===old.epoch || meta.keyEpoch>old.keyEpoch) &&
                (meta.commit>old.commit || meta.revision>old.revision || meta.keyEpoch>old.keyEpoch),
                'Regressing or repeated checkpoint');
        }
        return {...current,slot,head:structuredClone(claim)};
    }
    check(kind==='promote' && head,'Promotion requires an existing recovery checkpoint');
    const p=S.verify(claim,{sub:promotion,issuer:owner,fields:promotionFields,
        now:live?S.seconds():claim.nbf,maxAge:300});
    check(p.activity===activity && p.tenant===tenant && p.epoch===epoch+1 && p.prior===writer &&
        p.writer!==writer && S.hex(p.writer) && p.previous===previous && p.slot===slot,
        'Stale promotion or mismatched authority');
    return {...current,slot,writer:p.writer,epoch:p.epoch};
}
function replay(policy,events) {
    let state=initial(policy);
    for (const event of events) state=reduce(state,event);
    return state;
}
function makePromotion(state,owner,newWriter) {
    const {tenant,writer,epoch,activity,slot,head}=state;
    check(head && S.publicKey(owner)===state.owner && S.hex(newWriter) && writer!==newWriter,'Invalid promotion');
    return S.sign(owner,promotion,{activity,tenant,prior:writer,epoch:epoch+1,writer:newWriter,
        previous:identifier(head),slot:slot+1});
}
class WriterAuthority {
    constructor(policy,log) {
        check(log.purpose===purpose && log.anchor.activity===policy.activity,'Wrong writer scope');
        this.log=log;
        this.policy=structuredClone(policy);
        this.state=replay(policy,log.values());
    }
    static async inspect({anchor,genesis,policy,entries,expected}) {
        check(expected && policy.activity===anchor.activity,'Independently pinned final head required');
        const {records,status}=await verifyHistory({anchor,genesis,purpose,entries,expected});
        const state=replay(policy,records);
        return {state,tip:tip(status),pin:state.head && pinOf(state.head)};
    }
    pin() {
        this._current();
        check(this.state.head,'No certified database checkpoint');
        return pinOf(this.state.head);
    }
    _current() {
        check(this.log.tip().slot===this.state.slot && !this.busy,'Stale or busy authority');
    }
    assertWriter({tenant,epoch,writer,previous,pending}) {
        this._current();
        const s=this.state, last=s.head && identifier(s.head);
        check(tenant===s.tenant && epoch===s.epoch && writer===s.writer &&
            (previous===last || pending && pending===last),'Stale writer or checkpoint');
        const locked=this.log.pending();
        check(!locked || locked.kind==='publish' && pending===identifier(locked.claim),
            'Pending certified transition fences other writes');
    }
    async publish(claim) {
        this._current();
        if (this.state.head && identifier(claim)===identifier(this.state.head))
            return {tip:this.log.tip(),certificate:this.log.publicProof().at(-1)};
        return this._append({kind:'publish',claim});
    }
    async promote(claim) {
        this._current();
        return this._append({kind:'promote',claim});
    }
    async _append(event) {
        const next=reduce(this.state,event,!this.log.pending());
        this.busy=true;
        try {
            const result=await this.log.append(event);
            if (next.epoch!==this.state.epoch) this.seenUntil=0;
            this.state=next;
            return result;
        } finally { this.busy=false; }
    }
    heartbeat(signer,now=S.seconds()) {
        this._current();
        check(S.publicKey(signer)===this.state.writer,'Not the current writer');
        return S.sign(signer,'safecloud.db.heartbeat.v1',{activity:this.state.activity,epoch:this.state.epoch,
            previous:this.log.tip().previous,nonce:S.randomId()},{nbf:now,exp:now+15});
    }
    observe(claim,now=S.seconds()) {
        this._current();
        const s=S.verify(claim,{sub:'safecloud.db.heartbeat.v1',issuer:this.state.writer,
            fields:['activity','epoch','previous','nonce'],now,maxAge:15});
        check(s.activity===this.state.activity && s.epoch===this.state.epoch && s.previous===this.log.tip().previous &&
            S.hex(s.nonce),'Stale heartbeat');
        this.seenUntil=claim.exp;
    }
    routing({jetEpoch,jetSwarm,otherJet,now=S.seconds()}={}) {
        // Only delivery order may depend on JetEpoch/JetSwarm liveness.
        return {live:this.seenUntil>now,rank:jetEpoch?.myRank()??-1,
            defer:!!(otherJet && jetEpoch?.shouldDefer(otherJet)),swarm:jetSwarm?.stats()??null,
            writer:this.state.writer,epoch:this.state.epoch};
    }
}
module.exports={WriterAuthority,purpose,makePromotion,replay};
