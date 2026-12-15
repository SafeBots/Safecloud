'use strict';

// The receipt is a list of ciphertext addresses and a public salt. The file
// name and size are authenticated inside the encrypted first part. Each
// part binds the version, position and total to detect truncation and reordering.
window.SafecloudReserved=({call,download,file})=>{
    const $=id=>document.getElementById(id);
    const MAX=32*1024*1024,PIECE=256*1024,VERSION='safecloud:reserved-file:v1';
    const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
    const random=n=>crypto.getRandomValues(new Uint8Array(n));
    const b64=b=>{
        let value='';
        for(let i=0;i<b.length;i+=8192)value+=String.fromCharCode(...b.subarray(i,i+8192));
        return btoa(value);
    };
    const raw=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
    const options=(iv,i,count)=>({name:'AES-GCM',iv,additionalData:enc.encode(VERSION+'/'+i+'/'+count)});
    const entry=$('reserved-store'),reader=$('reserved-read'),address=$('transfer-origin');
    const send=$('reserved-send'),retry=$('reserved-retry'),save=$('reserved-save');
    let pending=null,receipt=null,selected=null,working=false;
    const say=(id,text,problem=false)=>{
        const e=$('reserved-'+id);
        e.textContent=text;
        e.classList.toggle('problem',problem);
    };
    function lock(value) {
        working=value;
        address.disabled=value;
        for(const e of [...entry.elements,...reader.elements])e.disabled=value;
        send.disabled=value||!!pending;
    }
    async function action(out,fn) {
        if(working)return;
        if(!address.reportValidity())return;
        const origin=address.value.trim();
        lock(true);
        try{await fn(origin);}
        catch(e){say(out,e.message,true);}
        finally{lock(false);}
    }
    const readJSON=async(input)=>{
        try{
            const item=$(input).files[0];
            if(item&&item.size<=16384)return JSON.parse(await item.text());
        }catch(_){}
        throw Error('Choose the original Safecloud JSON record.');
    };
    function reset() {
        pending=null;receipt=null;retry.hidden=save.hidden=true;send.disabled=false;
        say('status','');
    }
    function select(claim) {
        if(working)return;
        selected=claim;reset();
        $('reserved-request').value='';
        say('selected','Using your latest signed request for Jet '+claim.stm.jetId.slice(0,12)+'… Check that it was approved.');
    }
    $('reserved-request').onchange=()=>{
        selected=null;
        say('selected','The signed request must belong to this Client’s author identity.');
    };
    entry.oninput=reset;
    async function seal(source,pass,claim) {
        if(!source||source.size>MAX)throw Error('Choose a file up to 32 MiB.');
        if(pass.length<12||pass.length>256)throw Error('Use 12–256 characters for the file password.');
        const meta=enc.encode(JSON.stringify({name:source.name,bytes:source.size}));
        if(meta.length>4096)throw Error('Use a shorter file name.');
        const len=4+meta.length+source.size,count=Math.ceil(len/PIECE);
        if(!Number.isSafeInteger(claim?.stm?.bytes)||claim.stm.bytes<len+28*count)
            throw Error('This encrypted file exceeds the request. Check the approved size and choose a smaller file.');
        const salt=random(16),key=await SafecloudSnapshot.deriveKey(pass,salt),data=new Uint8Array(len);
        new DataView(data.buffer).setUint32(0,meta.length);
        data.set(meta,4);
        const chunks=[];
        try{
            data.set(new Uint8Array(await source.arrayBuffer()),4+meta.length);
            for(let i=0;i<count;i++){
                const iv=random(12),part=data.subarray(i*PIECE,(i+1)*PIECE);
                const sealed=new Uint8Array(await crypto.subtle.encrypt(options(iv,i,count),key,part));
                chunks.push({iv:b64(iv),ciphertext:b64(sealed.subarray(0,-16)),tag:b64(sealed.subarray(-16))});
            }
        }finally{data.fill(0);}
        return {claim,salt:b64(salt),chunks,shareWithPeers:$('share-pieces').checked};
    }
    async function store(origin) {
        const {claim,salt,chunks}=pending;
        const ids=[];
        let bytes=0;
        try {
            for(const [i,chunk] of chunks.entries()){
                say('status','Storing encrypted part '+(i+1)+' of '+chunks.length+'…');
                const item=await call('store',{origin,request:claim,chunk,shareWithPeers:pending.shareWithPeers});
                ids.push(item.cid);
                bytes+=item.size;
            }
        }catch(e){
            retry.hidden=false;
            throw Error(e.message+' '+ids.length+' of '+chunks.length+' parts confirmed. Retry here to reuse these encrypted pieces.');
        }
        pending=null;retry.hidden=true;
        receipt={type:VERSION,salt,cids:ids};
        save.hidden=false;
        say('status','Protected '+bytes.toLocaleString()+' bytes in '+ids.length+' '+(ids.length===1?'part':'parts')+'. Save the receipt before leaving.');
        save.focus();
    }
    entry.onsubmit=e=>{
        e.preventDefault();
        void action('status',async origin=>{
            reset();
            send.disabled=true;
            const a=$('reserved-password'),b=$('reserved-repeat');
            if(a.value!==b.value)throw Error('File passwords do not match.');
            const claim=selected||await readJSON('reserved-request');
            say('status','Encrypting in this browser…');
            pending=await seal($('reserved-source').files[0],a.value,claim);
            a.value=b.value='';
            await store(origin);
        });
    };
    retry.onclick=()=>{if(pending)void action('status',store);};
    save.onclick=()=>{if(receipt)file(receipt,'receipt-'+receipt.cids[0].slice(-12));};
    async function retrieve(origin) {
        const r=await readJSON('reserved-receipt');
        if(r?.type!==VERSION||typeof r.salt!=='string'||!/^[A-Za-z0-9+/]{22}==$/.test(r.salt)||
            !Array.isArray(r.cids)||!r.cids.length||r.cids.length>129||
            r.cids.some(x=>typeof x!=='string'||!/^bafkrei[a-z2-7]{52}$/.test(x)))
            throw Error('Choose the storage receipt saved after upload.');
        const pass=$('reserved-unlock'),key=await SafecloudSnapshot.deriveKey(pass.value,raw(r.salt));
        pass.value='';
        const count=r.cids.length,files=[];
        let size=0,meta;
        for(const [i,cid] of r.cids.entries()) {
            say('result','Verifying part '+(i+1)+' of '+count+'…');
            const {chunk}=await call('retrieve',{origin,cid,allowPeerFetch:$('fetch-pieces').checked});
            const ct=raw(chunk.ciphertext),sealed=new Uint8Array(ct.length+16);
            sealed.set(ct);sealed.set(raw(chunk.tag),ct.length);
            let part;
            try{
                part=new Uint8Array(await crypto.subtle.decrypt(options(raw(chunk.iv),i,count),key,sealed));
            }catch(_){throw Error('Incorrect file password or changed data. No file was downloaded.');}
            try{
                let offset=0;
                if(!i){
                    const length=new DataView(part.buffer).getUint32(0);
                    if(length>4096||length+4>part.length)throw Error('Incorrect receipt metadata.');
                    meta=JSON.parse(dec.decode(part.subarray(4,4+length)));
                    if(!Number.isSafeInteger(meta.bytes)||meta.bytes<0||meta.bytes>MAX||
                        typeof meta.name!=='string'||!meta.name||/[/\\\x00-\x1f]/.test(meta.name))throw Error('Invalid file record.');
                    offset=4+length;
                }
                const data=part.subarray(offset);
                size+=data.length;
                if(size>meta.bytes)throw Error('Incorrect file length.');
                files.push(new Blob([data]));
            }finally{part.fill(0);}
        }
        if(size!==meta.bytes)throw Error('Incomplete file.');
        download(new Blob(files,{type:'application/octet-stream'}),meta.name);
        say('result','Verified and decrypted '+meta.name+' · '+size.toLocaleString()+' bytes. Download requested.');
    }
    reader.onsubmit=e=>{e.preventDefault();void action('result',retrieve);};
    return {select};
};
