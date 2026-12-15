'use strict';
// A small publisher example for the local, synthetic test only.
const video=document.querySelector('video');
const button=document.querySelector('#play');
const statusLine=document.querySelector('#status');
const bytes=hex=>Uint8Array.from(hex.match(/../g),pair=>parseInt(pair,16));
const hex=data=>Array.from(new Uint8Array(data),x=>x.toString(16).padStart(2,'0')).join('');
const once=(obj,event)=>new Promise((resolve,reject)=>{
    obj.addEventListener(event,resolve,{once:true});
    obj.addEventListener('error',()=>reject(Error('Media error')),{once:true});
});
async function play() {
    button.disabled=true;
    button.textContent='Playing preview';
    const source=new MediaSource();
    const ready=once(source,'sourceopen');
    video.src=URL.createObjectURL(source);
    await ready;
    const part=source.addSourceBuffer('video/webm; codecs="vp8"');
    const observed=[];
    const finished=once(video,'ended');
    for(let i=0;i<3;i++) {
        statusLine.textContent='Requesting segment '+(i+1)+'…';
        const grant=await fetch('/allow/'+i,{method:'POST',cache:'no-store'});
        if(grant.status===429) {
            const message=await grant.text();
            source.endOfStream();
            await finished;
            statusLine.textContent=message+' Segment '+(i+1)+' stayed locked.';
            button.textContent='Preview ended';
            return;
        }
        if(!grant.ok)throw Error('No authorization');
        const permission=await grant.json();
        const encrypted=await fetch('/block/'+i,{cache:'no-store'});
        if(!encrypted.ok)throw Error('Video unavailable');
        const data=new Uint8Array(await encrypted.arrayBuffer());
        if(hex(await crypto.subtle.digest('SHA-256',data))!==permission.hash)
            throw Error('Unexpected video block');
        const key=await crypto.subtle.importKey('raw',bytes(permission.key),'AES-GCM',false,['decrypt']);
        const additionalData=new TextEncoder().encode(JSON.stringify(permission.context));
        const plain=await crypto.subtle.decrypt({
            name:'AES-GCM',iv:data.subarray(5,17),additionalData
        },key,data.subarray(17));
        const length=new DataView(plain).getUint32(0);
        if(!length || length>plain.byteLength-4)throw Error('Invalid segment length');
        const appended=once(part,'updateend');
        part.appendBuffer(new Uint8Array(plain,4,length));
        await appended;
        document.querySelector('#segments').textContent=(i+1)+' of 3';
        document.querySelector('#seconds').textContent=permission.seconds;
        document.querySelector('#approved').textContent=Number(permission.spent).toFixed(2);
        document.querySelector('#usage').value=i+1;
        statusLine.textContent='Playing segment '+(i+1)+' of 3';
        if(!i)await video.play();
        // Wait for an actual frame from this part before asking for the next.
        await new Promise(resolve=>{
            function frame(_,info) {
                if(info.mediaTime>=2*i+0.25) {
                    observed.push(info.mediaTime);
                    video.dataset.observedFrames=JSON.stringify(observed);
                    return resolve();
                }
                video.requestVideoFrameCallback(frame);
            }
            video.requestVideoFrameCallback(frame);
        });
    }
    source.endOfStream();
    await finished;
    statusLine.textContent='All three segments played.';
}
button.addEventListener('click',()=>{
    play().catch(()=>{
        video.pause();
        button.textContent='Playback stopped';
        statusLine.textContent='Playback stopped. Check the license and connection.';
    });
},{once:true});
