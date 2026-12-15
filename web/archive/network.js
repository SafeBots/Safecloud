'use strict';
// A link file is a random-access map of sealed transport pages. It never
// contains the password or file names. It never initiates a connection by itself.
(function(global,build){
    if(typeof module!=='undefined'&&module.exports)module.exports=build(require('./codec'));
    else global.SafecloudArchiveNetwork=build(global.SafecloudArchive);
})(globalThis,A=>{
    const {check,join,random,hash,hex,base64,binary,cancelled}=A;
    const PAGE=256*1024,FORMAT='safecloud:archive-link:1',BASE='/Safecloud/api/archives/';
    const cidPattern=/^bafkrei[a-z2-7]{52}$/,idPattern=/^[a-f0-9]{64}$/;
    function origin(input){
        let u;
        try{u=new URL(String(input));}catch(_){throw Error('Enter the address of a Jet you trust.');}
        check(!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/'&&
            (u.protocol==='https:'||u.protocol==='http:'&&u.port&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)),
            'Choose an HTTPS Jet address or a local Jet with its port. Leave out paths and credentials.');
        return u.origin;
    }
    function connection(value,api){
        const url=origin(value);
        async function request(action,input={},signal){
            cancelled(signal);
            if(api){
                const r=await api('/api/archive-jet/'+action,'POST',{origin:url,input},false,signal);
                return r.json();
            }
            let r;
            try{
                const timeout=globalThis.AbortSignal?.timeout?.(45000);
                const stop=timeout&&globalThis.AbortSignal?.any?AbortSignal.any([timeout,...(signal?[signal]:[])]):signal;
                r=await fetch(url+BASE+action,{method:'POST',credentials:'omit',cache:'no-store',redirect:'error',
                    referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json'},body:JSON.stringify(input),signal:stop});
            }catch(e){
                cancelled(signal);throw Error('Could not reach this Jet. Check its address and whether the Jet accepts this site.');
            }
            const limit=action==='read'?390000:16384;
            check(Number(r.headers.get('content-length')||0)<=limit,'Unexpected Jet reply.');
            const reader=r.body.getReader(),parts=[];
            let length=0;
            for(;;){
                const {done,value}=await reader.read();
                if(done)break;
                length+=value.byteLength;
                if(length>limit){await reader.cancel();throw Error('Unexpected Jet reply.');}
                parts.push(value);
            }
            let result;
            try{result=JSON.parse(new TextDecoder().decode(join(parts,length)));}
            catch(_){throw Error('This address does not offer Safecloud browser storage.');}
            if(!r.ok)throw Error(typeof result?.error==='string'?result.error.slice(0,300):'The Jet declined the request.');
            return result;
        }
        return {origin:url,request};
    }
    async function cidFor(bytes){
        const digest=await crypto.subtle.digest('SHA-256',bytes);
        const buf=join([new Uint8Array([1,85,18,32]),new Uint8Array(digest)]);
        const alpha='abcdefghijklmnopqrstuvwxyz234567';
        let result='b',bits=0,n=0;
        for(const b of buf){
            n=(n<<8)|b;bits+=8;
            while(bits>=5){bits-=5;result+=alpha[(n>>>bits)&31];}
        }
        if(bits)result+=alpha[(n<<(5-bits))&31];
        return result;
    }
    function wei(value){
        check(/^[1-9]\d{0,60}$/.test(value),'Invalid Safebux quote.');
        const digits=String(value).padStart(19,'0');
        const fraction=digits.slice(-18).replace(/0+$/,'');
        return digits.slice(0,-18)+(fraction?'.'+fraction:'');
    }
    const cost=size=>size+28*Math.ceil(size/PAGE);
    async function info(jet,estimate,signal){
        const result=await jet.request('info',{estimate},signal);
        const free=result?.free;
        check(result?.version===1&&result.pageSize===PAGE&&result.cost===cost(estimate)&&free&&
            Number.isSafeInteger(free.left)&&free.left>=0&&free.left<=free.limit&&
            Number.isSafeInteger(free.seconds)&&free.seconds>0&&
            result.canSave===(estimate>0&&cost(estimate)<=free.left)&&
            ['jet','drops',null].includes(free.backend),'This Jet does not offer compatible browser storage.');
        if(result.reservation){
            const x=result.reservation;
            check(idPattern.test(x.jetId)&&x.bytes===result.cost&&x.currency==='Safebux'&&
                Number.isInteger(x.days)&&x.days>0&&x.days<=365,'Invalid Safebux quote.');
            wei(x.amountWei);
        }
        return result;
    }
    async function quote(jet,estimate,offer,signal){
        check(offer,'Check the Jet’s available space first.');
        const q=await jet.request('quote',{estimate},signal);
        const u=new URL(q.checkout);
        check(q.terms&&idPattern.test(q.terms.quoteId)&&['jetId','days','amountWei','currency','bytes']
            .every(k=>q.terms[k]===offer[k])&&Number.isSafeInteger(q.expires)&&q.expires*1000>Date.now()&&
            u.protocol==='https:'&&!u.username&&!u.password,'The quote has changed. Check the terms again.');
        return {terms:q.terms,expires:q.expires,checkout:u.href};
    }
    const keyFor=key=>crypto.subtle.importKey('raw',key,{name:'AES-GCM'},false,['encrypt','decrypt']);
    async function target(jet,estimate,options={}){
        const {signal,paid}=options;
        const start={estimate};
        if(paid){start.quoteId=paid.terms.quoteId;start.payment=paid.payment;}
        const key=random(32),secret=await keyFor(key),id=hex(random(32));
        const result=await jet.request('begin',start,signal);
        check(idPattern.test(result?.ticket)&&Number.isSafeInteger(result.until)&&
            (paid?result.backend==='reserved'&&idPattern.test(result.reservation):['drops','jet'].includes(result.backend)),
            'The Jet did not confirm the storage terms.');
        const ticket=result.ticket;
        const pages=[],queue=[];
        let buffer=new Uint8Array(PAGE),used=0,size=0,index=0,closed=false;
        async function send(plain,i){
            cancelled(signal);
            const sealed=await A.seal(secret,plain,[FORMAT,id,i,plain.length]);
            const cid=await cidFor(sealed.subarray(12));
            const chunk={iv:base64(sealed.subarray(0,12)),ciphertext:base64(sealed.subarray(12,-16)),
                tag:base64(sealed.subarray(-16))};
            const reply=await jet.request('part',{ticket,index:i,chunk},signal);
            check(reply?.cid===cid,'The Jet did not confirm this encrypted part.');
            pages[i]=cid;
        }
        async function drain(){
            const r=await queue.shift();
            if(r?.error)throw r.error;
        }
        async function flush(){
            if(!used)return;
            const page=buffer.subarray(0,used);
            buffer=new Uint8Array(PAGE);used=0;
            queue.push(send(page,index++).catch(error=>({error})));
            if(queue.length>=4)await drain();
        }
        return {
            async write(bytes){
                check(!closed&&size+bytes.length<=estimate,'The archive exceeded the quoted size.');
                for(let at=0;at<bytes.length;){
                    cancelled(signal);
                    const n=Math.min(PAGE-used,bytes.length-at);
                    buffer.set(bytes.subarray(at,at+n),used);used+=n;size+=n;at+=n;
                    if(used===PAGE)await flush();
                }
            },
            async close({bytes}){
                check(!closed&&bytes===size);
                // Keep a partial final page from consuming a whole-page
                // allocation on another Drop while earlier writes are pending.
                if(paid&&used)while(queue.length)await drain();
                await flush();
                while(queue.length)await drain();
                cancelled(signal);
                const fin=await jet.request('finish',{ticket,bytes},signal);
                check(fin?.bytes===bytes&&fin.backend===result.backend&&fin.until===result.until&&
                    fin.reservation===result.reservation&&pages.length===index,'The Jet could not confirm the whole archive.');
                const link={format:FORMAT,origin:jet.origin,bytes,id,key:base64(key),pages,
                    backend:fin.backend,until:fin.until,reservation:fin.reservation};
                closed=true;key.fill(0);
                return {link};
            },
            async abort(){
                key.fill(0);
                if(!closed){
                    closed=true;await Promise.allSettled(queue);
                    await jet.request('abort',{ticket}).catch(()=>{});
                }
            }
        };
    }
    function validate(link){
        check(link?.format===FORMAT&&Number.isSafeInteger(link.bytes)&&link.bytes>32&&link.bytes<=128*1024**3&&
            idPattern.test(link.id)&&Array.isArray(link.pages)&&link.pages.length===Math.ceil(link.bytes/PAGE)&&
            link.pages.every(x=>typeof x==='string'&&cidPattern.test(x))&&typeof link.key==='string'&&binary(link.key,32).length===32&&
            origin(link.origin)===link.origin&&['jet','drops','reserved'].includes(link.backend)&&Number.isSafeInteger(link.until),
            'Choose a complete Safecloud link file.');
        return link;
    }
    async function source(jet,link){
        validate(link);
        const secret=await keyFor(binary(link.key,32));
        const cache=new Map(),pending=new Map();
        let stopped=false;
        async function get(index){
            const cid=link.pages[index];
            const {chunk}=await jet.request('read',{cid,backend:link.backend});
            check(chunk?.cid===cid,'The requested archive part is unavailable.');
            const n=Math.min(PAGE,link.bytes-PAGE*index);
            const data=join([binary(chunk.iv,12),binary(chunk.ciphertext,n),binary(chunk.tag,16)]);
            check(data.length===n+28&&await cidFor(data.subarray(12))===cid,'The Jet returned a damaged page.');
            try{return await A.unseal(secret,data,[FORMAT,link.id,index,n]);}
            catch(_){throw Error('Check the link file. An encrypted archive page could not be opened.');}
        }
        async function page(index){
            check(!stopped,'Choose the link file again.');
            if(cache.has(index))return cache.get(index);
            if(!pending.has(index)){
                pending.set(index,get(index).then(bytes=>{
                    if(!stopped){
                        cache.set(index,bytes);
                        if(cache.size>16)cache.delete(cache.keys().next().value);
                    }
                    return bytes;
                }).finally(()=>pending.delete(index)));
            }
            return pending.get(index);
        }
        return {
            size:link.bytes,
            async read(start,length){
                check(Number.isSafeInteger(start)&&start>=0&&Number.isSafeInteger(length)&&length>=0&&start+length<=link.bytes);
                const output=new Uint8Array(length);
                if(!length)return output;
                const first=Math.floor(start/PAGE),last=Math.floor((start+length-1)/PAGE);
                function* indices(){for(let index=first;index<=last;index++)yield index;}
                await A.ordered(indices(),4,async index=>({index,bytes:await page(index)}),({index,bytes})=>{
                    const a=Math.max(start,index*PAGE),end=Math.min(start+length,index*PAGE+bytes.length);
                    output.set(bytes.subarray(a-index*PAGE,end-index*PAGE),a-start);
                });
                return output;
            },
            close(){stopped=true;cache.clear();}
        };
    }
    return {origin,connection,cidFor,validate,info,quote,target,source,wei,PAGE,FORMAT,cost};
});
