'use strict';
(function(global){
    const A=global.SafecloudArchive,Store=global.SafecloudFileStorage,Network=global.SafecloudArchiveNetwork;
    const Keys=global.SafecloudFileKeys,Sync=global.SafecloudFolderSync;
    const {check}=A;
    function el(tag,text,cls){
        const e=document.createElement(tag);
        if(text!==undefined)e.textContent=text;
        if(cls)e.className=cls;
        return e;
    }
    const icons={
        folder:'M3 19h18V7H11L9 5H3z M3 10h18',
        file:'M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h4',
        film:'M3 5h18v14H3z M10 9l5 3-5 3z M6 5v14 M18 5v14',
        up:'M12 16V3m-5 5 5-5 5 5 M4 15v5h16v-5',
        down:'M12 3v13m-5-5 5 5 5-5 M4 15v5h16v-5',
        lock:'M5 10h14v11H5z M8 10V7a4 4 0 1 1 8 0v3 M12 14v3',
        disk:'M4 4h16l2 12v4H2v-4z M2 15h20 M6 18h3',
        cloud:'M6 18a5 5 0 0 1-1-10 7 7 0 0 1 13-1 5.5 5.5 0 1 1 0 11Z',
        plus:'M12 5v14 M5 12h14',
        close:'M6 6l12 12 M6 18 18 6',
        sync:'M4 11a8 8 0 0 1 14-4l2 2V4 M20 9h-5 M20 13a8 8 0 0 1-14 4l-2-2v5 M4 15h5',
        pen:'M5 16 16 5l3 3L8 19l-4 1z M14 7l3 3',
        more:'M5 12h.1M12 12h.1M19 12h.1',next:'M9 5l7 7-7 7',
        shield:'M12 3L4 6v5q0 6 8 10 8-4 8-10V6z M8 12l3 3 5-6'
    };
    const icon=name=>`<svg class="sc-icon" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
    const art=`<svg class="sc-folder-art" width="167" height="105" viewBox="0 0 184 116" fill="none" aria-hidden="true">
    <ellipse cx="94" cy="105" rx="59" ry="6" fill="#cbe3f8" opacity=".65"/>
    <path d="M17 63c-18-24 38-47 96-42 36 3 63 15 60 32-4 22-64 41-108 35C45 85 26 76 17 63Z" stroke="#8bb8e4" stroke-dasharray="3 5"/>
    <path d="M45 41a7 7 0 0 1 7-7h23l10 10h49a7 7 0 0 1 7 7v46H45Z" fill="#2478ca"/>
    <g transform="rotate(-11 90 60)"><rect x="60" y="16" width="51" height="66" rx="5" fill="#fff" stroke="#94bdeb" stroke-width="1.5"/>
    <path d="M70 31h23M70 39h31M70 47h18" stroke="#80ace2" stroke-width="4" stroke-linecap="round"/></g>
    <g transform="rotate(10 124 44)"><rect x="94" y="26" width="53" height="38" rx="5" fill="#5b57c7" stroke="#fff" stroke-width="2"/>
    <circle cx="120" cy="45" r="11" fill="#edeaff"/><path d="M117 39v12l9-6Z" fill="#6058c4"/></g>
    <path d="M39 61a6 6 0 0 1 6-7h96a6 6 0 0 1 6 7l-6 36a8 8 0 0 1-8 7H53a8 8 0 0 1-8-7Z" fill="url(#sc-canvas)"/>
    <rect x="79" y="75" width="26" height="19" rx="4" fill="#d8fff7"/><path d="M85 76v-5a7 7 0 1 1 14 0v5" stroke="#d8fff7" stroke-width="4"/>
    <path d="M92 83v4" stroke="#20769a" stroke-width="4" stroke-linecap="round"/>
    <path d="M25 23v12m-6-6h12M157 87v9m-4-4h8" stroke="#2c93ae" stroke-width="2.4" stroke-linecap="round"/>
    <circle cx="160" cy="18" r="4" fill="#eeb85d"/><circle cx="28" cy="83" r="3" fill="#9687eb"/>
    <defs><linearGradient id="sc-canvas" x1="57" y1="57" x2="67" y2="109" gradientUnits="userSpaceOnUse"><stop stop-color="#75c4ff"/><stop offset="1" stop-color="#3187de"/></linearGradient></defs></svg>`;
    function size(n){
        if(!n)return '0 B';
        const i=Math.max(0,Math.min(4,Math.floor(Math.log(n)/Math.log(1024))));
        return (n/Math.pow(1024,i)).toLocaleString(undefined,{maximumFractionDigits:i?1:0})+' '+['B','KiB','MiB','GiB','TiB'][i];
    }
    const fileName=path=>path.split('/').pop();
    const textFile=e=>e.size<=A.CHUNK&&/\.(?:txt|md|log|json|csv|tsv|yml|yaml|js|cjs|html?|xml|css|py|srt|vtt|toml|ini|sql|rs|go|sh)$/i.test(e.path);
    const film=e=>/\.(?:mp4|mov|mkv|mpg|m4v|avi|webm)$/i.test(e.path);
    const instr='Save this link file and keep the password or key separately. You need both to restore.';
    const choose=`<div class="sc-actions">
        <button type="button" data-cmd="files">${icon('file')}Choose files</button>
        <button type="button" class="sc-alt" data-cmd="folder">${icon('folder')}Choose folder</button>
        <button type="button" class="sc-alt" data-cmd="video">${icon('film')}Video</button></div>`;
    const view=`<div class="sc-top">
        <div class="sc-switch" aria-label="Archive tasks">
        <button type="button" data-cmd="work" aria-pressed="true">${icon('folder')}Files</button>
        <button type="button" data-cmd="open" aria-pressed="false">${icon('lock')}Open archive</button></div>
        <div class="sc-actions"><button class="sc-quiet" type="button" data-cmd="account" hidden>${icon('shield')}Jet account</button>
        <button type="button" class="sc-quiet" data-cmd="reset" hidden>${icon('close')}Close &amp; lock</button></div>
    </div>
    <div class="sc-message" data-id="message" role="status" tabindex="-1" hidden></div>
    <div data-id="progress" class="sc-progress" hidden>
        <div class="sc-line"><strong data-id="phase"></strong><button type="button" class="sc-quiet" data-cmd="cancel">Cancel</button></div>
        <progress data-id="meter" max="1" value="0" aria-label="Transfer progress"></progress>
        <div data-id="stats"></div>
    </div>
    <div class="sc-success" data-id="success" hidden>
        <div><strong data-id="saved-title"></strong><p data-id="saved-info"></p></div>
        <div class="sc-actions"><button type="button" data-cmd="get-link">${icon('down')}Save link file</button>
        <button type="button" class="sc-alt" data-cmd="browse">Open saved copy</button></div>
    </div>
    <div class="sc-work" data-id="work">
        <div class="sc-zone" data-id="zone">
            <div class="sc-empty" data-id="empty">
                ${art}
                <h2>Choose what to back up</h2>
                <p>Drop files here or select a folder. Your browser encrypts each file before it leaves this device.</p>
                ${choose}
            </div>
            <div data-id="browser" hidden>
                <div class="sc-line">
                    <h2 data-id="volume-title"></h2>
                    <div class="sc-actions"><button type="button" class="sc-quiet" data-cmd="add">${icon('plus')}Add files</button>
                    <button type="button" class="sc-quiet" data-cmd="new-folder">${icon('folder')}New folder</button></div>
                </div>
                <div class="sc-actions" data-id="more" hidden>${choose}</div>
                <div class="sc-line"><div class="sc-crumbs" data-id="crumbs"></div>
                <label class="sc-mini" data-id="volume-box" hidden>Volume<select data-id="volumes"></select></label></div>
                <div class="sc-list" data-id="list"></div>
                <div class="sc-line sc-bottom"><span data-id="total"></span>
                    <div class="sc-actions">
                    <button class="sc-quiet" type="button" data-cmd="sync">${icon('sync')}Sync folder</button>
                    <button class="sc-quiet" type="button" data-cmd="restore-folder">${icon('down')}Restore folder</button></div>
                </div>
                <p class="sc-note" data-id="changes"></p>
            </div>
            <div class="sc-summary" data-id="composing" hidden>
                ${art.replaceAll('sc-canvas','sc-compose')}<h2>Combine encrypted volumes</h2>
                <p data-id="combine-info"></p>
                <p>Each volume keeps its own key and password.</p>
                <button type="button" class="sc-alt" data-cmd="open">Change selection</button>
            </div>
        </div>
        <aside class="sc-options sc-first" data-id="first" aria-label="Backup destinations">
            <div class="sc-line"><h2>Where to save</h2><button type="button" class="sc-quiet" data-cmd="scan">${icon('sync')}Drives</button></div>
            <div data-id="choices" class="sc-choices"></div>
            <p class="sc-note">You can change the destination before saving.</p>
        </aside>
        <aside class="sc-options" data-id="settings" aria-label="Save options">
            <h2>Save a backup</h2>
            <div class="sc-field-group" data-id="name-line"><label>Archive name<input data-id="label" type="text" maxlength="128" value="My files" autocomplete="off" required></label></div>
            <div class="sc-field-group">
                <div class="sc-line"><label for="sc-destination">Destination</label>
                <button class="sc-quiet" type="button" data-cmd="refresh">${icon('sync')}Drives</button></div>
                <select id="sc-destination" data-id="destination"></select>
                <p class="sc-note" data-id="dest-info"></p>
                <label class="sc-check" data-id="keep-line" hidden><input type="checkbox" data-id="keep">Include the other encrypted volumes</label>
            </div>
            <div class="sc-field-group sc-network" data-id="network" hidden>
                <label data-id="jet-label">Jet address<input type="url" data-id="jet" placeholder="https://jet1.safecloud.network" spellcheck="false" autocomplete="off"></label>
                <button type="button" data-cmd="check" class="sc-alt">Check space</button>
                <p class="sc-note" data-id="allowance"></p>
                <div data-id="offer" hidden>
                    <p data-id="terms"></p><button type="button" class="sc-alt" data-cmd="quote">Review reservation</button>
                    <div data-id="checkout" hidden>
                        <a data-id="pay" target="_blank" rel="noopener noreferrer" class="sc-pay"></a>
                        <p class="sc-note">After paying, import the signed payment receipt from this checkout.</p>
                        <button type="button" class="sc-alt" data-cmd="payment">Import receipt</button>
                    </div>
                </div>
            </div>
            <div data-id="key-settings">
                <label>Unlock with<select data-id="method"></select></label>
                <p class="sc-note" data-id="key-hint"></p>
                <label class="sc-check" data-id="extra-line" hidden><input type="checkbox" data-id="extra">Require a volume password too</label>
                <label data-id="password-line">Volume password<input autocomplete="new-password" minlength="12" maxlength="256" type="password" data-id="password" placeholder="At least 12 characters"></label>
                <label class="sc-check" data-id="show-line"><input type="checkbox" data-id="show">Show password</label>
            </div>
            <button class="sc-primary" type="button" data-cmd="save" disabled>${icon('lock')}<span data-id="save-text">Encrypt &amp; save</span></button>
        </aside>
    </div>
    <div class="sc-open" data-id="open" hidden>
        <div class="sc-collection">
            <div class="sc-line"><h2>Open an archive</h2><button type="button" data-cmd="rescan" class="sc-quiet">${icon('sync')}Refresh drives</button></div>
            <p>Choose a <strong>.safecloud</strong> file or a Jet link file. Select several archives to combine them.</p>
            <div class="sc-actions">
                <button type="button" data-cmd="import">${icon('folder')}Choose archive</button>
                <button type="button" class="sc-alt" data-cmd="link">${icon('cloud')}Open Jet link</button>
                <button type="button" class="sc-alt" data-cmd="access">Open for editing</button>
            </div>
            <div class="sc-sources" data-id="sources"></div>
            <div class="sc-line"><button type="button" class="sc-alt" data-cmd="combine" disabled>Combine selected</button>
                <button type="button" class="sc-quiet" data-cmd="export" disabled>${icon('down')}Save a copy</button></div>
        </div>
        <div class="sc-options">
            <h2>Unlock a volume</h2><p data-id="archive-details">Select one archive to browse its folders.</p>
            <div data-id="origin-line" hidden><p class="sc-note" data-id="original"></p>
              <label data-id="read-jet-label">Trusted Jet address<input type="url" autocomplete="off" data-id="read-jet" spellcheck="false" placeholder="https://jet1.safecloud.network"></label></div>
            <label>Unlock with<select data-id="unlock-method"></select></label>
            <p class="sc-note" data-id="unlock-hint"></p>
            <label class="sc-check" data-id="unlock-extra-line" hidden><input type="checkbox" data-id="unlock-extra">Use a volume password</label>
            <label data-id="unlock-password-line">Volume password<input type="password" maxlength="256" data-id="unlock-password" autocomplete="current-password"></label>
            <button type="button" class="sc-primary" data-cmd="unlock" disabled>${icon('lock')}Open volume</button>
        </div>
    </div>
    <div data-id="inputs" hidden>
        <input type="file" multiple data-id="files">
        <input type="file" accept="video/*" multiple data-id="video">
        <input type="file" webkitdirectory multiple data-id="folder">
        <input type="file" webkitdirectory multiple data-id="sync">
        <input type="file" multiple accept=".safecloud" data-id="import">
        <input type="file" accept=".json,application/json" data-id="link">
        <input type="file" accept=".json,application/json" data-id="payment">
        <input type="file" data-id="replace">
    </div>
    <dialog data-id="dialog" aria-labelledby="sc-modal-title"><div class="sc-modal"></div></dialog>`;
    function mount(root,config={}){
        root.classList.add('sc-files');
        root.innerHTML=view;
        const api=config.api,hosted=!!config.jet;
        const $=id=>root.querySelector('[data-id="'+id+'"]');
        const all=cmd=>Array.from(root.querySelectorAll('[data-cmd="'+cmd+'"]'));
        const cmd=id=>all(id)[0];
        const toggle=(id,visible)=>{$(id).hidden=!visible;};
        const field=(label,type,value='')=>{
            const group=el('label',label),input=el('input');input.type=type;
            if(type!=='file')input.value=value;
            group.append(input);return [group,input];
        };
        const option=(select,label,value)=>select.add(new Option(label,value));
        const original=config.jet||config.suggestedJet||'https://jet1.safecloud.network';
        $('jet').value=$('read-jet').value=original;
        toggle('jet-label',!hosted);toggle('read-jet-label',!hosted);
        cmd('access').hidden=typeof global.showOpenFilePicker!=='function';
        cmd('restore-folder').hidden=typeof global.showDirectoryPicker!=='function';
        cmd('scan').hidden=cmd('rescan').hidden=cmd('refresh').hidden=!api;
        cmd('account').hidden=!global.SafecloudIdentity;
        let places=[],archives=[],imports=[],picked=new Set(),seq=0,prefix='',items=[],plan=null;
        let user=null,expiryTimer,unlocked=[],source=null,combining=[],dirty=false;
        let stage='work',running=null,replacePath=null,lastSave=null,checked=null,paid=null;
        let targetSet=false,elapsed=0,searchPage=0;
        const basename=()=>prefix?prefix.split('/').at(-2):'All files';
        const sources=()=>[...imports,...archives];
        const selection=()=>sources().filter(x=>picked.has(x.id));
        const network=()=>$('destination').value==='jet';
        const active=()=>unlocked[Number($('volumes').value)||0];
        const carried=()=>source?.count>1&&!source.partial&&($('destination').value==='replace'||$('keep').checked)?
            source.volumes.filter(v=>v!==active()?.volume):[];
        const volumeBytes=v=>v.node.length+new TextEncoder().encode(JSON.stringify(v.node)).length+512;
        const preview=()=>combining.length?combining.reduce((n,v)=>n+volumeBytes(v),8192):
            plan?carried().reduce((n,v)=>n+volumeBytes(v),plan.estimate):0;
        const connection=read=>Network.connection(hosted?config.jet:$(read?'read-jet':'jet').value.trim(),api);
        const date=t=>new Date(t).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
        const modeName={password:'Password',device:'This browser on this device',passkey:'Passkey for this site',account:'Jet account passkey'};
        function notify(text='',problem=false){
            const box=$('message');
            box.classList.toggle('sc-error',problem);
            box.textContent=text;box.hidden=!text;
            if(text&&problem){box.focus({preventScroll:true});box.scrollIntoView({block:'nearest'});}
        }
        function problem(e){
            if(e.name==='AbortError')return notify('Cancelled. Your original files are unchanged.');
            if(e.name==='NotAllowedError')return notify('Permission was cancelled or unavailable. Check your browser and try again.',true);
            if(e.name==='QuotaExceededError')return notify('There is not enough room. Choose another destination.',true);
            if(e.name==='NotReadableError')return notify('A file changed or was disconnected. Choose it again.',true);
            notify(e.message||'Could not complete this operation. Try again.',true);
        }
        function attempt(fn){
            try{const response=fn();if(response?.catch)response.catch(problem);}catch(e){problem(e);}
        }
        const button=(name,fn,cls='sc-alt',symbol)=>{
            const b=el('button',undefined,cls);b.type='button';
            if(symbol)b.innerHTML=icon(symbol);
            b.append(document.createTextNode(name));b.onclick=()=>attempt(fn);return b;
        };
        const on=(id,fn)=>all(id).forEach(b=>b.onclick=()=>{if(!running||id==='cancel')attempt(fn);});
        function modal(title,content){
            const dlg=$('dialog'),body=dlg.querySelector('.sc-modal'),h=el('h2',title);
            h.id='sc-modal-title';
            const row=el('div',undefined,'sc-line'),x=button('Close',()=>dlg.close(),'sc-quiet','close');
            row.append(h,x);body.replaceChildren(row,...content);
            if(!dlg.open)dlg.showModal();
        }
        // The close event can arrive after the next dialog has opened.
        $('dialog').onclose=()=>{
            if(!$('dialog').open)$('dialog').querySelector('.sc-modal').replaceChildren();
        };
        const close=()=>$('dialog').close();
        function status(n,total,unit){
            const rate=n*1000/Math.max(1,performance.now()-elapsed);
            $('meter').value=total?Math.min(1,n/total):0;
            $('stats').textContent=unit?n.toLocaleString()+' of '+total.toLocaleString()+' '+unit:
                size(n)+' of '+size(total)+' · '+size(rate)+'/s';
        }
        function phase(label){
            $('phase').textContent=label;$('stats').textContent='';
            $('meter').removeAttribute('value');elapsed=performance.now();
        }
        async function task(label,fn){
            check(!running,'Wait for the current operation.');notify();
            const control=new AbortController();running=control;phase(label);
            toggle('progress',true);
            const areas=[root.querySelector('.sc-top'),$('work'),$('open'),$('success')];
            for(const area of areas)area.inert=true;
            $('progress').scrollIntoView({block:'nearest'});
            try{return await fn({signal:control.signal,progress:(a,b)=>status(a,b)});}
            finally{
                running=null;toggle('progress',false);
                for(const area of areas)area.inert=false;
            }
        }
        on('cancel',()=>{running?.abort();phase('Cancelling…');});
        function page(next){
            stage=next;
            for(const id of ['work','open']){
                toggle(id,id===stage);
                for(const b of all(id))if(b.closest('.sc-switch'))b.setAttribute('aria-pressed',String(id===stage));
            }
            notify();toggle('success',false);
            if(config.legacy)config.legacy.hidden=next!=='open';
            if(next==='open')showSources();
            if(root.getBoundingClientRect().top<0)root.scrollIntoView({block:'start'});
        }
        function needsPassword(prefix){
            const method=$(prefix+'method').value;
            return method==='password'||method!=='device'&&$(prefix+'extra').checked;
        }
        function hints(pre=''){
            const method=$(pre+'method').value;
            $(pre+'method').setAttribute('aria-label',pre?'Unlock volume with':'Protect volume with');
            const text={
                password:'Keep this password safe. It works on any compatible device.',
                device:'Only this browser profile can unlock the backup. Clearing site data or losing this device removes the key. Keep a portable copy.',
                passkey:'Use your passkey on '+location.hostname+'. Keep a portable copy in case this website goes away.',
                account:user?'Signed in as '+user.session.userId+'. Only linked Jet account passkeys can open this volume.':'Sign in with a linked passkey using Jet account.'
            };
            $(pre?'unlock-hint':'key-hint').textContent=text[method];
            toggle(pre+'extra-line',method==='account'||method==='passkey');
            toggle(pre+'password-line',needsPassword(pre));
            if(!pre)toggle('show-line',needsPassword(pre));
            if(!needsPassword(pre))$(pre+'password').value='';
        }
        function methods(pre='',wanted){
            const list=$(pre+'method'),pick=wanted||list.value;
            list.replaceChildren();
            for(const [name,label] of Object.entries(modeName)){
                if(name==='device'&&!pre&&network())continue;
                if(name==='passkey'&&!Keys.usable())continue;
                if(name==='account'&&!global.SafecloudIdentity)continue;
                option(list,label,name);
            }
            if([...list.options].some(x=>x.value===pick))list.value=pick;
            hints(pre);
        }
        for(const pre of ['','unlock-']){
            $(pre+'method').onchange=()=>{$(pre+'password').value='';hints(pre);};
            $(pre+'extra').onchange=()=>hints(pre);
        }
        $('show').onchange=()=>{$('password').type=$('show').checked?'text':'password';};
        function proof(pre=''){
            const kind=$(pre+'method').value;
            const pass=needsPassword(pre)?$(pre+'password').value:'';
            if(needsPassword(pre))check(pass.length>=12&&pass.length<=256,'Use a volume password with 12 to 256 characters.');
            if(kind==='device')return Keys.device(!pre);
            if(kind==='passkey')return Keys.passkey(pass);
            if(kind==='account')return Keys.account(user,pass);
            return pass;
        }
        function clearPass(){
            $('password').value=$('unlock-password').value='';$('show').checked=false;$('password').type='password';
        }
        function release(){
            for(const v of unlocked)v.lock();
            unlocked=[];source=null;items=[];plan=null;prefix='';dirty=false;combining=[];replacePath=null;
            $('volumes').replaceChildren();$('keep').checked=false;clearPass();searchPage=0;
        }
        function reset(silent=false){
            if(!silent&&dirty&&!confirm('Discard the unsaved changes in this tab and lock the open volumes?'))return;
            running?.abort();release();imports=[];picked.clear();lastSave=null;
            toggle('success',false);$('label').value='My files';
            if($('dialog').open)close();
            for(const field of $('inputs').querySelectorAll('input'))field.value='';
            page('work');render();notify(silent?'':'Files closed and volumes locked.');
        }
        function signOut(expired=false){
            const old=user;
            user=null;clearTimeout(expiryTimer);reset(true);
            if(old)old.logout().catch(()=>{});
            cmd('account').innerHTML=icon('shield')+'Jet account';
            methods();methods('unlock-');
            notify(expired?'Your Jet sign-in ended. Open the archive again to continue.':'Signed out and locked.');
        }
        on('account',()=>{
            if(user){if(!dirty||confirm('Lock these files and discard unsaved changes?'))signOut();return;}
            const intro=el('p','Use the account and stream approved on this Jet. Your volume key stays encrypted.');
            const [u,userId]=field('Account ID','text'),[s,stream]=field('Stream name','text');
            const [r,record]=field('Public passkey record','file');
            record.accept='.json,application/json';
            let saved;
            try{saved=JSON.parse(localStorage.getItem('safecloud.account.public.v1'));}catch(_){}
            if(saved?.record?.origin===location.origin){
                userId.value=saved.user;stream.value=saved.stream;
                r.prepend(el('span','Using your saved public record. Choose another file to switch.','sc-note'));
            }
            const link=el('a','Set up or link a passkey');
            link.href='/Safecloud/account/';link.target='_blank';link.rel='noopener noreferrer';
            const login=button('Sign in with passkey',async()=>{
                const f=record.files[0];
                check(!f||f.size<4096,'Choose a public passkey record.');
                const info=f?JSON.parse(await f.text()):saved?.record;
                close();
                await task('Verifying your Jet account…',async({signal})=>{
                    const session=await Keys.login(info,userId.value.trim(),stream.value.trim());
                    if(signal.aborted){await session.logout();A.cancelled(signal);}
                    user=session;
                    expiryTimer=setTimeout(()=>signOut(true),Math.max(0,user.session.exp*1000-Date.now()));
                    cmd('account').textContent='Sign out · '+session.session.userId;
                    methods('','account');methods('unlock-','account');
                    notify('Your Jet vault is unlocked. Choose an archive or select files.');
                });
            },'sc-primary','shield');
            modal('Jet account',[intro,u,s,r,login,link]);
        });
        on('reset',()=>reset());
        on('work',()=>page('work'));
        on('open',async()=>{page('open');if(api)await drives();});
        global.addEventListener('pagehide',()=>{if(user)signOut();else reset(true);});
        global.addEventListener('beforeunload',e=>{
            if(running||dirty){e.preventDefault();e.returnValue=true;}
        });
        function resetQuote(){
            checked=null;paid=null;
            toggle('offer',false);toggle('checkout',false);$('pay').removeAttribute('href');
            $('allowance').textContent=hosted?'This Jet can offer temporary storage. Check space before uploading.':
                'Use a Jet you trust. Only encrypted data goes to the Jet.';
            $('save-text').textContent=combining.length?'Combine & save':network()?'Encrypt & upload':'Encrypt & save';
            cmd('save').disabled=!preview();
        }
        function destInfo(){
            const dest=$('destination').value;
            toggle('keep-line',source?.count>1&&!source.partial&&dest!=='replace');
            showChanged();
            const drive=places.find(p=>p.id===dest),estimate=preview();
            toggle('network',network());
            const notes={
                jet:'Free backups are temporary and may be evicted. Keep your own copy.',
                file:global.showSaveFilePicker?'Choose a folder on your computer or a connected drive when you save.':'Your browser will download a .safecloud archive.',
                replace:'Replace the file you opened. Keep another copy before saving changes.'
            };
            $('dest-info').textContent=drive?((drive.local?'Local backup folder':'Safecloud folder on this drive')+
                ' · '+size(drive.free)+' free'+(estimate?' · about '+size(estimate)+' needed':'')):(notes[dest]||'');
            const unavailable=drive&&(!drive.writable||drive.free<estimate);
            if(unavailable)$('dest-info').textContent='This drive cannot fit the archive. Choose another destination.';
            cmd('save').disabled=!estimate||!!unavailable;
            cmd('check').disabled=!estimate;
            methods();
            const choices=$('choices');
            choices.replaceChildren();
            if(!plan&&!combining.length){
                const names={file:'File or USB drive',jet:hosted?'This Jet':'Safecloud Jet'};
                const notes={file:'Keep a portable .safecloud file.',jet:'Try temporary storage. Free copies can be evicted.'};
                for(const item of $('destination').options){
                    const drive=places.find(p=>p.id===item.value);
                    const group=el('span');
                    group.append(el('strong',names[item.value]||drive?.name),
                        el('small',notes[item.value]||(drive?.writable?size(drive.free)+' available':'Read only')));
                    const b=button('',()=>{
                        $('destination').value=item.value;changeJet();
                    },'sc-choice',item.value==='jet'?'cloud':item.value==='file'?'folder':'disk');
                    b.dataset.place=item.value;b.disabled=item.disabled;b.append(group);
                    b.setAttribute('aria-pressed',String(item.value===dest));choices.append(b);
                }
            }
        }
        function destinations(){
            const select=$('destination');
            const initial=targetSet?select.value:api?'local':hosted||config.suggestedJet?'jet':'file';
            select.replaceChildren();
            const estimate=preview();
            for(const p of places){
                const enough=p.writable&&estimate<=p.free;
                option(select,p.name+' · '+(p.writable?enough?size(p.free)+' free':'Not enough space':'Read only'),p.id);
                select.lastElementChild.disabled=!enough;
            }
            option(select,global.showSaveFilePicker?'Save to a file or USB drive':'Download archive','file');
            option(select,hosted?'This Jet':'Safecloud Jet','jet');
            if(source?.handle&&!source.partial&&unlocked.length&&!combining.length)
                option(select,'Replace the opened file','replace');
            const choice=[...select.options].find(e=>e.value===initial);
            if(choice)select.value=initial;
            else select.value='file';
            targetSet=!!places.length||!api;
            resetQuote();destInfo();
        }
        async function drives(){
            if(!api)return;
            const result=await (await api('/api/archives')).json();
            places=result.places;archives=result.archives.map(a=>({...a,desktop:true}));
            const available=new Set(sources().map(x=>x.id));
            for(const id of picked)if(!available.has(id))picked.delete(id);
            destinations();showSources();
        }
        function changeJet(){
            resetQuote();destInfo();
        }
        $('destination').onchange=changeJet;$('jet').oninput=changeJet;
        $('keep').onchange=()=>destinations();
        on('scan',async()=>{await drives();notify('Drive list refreshed.');});
        on('refresh',async()=>{await drives();notify('Drive list refreshed.');});
        on('rescan',async()=>{await drives();notify('Drives and saved archives refreshed.');});
        const terms=r=>Network.wei(r.amountWei)+' Safebux for '+size(r.bytes)+' · '+r.days+(r.days===1?' day':' days');
        async function available(jet,signal){
            const estimate=preview();check(estimate,'Choose files first.');
            const info=await Network.info(jet,estimate,signal);
            checked={info,estimate,origin:jet.origin};
            const f=info.free;
            const hour=f.seconds>=3600?Math.round(f.seconds/36)/100+' h':Math.round(f.seconds/60)+' min';
            $('allowance').textContent=f.backend?
                size(f.left)+(f.backend==='jet'?' free for up to '+hour+' · temporary Jet cache':' free on participating Drops · subject to eviction')+
                '. '+(info.canSave?'This backup fits.':'This backup needs about '+size(info.cost)+'.'):'No free storage is available on this Jet.';
            toggle('offer',!!info.reservation);
            if(info.reservation)$('terms').textContent='Reserved space · '+terms(info.reservation);
            cmd('save').disabled=!info.canSave;
            if(!info.canSave){
                notify(info.reservation?'The free allowance is too small. Review the Safebux reservation or save a local file.':
                    'This backup exceeds the available free space. Save to a file or choose a different Jet.',true);
            }
            return info.canSave;
        }
        on('check',()=>task('Checking available space…',async({signal})=>{
            resetQuote();cmd('save').disabled=true;
            await available(connection(),signal);
        }));
        on('quote',()=>task('Checking the reservation terms…',async({signal})=>{
            const jet=connection();
            check(checked?.origin===jet.origin&&checked?.estimate===preview(),'Check space for this selection first.');
            const q=await Network.quote(jet,preview(),checked.info.reservation,signal);
            paid=q;
            const url=new URL(q.checkout);
            const link=$('pay');
            link.href=url.href;
            link.textContent='Continue to '+url.hostname+' · '+Network.wei(q.terms.amountWei)+' Safebux ↗';
            $('terms').textContent=terms(q.terms)+' · Quote ends '+date(q.expires*1000)+'.';
            toggle('checkout',true);
            cmd('save').disabled=!checked.info.canSave;
        }));
        on('payment',()=>$('payment').click());
        $('payment').onchange=()=>attempt(async()=>{
            const file=$('payment').files[0];$('payment').value='';
            if(!file)return;
            check(paid&&file.size<=12000,'Choose the receipt for the current quote.');
            const payment=JSON.parse(await file.text());
            check(payment?.sub==='safecloud:storage-payment:v1'&&payment.stm?.quoteId===paid.terms.quoteId,
                'Choose the signed payment receipt for this quote.');
            paid.payment=payment;cmd('save').disabled=false;
            $('save-text').textContent='Verify receipt & upload';
            notify('Receipt selected. The Jet will verify it before storage is allocated.');
        });
        function downloadLink(link){
            Store.download(new File([JSON.stringify(link)],Store.nameFor('link'),{type:'application/json'}),Store.nameFor('link'));
        }
        on('get-link',()=>downloadLink(lastSave.link));
        function remember(input){
            const item={...input,id:'browser-'+(++seq)};
            imports.unshift(item);
            return item;
        }
        async function save(){
            const estimate=preview();
            check(estimate,'Choose files first.');
            const compose=!!combining.length;
            const dest=$('destination').value,label=$('label').value.trim();
            if(!compose)A.safeName(label);
            const isPaid=!!paid?.payment;
            if(dest==='replace'&&!confirm('Replace the open .safecloud file with this version? Keep another copy before continuing.'))return;
            const proofPromise=compose?null:proof();
            const tag=compose?'Combining encrypted volumes':network()?'Encrypting & uploading':'Encrypting';
            const count=compose?0:Math.min(plan.pieces,A.width());
            const message=tag+(count>1?' · up to '+count+' chunks at once':'');
            await task(message,async options=>{
                const {signal}=options;
                if(!compose&&source){
                    options.preserve=carried();
                    if(options.preserve.length)options.position=source.volumes.indexOf(active().volume);
                }
                let target;
                // A native file picker needs the same user gesture as Save.
                const pickedFile=dest==='file'?Store.saveFile({estimate}):null;
                const [secret,file]=await Promise.all([proofPromise,pickedFile]);
                if(dest==='file')target=file;
                else if(dest==='replace')target=await Store.fileTarget(source.handle);
                else if(dest==='jet'){
                    const jet=connection();
                    if(!isPaid){
                        if(!checked||checked.estimate!==estimate||checked.origin!==jet.origin){
                            phase('Checking the free allowance…');
                            if(!await available(jet,signal))return;
                        }
                        check(checked.info.canSave,'Choose an available storage option.');
                    }else check(checked?.origin===jet.origin&&checked.estimate===estimate,'Review the changed reservation.');
                    phase(message);
                    target=await Network.target(jet,estimate,{signal,paid:isPaid?paid:null});
                }else target=await Store.driveTarget(api,dest,estimate);
                toggle('success',false);
                const before=performance.now();
                const result=compose?await A.compose(combining,target,options):await A.create(items,secret,label,target,options);
                const elapsed=(performance.now()-before)/1000;
                const saved=result.saved;
                clearPass();dirty=false;lastSave=saved;
                let recent;
                if(saved.link){
                    const link=saved.link;
                    // Public display hints travel with the private link. Only the
                    // authenticated archive itself determines what can unlock it.
                    if(!compose)link.access=typeof secret==='string'?{kind:'password'}:
                        {kind:secret.kind,password:!!secret.password};
                    recent=remember({link,bytes:link.bytes,name:'Jet backup · '+new URL(link.origin).host});
                    $('read-jet').value=link.origin;
                    $('saved-title').textContent=link.backend==='reserved'?'Reserved backup stored':'Temporary backup uploaded';
                    $('saved-info').textContent=instr+(link.backend==='drops'?' These Drops may evict your backup at any time.':
                        (link.backend==='reserved'?' Reservation ends ':' Cache expires by ')+date(link.until*1000)+'.');
                    downloadLink(link);
                }else{
                    $('saved-title').textContent=saved.download?'Encrypted archive ready to download':'Encrypted archive saved';
                    $('saved-info').textContent=saved.name+(saved.download?' · Check your downloads.':'');
                    if(saved.handle){
                        recent=remember({file:await saved.handle.getFile(),handle:saved.handle,bytes:result.bytes,name:saved.name});
                        if(dest==='replace'){
                            imports=imports.filter(x=>x===recent||x.handle!==saved.handle);
                            release();render();
                        }
                    }else if(saved.place){
                        try{await drives();recent=archives.find(x=>x.place===saved.place&&x.name===saved.name);}
                        catch(_){$('saved-info').textContent+=' · Refresh drives to open it.';}
                    }
                }
                if(recent&&!compose)recent.access=typeof secret==='string'?{kind:'password'}:
                    {kind:secret.kind,password:!!secret.password};
                saved.recent=recent;
                $('saved-title').textContent+=' · '+size(result.bytes);
                $('saved-info').textContent+=' '+result.pieces.toLocaleString()+' encrypted '+(result.pieces===1?'chunk':'chunks')+
                    ' in '+Math.max(.1,elapsed).toFixed(1)+' s.';
                cmd('get-link').hidden=!saved.link;cmd('browse').hidden=!recent;
                resetQuote();showChanged();toggle('success',true);
                $('success').scrollIntoView({block:'nearest'});
            });
        }
        on('save',save);
        on('browse',()=>{picked=new Set([lastSave.recent.id]);page('open');});
        function showSources(){
            const collection=$('sources');
            collection.replaceChildren();
            for(const item of sources()){
                const row=el('label',undefined,'sc-source');
                const input=el('input');
                input.type='checkbox';
                input.checked=picked.has(item.id);
                input.onchange=()=>{
                    if(input.checked)picked.add(item.id);else picked.delete(item.id);
                    displayChoice();
                };
                const meta=el('span');
                let locationName=item.desktop?places.find(p=>p.id===item.place)?.name:item.link?'Jet link':'Selected file';
                meta.append(el('strong',item.name),el('small',locationName+' · '+size(item.bytes)+(item.created?' · '+date(item.created):'')));
                row.append(input,meta);collection.append(row);
            }
            if(!collection.childElementCount)collection.append(el('p',api?'No archives found on connected drives.':'Your selected archives will appear here.','sc-note'));
            displayChoice();
        }
        function displayChoice(){
            const selected=selection(),single=selected.length===1,first=selected[0];
            const linked=selected.filter(x=>x.link);
            $('archive-details').textContent=single?(first.name+' · '+size(first.bytes)):
                selected.length?'Select a single archive to unlock it.':'Select one archive to browse its folders.';
            toggle('origin-line',!!linked.length);
            if(single&&first.access&&!first.link){
                methods('unlock-',first.access.kind);
                $('unlock-extra').checked=!!first.access.password;hints('unlock-');
            }
            if(linked.length){
                const names=new Set(linked.map(x=>x.link.origin));
                $('original').textContent='The link lists '+[...names].join(', ')+'. '+
                    (hosted?'This page will ask only the current Jet.':'Confirm a Jet address you trust before opening.');
                const hint=single&&first.link.access;
                if(hint&&typeof hint.kind==='string'&&Object.hasOwn(modeName,hint.kind)){
                    methods('unlock-',hint.kind);
                    $('unlock-extra').checked=hint.password===true;hints('unlock-');
                    $('archive-details').textContent+=' · '+modeName[hint.kind]+(hint.password===true?' and password':'');
                    if($('unlock-method').value!==hint.kind)
                        $('archive-details').textContent+='. Open this link on the original website or Jet to use its passkey.';
                }
            }
            cmd('unlock').disabled=cmd('export').disabled=!single;
            cmd('combine').disabled=selected.length<2;
        }
        async function loadSource(input){
            if(input.desktop)return Store.driveSource(api,input);
            if(input.link)return Network.source(connection(true),input.link);
            return A.asSource(input.file);
        }
        async function importFiles(files,handles){
            if(!files.length)return;
            const next=[];
            for(const [i,file] of files.entries()){
                if(/\.json$/i.test(file.name)){
                    check(file.size<=36*1024*1024,'Choose a small Safecloud link file.');
                    const link=Network.validate(JSON.parse(await file.text()));
                    next.push(remember({link,bytes:link.bytes,name:file.name}));
                }else{
                    check(/\.safecloud$/i.test(file.name),'Choose a .safecloud archive or a Jet link file.');
                    next.push(remember({file,handle:handles?.[i],bytes:file.size,name:file.name}));
                }
            }
            picked=new Set(next.map(x=>x.id));
            page('open');
            if(next.length===1&&!next[0].link){
                const volumes=await A.inspect(await loadSource(next[0]));
                const p=volumes[0].node.meta.protection;
                methods('unlock-',p?.kind||'password');
                $('unlock-extra').checked=!!p?.password;hints('unlock-');
                $('archive-details').textContent=next[0].name+' · '+[...new Set(volumes.map(v=>modeName[v.node.meta.protection?.kind||'password']))].join(', ');
            }
        }
        on('access',async()=>{
            const handles=await global.showOpenFilePicker({multiple:true,types:[{description:'Safecloud archive',
                accept:{'application/octet-stream':['.safecloud']}}]});
            await importFiles(await Promise.all(handles.map(h=>h.getFile())),handles);
        });
        for(const id of ['import','link']){
            on(id,()=>$(id).click());
            $(id).onchange=()=>{
                const files=Array.from($(id).files);$(id).value='';
                attempt(()=>importFiles(files));
            };
        }
        function agree(){
            return !dirty||confirm('Discard the unsaved changes in this tab?');
        }
        function showVolume(index){
            const v=unlocked[index];
            items=v.entries.slice();prefix='';dirty=false;
            $('volumes').value=String(index);
            $('label').value=v.label;
            const p=v.volume.node.meta.protection;
            $('extra').checked=!!p?.password;
            methods('',p?.kind||'password');
            render();
        }
        $('volumes').onchange=()=>{
            if(!agree()){$('volumes').value=$('volumes').dataset.previous;return;}
            showVolume(Number($('volumes').value));
        };
        on('unlock',async()=>{
            const sel=selection()[0];
            check(sel,'Select an archive.');
            if(!agree())return;
            await task('Unlocking the folder index…',async({signal})=>{
                const [input,access]=await Promise.all([loadSource(sel),proof('unlock-')]);
                const {opened,locked,volumes}=await A.open(input,access);
                A.cancelled(signal);
                release();unlocked=opened;source={...sel,count:volumes.length,volumes,partial:volumes.some(v=>v.partial)};
                // A local volume stays local unless the owner changes the
                // destination. Never trust a host copied from an imported link.
                $('destination').value=sel.link?'jet':sel.desktop?sel.place:'file';
                if(sel.link&&!hosted)$('jet').value=connection(true).origin;
                targetSet=true;
                for(const [i,v] of opened.entries())option($('volumes'),v.label,String(i));
                showVolume(0);page('work');
                notify(locked?'Opened '+opened.length+' of '+source.count+' volumes. Other volumes remain locked.':
                    'Unlocked. Open a folder or choose a file to restore or edit.');
            });
        });
        on('export',async()=>{
            const sel=selection()[0];check(sel,'Select an archive.');
            await task('Copying the encrypted archive…',async options=>{
                const target=await Store.saveFile({estimate:sel.bytes});
                await Store.copy(await loadSource(sel),target,options);
                notify('Encrypted copy saved. Keep its key or password separately.');
            });
        });
        on('combine',async()=>{
            if(!agree())return;
            await task('Reading encrypted folder indexes…',async({signal})=>{
                const volumes=[];
                for(const item of selection()){
                    volumes.push(...await A.inspect(await loadSource(item)));
                    A.cancelled(signal);
                }
                check(volumes.length<=128,'Combine up to 128 volumes at once.');
                check(!volumes.some(v=>v.partial),'This archive also contains unsupported entries. Keep the original and save a single volume first.');
                check(new Set(volumes.map(v=>v.id)).size===volumes.length,'One of the selected volumes appears twice.');
                release();combining=volumes;
                $('combine-info').textContent=volumes.length+' volumes · '+size(preview())+' estimated';
                render();page('work');
            });
        });
        function showChanged(){
            $('changes').textContent=dirty?(source?'Changes are in this tab. Save a new version to keep them.':'Ready to encrypt on this device.'):'';
            if(source?.partial)$('changes').textContent+=' This archive has other entries. You can save a new file with the selected volume.';
            else if(source?.count>1)$('changes').textContent+=carried().length?
                ' Your other volumes will be copied with their original keys.':' This copy will include only the selected volume.';
        }
        function go(path){
            prefix=path;searchPage=0;list();
        }
        function list(){
            const crumbs=$('crumbs'),box=$('list');
            box.replaceChildren();crumbs.replaceChildren(button('All files',()=>go(''),'sc-quiet'));
            let path='';
            for(const part of prefix.split('/').filter(Boolean)){
                path+=part+'/';
                const here=path;
                crumbs.append(el('span','/'),button(part,()=>go(here),'sc-quiet'));
            }
            const rows=items.filter(e=>e.path.startsWith(prefix)&&!e.path.slice(prefix.length).includes('/'))
                .sort((a,b)=>a.kind===b.kind?a.path.localeCompare(b.path):a.kind==='directory'?-1:1);
            const max=100;
            if(searchPage&&searchPage*max>=rows.length)searchPage=0;
            for(const e of rows.slice(searchPage*max,(searchPage+1)*max)){
                const isDir=e.kind==='directory';
                const row=el('div',undefined,'sc-row');
                const name=fileName(e.path);
                const title=button(name,()=>isDir?go(e.path+'/'):inspectEntry(e),'sc-item'+(isDir?' sc-dir':''),
                    isDir?'folder':film(e)?'film':'file');
                const more=button('',()=>inspectEntry(e),'sc-quiet sc-more','more');
                more.setAttribute('aria-label','Actions for '+name);
                row.append(title,el('span',isDir?'Folder':size(e.size)),more);
                box.append(row);
            }
            if(!rows.length)box.append(el('p','This folder is empty. Add files or create a folder.','sc-note'));
            if(rows.length>max){
                const nav=el('div',undefined,'sc-line');
                const prev=button('Previous',()=>{searchPage--;list();});
                const next=button('Next',()=>{searchPage++;list();});
                prev.disabled=!searchPage;next.disabled=(searchPage+1)*max>=rows.length;
                nav.append(prev,el('span',(searchPage+1)+' / '+Math.ceil(rows.length/max)),next);box.append(nav);
            }
            const count=items.filter(x=>x.kind==='file').length;
            $('total').textContent=count.toLocaleString()+(count===1?' file':' files')+' · '+size(plan?.size);
            cmd('restore-folder').disabled=!rows.length;
        }
        function render(){
            plan=items.length?A.prepare(items):null;
            items=plan?.entries||[];
            const compose=!!combining.length;
            toggle('first',!plan&&!compose);toggle('settings',!!plan||compose);
            cmd('work').lastChild.textContent=plan||compose?'Files':'New backup';
            toggle('empty',!plan&&!compose);toggle('browser',!!plan&&!compose);toggle('composing',compose);
            toggle('key-settings',!compose);toggle('name-line',!compose);
            toggle('volume-box',unlocked.length>1);
            $('volumes').dataset.previous=$('volumes').value;
            $('volume-title').textContent=active()?.label||'Selected files';
            $('more').hidden=true;toggle('success',false);
            cmd('reset').hidden=!(plan||source||compose||imports.length);
            list();showChanged();destinations();
        }
        function update(next){
            const result=next.length?A.prepare(next):null;
            items=result?.entries||[];
            if(prefix&&!items.some(x=>x.path+'/'===prefix))prefix='';
            dirty=true;notify();render();
        }
        function add(additions){
            if(!additions.length)return;
            const existing=new Map(items.map(x=>[x.path,x]));
            const paths=new Set();
            let conflict=false;
            for(const item of additions){
                check(!paths.has(item.path),'Two selected files use the same name. Choose them separately.');
                paths.add(item.path);
                const old=existing.get(item.path);
                check(!old||old.kind===item.kind,'Rename the existing file or folder first.');
                if(old?.kind==='file')conflict=true;
                existing.set(item.path,item);
            }
            if(conflict&&!confirm('Replace files with matching names in this draft?'))return;
            if(!items.length&&additions[0].path.includes('/')&&$('label').value==='My files')
                $('label').value=additions[0].path.split('/')[0];
            update([...existing.values()]);
        }
        on('add',()=>toggle('more',$('more').hidden));
        for(const id of ['files','video','folder']){
            on(id,async()=>{
                if(id!=='folder'||!global.showDirectoryPicker){$(id).click();return;}
                try{
                    const handle=await global.showDirectoryPicker({mode:'read'});
                    await task('Reading folder names…',async({signal})=>{
                        const entries=await Store.selection(handle,prefix,[],signal);
                        A.cancelled(signal);add(entries);
                    });
                }catch(e){
                    if(e.name!=='SecurityError')throw e;
                    $(id).click();
                }
            });
            $(id).onchange=()=>{
                const files=Array.from($(id).files);$(id).value='';
                attempt(()=>add(files.map(file=>A.fromFile(file,prefix+(file.webkitRelativePath||file.name)))));
            };
        }
        const zone=$('zone');
        for(const type of ['dragover','dragenter'])zone.addEventListener(type,e=>{
            e.preventDefault();if(!running)zone.classList.add('sc-hover');
        });
        zone.addEventListener('dragleave',()=>zone.classList.remove('sc-hover'));
        zone.addEventListener('drop',e=>{
            e.preventDefault();zone.classList.remove('sc-hover');
            if(running||combining.length)return;
            const files=Array.from(e.dataTransfer.files),entries=Array.from(e.dataTransfer.items);
            attempt(async()=>{
                if(entries.length&&entries.every(item=>item.getAsFileSystemHandle)){
                    const handles=await Promise.all(entries.map(x=>x.getAsFileSystemHandle()));
                    const result=[];
                    for(const handle of handles.filter(Boolean))await Store.selection(handle,prefix,result);
                    if(result.length){add(result);return;}
                }
                check(!entries.some(entry=>entry.webkitGetAsEntry?.()?.isDirectory),'Use Choose folder to include its contents.');
                add(files.map(f=>A.fromFile(f,prefix+f.name)));
            });
        });
        function nameDialog(entry){
            const [row,input]=field(entry?'Name':'Folder name','text',entry?fileName(entry.path):'');
            input.maxLength=255;
            const issue=el('p','','sc-note');
            const apply=button(entry?'Rename':'Create folder',()=>{
                try{
                    const name=A.safeName(input.value.trim());
                    const path=prefix+name;
                    if(path===entry?.path){close();return;}
                    check(!items.some(i=>i.path===path),'That name is already in use.');
                    if(entry){
                        update(items.map(x=>x===entry||x.path.startsWith(entry.path+'/')?
                            {...x,path:path+x.path.slice(entry.path.length)}:x));
                    }else update([...items,A.directory(path)]);
                    close();
                }catch(error){issue.textContent=error.message;}
            },'sc-primary');
            input.onkeydown=e=>{if(e.key==='Enter')apply.click();};
            modal(entry?'Rename':'New folder',[row,issue,apply]);input.focus();input.select();
        }
        on('new-folder',()=>nameDialog(null));
        async function restore(e){
            close();
            await task('Restoring '+fileName(e.path)+'…',async options=>{
                const target=await Store.saveFile({name:fileName(e.path),estimate:e.size,archive:false});
                await A.restore(e,target,options);
                notify('Restored '+fileName(e.path)+'.');
            });
        }
        function inspectEntry(e){
            const isFile=e.kind==='file',row=el('div',undefined,'sc-actions');
            const name=fileName(e.path);
            if(isFile){
                row.append(button('Restore file',()=>restore(e),'sc-primary','down'));
                if(textFile(e))row.append(button('Edit text',async()=>{
                    close();
                    const bytes=await e.read(0,e.size);
                    let content;
                    try{content=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
                    finally{bytes.fill(0);}
                    const area=el('textarea');area.value=content;area.rows=12;
                    area.setAttribute('aria-label','File contents');area.spellcheck=false;
                    const err=el('p','','sc-note');
                    const save=button('Apply changes',()=>{
                        const text=content.includes('\r\n')?area.value.replace(/\r?\n/g,'\r\n'):area.value;
                        const file=new File([text],name,{type:'text/plain'});
                        if(file.size>A.CHUNK){err.textContent='Keep edited text within 1 MiB.';return;}
                        update(items.map(i=>i===e?A.fromFile(file,i.path):i));close();
                    },'sc-primary');
                    modal(name,[area,err,save]);
                },'sc-alt','pen'));
                row.append(button('Replace file',()=>{replacePath=e.path;close();$('replace').click();}));
            }else row.append(button('Open folder',()=>{go(e.path+'/');close();},'sc-primary','folder'));
            row.append(button('Rename',()=>nameDialog(e)),button('Remove from draft',()=>{
                if(!confirm('Remove '+name+(isFile?'':' and its contents')+' from this draft?'))return;
                update(items.filter(x=>x!==e&&!x.path.startsWith(e.path+'/')));close();
            },'sc-warn'));
            const detail=el('p',isFile?size(e.size)+(e.modified?' · '+date(e.modified):''):'Folder');
            modal(name,[detail,row]);
        }
        $('replace').onchange=()=>{
            const f=$('replace').files[0];$('replace').value='';
            if(f&&replacePath)attempt(()=>update(items.map(x=>x.path===replacePath?A.fromFile(f,replacePath):x)));
            replacePath=null;
        };
        on('restore-folder',()=>task('Restoring '+basename()+'…',async options=>{
            const folder=await Store.restoreFolder(items,prefix,options);
            notify('Saved the restored files in '+folder+'.');
        }));
        async function reviewSync(list,handle=null){
            const dirName=handle?.name||list[0]?.path?.split('/')[0];
            check(dirName,'Choose a folder that contains files.');
            const root=prefix||(!prefix&&items.find(i=>i.path===dirName&&i.kind==='directory')?dirName+'/':'');
            const selected=list.filter(e=>e.path!==dirName).map(e=>({...e,path:e.path.slice(dirName.length+1)}));
            const changes=await task('Comparing folder contents…',({signal})=>
                Sync.compare(items,selected,root,{signal,write:!!handle,progress:(n,t)=>status(n,t,'entries')}));
            if(!changes.length){notify('This folder already matches the archive.');return;}
            const help=el('p','Comparing '+dirName+' with '+(root||'the archive root')+'. Changes to the archive stay in the draft until you save. Missing files are kept.');
            const rows=el('div',undefined,'sc-diff');
            const count=el('p','','sc-note');
            function summary(){
                const take=changes.filter(c=>c.action==='import').length;
                const writes=changes.filter(c=>c.action==='restore').length;
                count.textContent=take+' to the archive · '+writes+' to the folder';
            }
            for(const c of changes){
                const row=el('label',undefined,'sc-sync-row'),name=el('span',c.path);
                name.append(el('small',c.disk&&c.archive?'Different contents':c.disk?'Only in folder':'Only in archive'));
                const select=el('select');option(select,'Skip','skip');
                if(c.disk)option(select,'Use folder copy','import');
                if(c.archive&&handle)option(select,'Use archive copy','restore');
                select.value=c.action;
                select.onchange=()=>{c.action=select.value;summary();};
                row.append(name,select);rows.append(row);
            }
            summary();
            const apply=button('Apply selected changes',async()=>{
                const writing=changes.filter(x=>x.action==='restore');
                const overwrite=writing.filter(x=>x.disk).length;
                if(writing.length&&!confirm('Write '+writing.length+' items to '+dirName+'? '+overwrite+' existing files will be replaced.'))return;
                close();
                await task('Syncing selected files…',async({signal})=>{
                    const result=await Sync.apply(items,changes,root,handle,{signal,progress:(a,b)=>status(a,b,'entries')});
                    if(result.imported)update(result.entries);
                    notify(result.imported+' copied into this draft. '+result.restored+' written to your folder.'+
                        (result.imported?' Save the archive to keep your changes.':''));
                });
            },'sc-primary','sync');
            if(!handle)help.textContent+=' This browser can import folder changes. Restore files individually to copy them back.';
            modal('Review folder sync',[help,rows,count,apply]);
        }
        on('sync',async()=>{
            if(!global.showDirectoryPicker){$('sync').click();return;}
            const handle=await global.showDirectoryPicker({mode:'readwrite'});
            await reviewSync(await Store.selection(handle),handle);
        });
        $('sync').onchange=()=>{
            const selected=Array.from($('sync').files);$('sync').value='';
            if(selected.length)attempt(()=>reviewSync(selected.map(f=>A.fromFile(f))));
        };
        methods();methods('unlock-');render();
        if(api)attempt(drives);
        if(!global.isSecureContext||!crypto.subtle){
            for(const b of root.querySelectorAll('button'))b.disabled=true;
            notify('Open this page over HTTPS or on localhost to encrypt and restore files safely.',true);
        }
        return {open(){page('open');if(api)attempt(drives);},work(){page('work');},
            refresh(){if(api&&!running)attempt(drives);},
            lock(){if(user)signOut();else reset(true);},busy:()=>!!running};
    }
    global.SafecloudFiles=Object.freeze({mount});
})(globalThis);
