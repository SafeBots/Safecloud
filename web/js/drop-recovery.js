'use strict';
(() => {
    const el=id=>document.getElementById(id);
    const L=window.DropLink, D=window.DropInventory, here=location.origin;
    const handover=el('handover');
    const sources=new Map(), targets=new Map();
    let plan=null, polling, updating=false, saving=false, active=false;
    const tell=(message,error=false)=>{
        el('linkStatus').textContent=message;
        el('linkStatus').toggleAttribute('data-error',error);
    };
    function release() {
        for (const source of sources.values()) source.remove();
        for (const target of targets.values()) target.row.remove();
        sources.clear();
        targets.clear();
    }
    function close() {
        active=false;
        clearInterval(polling);
        release();
    }
    function destination(address) {
        const row=document.createElement('div'), name=document.createElement('span');
        row.className='address-row row';
        name.className='address';
        name.textContent=address;
        const button=document.createElement('button');
        button.className='quiet';
        row.append(name,button);
        function update(p) {
            const permitted=p.allowed.includes(address);
            button.textContent=permitted?'Stop sharing here':'Allow encrypted copies';
            button.setAttribute('aria-pressed',String(permitted));
            button.setAttribute('aria-label',button.textContent+' · '+address);
        }
        button.onclick=async()=>{
            button.disabled=true;
            try {
                if (!plan || !plan.origins.includes(address) || Date.now()>=plan.expiresAt) throw Error();
                const value=await L.change(p=>{
                    if (!p || p.key!==plan.key) throw Error();
                    p.allowed=p.allowed.includes(address)?p.allowed.filter(o=>o!==address):[...p.allowed,address];
                    return p;
                });
                update(value);
                tell(value.allowed.includes(address)?
                    'Allowed '+address+' to request encrypted chunks with fresh Jet approval.':
                    'Stopped sharing with '+address+'. Previously copied chunks are unchanged.');
            } catch (_) {tell('Check the Jet and saved recovery settings before trying again.',true);}
            finally {button.disabled=false;}
        };
        return {row,update};
    }
    function show(planData,prefs) {
        const saved=!!prefs;
        handover.hidden=false;
        el('copyOptions').hidden=el('forgetRecovery').hidden=el('recoverLink').hidden=!saved;
        el('saveRecovery').hidden=saved;
        el('howLinks').hidden=saved;
        if (!saved) {release();return;}
        const out=planData.origins.filter(o=>o!==here);
        const inbound=[...new Set([...planData.sources,...out])];
        for (const [address,ctrl] of targets) if (!out.includes(address)) {
            ctrl.row.remove();
            targets.delete(address);
        }
        for (const address of out) {
            if (!targets.has(address)) {
                const ctrl=destination(address);
                targets.set(address,ctrl);
                el('allowedTargets').append(ctrl.row);
            }
            targets.get(address).update(prefs);
        }
        for (const [address,ctrl] of sources) if (!inbound.includes(address)) {
            ctrl.remove();
            sources.delete(address);
        }
        for (const address of inbound) {
            if (!sources.has(address)) {
                const ctrl=window.DropCopy.source(address,prefs.key,
                    ()=>plan && Date.now()<plan.expiresAt ? plan.sources : []);
                sources.set(address,ctrl);
                el('inboundCopies').append(ctrl.row);
            }
            sources.get(address).update(prefs);
        }
    }
    async function refresh() {
        if (updating || saving || !active) return;
        updating=true;
        el('checkLinks').disabled=true;
        let prefs;
        try {
            prefs=await L.settings();
            const next=await L.notice(prefs?.key);
            const worker=prefs && await navigator.serviceWorker.getRegistration('/Drop');
            if (!active || saving) return;
            const changed=JSON.stringify([plan?.sources,plan?.origins,plan?.targets])!==
                JSON.stringify([next.sources,next.origins,next.targets]);
            plan=next;
            show(next,prefs);
            if (prefs && (!worker?.active || worker.scope!==here+'/Drop')) {
                el('saveRecovery').hidden=false;
                el('recoverLink').hidden=true;
                tell('Your copy settings remain. Save the recovery page again while this address is online.',true);
            } else if (changed || el('linkStatus').hasAttribute('data-error')) {
                tell(prefs ? 'Saved for this browser profile. '+next.sources.length+
                    (next.sources.length===1?' source is approved.':' sources are approved.') :
                    'Optional · This Jet supports recovery at another address.');
            }
        } catch (_) {
            plan=null;
            release();
            if (!prefs) handover.hidden=true;
            else {
                handover.hidden=false;
                el('copyOptions').hidden=el('saveRecovery').hidden=true;
                el('recoverLink').hidden=el('forgetRecovery').hidden=false;
                tell('No fresh notice from the saved Jet. Copies have stopped. Check its identity and addresses.',true);
            }
        } finally {
            updating=false;
            el('checkLinks').disabled=false;
        }
    }
    function activate(registration) {
        const worker=registration.installing||registration.waiting||registration.active;
        return new Promise((resolve,reject)=>{
            if (!worker) {reject(Error());return;}
            const timer=setTimeout(()=>end(false),90000);
            function end(success) {
                clearTimeout(timer);
                worker.removeEventListener('statechange',changed);
                success?resolve():reject(Error());
            }
            function changed() {
                if (worker.state==='activated') end(true);
                else if (worker.state==='redundant') end(false);
            }
            worker.addEventListener('statechange',changed);
            changed();
        });
    }
    function savedPages(worker) {
        return new Promise((resolve,reject)=>{
            const channel=new MessageChannel();
            const timer=setTimeout(()=>done(false),12000);
            function done(ok) {
                clearTimeout(timer);
                channel.port1.close();
                if (ok) resolve();
                else reject(Error('The recovery pages are unavailable.'));
            }
            channel.port1.onmessage=e=>done(e.data===true);
            channel.port1.onmessageerror=()=>done(false);
            worker.postMessage('safecloud.drop.ready.v1',[channel.port2]);
        });
    }
    function removeSavedFiles() {
        return new Promise((resolve,reject)=>{
            const req=indexedDB.deleteDatabase('Safecloud.DropApp.v1');
            req.onsuccess=()=>resolve();
            req.onblocked=req.onerror=()=>reject(Error('Close the other recovery windows.'));
        });
    }
    async function save() {
        if (!active || !plan || saving) return;
        saving=true;
        const key=plan.key;
        let step='check the Jet identity';
        el('saveRecovery').disabled=true;
        tell('Checking the Jet and saving the public Drop interface…');
        try {
            await L.notice(key);
            step='install the recovery worker';
            const registration=await navigator.serviceWorker.register('/Drop/worker.js',{scope:'/Drop',updateViaCache:'none'});
            await activate(registration);
            step='find the saved page';
            await savedPages(registration.active);
            step='confirm the Jet identity';
            const checked=await L.notice(key);
            if (!active) return;
            step='save recovery preferences';
            const prefs=await L.change(p=>{
                if (p && p.key!==key) throw Error();
                return p||{key,allowed:[],copies:[],progress:{},known:checked.origins.filter(o=>o!==here)};
            });
            plan=checked;
            show(plan,prefs);
            tell(prefs.allowed.length ? 'Saved. Your existing copy permissions are unchanged.' :
                'Saved. Bookmark the recovery page. No other address has permission until you choose one.');
        } catch (_) {
            tell('Could not '+step+'. Check browser support, available storage and the Jet identity, then try again.',true);
        } finally {saving=false;el('saveRecovery').disabled=false;}
    }
    async function forget() {
        if (!window.confirm('Remove the saved recovery page and copy permissions here? Stored chunks and the passkey will stay on this device.')) return;
        release();
        try {
            await L.change(()=>null);
            for (const r of await navigator.serviceWorker.getRegistrations()) {
                if (r.scope===here+'/Drop') await r.unregister();
            }
            for (const name of await caches.keys()) {
                if (name.startsWith('safecloud/drop/app/v1/')) await caches.delete(name);
            }
            await removeSavedFiles();
            await refresh();
            tell('Recovery settings removed. Close other saved windows and reload this tab.');
        } catch (_) {tell('Could not remove every recovery setting. Check your browser’s site settings.',true);}
    }
    function attach() {
        if (active || location.protocol!=='https:' || !navigator.serviceWorker || !window.caches ||
            !L.origin(here) || window.top!==window.self) return;
        active=true;
        el('saveRecovery').onclick=save;
        el('forgetRecovery').onclick=forget;
        el('checkLinks').onclick=refresh;
        void refresh();
        polling=setInterval(refresh,15000);
        window.addEventListener('pagehide',close,{once:true});
    }
    // The original hostname is still the relying party. An alias is only a
    // transport destination, selected and verified before any Drop connects.
    async function route() {
        const prefs=await L.settings();
        if (!prefs) throw Error('No saved Jet identity here. Check the original address and browser profile.');
        const summary=await D.summary(window.indexedDB);
        if (!summary) throw Error('The original Drop inventory is missing in this browser profile.');
        const field=el('rejoinAddress'), result=el('rejoinResult');
        for (const address of [...new Set([...prefs.allowed,...(prefs.known||[])])]) {
            if (!L.origin(address) || address===here) continue;
            const b=document.createElement('button');
            b.textContent=address;
            b.className='quiet'; b.onclick=()=>{field.value=address;reset();field.focus();};
            el('knownTargets').append(b);
        }
        const reset=()=>{
            result.textContent='';
            field.removeAttribute('aria-invalid');
            result.removeAttribute('data-error');
        };
        const error=message=>{
            field.setAttribute('aria-invalid','true');
            result.setAttribute('data-error','');
            result.textContent=message;
        };
        field.oninput=reset;
        return new Promise(resolve=>{
            el('verifyJet').onclick=async()=>{
                let target=field.value.trim();
                if (target.endsWith('/')) target=target.slice(0,-1);
                if (!L.origin(target) || target===here) {
                    error('Use another HTTPS address without a path or login information.');
                    return;
                }
                reset();
                el('verifyJet').disabled=true;
                field.disabled=true;
                for(const b of el('knownTargets').children) b.disabled=true;
                result.textContent='Checking the replacement address…';
                try {
                    const verify=async()=>{
                        if ((await L.settings())?.key!==prefs.key) throw Error();
                        return L.verifyDestination(target,prefs.key);
                    };
                    await verify();
                    el('resume').hidden=true;
                    el('setup').hidden=false;
                    const notice=document.createElement('p');
                    notice.id='verifiedJet';
                    notice.textContent='Verified Jet · '+target+' · Original storage · '+here;
                    el('setup').querySelector('.quota-card').prepend(notice);
                    resolve({target, verify, summary});
                } catch (_) {
                    el('verifyJet').disabled=false;
                    field.disabled=false;
                    for(const b of el('knownTargets').children) b.disabled=false;
                    error('This address did not prove it is the same authorized Jet. Nothing was connected.');
                }
            };
        });
    }
    window.DropRecovery=Object.freeze({route,attach,close});
})();
