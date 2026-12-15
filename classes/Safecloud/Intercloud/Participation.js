'use strict';
// Count only votes included in independently verified, pinned certificates.
// A vote missing from a certificate is not evidence that a peer misbehaved.
const {check,exact}=require('../Activities/Values');
const {verifyWindow}=require('./evidence');
const load=()=>require('../Intercloud').load();
const measure=value=>Buffer.byteLength(JSON.stringify(value));
const count=()=>({assigned:0,prepared:0,confirmed:0,recoveryAssigned:0,published:0,sealed:0,voteBytes:0});

async function participation({anchor,genesis,expected,certificates}) {
    const {Certificates:C}=await load();
    check(Array.isArray(certificates) && certificates.length<=C.MAX_SLOTS &&
        exact(expected,['activity','slot','previous']) && expected.activity===anchor.activity &&
        expected.slot===certificates.length,'An independently pinned watcher scope and tip are required');
    const verifier=await C.createVerifier(anchor,genesis);
    const totals=count(),members=new Map(),epochs=new Set();
    const member=id=>{
        if(!members.has(id))members.set(id,count());
        return members.get(id);
    };
    const inc=(id,field,amount=1)=>{member(id)[field]+=amount;totals[field]+=amount;};
    let certificateBytes=0;
    for(const cert of certificates) {
        const before=verifier.status();
        await verifier.append(cert);
        const roster=before.roster.body;
        epochs.add(roster.epoch);
        certificateBytes+=measure(cert);
        if(!cert.seal)for(const m of roster.members)inc(m.id,'assigned');
        for(const m of anchor.recoveryMembers||[])inc(m.id,'recoveryAssigned');
        for(const [field,votes] of [['prepared',cert.prepare?.votes],['confirmed',cert.confirmations],
            ['published',cert.publication],['sealed',cert.seal]]) {
            for(const vote of votes||[]) {
                inc(vote.body.signer,field);
                inc(vote.body.signer,'voteBytes',measure(vote));
            }
        }
    }
    const {slot,previous}=verifier.status();
    check(slot===expected.slot&&previous===expected.previous,'Wrong certified watcher head');
    return {scope:{activity:anchor.activity,slot,previous},epochs:[...epochs],certificateBytes,totals,
        members:Object.fromEntries([...members].sort(([a],[b])=>a.localeCompare(b))),
        accounting:{watcherFees:null,stake:null,forfeitures:null,infrastructurePayments:null}};
}

// Deduplicate repeated relay windows by signed evidence digest. This is a
// bounded retained sample and can include overlapping windows.
async function observations({pins,windows}) {
    const {Pilot:P}=await load();
    check(Array.isArray(pins)&&pins.length<=64&&Array.isArray(windows)&&windows.length<=64);
    const keys=new Map(pins.map(key=>[P.pin(key).id,key]));
    const seen=new Set(),receivers=new Map(),sources=new Map();
    let retainedBytes=0;
    for(const w of windows) {
        check(exact(w,['peer','observer','entries'])&&w.peer!==w.observer&&keys.has(w.observer)&&keys.has(w.peer)&&
            await verifyWindow(P,w.entries,keys.get(w.peer),keys.get(w.observer)),'Unverified watcher receipt window');
        for(const row of w.entries) {
            const key=P.evidenceHash(row.observation);
            if(seen.has(key))continue;
            seen.add(key);retainedBytes+=measure(row);
            receivers.set(w.observer,(receivers.get(w.observer)||0)+1);
            sources.set(w.peer,(sources.get(w.peer)||0)+1);
        }
    }
    return {unique:seen.size,retainedBytes,received:Object.fromEntries(receivers),observed:Object.fromEntries(sources)};
}

// Classification is local policy pinned independently of the claimant.
// Never infer a payout from participation, uptime, a quote or a signature.
async function payments({provider,categories,records}) {
    const C=require('../Activities/Compute'),P=require('../Activities/Policy');
    check(categories instanceof Map && Array.isArray(records)&&records.length<=1024);
    const seen=new Set(),totals=new Map();
    for(const {policy,request,payment} of records) {
        const category=categories.get(P.audience(policy));
        check(['watcherFees','infrastructurePayments','computeFees'].includes(category),'Unassigned settlement category');
        const {chainId,token,recipient}=policy.billing;
        const id=[chainId,payment.transaction,payment.index].join('/');
        check(!seen.has(id),'Duplicate settlement leg');
        const receipt=await C.verifyOnChain(provider,policy,request,payment);
        seen.add(id);
        const k=[category,chainId,token,recipient].join('/');
        if(!totals.has(k))totals.set(k,{category,chainId,token,recipient,legs:0,amount:'0'});
        const row=totals.get(k);row.legs++;row.amount=String(BigInt(row.amount)+BigInt(receipt.amount));
    }
    return {settled:[...totals.values()],stake:null,forfeitures:null};
}
module.exports={participation,observations,payments};
