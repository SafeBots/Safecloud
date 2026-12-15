'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const count = x => { let n=0; while(x){x &= x-1;n++}return n; };
// Enumerate every exact maximum-fault set, disjoint churn set, quorum and
// component exclusion. Smaller fault sets are covered by monotonicity.
test('every supported replicated custody profile retains an honest holder and quorum intersection',()=>{
 let profiles=0,cases=0,intersections=0;
 for(let n=4;n<=10;n++)for(let f=1;f<=3;f++)for(let h=0;h<=n;h++){
  const q=Math.floor(2*n/3)+1;
  if(n-f-h<q||q-2*f-h<1)continue;
  profiles++;
  const all=Array.from({length:1<<n},(_,i)=>i), exclusions=all.filter(x=>count(x)===f), quorums=all.filter(x=>count(x)===q), churn=all.filter(x=>count(x)===h);
  for(const corrupt of exclusions)for(const unavailable of churn){if(corrupt&unavailable)continue;
   for(const a of quorums){for(const e of exclusions){assert.ok(a & ~(e|corrupt|unavailable),`no holder ${n}/${f}/${h}`);cases++}}
  }
  for(const a of quorums)for(const b of quorums){assert.ok(count(a&b)>f);intersections++}
 }
 assert.equal(profiles,18);assert.equal(cases,4593057);
 console.log(`${profiles} profiles, ${cases} availability cases, ${intersections} quorum intersections`);
});
