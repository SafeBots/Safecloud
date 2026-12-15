/* Verify a short-lived public Jet directory against a separately pinned
 * registrar key. No automatic contact with any listed host. */
(function(global) {
'use strict';
const key=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>0;
const fields=['v','network','registrar','generatedAt','expires'];
const item=['jet','hostname','verifiedAt','expires'];
const exact=(v,keys)=>v && typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const host=h=>typeof h==='string' && (/^[a-z0-9]{1,16}-[a-z0-9]{1,16}-[0-9a-f]{10}-jet\.safecloud\.network$/.test(h) ||
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.jet\.safecloud\.network$/.test(h));
const bytes=hex=>Uint8Array.from(hex.match(/../g),s=>parseInt(s,16));
const check=ok=>{if(!ok)throw Error('Public Jet directory unavailable, invalid or stale');};
async function validate(snapshot,pin,previous={}) {
    const s=structuredClone(snapshot),now=Date.now();
    check(key(pin)&&exact(s,[...fields,'entries','sig'])&&s.registrar===pin&&s.network==='safecloud-public-v1'&&
        s.v===1&&time(s.generatedAt)&&s.generatedAt<=now+30000&&time(s.expires)&&s.expires>now&&
        s.expires===s.generatedAt+300000&&Array.isArray(s.entries)&&s.entries.length<=512&&
        typeof s.sig==='string'&&/^[a-f0-9]{128}$/.test(s.sig));
    if(previous.generatedAt!==undefined)check(time(previous.generatedAt)&&s.generatedAt>=previous.generatedAt&&
        (s.generatedAt!==previous.generatedAt||previous.sig===s.sig));
    const keys=new Set(),names=new Set();
    for(const j of s.entries) {
        check(exact(j,item)&&key(j.jet)&&host(j.hostname)&&time(j.verifiedAt)&&j.verifiedAt<=s.generatedAt&&
            time(j.expires)&&j.expires>s.generatedAt&&j.expires<=j.verifiedAt+3600000&&
            !keys.has(j.jet)&&!names.has(j.hostname));
        keys.add(j.jet);names.add(j.hostname);
    }
    const data=JSON.stringify(['safecloud-registration','directory',...fields.map(k=>s[k]),s.entries.map(j=>item.map(k=>j[k]))]);
    const pub=await crypto.subtle.importKey('raw',bytes(pin),'Ed25519',false,['verify']);
    check(await crypto.subtle.verify('Ed25519',pub,bytes(s.sig),new TextEncoder().encode(data)));
    check(s.expires>Date.now());
    return {generatedAt:s.generatedAt,expires:s.expires,sig:s.sig,entries:s.entries.filter(j=>j.expires>Date.now())
        .map(j=>({key:j.jet,url:'https://'+j.hostname,expires:j.expires}))};
}
async function read({peer,registrarKey,previous}) {
    const u=new URL(peer);
    check(peer===u.origin && (u.protocol==='https:'||u.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(u.hostname)&&u.port));
    const response=await fetch(peer+'/Safecloud/api/jet-directory',{redirect:'error',cache:'no-store',credentials:'omit',
        signal:AbortSignal.timeout(7000)});
    check(response.ok&&response.headers.get('content-type')?.startsWith('application/json'));
    const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
    let text='',n=0;
    try {
        for(;;) {
            const {done,value}=await reader.read();
            if(done)break;
            check((n+=value.length)<=524288);
            text+=decoder.decode(value,{stream:true});
        }
        text+=decoder.decode();
    } finally {await reader.cancel();}
    return validate(JSON.parse(text),registrarKey,previous);
}
const api=Object.freeze({validate,read});
if(typeof module==='object'&&module.exports)module.exports=api;
else global.SafecloudJetDirectory=api;
})(globalThis);
