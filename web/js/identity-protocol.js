/* Safecloud identity v1: canonical payload commitments and OCP profiles. */
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.SafecloudIdentityProtocol=factory()})(typeof self!=='undefined'?self:this,function(){
 'use strict';
 const operations=Object.freeze(['stream.create','stream.update','stream.message','stream.subscribe','stream.unsubscribe','stream.access','stream.read','stream.ephemeral']);
 const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[0-9a-f]+$/.test(v);
 const exact=(o,ks)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===ks.length&&ks.every(k=>Object.prototype.hasOwnProperty.call(o,k));
 const user=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
 const stream=v=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\u0000-\u001f\u007f]/.test(v)&&!v.split('/').some(x=>!x||x==='.'||x==='..');
 const resource=(p,s)=>user(p)&&stream(s);
 const version=v=>v===null||Number.isSafeInteger(v)&&v>=0;
 const intentFields=['audience','sessionId','byUserId','publisherId','streamName','operation','payloadHash','expectedVersion','nonce'];
 const grantFields=['audience','sessionId','byUserId','delegateSessionId','delegateUserId','delegateKey','publisherId','streamName','operation','nonce'];
 // JSON-only, bounded and deterministic across Node and browser. No coercion,
 // getters, non-finite numbers, sparse arrays, or prototype-dependent keys.
 function canonical(value){let nodes=0;function walk(v,depth){if(++nodes>8192||depth>32)throw Error('Payload complexity limit');if(v===null||typeof v==='boolean'||typeof v==='string')return JSON.stringify(v);if(typeof v==='number'&&Number.isFinite(v)&&(!Number.isInteger(v)||Number.isSafeInteger(v)))return JSON.stringify(v);if(Array.isArray(v)){if(Object.keys(v).length!==v.length)throw Error('Invalid array');return '['+Array.from(v,x=>walk(x,depth+1)).join(',')+']'}if(v&&typeof v==='object'&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null)){return '{'+Object.keys(v).sort().map(k=>{const d=Object.getOwnPropertyDescriptor(v,k);if(!d||!('value'in d))throw Error('Invalid payload property');return JSON.stringify(k)+':'+walk(d.value,depth+1)}).join(',')+'}'}throw Error('Invalid JSON payload')}
 const result=walk(value,0);if(new TextEncoder().encode(result).length>32768)throw Error('Payload size limit');return result}
 const loginMessage=challenge=>'safecloud:identity:login:v1:'+challenge;
 return Object.freeze({operations,hex,exact,user,stream,resource,version,intentFields:Object.freeze(intentFields),grantFields:Object.freeze(grantFields),canonical,loginMessage});
});
