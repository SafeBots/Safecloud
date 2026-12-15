'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {Ledger,signer,report,valid,enabled,FRESH}=require('../../classes/Safecloud/NetworkStats');
const now=Date.parse('2026-12-11T12:00:00Z'), day=86400000;
const key=()=>signer(crypto.randomBytes(32));
const sample=(k,t,drops=2,clients=3)=>report(k,t,{drops,capacityBytes:10*2**30,storedBytes:2*2**30,clients});
test('signed merge, dedup, deterministic latest, history and freshness',()=>{
 const a=key(),b=key(),x=new Ledger(),y=new Ledger(),rows=[sample(a,now-day),sample(a,now-1000),sample(a,now-2000,8),sample(b,now,4,2)];
 for(const r of rows)x.merge(r,now);for(const r of rows.slice().reverse())y.merge(r,now);assert.deepEqual(x.view(now),y.view(now));assert.equal(x.merge(rows[1],now),false);
 const v=x.view(now);assert.equal(v.current.jets,2);assert.equal(v.current.drops,6);assert.equal(v.current.availableMiB,16384);assert.equal(v.current.clientAccounts,5);assert.equal(v.current.uniqueClients,null);assert.equal(v.current.averageAvailableMiBPerAccount,16384/5);assert.equal(v.history.length,2);assert.equal(x.view(now+FRESH+1).current,null);assert.equal(x.view(now+31*day).history.length,0);
});
test('reject tampered, foreign, expired, future, extra data; missing client coverage is unknown',()=>{
 const k=key(),r=sample(k,now),x=new Ledger();for(const bad of [{...r,drops:9},{...r,network:'private'},{...r,userId:'private'},{...r,jet:key().jet},sample(k,now+61000),sample(k,now-31*day)])assert.equal(valid(bad,now),false);
 assert(x.merge(r,now));assert(x.merge(sample(key(),now,1,null),now));const v=x.view(now).current;assert.equal(v.clientReportingJets,1);assert.equal(v.clientAccounts,3);assert.equal(v.averageAvailableMiBPerAccount,null);assert.equal(v.uniqueClients,null);
});
test('public scope explicit, private/custom/local excluded; four HTTPS bootstraps',()=>{
 const c={network:{mode:'public'},networkStats:{enabled:true}};assert(enabled(c));assert(enabled({...c,network:{mode:'hybrid'}}));for(const v of [{...c,network:{mode:'private'}},{...c,network:{mode:'public',networkId:'other'}},{...c,swarm:{networkId:'other'}},{...c,ui:{mode:'local'}},{networkStats:{enabled:true}},{}])assert(!enabled(v));const B=require('../../classes/Safecloud/NetworkBootstrap');B.init({});assert.deepEqual(B.bootstrapList().map(x=>x.url),[1,2,3,4].map(n=>'https://jet'+n+'.safecloud.network'));
});
