'use strict';
// A private opening journal for one pinned InterActivity. Only a signed
// hiding commitment and the existing Intercloud certificate go to watchers.
// Author authorization is independent of the current application's writer.
const path=require('node:path'),fs=require('node:fs');
const Durable=require('../DB/DurableFile');
const Lock=require('../DB/WriterLock');
const {ProtectedFiles}=require('../DB/ProtectedFiles');
const {exact}=require('../DB/Signed');
const Coordinator=require('./finality-coordinator');
const load=()=>require('../Intercloud').load();
const limit=48*1024*1024;
const clone=v=>structuredClone(v);
function ensure(v,why) { if (!v) throw Error(why); }
function tip(status) {
    const {activity,slot,previous}=status;
    return {activity,slot,previous};
}
function agrees(status,t) {
    return t && status.activity===t.activity && status.slot===t.slot && status.previous===t.previous;
}
function encode(purpose,body) {
    // A literal string preserves the signed nested OCP byte order even
    // when canonical JSON sorts the keys of the outer commitment.
    const data=JSON.stringify(body);
    ensure(typeof data==='string' && Buffer.byteLength(data)<65000,'Opening size limit');
    return JSON.stringify({v:1,purpose,data});
}
function readOpening(K,activity,purpose,pair) {
    const {opening,certificate}=pair;
    const p=certificate?.proposal;
    ensure(p?.kind==='record' && K.verifyOpening(activity,p.record.body.commitment,opening),
        'Unauthenticated private opening');
    const value=JSON.parse(opening.json);
    ensure(exact(value,['v','purpose','data']) && value.v===1 && value.purpose===purpose &&
        typeof value.data==='string','Mismatched commitment purpose');
    return JSON.parse(value.data);
}
async function verifyHistory({anchor,genesis,purpose,entries,expected}) {
    const {Certificates:C,Commitments:K}=await load();
    ensure(Array.isArray(entries) && entries.length<=C.MAX_SLOTS,'Invalid certificate history');
    const verifier=await C.createVerifier(anchor,genesis);
    const records=[];
    for (const pair of entries) {
        ensure(exact(pair,['certificate','opening']),'Malformed proof');
        await verifier.append(pair.certificate);
        records.push(readOpening(K,anchor.activity,purpose,pair));
    }
    const status=verifier.status();
    if (expected) ensure(agrees(status,expected),'Stale or divergent certified history');
    return {status,records,verifier};
}
class ProofLog {
    static async open({dir,key,author,peers,anchor,genesis,purpose,bootstrap=[],expected}) {
        const {Certificates:C,Commitments:K}=await load();
        ensure(/^[a-z][a-z0-9.-]{2,63}$/.test(purpose) && author.publicKey===anchor.authorKey,
            'Wrong application commitment author');
        ensure(!anchor.endorserKey && !anchor.recoveryMembers,
            'Use the recipient/recovery protocol for an endorsed scope');
        Durable.mkdir(dir);
        const unlock=Lock.acquire(dir,{requireOS:true});
        let io;
        try {
            io=new ProtectedFiles(dir,key,'commitments/'+anchor.activity+'/'+purpose);
            const file=path.join(dir,'openings.sdb');
            const identity=C.hash({anchor,genesis,purpose});
            const exists=fs.existsSync(file);
            const state=exists ? JSON.parse(io.read(file,limit)) : {identity,entries:clone(bootstrap),pending:null};
            ensure(state.identity===identity,'Wrong Activity anchor');
            if (!exists && bootstrap.length) ensure(expected,'Imported history needs a trusted head');
            const {verifier,records}=await verifyHistory({anchor,genesis,purpose,entries:state.entries,expected});
            if (state.pending) {
                await verifier.checkProposal(state.pending.proposal);
                readOpening(K,anchor.activity,purpose,{opening:state.pending.opening,certificate:state.pending});
            }
            const log=new ProofLog();
            Object.assign(log,{C,K,dir,author,peers,anchor:clone(anchor),genesis:clone(genesis),purpose,unlock,io,file,
                state,records,verifier});
            if (!exists) log._store(state);
            return log;
        } catch(e) { io?.close();unlock();throw e; }
    }
    _store(state) {
        const bytes=JSON.stringify(state);
        ensure(Buffer.byteLength(bytes)<=limit,'Private history limit');
        try { this.io.atomic(this.file,bytes); }
        catch(cause) { this.broken=true; throw Error('Uncertain opening journal. Reopen before retry.',{cause}); }
        this.state=state;
    }
    _check() { ensure(!this.closed && !this.broken,'Closed commitment journal'); }
    tip() { this._check();return tip(this.verifier.status()); }
    history() { this._check();return clone(this.state.entries); }
    values() { this._check();return clone(this.records); }
    publicProof() { this._check();return this.state.entries.map(e=>clone(e.certificate)); }
    pending() {
        this._check();
        const p=this.state.pending;
        return p ? readOpening(this.K,this.anchor.activity,this.purpose,{opening:p.opening,certificate:p}) : null;
    }
    async append(value) {
        this._check();
        ensure(!this.busy,'Activity already certifying a record');
        this.busy=true;
        try {
            const {C,K,anchor,genesis,author,peers}=this;
            const status=this.verifier.status(), activity=anchor.activity;
            const data=encode(this.purpose,value);
            let pending=this.state.pending;
            if (pending) {
                ensure(encode(this.purpose,this.pending())===data,'Different pending commitment. Retry the durable record.');
                // A voter can miss the previous best-effort commit, even if
                // that checkpoint was certified by a quorum. Re-deliver its
                // public suffix before asking it to vote on this exact retry.
                if (status.slot) await this.catchUp();
            } else {
                const {commitment,opening}=K.commitJSON(activity,data);
                const record=await author.sign({activity,sequence:status.sequence+1,
                    previous:status.projectionHead,commitment});
                const proposal=C.proposal(status,'record',record);
                await this.verifier.checkProposal(proposal);
                pending={proposal,opening};
                this._store({...this.state,pending});
            }
            const x={anchor,genesis,peers,history:this.publicProof(),proposal:pending.proposal};
            const journal=path.join(this.dir,'slot-'+(status.slot+1)+'.sqlite');
            const {certificate,provisional}=await Coordinator.run(x,journal);
            ensure(!provisional,'Provisional payment or endorsement is not final');
            const next=await this.verifier.checkCertificate(certificate);
            const entry={certificate,opening:pending.opening};
            const record=readOpening(K,activity,this.purpose,entry);
            this._store({...this.state,entries:[...this.state.entries,entry],pending:null});
            try { await this.verifier.append(certificate); }
            catch (err) { this.broken=true;throw err; }
            this.records.push(record);
            // A quorum certificate is independently verifiable even when a
            // recipient goes offline between confirmation and dissemination.
            const delivery=await Coordinator.relay({...x,certificate}).catch(()=>[]);
            return {certificate:clone(certificate),tip:tip(next),delivery};
        } finally { this.busy=false; }
    }
    async catchUp(peers=this.peers) {
        this._check();
        if (!this.state.entries.length) return [];
        return Coordinator.syncRecords({anchor:this.anchor,genesis:this.genesis,history:this.publicProof(),peers});
    }
    close() {
        if (this.closed) return;
        ensure(!this.busy,'Commit in progress');
        this.closed=true;this.io.close();this.unlock();
    }
}
module.exports={ProofLog,verifyHistory,tip,agrees};
