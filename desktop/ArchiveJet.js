'use strict';
// Desktop pages keep a same-origin CSP. Only an explicit user selection can
// reach an archive endpoint and the desktop session stays on loopback.
const {target,piece}=require('./ReservedStorage');
const {hex}=require('../classes/Safecloud/DB/Signed');
const prefix='/Safecloud/api/archives/';
function requireValid(value){
    if(!value)throw Object.assign(Error('Invalid archive transfer.'),{status:400});
}
function fields(op,input){
    const b=input||{};
    if(op==='read'){
        requireValid(/^bafkrei[a-z2-7]{52}$/.test(b.cid)&&['jet','drops','reserved'].includes(b.backend));
        return {cid:b.cid,backend:b.backend};
    }
    if(['info','begin','quote'].includes(op)){
        requireValid(Number.isSafeInteger(b.estimate)&&b.estimate>=0);
        const body={estimate:b.estimate};
        if(op==='begin'&&b.quoteId){
            requireValid(hex(b.quoteId)&&b.payment?.sub==='safecloud:storage-payment:v1');
            body.quoteId=b.quoteId;body.payment=b.payment;
        }
        return body;
    }
    requireValid(hex(b.ticket));
    if(op==='part'){
        requireValid(Number.isSafeInteger(b.index)&&b.index>=0);
        const {iv,ciphertext,tag}=piece(b.chunk);
        return {ticket:b.ticket,index:b.index,chunk:{iv,ciphertext,tag}};
    }
    if(op==='finish'){
        requireValid(Number.isSafeInteger(b.bytes)&&b.bytes>0);
        return {ticket:b.ticket,bytes:b.bytes};
    }
    requireValid(op==='abort');
    return {ticket:b.ticket};
}
async function request(op,body,shutdown){
    const url=target(body.origin)+prefix+op;
    const input=fields(op,body.input);
    const controller=new AbortController();
    const cancel=()=>controller.abort();
    shutdown.addEventListener('abort',cancel,{once:true});
    const timer=setTimeout(cancel,45000);
    try{
        const r=await fetch(url,{method:'POST',body:JSON.stringify(input),
            signal:controller.signal,credentials:'omit',headers:{'Content-Type':'application/json'},redirect:'error'});
        const max=op==='read'?384*1024:16384,parts=[];
        let size=0;
        requireValid(r.headers.get('content-type')?.startsWith('application/json'));
        for await(const part of r.body){
            size+=part.length;requireValid(size<=max);
            parts.push(part);
        }
        const reply=JSON.parse(Buffer.concat(parts).toString('utf8'));
        if(!r.ok)throw Object.assign(Error(typeof reply?.error==='string'?reply.error.slice(0,300):'This Jet declined the request.'),{status:r.status});
        if(op==='read')return {chunk:piece(reply.chunk,input.cid)};
        return reply;
    }catch(e){
        if(e.status)throw e;
        throw Error('Check the Jet address and its browser storage settings.');
    }finally{
        controller.abort();clearTimeout(timer);shutdown.removeEventListener('abort',cancel);
    }
}
module.exports={request};
