'use strict';
(() => {
    const $=id=>document.getElementById(id);
    const local=document.body.dataset.role==='Local operator', operator=local||document.body.dataset.role==='Jet operator';
    const {bytes,count,duration,graph,time}=window.JetChart;
    const chart=graph();
    const base=operator?location.pathname.replace(/\/$/,''):'/Safecloud/api';
    const credentials=local?{'X-Safecloud-Manager':location.hash.slice(1)}:{};
    if (local) history.replaceState(null,'','/');
    const set=(id,v)=>{if($(id)) $(id).textContent=v;};
    const hide=(id,b)=>{if($(id)) $(id).hidden=b;};
    document.querySelectorAll('[data-host]').forEach(e=>{
        e.textContent=local?new URL(document.querySelector('a[href$="/Safecloud/"]').href).host:location.host;
    });
    if (!operator && location.hostname==='127.0.0.1' && location.protocol==='http:') {
        const url=new URL('/Drop',location.origin);
        url.hostname='localhost';
        document.querySelectorAll('a[href="/Drop"]').forEach(a=>a.href=url.href);
    }
    let busy=null, paused=false, range='5m', kind='traffic', previous=null, series=null, editing=false, expired=false;
    async function get(route,options={}) {
        const r=await fetch(base+route,{cache:'no-store',...options,headers:{...credentials,...options.headers}});
        if (!r.ok) {
            const body=await r.json().catch(()=>null);
            throw Object.assign(Error(body?.error||'Request failed'),{status:r.status});
        }
        return r.json();
    }
    if (!operator && $('addresses')) {
        get('/addresses').then(({addresses})=>{
            for(const item of addresses) {
                const url=new URL(item);
                if (url.protocol!=='https:'||url.origin!==item||item===location.origin) continue;
                const a=document.createElement('a');
                a.href=item+'/Safecloud/';
                a.textContent=url.host;
                a.rel='noopener noreferrer';
                $('addressesList').append(a);
            }
            $('addresses').hidden=!$('addressesList').childElementCount;
        }).catch(()=>{});
    }
    if(operator && $('sites')) {
        let revision=null, saving=false;
        const el=(tag,value,cls)=>{
            const item=document.createElement(tag);
            if (value) item.textContent=value;
            if (cls) item.className=cls;
            return item;
        };
        const notify=(value,problem=false)=>{
            set('site-status',value);
            $('site-status').classList.toggle('problem',problem);
        };
        const keyLabel=k=>k.match(/.{4}/g).join(' ');
        function draw({path,revision:version,sites}) {
            revision=version;
            $('sites').hidden=false;
            const rows=sites.map(({origin,pinned,advertise,keys},i)=>{
                const item=el('article'), header=el('h3',origin);
                const buttons=el('div',null,'actions');
                item.append(header,el('p',(pinned?'Managed in the Jet configuration. ':'')+
                    (advertise?'Listed on the visitor page. ':'Unlisted. ')+
                    (keys.length?'Approved passkeys · '+keys.length:'No passkeys approved. Sign-in is disabled.')));
                const link=(text,path)=>{
                    const a=el('a',text,'text-link');
                    a.target='_blank'; a.rel='noopener noreferrer'; a.href=origin+path;
                    return a;
                };
                const button=(text,fn,remove=false)=>{
                    const b=el('button',text,remove?'quiet remove':'quiet');
                    b.type='button';
                    b.onclick=fn;
                    return b;
                };
                for (const key of keys) {
                    const row=el('div',null,'pair');
                    row.append(el('code',keyLabel(key)));
                    if (!pinned) row.append(button('Revoke passkey',()=>{
                        if(confirm('Revoke '+keyLabel(key)+' on '+origin+' and sign it out?'))
                            change({action:'revoke',origin,key},'Revoked the passkey and ended its sessions.');
                    },true));
                    item.append(row);
                }
                buttons.append(link('Create passkey',path+'/setup'));
                if (keys.length) buttons.append(link('Sign in',path));
                if (!pinned) {
                    buttons.append(button(advertise?'Unlist address':'List address',()=>{
                        if (advertise || confirm('List '+origin+' as an alternative address on this Jet’s visitor page?'))
                            change({action:'advertise',origin,advertise:!advertise},advertise?'Address unlisted.':'Address listed on this Jet.');
                    }));
                    buttons.append(button('Remove domain',()=>{
                        if(confirm('Remove '+origin+' and revoke all its operator passkeys? DNS stays unchanged.'))
                            change({action:'remove',origin},'Domain removed. Its operator sessions have ended.');
                    },true));
                }
                item.append(buttons);
                if (pinned) return item;
                const form=el('form'), label=el('label','Paste a public passkey record from '+origin);
                const data=el('textarea'), submit=el('button','Review passkey');
                label.htmlFor=data.id='record-'+i;
                data.required=true;data.rows=2;data.maxLength=4096;data.spellcheck=false;
                data.autocomplete='off';
                form.append(label,data,submit);
                form.onsubmit=async e=>{
                    e.preventDefault();
                    let record;
                    try {
                        record=JSON.parse(data.value);
                        if (record.origin!==origin || !/^[a-fA-F0-9]{182}$/.test(record.publicKeySpki)) throw Error();
                    } catch (_) {notify('Paste a public passkey record for this exact origin.',true);return;}
                    const bytes=Uint8Array.from(record.publicKeySpki.match(/../g),s=>parseInt(s,16));
                    const hash=await crypto.subtle.digest('SHA-256',bytes);
                    const id=Array.from(new Uint8Array(hash).slice(0,12),x=>x.toString(16).padStart(2,'0')).join('');
                    if (confirm('Grant operator access on '+origin+'?\n\nCompare this fingerprint with your setup screen\n'+keyLabel(id)+'\n\nOnly approve passkeys you created.'))
                        change({action:'approve',origin,record},'Passkey approved. Use Sign in to test it.');
                };
                if (keys.length) {
                    const details=el('details');
                    const summary=el('summary','Approve another passkey');
                    details.append(summary,form);
                    item.append(details);
                } else item.append(form);
                return item;
            });
            $('site-list').replaceChildren(...rows);
        }
        async function change(body,message) {
            if (saving) return;
            saving=true;
            try {
                const data=await get('/domains',body?{method:'POST',headers:{'Content-Type':'application/json','X-Safecloud-Action':'domains'},
                    body:JSON.stringify({...body,revision})}:{});
                draw(data);
                notify(message||'');
                if (body?.action==='add') $('site-origin').value='';
            } catch(e) {
                notify(e.message,true);
                if ([401,403,404].includes(e.status)) { hide('sites',true);$('site-list').replaceChildren(); }
                else if (!revision) { hide('sites',false); }
            } finally { saving=false; }
        }
        $('site-add').onsubmit=e=>{
            e.preventDefault();
            const origin=$('site-origin').value.trim().replace(/\/$/,'');
            change({origin,action:'add'},'Added the address. Create a passkey there, then approve it here.');
        };
        $('sites-refresh').onclick=()=>change(null,'Domain list refreshed.');
        change();
    }
    if (local && $('space')) {
        let version=null,proposal=null,waiting=false;
        const status=message=>set('space-status',message);
        const reset=()=>{proposal=null;hide('space-approve',true);$('space-offers').replaceChildren();};
        function line(tag,value) {
            const e=document.createElement(tag);
            e.textContent=value;
            return e;
        }
        function item(g,preview) {
            const article=line('article','');
            article.append(line('h3',(g.role==='publisher'?'Publisher':'Author')+' · '+bytes(g.bytes)+(preview?' proposed':' allocated')),
                line('code',g.holder),line('p',bytes(g.requested)+' requested · Until '+new Date(g.expires*1000).toLocaleString()));
            if(preview)article.append(line('p',count(g.drops)+(g.drops===1?' Drop':' Drops')+' · '+count(g.bytes)+' bytes'));
            else {
                article.append(line('p',bytes(g.online)+' allocated on connected Drops'+(g.online<g.bytes?' · Capacity below grant':'')));
                const button=line('button','End reservation');
                button.className='quiet remove';
                button.onclick=()=>{if(confirm('End this reservation? Its chunks will become eligible for eviction.'))
                    submit({action:'revoke',id:g.id},'Reservation ended.');};
                article.append(button);
            }
            return article;
        }
        function draw(data) {
            reset();
            version=data.revision;
            hide('space',false);
            set('storage-jet',data.jetId);
            set('pool-stats',bytes(data.free)+' available to reserve');
            set('space-detail',count(data.drops)+' eligible Drops · '+bytes(data.capacity)+' pool · Up to '+data.poolBps/100+'% of each Drop');
            $('space-list').replaceChildren(...data.grants.map(g=>item(g,false)));
        }
        async function submit(change,message) {
            if(waiting)return;
            waiting=true;
            try {
                const data=await get('/reservations',change?{method:'POST',
                    headers:{'Content-Type':'application/json','X-Safecloud-Action':'reservations'},
                    body:JSON.stringify({...change,revision:version})}:{});
                if(change?.action==='review') {
                    proposal={action:'allocate',requests:change.requests,proof:data.proof};
                    $('space-offers').replaceChildren(...data.awards.map(g=>item(g,true)));
                    hide('space-approve',false);
                }else{
                    draw(data);
                    if(change?.action==='allocate')$('space-requests').value='';
                }
                status(message||'');
            }catch(e){reset();status(e.message);}
            finally{waiting=false;}
        }
        $('copy-jet').onclick=async()=>{
            try {await navigator.clipboard.writeText($('storage-jet').textContent);$('copy-jet').textContent='Copied';}
            catch(_){status('Select and copy the Jet ID above.');}
        };
        $('space-refresh').onclick=()=>submit(null,'Capacity refreshed.');
        $('space-requests').oninput=()=>{reset();status('');};
        $('space-review').onsubmit=e=>{
            e.preventDefault();
            reset();
            let value;
            try {value=JSON.parse($('space-requests').value);}
            catch(_){status('Paste the complete signed request or JSON array.');return;}
            submit({action:'review',requests:Array.isArray(value)?value:[value]},'Review the proposed amounts before committing.');
        };
        $('space-approve').onclick=()=>{
            if(proposal && confirm('Reserve these bytes until the listed dates?'))submit(proposal,'Reserved. Only uploads signed by the approved keys can use priority.');
        };
        submit();
    }
    const schedule=()=>{if (!document.hidden && !expired) return update();};
    function showSettings(settings) {
        if (!settings) return;
        const mode=settings.dashboard;
        $('settings').hidden=false;
        set('visibility',mode==='private'?'Private':'Public');
        set('scope',mode==='private'?'Visitors can open a Drop. Only operators can see Jet activity.':
            'Visitors can see aggregate usage and open a Drop.');
        set('policy',settings.locked || 'Changes are saved on this Jet. A change clears the graphs and restarts transfer totals.');
        if (!$('switch')) return;
        $('switch').hidden=!!settings.locked;
        if (previous!==mode && !editing) $('mode').value=mode;
        previous=mode;
        $('switch').querySelector('button').disabled=editing||$('mode').value===mode;
    }
    function showStatus(d,refreshing) {
        set('health','Jet online · v'+d.version);
        $('health').classList.remove('offline');
        const funded=d.paymentsConfigured&&d.signing;
        const terms=funded?'Payments configured. Only funded requests can earn Safebux after settlement.':
            d.requiresPayment?'This Jet requires payment, but settlement is unavailable.':
                'Volunteer pilot. This Jet offers no Safebux payments.';
        set('payments',(operator?(d.signing?'Jet signing enabled. ':'Jet signing unavailable. '):'')+terms);
        if(operator&&$('mesh-status')){
            const mesh=d.mesh;
            hide('mesh-status',!mesh);
            if(mesh)set('mesh-status',(mesh.privateMesh?'Private group · '+mesh.networkId.slice(8):'Public swarm · '+mesh.networkId)+' · '+
                mesh.state+' · '+count(mesh.peerCount)+' peer'+(mesh.peerCount===1?'':'s')+' connected'+
                (mesh.privateMesh?' of '+count(mesh.approved)+' approved':'')+(mesh.sharing?' · Shared ciphertext enabled.':' · Discovery only.'));
        }
        const locked = !operator && d.dashboard==='private';
        hide('private',!locked);
        if (!locked && !$('telemetry')) { location.reload(); return; }
        hide('telemetry',locked);
        if (locked) {
            series=null; chart?.clear();
            for (const id of ['clients','drops','capacityBytes','storedBytes','uptimeSeconds','accounts','percentage']) set(id,'—');
            return;
        }
        if (paused && !refreshing) return;
        set('clients',count(d.clients)); set('drops',count(d.drops));
        set('capacityBytes',bytes(d.capacityBytes)); set('storedBytes',bytes(d.storedBytes));
        set('accounts',count(d.activeAccounts));
        set('percentage',d.capacityBytes?((100*d.storedBytes/d.capacityBytes).toFixed(1)+'%'):'—');
        set('uptimeSeconds',duration(d.uptimeSeconds));
        set('updated',paused?'Paused · '+time(d.at):'Updated '+time(d.at));
    }
    async function update(force=false) {
        if (expired || busy && !force) return;
        const request=new AbortController(), signal=request.signal;
        busy?.abort();
        busy=request;
        const timeout=setTimeout(()=>request.abort(),9000);
        try {
            const data=operator?await get('/snapshot?range='+range,{signal}):{status:await get('/status',{signal})};
            if (busy!==request) return;
            const d=data.status;
            if (!d || !d.online || !d.version) throw Error('No valid status');
            hide('failure',true);
            showStatus(d,force);
            showSettings(data.settings);
            if (operator || d.dashboard==='public') {
                if (paused && !force) return;
                const result=data.history||await get('/usage?range='+range,{signal});
                if (busy!==request) return;
                series=result;
                chart?.update(series,kind);
            }
        } catch(e) {
            if (busy!==request) return;
            series=null; chart?.clear();
            const signIn=operator && [401,403,404].includes(e.status);
            set('health',signIn?'Authorization required':'Status unavailable');
            $('health').classList.add('offline');
            set('updated','Unavailable');
            set('payments','Payment status unavailable.');
            hide('failure',false);
            if (signIn) {
                expired=true;
                hide('telemetry',true); hide('settings',true); hide('sites',true); hide('space',true); $('site-list')?.replaceChildren();
                set('failure',local?'Open the private manager link from your Jet terminal.':'Your operator session ended. Reload the page and sign in again.');
            } else {
                for (const id of ['clients','drops','capacityBytes','storedBytes','uptimeSeconds','accounts','percentage']) set(id,'—');
                set('failure','The latest measurements are unavailable. Check your connection or refresh the page.');
                if (operator) hide('settings',true);
            }
        } finally { clearTimeout(timeout); if (busy===request) busy=null; }
    }
    $('switch')?.addEventListener('submit',async e=>{
        e.preventDefault();
        if (editing || !previous || $('mode').value===previous) return;
        const next=$('mode').value;
        const message=next==='public'?'Show aggregate usage to everyone visiting this Jet?':'Hide aggregate usage from visitors?';
        if (!confirm(message+' Graphs and transfer totals will restart. Drop access stays open.')) return;
        editing=true;
        $('mode').disabled=true; $('switch').querySelector('button').disabled=true;
        try {
            const saved=await get('/visibility',{method:'POST',headers:{'Content-Type':'application/json','X-Safecloud-Action':'visibility'},
                body:JSON.stringify({dashboard:next,previous})});
            set('result',saved.dashboard==='private'?'Saved. Only operators can view usage.':'Saved. Visitors can view usage.');
            series=null; chart.clear();
        } catch(e) {
            set('result',e.status===409?'Another setting took precedence. Review the current visibility.':'Could not save. Check your operator access and settings.');
        } finally {
            editing=false; previous=null;
            $('mode').disabled=false;
            await update(true);
        }
    });
    $('mode')?.addEventListener('change',()=>{
        set('result','');
        $('switch').querySelector('button').disabled=$('mode').value===previous;
    });
    $('refresh')?.addEventListener('click',()=>update(true));
    $('pause')?.addEventListener('click',()=>{
        paused=!paused;
        set('pause',paused?'Resume':'Pause');
        set('updated',paused?'Graphs paused':'Refreshing…');
        update(true);
    });
    for (const button of document.querySelectorAll('[data-range]')) {
        button.onclick=()=>{
            range=button.dataset.range;
            document.querySelectorAll('[data-range]').forEach(b=>b.setAttribute('aria-pressed',String(button===b)));
            update(true);
        };
    }
    for (const button of document.querySelectorAll('[data-chart]')) {
        button.onclick=()=>{
            kind=button.dataset.chart;
            document.querySelectorAll('[data-chart]').forEach(b=>b.setAttribute('aria-pressed',String(button===b)));
            if (series) chart.update(series,kind);
        };
    }
    document.addEventListener('visibilitychange',schedule);
    window.addEventListener('pageshow',e=>{ if (e.persisted) update(true); });
    // While graphs are paused, refresh access and visibility only.
    schedule();
    setInterval(schedule,5000);
})();
