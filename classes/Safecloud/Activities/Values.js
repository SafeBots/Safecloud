'use strict';

const crypto=require('node:crypto');
const {exact,hex}=require('../DB/Signed');
function check(value,why='Activity policy denied',status=403) {
    if (!value) throw Object.assign(Error(why),{status});
}
const own=(o,k)=>Object.hasOwn(o,k);
const object=v=>!!v && typeof v==='object' && !Array.isArray(v) &&
    (Object.getPrototypeOf(v)===Object.prototype || Object.getPrototypeOf(v)===null);
const safeKey=s=>typeof s==='string' && !['__proto__','prototype','constructor'].includes(s) && !s.startsWith('__');
const name=s=>safeKey(s) && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(s);
const isCid=v=>typeof v==='string' && /^sha256:[a-f0-9]{64}$/.test(v);
const cid=b=>'sha256:'+crypto.createHash('sha256').update(b).digest('hex');

// The portable Activity profile has no floats, binary values, getters,
// prototype keys, sparse arrays or ambiguous Unicode strings. Canonicalize
// application data only. Preserve nested signing order on the OCP wire.
function canonical(value,limit=32768) {
    let nodes=0,remaining=limit;
    const cost=n=>check((remaining-=n)>=0,'Activity size limit',413);
    function encode(v,depth) {
        check(++nodes<=16384 && depth<=24,'Activity complexity limit',413);
        if (v===null || typeof v==='boolean' || Number.isSafeInteger(v) && !Object.is(v,-0)) {
            const json=JSON.stringify(v);cost(json.length);return json;
        }
        if (typeof v==='string') {
            check(v.isWellFormed(),'Invalid Unicode',400);
            const s=JSON.stringify(v);cost(Buffer.byteLength(s));return s;
        }
        if (Array.isArray(v)) {
            check(v.length<=4096 && Object.keys(v).length===v.length,'Invalid array',400);
            cost(2+Math.max(0,v.length-1));
            return '['+Array.from({length:v.length},(_,i)=>{
                const d=Object.getOwnPropertyDescriptor(v,i);
                check(d && own(d,'value'),'Invalid element',400);
                return encode(d.value,depth+1);
            }).join(',')+']';
        }
        check(object(v),'Portable value required',400);
        const keys=Object.keys(v).sort();
        check(keys.length<=2048,'Object limit',413);
        cost(2+Math.max(0,keys.length-1));
        return '{'+keys.map(k=>{
            const d=Object.getOwnPropertyDescriptor(v,k);
            check(safeKey(k) && k.isWellFormed() && d && own(d,'value'),'Invalid Activity property',400);
            const key=JSON.stringify(k);cost(1+Buffer.byteLength(key));
            return key+':'+encode(d.value,depth+1);
        }).join(',')+'}';
    }
    return encode(value,0);
}
function freeze(v) {
    if (v && typeof v==='object') {
        for (const key of Object.keys(v)) freeze(v[key]);
        Object.freeze(v);
    }
    return v;
}
const copy=(v,n)=>JSON.parse(canonical(v,n));
const snapshot=(v,n)=>freeze(copy(v,n));
const root=(domain,data,n)=>cid('safecloud.'+domain+'.v1\n'+canonical(data,n));
const phases=Object.freeze(['WHEN','VALIDATE','PROPOSE','REQUIRE','EMIT']);
module.exports={check,own,exact,hex,object,name,isCid,cid,canonical,copy,freeze,snapshot,root,phases};
