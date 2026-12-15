'use strict';
(async function(){
const $=id=>document.getElementById(id);
const scope={publisherId:'alice',streamName:'projects/morning',operations:SafecloudIdentityProtocol.operations};
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
const base='safecloud.daybook.';
const pin=new URLSearchParams(location.hash.slice(1)).get('key');
const enrolled=()=>JSON.parse(localStorage.getItem(base+$('user').value)||'null');
let room,editor,typing=0,busy=false,joining=false;
function say(text='') {$('notice').textContent=text;$('notice').hidden=!text;}
function error(e) {
    say(({401:'Session ended. Sign in again.',403:'Access is unavailable. Check enrollment and room access.',
        409:'The room changed. Refresh before trying again.',429:'The room is busy or full.'})[e.status]||e.message);
}
if(pin&&/^[a-f0-9]{64}$/.test(pin)) {
    history.replaceState(null,'',location.pathname);
    if(localStorage.getItem(base+'pin')&&localStorage.getItem(base+'pin')!==pin) {
        say('The Jet receipt key changed. Check the local installation before using this profile.');
        $('login').disabled=true;return;
    }
    localStorage.setItem(base+'pin',pin);
}
const receiptKey=localStorage.getItem(base+'pin');
if(!receiptKey)say('Open the full link printed by the local Daybook launcher to pin the Jet receipt key.');
$('user').value=localStorage.getItem(base+'user')||'alice';
function update() {
    const exists=!!enrolled();
    $('login').disabled=busy||!exists||!receiptKey;
    $('register').hidden=exists;
    $('register').disabled=busy;
    $('download').hidden=!exists;
    $('user').disabled=busy;
}
$('user').onchange=()=>{say();update();};
function download() {
    const link=document.createElement('a');
    link.download=$('user').value+'.json';
    link.href=URL.createObjectURL(new Blob([JSON.stringify(enrolled(),null,2)],{type:'application/json'}));
    link.click();setTimeout(()=>URL.revokeObjectURL(link.href),2000);
}
$('download').onclick=download;
$('register').onclick=async()=>{
    if(busy||enrolled())return;
    const userId=$('user').value;
    try {
        busy=true;update();
        const key=await navigator.credentials.create({publicKey:{challenge:crypto.getRandomValues(new Uint8Array(32)),
            rp:{id:location.hostname,name:'Daybook on Safecloud'},
            user:{id:crypto.getRandomValues(new Uint8Array(32)),name:userId,displayName:userId},
            pubKeyCredParams:[{type:'public-key',alg:-7}],authenticatorSelection:{residentKey:'required',
                userVerification:'required'},attestation:'none',timeout:60000}});
        const credential={id:key.id,publicKeySpki:hex(key.response.getPublicKey())};
        localStorage.setItem(base+userId,JSON.stringify({userId,credential}));
        localStorage.setItem(base+'user',userId);
        download();say('Public enrollment downloaded. Restart the local Jet with this JSON file, then sign in.');
    } catch(e){error(e);}
    finally {busy=false;update();}
};
function state({online,pending,write,blocked}) {
    const label=blocked?'Access ended':!write?'Read only':!online?'Offline':pending?'Saving':'Live';
    $('state').textContent=label;$('state').classList.toggle('muted',label!=='Live');
    $('draft').textContent=pending?(pending+' edit'+(pending===1?'':'s')+' pending'):'No pending edits';
    $('notes').readOnly=!write;
    $('message').disabled=!online||!write;
    $('send').querySelector('button').disabled=!online||!write;
}
function render(text) {
    const count=text.trim()?text.trim().split(/\s+/).length:0;
    $('words').textContent=count+' word'+(count===1?'':'s');
    const field=$('notes');
    if(!typing&&field.value!==text) {
        const pos=field.selectionStart,offset=text.length-field.value.length;
        field.value=text;
        if(document.activeElement===field)field.selectionStart=field.selectionEnd=Math.max(0,pos+offset);
    }
}
function message(m) {
    $('empty').hidden=true;
    const row=document.createElement('article'),badge=document.createElement('b');
    const body=document.createElement('div'),line=document.createElement('strong'),text=document.createElement('p');
    const who=m.byUserId==='alice'?'Alice':'Bob';
    badge.textContent=who[0];badge.dataset.user=m.byUserId;
    line.textContent=who;line.title='Author signature checked · message '+m.ordinal;
    const time=document.createElement('time');time.dateTime=m.insertedTime;
    time.textContent=new Date(m.insertedTime).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
    text.textContent=m.content;body.append(line,time,text);row.append(badge,body);
    $('feed').append(row);$('feed').scrollTop=$('feed').scrollHeight;
}
$('login').onclick=async()=>{
    if(busy)return;
    try {
        busy=true;joining=true;update();say();
        const user=enrolled();
        room=await SafecloudSDK.login({scope,credentialId:user.credential.id,receiptKey});
        if(room.userId!==user.userId)throw Error('Passkey account mismatch');
        if(room.userId==='alice') {
            try {await room.read();}
            catch(e) {
                if(e.status!==403)throw e;
                await room.create({type:'Safecloud/room',title:'Studio notebook'});
            }
        }
        editor=await SafecloudRoom.open(room,{onText:render,onMessage:message,onStatus:state,onError:error});
        localStorage.setItem(base+'user',room.userId);
        $('identity').textContent=room.userId==='alice'?'Alice · Owner':'Bob · Collaborator';
        $('signin').hidden=true;$('work').hidden=false;$('leave').hidden=false;
        $('access').hidden=room.userId!=='alice';
    } catch(e){await room?.logout().catch(()=>{});error(e);}
    finally {busy=false;joining=false;update();}
};
$('notes').oninput=async()=>{
    if(!editor||joining)return;
    typing++;
    try {await editor.setText($('notes').value);}
    catch(e){error(e);}
    finally {typing--;if(!typing)render(editor.getText());}
};
$('send').onsubmit=async e=>{
    e.preventDefault();
    const msg=$('message').value.trim();
    if(!msg||busy)return;
    try {busy=true;await editor.send(msg);$('message').value='';}
    catch(e){error(e);}
    finally {busy=false;}
};
$('access').onclick=async()=>{
    try {
        const {access}=await room.access();
        $('level').value=String(access.find(x=>x.ofUserId==='bob')?.writeLevel||0);
        $('permissions').hidden=!$('permissions').hidden;
    } catch(e){error(e);}
};
$('apply').onclick=async()=>{
    const writeLevel=Number($('level').value);
    try {
        const rule=writeLevel?{ofUserId:'bob',readLevel:35,writeLevel,adminLevel:0}:{ofUserId:'bob',remove:true};
        await room.setAccess(rule,(await room.read()).version);
        $('permissions').hidden=true;say();
    } catch(e){error(e);}
};
$('sync').onclick=async()=>{try{say();await editor.flush();}catch(e){error(e);}};
$('leave').onclick=async()=>{
    try {await editor.close();await room.logout();}
    finally {location.reload();}
};
update();
})();
