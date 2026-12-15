'use strict';
const recoveryCertificate = require('../support/recovery-certificate.cjs');
// Restored Turn 16 full-size controlled pilot regression. Actual independent Jet processes, no test-time clock
// overrides, and the reconstructed source or rebuilt native executable.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),net=require('node:net'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'../..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'sc-rebuilt-network-')),F=require('../../classes/Safecloud/Intercloud/finality-store'),S=require('../../classes/Safecloud/Intercloud/beacon-store');
const {launch}=require('../browser-launcher.cjs');const children=new Set(),keys=[];const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(fn,ms=45000){const end=Date.now()+ms;let error;while(Date.now()<end){try{const v=await fn();if(v)return v}catch(e){error=e}await sleep(250)}throw Error('Timed out '+(error?.message||''))}
async function port(){return new Promise((r,j)=>{const s=net.createServer();s.once('error',j);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p))})})}
async function node(name){const dir=path.join(tmp,name);fs.mkdirSync(path.join(dir,'local'),{recursive:true,mode:0o700});const p=await port();return {dir,port:p,url:'http://127.0.0.1:'+p}}
async function start(n,config){if(config)n.config=config;fs.writeFileSync(path.join(n.dir,'local/app.json'),JSON.stringify({Safecloud:{node:{host:'127.0.0.1',port:n.port},ui:{mode:'jet'},swarm:{enabled:false},storage:{backend:'indexeddb'},apps:{enabled:false},requirePayment:false,intercloud:n.config}}),{mode:0o600});const native=process.env.SAFECLOUD_NATIVE==='1';const p=cp.spawn(native?path.join(root,'dist/native/safecloud-jet'):process.execPath,native?[]:[path.join(root,'bin/jet.js')],{cwd:n.dir,env:{...process.env,SAFECLOUD_DIR:n.dir},stdio:['ignore','pipe','pipe']});n.child=p;n.log='';children.add(n);p.stdout.on('data',b=>n.log+=b);p.stderr.on('data',b=>n.log+=b);await wait(async()=>{const s=await get(n,'/Safecloud/health');return s.signing});}
async function stop(n,signal='SIGTERM'){const p=n.child;if(p&&p.exitCode===null&&p.signalCode===null){const done=new Promise(r=>p.once('exit',r));p.kill(signal);const t=setTimeout(()=>p.kill('SIGKILL'),5000);await done;clearTimeout(t)}children.delete(n)}
async function req(n,route,body,token){const r=await fetch(n.url+route,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(5000)});if(!r.ok)throw Object.assign(Error('HTTP '+r.status+' '+route),{status:r.status});return r.json()}
const get=(n,route)=>req(n,route);const post=(n,route,body,token)=>req(n,route,body,token);
// Restored Turn 11 acceptance: actual independent old, recovery and new Jets.
(async()=>{let browser,author;const signers=[];try{
 const {Certificates:C,Commitments:K}=await require('../../classes/Safecloud/Intercloud').load();
 async function signer(){const seed=crypto.randomBytes(32),s=await C.createSigner(seed);keys.push(seed);signers.push(s);return {seed,s,id:s.id,publicKey:s.publicKey}}
 const group=n=>Promise.all(Array.from({length:n},signer));
 const authority=await signer(),recipient=await signer(),old=await group(4),recovery=await group(4),incoming=await group(4);author=await K.createAuthor();
 const activity=K.newActivityId(),recoveryMembers=C.recoveryRoster(recovery.map(s=>s.publicKey)),recoveryHash=C.hash(recoveryMembers);
 const genesis=await C.issueRoster(authority.s,{activity,epoch:0,previousRoster:null,activationSlot:0,previousHead:null,members:old.map(s=>s.publicKey),endorserKey:recipient.publicKey,recovery:recoveryHash});
 const anchor={activity,authorityKey:authority.publicKey,authorKey:author.publicKey,endorserKey:recipient.publicKey,recoveryMembers,genesisHash:C.hash(genesis)};
 const v=await C.createVerifier(anchor,genesis),history=[],base='/intercloud/finality/'+activity;
 const on=await Promise.all(old.slice(0,3).map((_,i)=>node('old'+i))),rn=await Promise.all(recovery.slice(0,3).map((_,i)=>node('recovery'+i))),nn=await Promise.all(incoming.map((_,i)=>node('new'+i)));
 async function provision(n,s,peers=[]){fs.writeFileSync(F.seedFile(n.dir),s.seed,{mode:0o600});const config={enabled:true,activities:[{anchor,genesis}],gossipPeers:peers};await F.initialize(n.dir,config);n.token=F.readToken(n.dir);await start(n,{finality:config});await wait(async()=>(await get(n,'/intercloud/finality')).state==='running')}
 async function restart(n,peers){await start(n,{finality:{...n.config.finality,gossipPeers:peers}});await wait(async()=>(await get(n,'/intercloud/finality')).state==='running')}
 const call=(n,phase,body)=>post(n,base+'/'+phase,body,n.token);
 const status=n=>get(n,base);
 async function catchup(ns){for(const n of ns)for(const cert of history)await wait(()=>call(n,'commit',cert));}
 async function record(value){const st=v.status();return author.sign({activity,sequence:st.sequence+1,previous:st.projectionHead,commitment:K.commitJSON(activity,JSON.stringify(value)).commitment})}
 async function raw(ns,p){const prepare=C.prepareCertificate(await Promise.all(ns.slice(0,3).map(n=>wait(()=>call(n,'prepare',p)))));if(p.kind==='record'){
   const endorsement=await C.endorse(recipient.s,v,p,prepare);await assert.rejects(call(ns[0],'confirm',{proposal:p,prepare}),e=>e.status===409);await assert.rejects(call(ns[0],'endorse',{proposal:p,prepare,endorsement:{...endorsement,signature:'00'}}),e=>e.status===409);
   for(const n of ns.slice(0,3))await wait(()=>call(n,'endorse',{proposal:p,prepare,endorsement}));
   const votes=(await Promise.all(ns.slice(0,3).map(n=>wait(()=>get(n,base+'/knowledge'))))).flatMap(k=>k.votes);const unique=[...new Map(votes.map(x=>[x.body.signer,x])).values()];const c=C.finalCertificate(p,prepare,unique,endorsement);await v.checkRecoveryDecision({kind:'publish',certificate:c});return c;
  }
  const votes=await Promise.all(ns.slice(0,3).map(n=>wait(()=>call(n,'confirm',{proposal:p,prepare}))));const c=C.finalCertificate(p,prepare,votes);await v.checkRecoveryDecision({kind:'publish',certificate:c});return c;
 }
 async function shuffle(){const st=v.status(),pool=await C.issueEpochPool(authority.s,st.epoch+1,incoming.map(s=>s.publicKey));return C.issueShuffledRoster(authority.s,{activity,epoch:st.epoch+1,previousRoster:C.rosterId(st.roster),activationSlot:st.slot+1,previousHead:st.previous,endorserKey:recipient.publicKey,recovery:recoveryHash},pool,4)}
 async function accept(cert){await v.append(cert);history.push(cert);return cert}
 await Promise.all(on.map((n,i)=>provision(n,old[i])));await Promise.all(rn.map((n,i)=>provision(n,recovery[i])));
 const first=C.proposal(v.status(),'record',await record('first')),raw1=await raw(on,first);await assert.rejects(v.checkCertificate(raw1));
 for(const n of rn){await wait(()=>call(n,'publish',raw1));const st=await wait(()=>status(n));assert.equal(st.slot,0);assert.equal(st.recoveryAcknowledgements,1);await assert.rejects(call(n,'seal',C.sealProposal(v.status(),await shuffle(),[first.record])),e=>e.status===409)}
 await Promise.all([...on,...rn].map(n=>stop(n,'SIGKILL')));await Promise.all(rn.map(n=>restart(n,rn.filter(x=>x!==n).map(x=>x.url))));
 await accept(await wait(()=>get(rn[0],base+'/certificates/1'),60000));assert.equal(v.status().sequence,1);await Promise.all(rn.map(n=>wait(async()=>(await status(n)).slot===1)));console.log('PASS hidden publication recovered from three isolated durable votes after all old watchers and recovery witnesses killed');
 await Promise.all(rn.map(n=>stop(n)));await Promise.all(on.map(n=>restart(n,[])));await catchup(on);
 const a=await record('pending-a'),b=await record('pending-b'),pa=C.proposal(v.status(),'record',a),pb=C.proposal(v.status(),'record',b),raw2=await raw(on,pa);
 await Promise.all(on.map(n=>stop(n,'SIGKILL')));await Promise.all(rn.map(n=>restart(n,[])));
 for(const n of rn.slice(0,2)){await wait(()=>call(n,'observe',pa));await wait(()=>call(n,'observe',pb));}
 const roster=await shuffle(),seal=C.sealProposal(v.status(),roster,[a,b]);await assert.rejects(call(rn[0],'seal',C.sealProposal(v.status(),roster,[a])),e=>e.status===409);
 for(const n of rn.slice(0,2)){await wait(()=>call(n,'seal',seal));assert.equal((await wait(()=>status(n))).slot,1);await assert.rejects(call(n,'publish',raw2),e=>e.status===409);await assert.rejects(call(n,'seal',C.sealProposal(v.status(),await shuffle(),[a,b])),e=>e.status===409)}
 await stop(rn[0],'SIGKILL');await restart(rn[0],[]);await assert.rejects(call(rn[0],'publish',raw2),e=>e.status===409);await wait(()=>call(rn[2],'seal',seal));
 await Promise.all(rn.map(n=>stop(n)));await Promise.all(rn.map(n=>restart(n,rn.filter(x=>x!==n).map(x=>x.url))));await accept(await wait(()=>get(rn[0],base+'/certificates/2'),60000));assert.equal(v.status().epoch,1);assert.equal(v.status().sequence,1);assert.equal(v.status().carried.length,2);await assert.rejects(v.checkCertificate(raw2));console.log('PASS omitted conflict rejected; two seals insufficient; competing publication/shuffle rejected; seal survives restart and carries both commitments');
 await Promise.all(nn.map((n,i)=>provision(n,incoming[i],rn.map(x=>x.url))));await catchup(nn);
 const reject=C.proposal(v.status(),'reject',C.conflictPair(a,b)),raw3=await raw(nn,reject);
 await accept(await recoveryCertificate({nodes:rn,base,verifier:v,get,post,wait},'publish',raw3));
 assert.equal(v.status().sequence,1);assert.equal(v.status().carried.length,0);await catchup(nn);for(const r of [a,b])await assert.rejects(v.checkProposal(C.proposal(v.status(),'record',r)));
 const p=C.proposal(v.status(),'record',await record('after recovery')),raw4=await raw(nn,p);
 await accept(await recoveryCertificate({nodes:rn,base,verifier:v,get,post,wait},'publish',raw4,{delayLast:true}));
 await catchup(nn);assert.equal(v.status().sequence,2);
 await restart(on[0],[]);await catchup([on[0]]);assert.equal((await wait(()=>status(on[0]))).canVote,false);await assert.rejects(call(on[0],'prepare',C.proposal(v.status(),'record',await record('removed'))),e=>e.status===409);
 await stop(nn[0],'SIGKILL');await restart(nn[0],rn.map(x=>x.url));assert.equal((await wait(()=>status(nn[0]))).previous,v.status().previous);
 browser=await launch();const page=await browser.newPage();await page.goto(rn[0].url+'/Drop');await page.addScriptTag({url:rn[0].url+'/Safecloud/player/js/intercloud-runtime.generated.js'});const verified=await page.evaluate(async({anchor,genesis,history})=>{const C=SafecloudIntercloud.Certificates;const v=await C.verifyChain(anchor,genesis,history);const bad=structuredClone(history);bad[1].seal[0].signature='00';let rejected=false;try{await C.verifyChain(anchor,genesis,bad)}catch(_){rejected=true}return {epoch:v.epoch,sequence:v.sequence,previous:v.previous,rejected}},{anchor,genesis,history});assert.deepEqual(verified,{epoch:1,sequence:2,previous:v.status().previous,rejected:true});console.log('PASS four incoming watchers reject carried conflict, finalize new record, removed watcher rejected, Chromium verifies complete chain');
 }catch(e){for(const n of children)console.error(n.dir,n.log?.slice(-1000));throw e}finally{author?.close();for(const s of signers)s.close();for(const k of keys)k.fill(0);if(browser)await browser.close();await Promise.all([...children].map(n=>stop(n)));fs.rmSync(tmp,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
