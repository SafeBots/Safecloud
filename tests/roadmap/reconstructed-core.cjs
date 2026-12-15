'use strict';
// Reconstructed regression, not the original Turn 16 network test.
// Disposable in-memory keys; low-level helpers intentionally bypass the live
// scheduling and durable custody service. No network listener is started.
const assert = require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),{DatabaseSync}=require('node:sqlite');
const base='../../classes/Safecloud/';
const R={loadIntercloud:()=>require(base+'Intercloud').load(),...Object.fromEntries(Object.entries({finalityStore:'Intercloud/finality-store',beaconStore:'Intercloud/beacon-store',secureStore:'Streams/SecureStore',secureService:'Streams/SecureService',identity:'Identity/Service',evidence:'Intercloud/evidence',finalityService:'Intercloud/finality-service',beaconService:'Intercloud/beacon-service'}).map(([k,v])=>[k,()=>require(base+v)]))};
(async () => {
  const I = await R.loadIntercloud(), C = I.Certificates, B = I.ReplicatedBeacon, K = I.Commitments;
  const all = [], kems = [];
  const seeds=new Map(); const signer = async () => { const seed=crypto.randomBytes(32),s = await C.createSigner(seed); seeds.set(s.id,seed); all.push(s); return s; };
  const group = async n => (await Promise.all(Array.from({length:n}, signer))).sort((a,b)=>a.id.localeCompare(b.id));
  const members = g => g.map(({id,publicKey})=>({id,publicKey}));
  const sortVotes = vs => vs.sort((a,b)=>a.body.signer.localeCompare(b.body.signer));
  let author;
  try {
    for (const name of ['finalityStore','beaconStore','secureStore','secureService','identity','evidence','finalityService','beaconService']) assert.ok(Object.keys(R[name]()).length, name);
    console.log('PASS recovered runtime module loading');
    author = await K.createAuthor();
    const authority=await signer(), recipient=await signer(), recovery=await group(4), old=await group(4), activity=K.newActivityId();
    const now=Date.now();
    async function context(epoch,previousSeed,freezeAt) {
      const custody=await group(4), dealers=await group(2), watchers=await group(4);
      const keys=custody.map(()=>B.custodyKey()); kems.push(...keys);
      const c={network:'recovery-test',epoch,previousSeed,freezeAt,revealAt:freezeAt+1000,faults:1,churn:0,dealerFaults:0,custodians:custody.map((s,i)=>({...members([s])[0],kemKey:keys[i].publicKey})),dealers:dealers.map(s=>s.publicKey),watchers:members(watchers)};
      return {c,custody,dealers,watchers,keys};
    }
    async function transcript(x) {
      const {c,custody,dealers,keys}=x, entries=[], alternateEntries=[], vals=[];
      for(const d of dealers) {
        const deal=await B.deal(c,d); const v=custody.map((s,i)=>B.receive(c,deal.commitment,deal.packets[i],keys[i].secretKey,s.id)); vals.push(v);
        const receipts=await Promise.all(custody.map(s=>B.receipt(c,deal.commitment,s))); entries.push({deal:deal.commitment,receipts:receipts.slice(0,3)}); alternateEntries.push({deal:deal.commitment,receipts:receipts.slice(1)});
      }
      const certificate={entries,votes:await Promise.all(custody.slice(0,3).map(s=>B.vote(c,entries,s)))};
      const altCertificate={entries:alternateEntries,votes:await Promise.all(custody.slice(1).map(s=>B.vote(c,alternateEntries,s)))};
      const reveals=await Promise.all(entries.flatMap((e,j)=>custody.slice(0,2).map((s,i)=>B.reveal(c,certificate,e.deal,s,vals[j][i]))));
      const alt=await Promise.all(entries.flatMap((e,j)=>custody.slice(2).map((s,i)=>B.reveal(c,altCertificate,e.deal,s,vals[j][i+2]))));
      const id=B.context(c).id, seed=B.derive(c,certificate,reveals,id);
      assert.equal(B.derive(c,altCertificate,alt,id),seed);
      assert.throws(()=>B.derive(c,certificate,[],id));
      return [{context:c,certificate,reveals,seed},{context:c,certificate:altCertificate,reveals:alt,seed}];
    }
    const first=await context(2,'11'.repeat(32),now+60000);
    const recoveryMembers=C.recoveryRoster(recovery.map(s=>s.publicKey));
    const {genesis,policy}=await C.issueBeaconGenesis(authority,{activity,members:old.map(s=>s.publicKey),endorserKey:recipient.publicKey,recovery:C.hash(recoveryMembers)},first.c,4,true);
    const anchor={activity,authorityKey:authority.publicKey,authorKey:author.publicKey,endorserKey:recipient.publicKey,recoveryMembers,genesisHash:C.hash(genesis),beaconPolicy:policy};
    const v=await C.createVerifier(anchor,genesis), chain=[];
    async function seal(x,votes,alternateVotes=votes) {
      const [t,alt]=await transcript(x), status=v.status();
      const a=C.beaconRoster(status,policy,t,votes), b=C.beaconRoster(status,policy,alt,alternateVotes);
      assert.equal(C.rosterId(a),C.rosterId(b));
      const p=C.sealProposal(status,a), p2=C.sealProposal(status,b);
      assert.equal(C.proposalId(p),C.proposalId(p2));
      const d={kind:'seal',proposal:p};
      const signatures=await Promise.all(recovery.slice(0,3).map(s=>C.signRecovery(s,d)));
      const cert=C.recoveryCertificate({kind:'seal',proposal:p2},signatures);
      const bad=structuredClone(cert); bad.proposal.nextRoster.body.beacon.reveals=[];
      assert.equal(C.proposalId(bad.proposal),C.proposalId(p));
      await assert.rejects(v.checkCertificate(bad));
      await v.append(cert); chain.push(cert);
      assert.equal(v.status().roster.body.seed,t.seed);
    }
    await seal(first,undefined); assert.equal(v.status().epoch,1); console.log('PASS first beacon-derived seal, disjoint reconstruction proofs and invalid-proof rejection');
    const second=await context(3,v.status().roster.body.seed,now+120000);
    const allVotes=sortVotes(await Promise.all(recovery.map(s=>C.signContext(s,anchor,v.status().roster,second.c))));const votes=allVotes.slice(0,3),altVotes=allVotes.slice(1);
    assert.equal(await C.verifyContextCertificate(anchor,v.status().roster,second.c,votes),B.context(second.c).id);
    await assert.rejects(C.verifyContextCertificate(anchor,v.status().roster,second.c,votes.slice(0,2)));
    // Restore the original durable context rollback gate, not just signature checks.
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-context-rollback-')),F=R.finalityStore(),cfg={enabled:true,activities:[{anchor,genesis}]};let opened,db;
    try{fs.mkdirSync(path.join(dir,'local'),{mode:0o700});fs.writeFileSync(F.seedFile(dir),seeds.get(recovery[0].id),{mode:0o600});await F.initialize(dir,cfg);opened=await F.open(dir,cfg);let store=opened.scopes.get(activity);await store.commit(chain[0]);db=new DatabaseSync(F.fileFor(dir,activity));db.exec("CREATE TRIGGER fail_context BEFORE INSERT ON contexts BEGIN SELECT RAISE(ABORT,'fixture rollback'); END");await assert.rejects(store.certifyContext(second.c),/fixture rollback/);assert.equal(db.prepare('SELECT count(*) AS n FROM contexts').get().n,0);db.exec('DROP TRIGGER fail_context');const saved=await store.certifyContext(second.c);assert.equal(await C.verifyContextVote(anchor,v.status().roster,second.c,saved),recovery[0].id);opened.close();opened=await F.open(dir,cfg);store=opened.scopes.get(activity);assert.deepEqual(await store.certifyContext(second.c),saved);await assert.rejects(store.certifyContext({...second.c,freezeAt:second.c.freezeAt+1}),/locked/);console.log('PASS context SQLite rollback, exact retry, restart and competing lock');}finally{db?.close();opened?.close();fs.rmSync(dir,{recursive:true,force:true})}
    await seal(second,votes,altVotes); assert.equal(v.status().epoch,2); console.log('PASS certified future context and second beacon-derived seal');
    const hidden=K.commitJSON(activity,JSON.stringify({fixture:'private'}));
    assert.ok(K.verifyOpening(activity,hidden.commitment,hidden.opening));
    const record=await author.sign({activity,sequence:1,previous:null,commitment:hidden.commitment});
    const p=C.proposal(v.status(),'record',record), incoming=second.watchers.filter(s=>v.status().roster.body.members.some(m=>m.id===s.id)).slice(0,3);
    const prep=C.prepareCertificate(await Promise.all(incoming.map(s=>C.signVote(s,p,'prepare'))));
    const endorsement=await C.endorse(recipient,v,p,prep), digest=await v.checkEndorsement(p,prep,endorsement);
    const raw=C.finalCertificate(p,prep,await Promise.all(incoming.map(s=>C.signVote(s,p,'confirm',digest))),endorsement);
    await assert.rejects(v.checkCertificate(raw));
    const decision={kind:'publish',certificate:raw};
    const final=C.recoveryCertificate(decision,await Promise.all(recovery.slice(0,3).map(s=>C.signRecovery(s,decision))));
    await v.append(final); chain.push(final);
    const verified=await C.verifyChain(anchor,genesis,chain);
    assert.equal(verified.epoch,2); assert.equal(verified.sequence,1); assert.equal(verified.previous,v.status().previous);
    console.log('PASS incoming swarm recipient-endorsed finality and independent history verification');
    console.log('RECONSTRUCTED SOURCE CORE CHECKS PASSED (in-process)');
  } finally {author?.close(); for(const s of all)s.close(); for(const seed of seeds.values())seed.fill(0); for(const k of kems)k.secretKey.fill(0);}
})().catch(e=>{console.error(e);process.exitCode=1});
