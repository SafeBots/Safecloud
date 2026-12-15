'use strict';
const P=require('./Protocol'),{json}=require('./Http');
// PowerDNS authoritative API, dedicated delegated zone, DNS-only A records.
// Only the registrar may write this zone. API is on loopback, never public.
function create({url,apiKey}){
 const u=new URL(url);if(u.protocol!=='http:'||u.hostname!=='127.0.0.1'||u.username||u.password||u.pathname!=='/'||u.search||u.hash||!apiKey||typeof apiKey!=='string')throw Error('PowerDNS requires loopback HTTP API and key');
 const base='/api/v1/servers/localhost/zones/'+P.ZONE+'.';
 const call=(method,path,body)=>json({protocol:'http:',hostname:'127.0.0.1',port:u.port||80,method,path,headers:{'X-API-Key':apiKey}},body,4*1024*1024);
 async function change(host,ip,jet){if(!P.legacyHost(host)||!P.key(jet)||ip!==null&&!P.publicIPv4(ip))throw Error('Invalid DNS record');const name=host+'.';
  // Only A RRsets are managed. No wildcard, CNAME, NS, TXT or arbitrary updates.
  const zone=await call('GET',base+'?rrsets=true&rrset_name='+encodeURIComponent(name));
  if(!zone||zone.name!==P.ZONE+'.'||!Array.isArray(zone.rrsets))throw Error('Unexpected authoritative zone');
  const rr=zone.rrsets.filter(r=>r.name===name);if(rr.length>1||rr.some(r=>r.type!=='A'||!Array.isArray(r.comments)||!r.comments.some(c=>c.account==='safecloud-registrar'&&c.content===jet)))throw Error('Unmanaged or ambiguous DNS record');
  if(ip===null&&!rr.length)return;
  await call('PATCH',base,{rrsets:[{name,type:'A',ttl:60,changetype:ip===null?'DELETE':'REPLACE',records:ip===null?[]:[{content:ip,disabled:false}],...(ip===null?{}:{comments:[{account:'safecloud-registrar',content:jet}]})}]});
 }
 return {set:(h,ip,jet)=>change(h,ip,jet),remove:(h,jet)=>change(h,null,jet)};
}
module.exports={create};
