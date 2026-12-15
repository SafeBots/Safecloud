'use strict';
// Reconstructed from Turn 7 design. The API token is never supplied to Jets.
const P=require('./Protocol'),{json}=require('./Http');
function create({zoneId,token,request=json}){
 if(typeof zoneId!=='string'||!/^[a-f0-9]{32}$/.test(zoneId)||typeof token!=='string'||!token||/[\r\n]/.test(token))throw Error('Invalid Cloudflare configuration');
 const base='/client/v4/zones/'+zoneId;
 async function call(method,suffix,body){const r=await request({protocol:'https:',hostname:'api.cloudflare.com',port:443,method,path:base+suffix,headers:{Authorization:'Bearer '+token},deadlineMs:10000},body,1024*1024);if(!r||r.success!==true)throw Error('Cloudflare API rejected request');return r.result}
 async function verify(){const zone=await call('GET','');if(zone?.id!==zoneId||zone.name!==P.MANAGED_ZONE)throw Error('Wrong Cloudflare zone');const ssl=await call('GET','/settings/ssl');if(ssl?.value!=='strict')throw Error('Cloudflare Full (strict) required')}
 const comment=jet=>'safecloud-registrar:'+jet;
 async function owned(h,jet){if(!P.managedHost(h)||!P.key(jet))throw Error('Invalid managed DNS name');const r=await call('GET','/dns_records?name='+encodeURIComponent(h)+'&per_page=100');if(!Array.isArray(r)||r.length>1||r.some(x=>x.name!==h||x.type!=='A'||x.comment!==comment(jet)||typeof x.id!=='string'||!/^[a-f0-9]{32}$/.test(x.id)))throw Error('Unmanaged or ambiguous DNS record');return r[0]}
 async function set(h,ip,jet){if(!P.publicIPv4(ip))throw Error('Invalid address');await verify();const r=await owned(h,jet),body={type:'A',name:h,content:ip,ttl:60,proxied:false,comment:comment(jet)};await call(r?'PUT':'POST','/dns_records'+(r?'/'+r.id:''),body)}
 async function promote(h,ip,jet){await verify();const r=await owned(h,jet);if(!r||r.content!==ip)throw Error('Managed origin mismatch');if(r.proxied!==true)await call('PUT','/dns_records/'+r.id,{type:'A',name:h,content:ip,ttl:1,proxied:true,comment:comment(jet)})}
 async function remove(h,jet){await verify();const r=await owned(h,jet);if(r)await call('DELETE','/dns_records/'+r.id)}
 return {managed:true,set,promote,remove};
}
module.exports={create};
