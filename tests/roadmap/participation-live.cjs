'use strict';
const assert=require('node:assert/strict'),crypto=require('node:crypto'),path=require('node:path'),fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const {cluster,native,until}=require('../support/cluster.cjs'),{voters}=require('../support/voters.cjs');
const {ProofLog}=require('../../classes/Safecloud/Intercloud/ProofLog');
const {participation,observations}=require('../../classes/Safecloud/Intercloud/Participation');
(async()=>{
    const c=cluster('sc5-watchers-'),{Pilot:P}=await require('../../classes/Safecloud/Intercloud').load();
    const observer=await P.createPilot();
    let v,log;
    try {
        v=await voters(c,{intercloud:{enabled:true,peers:[{publicKey:observer.publicKey}]}});
        const {nodes,anchor,genesis,peers,author}=v;
        const node=nodes[0];
        const state=await until(async()=>{
            const data=await (await fetch(node.url+'/intercloud')).json();
            return data.state==='running'&&data;
        });
        for(let i=0;i<2;i++) {
            const o=await observer.observe(P.nonce(),state.identity,state.boot);
            const response=await fetch(node.url+'/intercloud/observation',{
                method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(o)});
            assert.equal(response.status,200);
            assert.ok(await P.verifyObservation(await response.json(),state.publicKey,o.challenge,observer.id,state.boot));
        }
        const pins=[observer.publicKey,state.publicKey];
        const read=()=>JSON.parse(fs.readFileSync(path.join(node.cwd,'local/intercloud-evidence.json')));
        const window={peer:observer.id,observer:state.identity,entries:read().windows[observer.id]};
        const windows=[window,window];
        const sample=await observations({pins,windows});
        assert.equal(sample.unique,2);
        const invalid=structuredClone(window);invalid.entries[1].receipt.body.previous=null;
        await assert.rejects(observations({pins,windows:[invalid]}));
        log=await ProofLog.open({anchor,genesis,author,peers,dir:path.join(c.dir,'private'),
            purpose:'safecloud.count.v1',key:crypto.randomBytes(32)});
        await log.append({data:'no private fee data sent to voters'});
        await v.stop(3);
        await log.append({data:'second private payload'});
        const expected=log.tip();
        const certificates=[];
        for(let n=1;n<=2;n++) {
            const r=await fetch(node.url+'/intercloud/finality/'+anchor.activity+'/certificates/'+n);
            assert.ok(r.ok);certificates.push(await r.json());
        }
        assert.equal(JSON.stringify(certificates).includes('private'),false);
        const args={anchor,genesis,expected,certificates};
        const report=await participation(args);
        assert.equal(report.totals.assigned,8);
        assert.equal(report.totals.prepared,7);
        assert.equal(report.totals.confirmed,7);
        assert.equal(report.members[peers[3].id].confirmed,1);
        assert.equal(report.accounting.forfeitures,null);
        assert.ok(report.certificateBytes>=report.totals.voteBytes);
        await assert.rejects(participation({...args,certificates:[certificates[0],certificates[0]]}));
        const corrupt=structuredClone(certificates);
        corrupt[0].confirmations[0].body.signer=peers[3].id+'0';
        await assert.rejects(participation({...args,certificates:corrupt}));
        await assert.rejects(participation({...args,expected:{...expected,previous:null}}));
        await v.start(3);
        const repair=await log.catchUp();
        assert.equal(repair.length,2);
        assert.ok(repair[0].every(x=>x.skipped&&!x.delivered));
        assert.deepEqual(repair[1].filter(x=>x.delivered).map(x=>x.id),[peers[3].id]);
        const again=await log.catchUp();
        assert.ok(again.flat().every(x=>x.skipped&&!x.delivered));
        assert.deepEqual(log.tip(),expected);
        const current=await (await fetch(peers[3].url+'/intercloud/finality/'+anchor.activity)).json();
        assert.equal(current.slot,2);
        assert.equal(current.previous,expected.previous);
        assert.deepEqual((await participation(args)).totals,report.totals);
        const files=['trusted','proof'].map(name=>path.join(c.dir,name+'.json'));
        fs.writeFileSync(files[0],JSON.stringify({anchor,genesis,expected,pins}));
        fs.writeFileSync(files[1],JSON.stringify({certificates,windows}));
        const independent=JSON.parse(execFileSync(process.execPath,['bin/watcher-report.js',...files]));
        assert.deepEqual(independent,{...report,observations:sample});
        console.log(JSON.stringify({native,processes:4,slots:expected.slot,...report.totals,observations:sample.unique,
            certificateBytes:report.certificateBytes,retainedBytes:sample.retainedBytes,accounting:report.accounting}));
    } finally {log?.close();observer.close();v?.close();await c.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
