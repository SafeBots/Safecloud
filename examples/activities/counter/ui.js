'use strict';
const $=id=>document.getElementById(id);
let client,state,locked=false,queued=0,queueBase=0;
function notice(message,live=true) {
    $('live').textContent=live?'Connected':'Offline';
    $('live').dataset.live=live?'yes':'no';
    $('status').textContent=message;
}
function show(current) {
    if(state && current.version<state.version)return;
    if(!state || state.version!==current.version) {
        const item=document.createElement('li'),revision=document.createElement('span');
        item.textContent='Count '+current.state.count;
        revision.textContent='Revision '+current.version;
        item.append(revision);
        if(!state)$('actions').replaceChildren();
        $('actions').prepend(item);
        if($('actions').children.length>5)$('actions').lastChild.remove();
    }
    state=current;
    $('count').value=String(current.state.count);
    $('count').dataset.wide=current.state.count>=10000?'yes':'no';
    $('hash').textContent=current.root.slice(0,16)+'…'+current.root.slice(-6);
    $('version').textContent='Verified revision '+state.version;
    controls();
}
function controls() {
    $('up').disabled=locked||!state;
    $('down').disabled=locked||!state||state.state.count<1;
    $('sync').disabled=locked||!client;
}
function problem(e) {
    if(e.status===409||e.status===422||queued>0) {
        $('review').hidden=queued===0;
        notice(queued?'Review your pending changes.':'The count changed. Sync and try again.',navigator.onLine);
    } else if(e.status===403)notice('Access ended. Ask the owner for a new invitation.',false);
    else notice(e.message||'Waiting for a connection.',false);
}
async function run(task) {
    if(locked)return;
    locked=true;controls();
    try {await task();} catch(e){problem(e);}
    finally {locked=false;controls();}
}
async function refresh() {
    if(!client)return;
    if(queued) {
        await client.flush();
        queued=0;$('review').hidden=true;
    }
    show(await client.read());notice('Changes sync across your devices.');
}
async function change(delta) {
    if(!navigator.onLine || queued) {
        if(!queued)queueBase=state.version;
        await client.queue('add',{delta},queueBase+queued);
        queued++;notice('Saved on this device · '+queued+' pending',false);
        return;
    }
    await client.invoke('add',{delta},state.version);
    await refresh();
}
$('up').onclick=()=>run(()=>change(1));
$('down').onclick=()=>run(()=>change(-1));
$('sync').onclick=()=>run(refresh);
$('discard').onclick=()=>run(async()=>{await client.discard();queued=0;$('review').hidden=true;await refresh();});
window.addEventListener('offline',()=>notice('Offline edits stay on this device.',false));
window.addEventListener('online',()=>run(refresh));
run(async()=>{
    client=await SafecloudSDK.connectApp();
    $('device').textContent='Signed in as '+client.actor;
    const pending=await client.pending();
    queued=pending.length;
    if(queued)queueBase=pending[0].expectedVersion;
    await refresh();
    await client.subscribe(head=>{
        if(head.version>state.version && !queued)client.read().then(show).catch(problem);
    },problem);
});
