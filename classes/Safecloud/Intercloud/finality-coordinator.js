'use strict';
// Reconstructed from Turns 8, 10, 11 and 16 documentation. The coordinator
// is not a signer; it collects and verifies pinned votes. No timeout unlock.
const fs=require('node:fs'),{DatabaseSync}=require('node:sqlite'),S=require('./finality-store');
const load=()=>require('../Intercloud').load();
function peers(input,members){if(!Array.isArray(input)||input.length>16)throw Error('Invalid peers');const seen=new Set(),urls=new Set();return input.map(p=>{const u=new URL(p.url);if(!p.id||seen.has(p.id)||urls.has(u.origin)||u.protocol!=='http:'||!['127.0.0.1','[::1]'].includes(u.hostname)||!u.port||u.pathname!=='/'||u.username||u.password||u.search||u.hash||typeof p.tokenFile!=='string')throw Error('Invalid pinned peer');seen.add(p.id);urls.add(u.origin);return {...p,url:u.origin}}).filter(p=>members.some(m=>m.id===p.id))}
async function request(P,p,activity,phase,body){const token=S.readControlToken(p.tokenFile);return P.readWire(await fetch(p.url+'/intercloud/finality/'+activity+'/'+phase,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(5000)}),512*1024)}
async function collect(ps,fn){const out=await Promise.allSettled(ps.map(fn));return out.filter(x=>x.status==='fulfilled').map(x=>x.value)}
async function setup(x){const I=await load(),C=I.Certificates,P=I.Pilot,v=await C.createVerifier(x.anchor,x.genesis,x.history);return {C,P,v,status:v.status()}}
function journal(file,identity){if(typeof file!=='string'||!file)throw Error('Journal required');if(!fs.existsSync(file))fs.closeSync(fs.openSync(file,'wx',0o600));const st=fs.lstatSync(file);if(!st.isFile()||st.mode&63)throw Error('Private journal required');const db=new DatabaseSync(file);try{db.exec('PRAGMA busy_timeout=0; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF; CREATE TABLE IF NOT EXISTS journal(id INTEGER PRIMARY KEY CHECK(id=1), identity TEXT NOT NULL, prepare TEXT, certificate TEXT); BEGIN IMMEDIATE;');const r=db.prepare('SELECT * FROM journal WHERE id=1').get();if(r&&r.identity!==identity)throw Error('Different proposal or anchor locked');if(!r)db.prepare('INSERT INTO journal(id,identity) VALUES(1,?)').run(identity);db.exec('COMMIT');return db}catch(e){db.close();throw e}}
async function run(x,file,prepareOnly=false){const {C,P,v,status}=await setup(x),p=x.proposal;await v.checkProposal(p);if(!prepareOnly&&x.anchor.endorserKey&&p.kind==='record')throw Error('Use recipient endorsement workflow');const ps=peers(x.peers,status.roster.body.members),q=C.quorum(status.roster.body.members.length),db=journal(file,C.hash({anchor:x.anchor,genesis:x.genesis,history:x.history,proposal:p}));try{let r=db.prepare('SELECT * FROM journal WHERE id=1').get(),prepare=r.prepare&&JSON.parse(r.prepare);if(!prepare){const votes=await collect(ps,async peer=>{const vote=await request(P,peer,x.anchor.activity,'prepare',p);if(await v.checkVote(vote,p,'prepare')!==peer.id)throw Error('Wrong signer');return vote});if(votes.length<q)throw Error('Insufficient prepare quorum');const proposed=C.prepareCertificate(votes);await v.checkPrepare(p,proposed);db.prepare('UPDATE journal SET prepare=? WHERE id=1 AND prepare IS NULL').run(JSON.stringify(proposed));prepare=JSON.parse(db.prepare('SELECT prepare FROM journal WHERE id=1').get().prepare)}const digest=await v.checkPrepare(p,prepare);if(prepareOnly)return {prepare};r=db.prepare('SELECT * FROM journal WHERE id=1').get();let certificate=r.certificate&&JSON.parse(r.certificate);const verify=async c=>x.anchor.recoveryMembers?await v.checkRecoveryDecision({kind:'publish',certificate:c}):await v.checkCertificate(c);if(!certificate){const votes=await collect(ps,async peer=>{const vote=await request(P,peer,x.anchor.activity,'confirm',{proposal:p,prepare});if(await v.checkVote(vote,p,'confirm',digest)!==peer.id)throw Error('Wrong signer');return vote});if(votes.length<q)throw Error('Insufficient confirm quorum');const c=C.finalCertificate(p,prepare,votes);await verify(c);db.prepare('UPDATE journal SET certificate=? WHERE id=1 AND certificate IS NULL').run(JSON.stringify(c));certificate=JSON.parse(db.prepare('SELECT certificate FROM journal WHERE id=1').get().certificate)}await verify(certificate);return {prepare,certificate,...x.anchor.recoveryMembers?{provisional:true}:{}}}finally{db.close()}}
async function certifyContext(x){const {C,P,v,status}=await setup(x),ps=peers(x.peers,x.anchor.recoveryMembers||[]);const votes=await collect(ps,async p=>{const vote=await request(P,p,x.anchor.activity,'context',x.context);if(await C.verifyContextVote(x.anchor,status.roster,x.context,vote)!==p.id)throw Error('Wrong signer');return vote});votes.sort((a,b)=>a.body.signer.localeCompare(b.body.signer));await C.verifyContextCertificate(x.anchor,status.roster,x.context,votes);return {anchor:x.anchor,genesis:x.genesis,history:x.history,votes}}
async function submitRecovery(x,kind){const {P,v}=await setup(x),d=kind==='seal'?{kind,proposal:x.proposal}:{kind:'publish',certificate:x.certificate};await v.checkRecoveryDecision(d);const ps=peers(x.peers,x.anchor.recoveryMembers||[]);return Promise.all(ps.map(async p=>({id:p.id,delivered:await request(P,p,x.anchor.activity,kind,kind==='seal'?x.proposal:x.certificate).then(()=>true,()=>false)})))}
async function relay(x){const {P,v,status}=await setup(x);await v.checkCertificate(x.certificate);const ps=peers(x.peers,[...status.roster.body.members,...(x.anchor.recoveryMembers||[]),...(x.certificate.proposal.nextRoster?.body.members||[])]);return Promise.all(ps.map(async p=>({id:p.id,delivered:await request(P,p,x.anchor.activity,'commit',x.certificate).then(()=>true,()=>false)})))}
// Replay already-certified records for a fixed ProofLog roster. Status is
// only a delivery hint. The sending and receiving verifiers both check the
// certificates. A status response never moves a head or counts as a vote.
async function syncRecords(x) {
    const {P,status}=await setup(x);
    if (x.anchor.recoveryMembers || x.anchor.endorserKey ||
        x.history.some(c=>c.proposal.kind!=='record')) throw Error('Expected a fixed record scope');
    const ps=peers(x.peers,status.roster.body.members);
    const results=x.history.map(()=>ps.map(p=>({id:p.id,delivered:false})));
    const head=slot=>slot===status.slot ? status.previous : x.history[slot].proposal.previous;
    await Promise.all(ps.map(async(p,index)=>{
        try {
            const r=await fetch(p.url+'/intercloud/finality/'+x.anchor.activity,{
                redirect:'error',signal:AbortSignal.timeout(5000),cache:'no-store'
            });
            const s=await P.readWire(r,512*1024);
            if (s.activity!==status.activity || s.signer!==p.id || s.state!=='running' ||
                !Number.isSafeInteger(s.slot) || s.slot<0 || s.slot>status.slot ||
                s.previous!==head(s.slot)) return;
            for (let i=0;i<s.slot;i++) results[i][index].skipped=true;
            for (let i=s.slot;i<status.slot;i++) {
                // The service also needs request capacity for the next vote.
                if (i>s.slot && (i-s.slot)%10===0) await new Promise(resolve=>setTimeout(resolve,1050));
                const receipt=await request(P,p,status.activity,'commit',x.history[i]);
                if (receipt?.activity!==status.activity || receipt.slot!==i+1 ||
                    receipt.previous!==head(i+1)) return;
                results[i][index].delivered=true;
            }
        } catch (_) {
            // A lost commit reply is ambiguous. A later retry asks for the
            // head again. One unavailable peer must not veto a quorum.
        }
    }));
    return results;
}
module.exports={run,certifyContext,submitRecovery,relay,syncRecords};
