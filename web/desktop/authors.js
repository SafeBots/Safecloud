'use strict';
window.SafecloudAuthors=({api,download})=>{
    const $=id=>document.getElementById(id);
    const set=(id,text)=>$(id).textContent=text;
    const hex=bytes=>Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
    const uuid=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
    const date=t=>new Date(t*1000).toISOString().slice(0,16);
    const stamp=t=>date(t).replace('T',' ');
    const span=seconds=>Math.floor(seconds/60)+' min'+(seconds%60?' '+seconds%60+' s':'');
    const call=async(op,input={})=>(await api('/api/author/'+op,'POST',input)).json();
    const file=(data,name)=>download(new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'}),'safecloud-'+name+'.json');
    const list=$('author-licenses'), form=$('license-form');
    let state=null, serial=0, hashRun=0;
    function el(tag,text,style) {
        const e=document.createElement(tag);
        if(text)e.textContent=text;
        if(style)e.className=style;
        return e;
    }
    function button(name,fn,style='secondary') {
        const b=el('button',name,style);
        b.type='button';
        b.onclick=async()=>{
            b.disabled=true;
            try {await fn();}
            catch(e){notice(e.message,true);}
            finally{b.disabled=false;}
        };
        return b;
    }
    function notice(text,problem=false) {
        set('author-status',text);
        $('author-status').classList.toggle('problem',problem);
    }
    function meter(label,value,max,description) {
        const row=el('div',null,'meter');
        row.append(el('div',label),el('strong',description));
        const bar=el('progress');
        bar.setAttribute('aria-label',label);
        bar.max=max||1;
        bar.value=Math.min(value,max||1);
        row.append(bar);
        return row;
    }
    function details(name) {
        const d=el('details',null,'detail');
        d.append(el('summary',name));
        return d;
    }
    function entry(name,field,value) {
        const label=el('label',name),input=el('input');
        input.name=field;input.value=value;
        input.required=true;
        if (field==='seconds') {
            input.type='number';input.step='1';input.min='1';input.max='86400';
        } else if(field==='safebux') {input.inputMode='decimal';input.maxLength=25;}
        else input.maxLength=128;
        label.append(input);
        return label;
    }
    function playback(item) {
        const grant=item.certificate.stm;
        const panel=el('form',null,'author-form segment');
        panel.hidden=true;
        const inputs=el('div',null,'author-fields'),output=el('p');
        output.setAttribute('role','status');
        inputs.append(entry('Segment or playback ID','segment',''),entry('Seconds','seconds',String(Math.min(60,item.today.secondsLeft))),
            entry('Safebux','safebux','0'));
        const commit=el('button','Sign playback permit');
        const actions=el('div',null,'actions');
        actions.append(commit,button('Cancel',()=>{panel.hidden=true;}));
        panel.append(el('h3','Authorize a playback segment'),inputs,
            el('p','This reserves the allowance immediately. The permit expires after the approved duration and can be redeemed once. No money moves.'),actions,output);
        let requestId=uuid();
        inputs.oninput=()=>{requestId=uuid();output.textContent='';};
        panel.onsubmit=async e=>{
            e.preventDefault();
            if(commit.disabled)return;
            const data=new FormData(panel);
            const body={licenseId:grant.id,origin:grant.origin,rootCid:grant.rootCid,requestId,
                segment:data.get('segment').trim(),seconds:Number(data.get('seconds')),safebux:data.get('safebux').trim()};
            commit.disabled=true;
            for (const input of inputs.querySelectorAll('input'))input.disabled=true;
            try {
                const {permit}=await call('authorize',body);
                output.textContent='Permit signed.';
                await refresh();
                notice('Permit signed for '+grant.title+'. Find the signed record under Playback permits.');
                const record=$('history-'+grant.id);
                if(record){record.open=true;record.scrollIntoView({block:'nearest'});}
                if(!record)file(permit,'permit-'+requestId);
            } catch(e) {output.textContent=e.message;}
            finally {
                for(const input of inputs.querySelectorAll('input'))input.disabled=false;
                commit.disabled=false;
            }
        };
        return panel;
    }
    function history(grant,revoked) {
        const d=details('Playback permits');
        d.id='history-'+grant.id;
        const items=el('div');
        d.append(items);
        d.ontoggle=async()=>{
            if(!d.open)return;
            items.textContent='Loading permits…';
            try {
                const {permits}=await call('history',{id:grant.id});
                items.replaceChildren();
                if(!permits.length)items.textContent='No permits signed yet.';
                for(const {proof,redeemed} of permits) {
                    const row=el('div',null,'author-row permit');
                    const m=proof.stm;
                    const value=BigInt(m.safebuxMicros);
                    const cost=value/1000000n+('.'+(value%1000000n).toString().padStart(6,'0')).replace(/\.?0+$/,'');
                    const stateName=redeemed?'Redeemed':revoked?'Revoked':itemExpired(proof)?'Expired':'Issued';
                    row.append(el('span',m.segment+' · '+span(m.seconds)+' · '+cost+' Safebux · '+stamp(proof.nbf)+' UTC · '+stateName),
                        button('Download permit',()=>file(proof,'permit-'+m.requestId)));
                    items.append(row);
                }
                if(permits.length===100)items.append(el('p','Showing the latest 100 permits.'));
            } catch(e) {items.textContent=e.message;}
        };
        return d;
    }
    const itemExpired=claim=>claim.exp*1000<=Date.now();
    function card(item) {
        const cert=item.certificate,grant=cert.stm,today=item.today;
        const article=el('article',null,'license');
        const title=el('div',null,'author-row');
        title.append(el('h3',grant.title),el('small',item.status,item.status));
        article.append(title,el('p',grant.origin,'origin'),el('p',stamp(cert.nbf)+' to '+stamp(cert.exp)+' UTC','period'));
        if(item.status==='active') {
            const usage=el('div',null,'daily');
            usage.append(meter('Playback today',today.seconds,grant.minutesPerDay*60,
                span(today.seconds)+' of '+grant.minutesPerDay+' min'),
                meter('Safebux today',Number(today.safebux),Number(item.safebuxPerDay),item.safebuxPerDay==='0'?'Free playback only':
                    today.safebux+' of '+item.safebuxPerDay));
            article.append(usage);
        } else {
            article.append(el('p',grant.minutesPerDay+' minutes and '+item.safebuxPerDay+' Safebux per day'));
        }
        const actions=el('div',null,'actions');
        const panel=playback(item);
        if(item.status==='active') {
            const b=button('Authorize playback',()=>{
                panel.hidden=!panel.hidden;
                if(!panel.hidden)panel.querySelector('input').focus();
            },'');
            b.disabled=today.secondsLeft===0;
            if(b.disabled)b.textContent='Daily minutes used';
            actions.append(b);
        }
        actions.append(button('Download certificate',()=>file(cert,'license-'+grant.id)));
        if(item.revocation)actions.append(button('Download revocation',()=>file(item.revocation,'revoked-'+grant.id)));
        if(item.status==='active'||item.status==='scheduled') {
            actions.append(button('Revoke',async()=>{
                if(!confirm('Revoke “'+grant.title+'” for '+grant.origin+'? Unused permits will stop working.'))return;
                await call('revoke',{id:grant.id});
                await refresh();
                notice('Revoked. Requests for this license will be refused.');
            },'secondary danger'));
        }
        const meta=details('Certificate details');
        meta.append(el('div','Content root'),el('code',grant.rootCid),el('div','License ID'),el('code',grant.id));
        article.append(actions,panel,meta,history(grant,item.status==='revoked'));
        return article;
    }
    function display(){
        if(!state)return;
        const licenses=state.licenses;
        const name=$('license-search').value.trim().toLowerCase(),status=$('license-state').value;
        const filtered=licenses.filter(x=>{
            const g=x.certificate.stm;
            return (!status||x.status===status)&&(g.title+' '+g.origin+' '+g.rootCid).toLowerCase().includes(name);
        });
        list.replaceChildren(...filtered.map(card));
        $('author-filter').hidden=licenses.length<2 && !name && !status;
        const active=licenses.filter(x=>x.status==='active').length;
        set('author-count',active+' active · '+licenses.length+' issued');
        set('author-date',state.day+' · Resets at 00:00 UTC');
        if(!licenses.length&&!form.hidden)return;
        if(!licenses.length) {
            const empty=el('div',null,'author-empty');
            empty.append(el('h3','Give a website permission to play your work'),
                el('p','Set a time window, daily playback minutes and a Safebux spending limit. Your Client signs the certificate on this computer.'),
                button('Create your first license',newLicense,''));
            list.append(empty);
        } else if(!filtered.length)list.append(el('p','No licenses match this filter.'));
    }
    async function refresh(){
        const current=++serial;
        try {
            const data=await call('list');
            if(current!==serial)return;
            state=data;set('author-key',state.issuer);$('license-new').disabled=false;
            display();
        } catch(e) {notice('Could not refresh licenses. '+e.message,true);}
    }
    function newLicense() {
        hashRun++;form.reset();form.hidden=false;
        $('issue-message').classList.remove('ok');
        set('issue-message','');
        const start=Math.floor(Date.now()/1000);
        $('grant-start').value=date(start);
        $('grant-end').value=date(start+30*86400);
        $('grant-title').focus();
        display();
    }
    $('license-search').oninput=display;
    $('license-state').onchange=display;
    $('author-refresh').onclick=()=>{notice('');refresh();};
    $('license-new').onclick=newLicense;
    $('license-cancel').onclick=()=>{hashRun++;form.hidden=true;display();};
    $('grant-file').onchange=async()=>{
        const [f]=$('grant-file').files;
        if(!f)return;
        const run=++hashRun;
        $('issue-message').classList.remove('ok');
        try {
            if(f.size>64*1024*1024)throw Error('For a larger file, enter the published root or SHA-256 hash.');
            set('issue-message','Calculating a local hash…');
            const hash=await crypto.subtle.digest('SHA-256',await f.arrayBuffer());
            if(run!==hashRun)return;
            $('grant-root').value=hex(hash);
            if(!$('grant-title').value)$('grant-title').value=f.name.slice(0,100);
            $('issue-message').classList.add('ok');
            set('issue-message','Hashed locally. The file stayed on this device.');
        }catch(e){set('issue-message',e.message);}
        finally{$('grant-file').value='';}
    };
    form.onsubmit=async e=>{
        e.preventDefault();
        $('issue-message').classList.remove('ok');
        const button=form.querySelector('[type=submit]');
        if(button.disabled)return;
        button.disabled=true;
        try {
            const value=id=>$('grant-'+id).value.trim();
            const origin=value('origin').replace(/\/$/,'');
            await call('issue',{title:value('title'),rootCid:value('root'),origin,
                start:Date.parse(value('start')+'Z')/1000,end:Date.parse(value('end')+'Z')/1000,
                minutesPerDay:Number(value('minutes')),safebuxPerDay:value('money')});
            form.hidden=true;
            $('license-search').value='';$('license-state').value='';
            await refresh();
            notice('Signed a domain license for '+origin+'. Download the certificate to share it with your publisher.');
        } catch(e){set('issue-message',e.message);}
        finally{button.disabled=false;}
    };
    const transfers=window.SafecloudReserved({call,download,file});
    let request=null;
    $('storage-form').oninput=()=>{
        request=null;
        $('storage-output').hidden=$('storage-download').hidden=true;
        set('storage-status','');
    };
    $('storage-form').onsubmit=async e=>{
        e.preventDefault();
        try {
            const result=await call('reservation',{jetId:$('storage-id').value.trim(),role:$('storage-role').value,
                bytes:Number($('storage-mib').value)*1048576,days:Number($('storage-days').value)});
            request=result.request;
            transfers.select(request);
            $('storage-output').hidden=$('storage-download').hidden=false;
            $('storage-record').value=JSON.stringify(request);
            set('storage-status','');
        }catch(e){set('storage-status',e.message);}
    };
    $('storage-download').onclick=()=>{if(request)file(request,'request-'+request.stm.requestId);};
    $('storage-copy').onclick=async()=>{
        try {await navigator.clipboard.writeText($('storage-record').value);set('storage-copy','Copied');}
        catch(_){$('storage-record').select();}
    };
    return {refresh};
};
