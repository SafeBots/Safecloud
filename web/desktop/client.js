'use strict';
(async function(){const $=id=>document.getElementById(id), encoder=new TextEncoder(), decoder=new TextDecoder();let session=sessionStorage.getItem('safecloud-desktop-session')||'';let limit=32*1024*1024-1024,files=null;
const status=s=>{$('status').textContent=s};const notice=s=>{$('backupStatus').textContent=s};
async function api(p,method='GET',body,raw=false,signal){const r=await fetch(p,{method,signal,headers:{'X-Safecloud-Session':session,...(body===undefined?{}:{'Content-Type':raw?'application/octet-stream':'application/json'})},body:body===undefined?undefined:raw?body:JSON.stringify(body)});if(!r.ok)throw Error((await r.json().catch(()=>({}))).error||'Request failed: '+r.status);return r}
const authors=window.SafecloudAuthors({api,download});
function tab(id){if(id==='files')files?.refresh();if(id==='authors')void authors.refresh();for(const el of document.querySelectorAll('.panel'))el.hidden=el.id!==id;for(const b of document.querySelectorAll('[data-tab]'))b.setAttribute('aria-selected',String(b.dataset.tab===id))}
for(const b of document.querySelectorAll('[data-tab]'))b.onclick=()=>tab(b.dataset.tab);tab('files');
function download(blob,name){const a=document.createElement('a'),url=URL.createObjectURL(blob);a.href=url;a.download=name.split(/[\\/]/).pop()||'file';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000)}
async function restore(buffer){const pass=$('restorePassword').value;if(!pass)throw Error('Enter the restore password');const list=await SafecloudSnapshot.unpack(buffer,pass,limit);$('restorePassword').value='';$('restoreFiles').replaceChildren(...list.map(f=>{const li=document.createElement('li'),b=document.createElement('button');b.textContent='Download '+f.name;b.onclick=()=>download(f.blob,f.name);li.append(b);return li}));notice('Decrypted '+list.length+' files. Download the files you want to restore.')}
async function refreshBackups(){const d=await(await api('/api/backups')).json();$('backups').replaceChildren(...d.backups.map(b=>{const row=document.createElement('div'),label=document.createElement('span'),exp=document.createElement('button'),res=document.createElement('button');label.textContent=new Date(b.created).toLocaleString()+' · '+b.bytes.toLocaleString()+' bytes';exp.textContent='Export';exp.onclick=async()=>{try{download(await(await api('/api/backups/'+b.id)).blob(),b.id+'.scbackup')}catch(e){notice(e.message)}};res.textContent='Restore';res.onclick=async()=>{try{await restore(await(await api('/api/backups/'+b.id)).arrayBuffer())}catch(e){notice(e.message)}};row.append(label,exp,res);return row}));if(!d.backups.length)$('backups').textContent='No snapshots yet.'}
$('import').onchange=async e=>{try{const f=e.target.files[0];if(!f)return;if(f.size>limit+1024)throw Error('Snapshot too large');await restore(await f.arrayBuffer())}catch(e){notice(e.message)}finally{e.target.value=''}};
function element(tag,text,cls) {
    const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;
}
let catalogDigest='',actionBusy=false,refreshing=0,refreshTimer;
function appBusy(busy) {
    actionBusy=busy;
    $('catalog').setAttribute('aria-busy',String(busy));
    for(const button of $('catalog').querySelectorAll('button'))button.disabled=busy;
}
async function command(id,action,grant) {
    if(actionBusy)return;
    appBusy(true);
    const output=$('appStatus');
    let popup;
    try {
        if(action==='open') {
            popup=window.open('','_blank');
            if(!popup)throw Error('Allow Safecloud to open a new tab for this app.');
            popup.opener=null;
        }
        output.textContent=action==='verify'?'Replaying the signed journal…':'Applying your choice…';
        const data=await (await api('/api/apps/'+id+'/'+action,'POST',grant?{id:grant}:{})).json();
        if(action==='open') {
            if(!/^http:\/\/127\.0\.0\.1:\d+\/#pair=[a-f0-9]{64}$/.test(data.url))throw Error('Invalid app link');
            popup.location.replace(data.url);
            output.textContent='App opened in a separate tab.';
        } else if(action==='verify')output.textContent='Replay matched '+data.transitions+' committed transition'+(data.transitions===1?'':'s')+'.';
        else output.textContent=action==='stop'?'App stopped. Its encrypted data stays on this device.':'Access revoked.';
        await refresh();
    } catch(e) {if(popup&&!popup.closed)popup.close();output.textContent=e.message;}
    finally {appBusy(false);}
}
function catalog(items) {
    const value=JSON.stringify(items);if(value===catalogDigest)return;catalogDigest=value;
    $('catalog').replaceChildren(...items.map(x=>{
        const article=element('article'),head=element('div',undefined,'app-head'),actions=element('div',undefined,'actions');
        article.id=x.id;head.append(element('h3',x.label),element('span',x.state));
        article.append(head,element('p',x.id==='pocket'?'Write notes and attach small files. Can read and write its own notes and objects.':
            'Keep a shared count. Can read its counter, add and subtract. No file access.'));
        function button(action,text,grant) {
            const b=element('button',text,action==='open'?'primary':'secondary');
            b.disabled=actionBusy;b.dataset.action=action;b.onclick=()=>command(x.id,action,grant);return b;
        }
        actions.append(button('open','Open '+x.label));
        if(x.state==='running')actions.append(button('verify','Verify'),button('stop','Stop'));
        article.append(actions);
        const detail=element('div',undefined,'detail');
        if(x.state==='running') {
            detail.append(element('div','Revision '+x.version+' · '+x.online+' connected · '+(x.verified?'Replay verified':'Package checked')));
        }
        const details=element('details');
        details.append(element('summary','Integrity details'),element('div','Package'),element('code',x.cid));
        if(x.root)details.append(element('div','Activity journal'),element('code',x.root));
        detail.append(details);article.append(detail);
        for(const grant of x.grants||[]) {
            const row=element('div',undefined,'grant');
            row.append(element('span','Browser '+grant.id.slice(0,7)+' · until '+new Date(grant.exp*1000)
                .toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})),button('revoke','Revoke',grant.id));
            article.append(row);
        }
        return article;
    }));
}
let directoryState;
function renderDirectory(data) {
    const key=JSON.stringify(data);if(key===directoryState)return;
    directoryState=key;
    $('directory').hidden=data.state==='disabled';
    $('directoryCheck').disabled=['invalid','checking'].includes(data.state);
    $('directoryDetails').hidden=data.state!=='verified';
    $('registryLink').hidden=true;
    $('registered').replaceChildren();
    const info=$('directoryState');
    if(data.state!=='verified') {
        info.textContent=({available:'Check the signed list at '+data.peer+'. No listed host is contacted automatically.',
            invalid:'Review your public-directory.json configuration.',checking:'Checking the registrar signature…',
            expired:'This directory has expired. Verify again to refresh it.',unavailable:'No current directory verified. Check the peer and registrar key.'
        })[data.state]||'';
        return;
    }
    info.textContent=data.entries.length+' registered · '+(data.packages===null?'No package list':data.packages+' signed packages')+
        ' · Valid until '+new Date(data.expires).toLocaleTimeString()+'. Registration does not verify storage or code.';
    if(data.packages!==null) {
        $('registryLink').href=data.peer+'/registry/index.html';
        $('registryLink').hidden=false;
    }
    for(const entry of data.entries) {
        const row=element('li'),link=element('a',new URL(entry.url).hostname);
        link.href=entry.url+'/Safecloud/';link.target='_blank';link.rel='noopener noreferrer';
        row.append(link);$('registered').append(row);
    }
}
async function refresh() {
    const seq=++refreshing;
    const d=await(await api('/api/status')).json();
    if(seq!==refreshing)return;
    limit=d.backupLimit;
    $('version').textContent='Client · v'+d.version;
    const priv=d.profile?.privateOnly;
    $('networkProfile').textContent=priv?'Private group · '+d.profile.networkId.slice(8):'Client connection';
    $('observations').hidden=!!priv;
    $('networkState').textContent=d.network.url?(priv?'Configured Jet reachable · ':'Reachable bootstrap Jet · ')+d.network.url:
        d.network.state==='idle'?(priv?'Check only the '+d.bootstrap.length+' configured addresses. Public discovery is disabled.':
            'Check whether public bootstrap Jets are reachable. This shares your network address with them.'):
        d.network.state==='offline'?'No configured Jet reachable. Local files and apps still work.':'Checking configured Jets…';
    $('knownJet').hidden=!d.network.url;
    if(d.network.url)$('knownJet').href=d.network.url+'/Safecloud/';
    $('drop').hidden=!d.network.url;
    if(d.network.url)$('drop').href=d.network.url+'/Drop';
    const verified=d.intercloud.peers.filter(p=>p.online);
    $('intercloudState').textContent=d.intercloud.state+' · '+verified.length+' verified peers · '+d.intercloud.verified+' verified observations';
    const pilotPeer=verified.find(p=>p.url);
    $('pilotDrop').hidden=!pilotPeer;
    if(pilotPeer)$('pilotDrop').href=pilotPeer.url+'/Drop';
    $('jetState').textContent=d.jet.state+(d.jet.error?' — '+d.jet.error:'');
    $('jetStart').disabled=['starting','running','stopping'].includes(d.jet.state);
    $('jetStop').disabled=!['starting','running'].includes(d.jet.state);
    $('jetManage').hidden=!d.jet.canManage;
    $('jetLink').hidden=!d.jet.url;
    if(d.jet.url)$('jetLink').href=d.jet.url.replace('http://127.0.0.1:', 'http://localhost:')+'/Safecloud/';
    const drop=d.drop;
    $('dropState').textContent=drop.state;
    $('dropStart').disabled=!d.jet.url||['starting','running','stopping'].includes(drop.state);
    $('dropStop').disabled=drop.state!=='running';
    $('dropStats').textContent=drop.verifiedAt?'Verified round trip · '+drop.objects+' object'+(drop.objects===1?'':'s')+' · '+
        drop.used.toLocaleString()+' bytes of 64 MiB · checked at '+new Date(drop.verifiedAt).toLocaleTimeString():
        'Use up to 64 MiB for opaque storage on the local Jet. This test earns no payment.';
    renderDirectory(d.directory);
    catalog(d.apps);
}
for(const [id,p] of [['directoryCheck','directory'],['check','network/check'],['jetStart','jet/start'],['jetStop','jet/stop'],['dropStart','drop/start'],['dropStop','drop/stop']])
    $(id).onclick=async()=>{
        $(id).disabled=true;
        try {
            $('roleStatus').textContent='';
            await api('/api/'+p,'POST',{});await refresh();
        } catch(e){$('roleStatus').textContent=e.message;await refresh().catch(()=>{});}
        finally {if(id==='check'||id==='directoryCheck')$(id).disabled=false;}
    };
$('jetManage').onclick=async()=>{
    const page=window.open('about:blank','_blank');
    if(!page){$('roleStatus').textContent='Allow a new tab to manage your local Jet.';return;}
    page.opener=null;
    try{
        const {url}=await (await api('/api/jet/manage','POST',{})).json();
        if(!/^http:\/\/127\.0\.0\.1:\d+\/#[A-Za-z0-9_-]{43}$/.test(url))throw Error('Invalid manager address.');
        page.location.replace(url);
    }catch(e){page.close();$('roleStatus').textContent=e.message;}
};
$('quit').onclick=async()=>{try{if(files?.busy()&&!confirm('Cancel this transfer and quit?'))return;files?.lock();await api('/api/quit','POST',{});clearInterval(refreshTimer);refreshing++;sessionStorage.removeItem('safecloud-desktop-session');$('content').hidden=true;status('Safecloud stopped. You can close this tab.')}catch(e){status(e.message)}};
try{const token=location.hash.slice(1);if(token){history.replaceState(null,'',location.pathname);session=(await(await api('/api/session','POST',{token})).json()).session;sessionStorage.setItem('safecloud-desktop-session',session)}await refresh();files=window.SafecloudFiles.mount($('desktop-archives'),{api,legacy:$('backup')});$('quit').disabled=false;$('content').hidden=false;status('Local Client ready. You choose what to share.');await refreshBackups();refreshTimer=setInterval(()=>refresh().catch(e=>status(e.message)),3000)}catch(e){status(e.message+' — open Safecloud again from the desktop launcher.')}
})();
