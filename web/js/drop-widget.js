'use strict';
// Small, read-only bridge. It never opens a Jet socket or fetches a user
// session. Every batch needs a new Jet-signed challenge from the selected tab.
(() => {
    const L=window.DropLink, D=window.DropInventory, here=location.origin;
    const el=id=>document.getElementById(id);
    let finished=false;
    const args=new URLSearchParams(location.hash.slice(1));
    const target=args.get('to'), session=args.get('session');
    const framed=window.self!==window.top;
    const peer=framed?window.parent:window.opener;
    const show=message=>{el('readerStatus').textContent=message;};
    el('origin').textContent=here;
    if (!peer || (framed && window.parent!==window.top) || !L.origin(target) || target===here ||
        !/^[a-f0-9]{64}$/.test(session||'')) {
        show('Start a copy from the destination Drop.');
        return;
    }
    let store, saved, challenge, permitted=false, closed=false, checking=false, waiting;
    const tell=(kind,fields={})=>{
        if (!closed) peer.postMessage({protocol:'safecloud.drop.copy.1',kind,session,...fields},target);
    };
    function stop(message) {
        if (closed) return;
        tell('blocked');
        closed=true;
        challenge=null;
        permitted=false;
        el('approval').hidden=el('allowAccess').hidden=el('deny').hidden=true;
        show(message);
    }
    function ask() {
        if (closed) return;
        challenge=L.nonce();
        tell('challenge',{nonce:challenge});
    }
    async function start(factory,gesture=false) {
        store=factory;
        try { saved=await L.settings(factory); } catch (_) { saved=null; }
        if (!saved?.key) {
            if (framed && !gesture && typeof document.requestStorageAccess==='function') {
                show('The browser may need permission to use the saved Drop at this address.');
                el('allowAccess').hidden=el('storageHelp').hidden=el('deny').hidden=false;
                tell('gesture');
                return;
            }
            return stop(framed?'Open the original address in a separate window to try again.':
                'No saved Drop is available here. Check the address and browser profile.');
        }
        show('Checking the Jet signature for '+target+'…');
        ask();
    }
    el('allowAccess').onclick=async()=>{
        el('allowAccess').disabled=true;
        try {
            // This must be the first asynchronous action of the user's click.
            // A cookie grant by itself does not prove access to IndexedDB.
            const handle=await document.requestStorageAccess({indexedDB:true});
            el('storageHelp').hidden=el('allowAccess').hidden=true;
            await start(handle?.indexedDB||window.indexedDB,true);
        } catch (_) {
            stop('The browser could not share storage. Open the original address separately.');
        }
    };
    el('deny').onclick=()=>stop('Copy canceled. The original data is unchanged.');
    el('allowTarget').onclick=async()=>{
        if (framed || closed || !waiting || waiting.expiresAt<=Date.now()) {
            return stop('This approval has expired. Start again on the new Drop.');
        }
        el('allowTarget').disabled=true;
        try {
            await L.change(p=>{
                if (!p || p.key!==saved.key) throw Error();
                return {...p,allowed:[...new Set([...p.allowed,target])]};
            },store);
            el('approval').hidden=true;
            waiting=null;
            ask();
        } catch (_) {stop('Could not save this approval.');}
    };
    window.addEventListener('message',async event=>{
        const m=event.data;
        if (closed || event.source!==peer || event.origin!==target || !m ||
            m.protocol!=='safecloud.drop.copy.1' || m.session!==session) return;
        if (m.kind==='stop') return stop('Copy paused. It is safe to close this page.');
        if (m.kind==='again' && finished && permitted && !checking) {
            finished=false;
            ask();
            return;
        }
        if (m.kind!=='request'||checking||!challenge||challenge!==m.nonce) return;
        const seed=challenge;
        challenge=null;
        checking=true;
        try {
            const permission=await L.verified(m.envelope,{kind:'proof',key:saved.key,origin:target,from:here,nonce:seed});
            const current=await L.settings(store);
            if (!current || current.key!==saved.key || closed) throw Error();
            if (!current.allowed.includes(target)) {
                if (permitted || framed) return stop('Approve this address in a separate window first.');
                waiting=permission;
                el('peer').textContent='Verified destination · '+target;
                el('approval').hidden=el('deny').hidden=false;
                show('Your saved Jet has approved this address. Confirm before copying.');
                tell('approval');
                return;
            }
            if (!permitted) {
                const summary=await D.summary(store);
                if (!summary || permission.expiresAt<=Date.now() || closed) throw Error();
                const check=await L.settings(store);
                if (check?.key!==saved.key || !check.allowed.includes(target)) throw Error();
                permitted=true;
                el('deny').hidden=false;
                tell('summary',{summary});
                show('Copying encrypted chunks to '+target+'. Keep this view open.');
            } else {
                if (!(m.after===null||typeof m.after==='string' && /^bafkrei[a-z2-7]{52}$/.test(m.after))) throw Error();
                const batch=await D.batch(store,m.after);
                if (permission.expiresAt<=Date.now() || closed) throw Error();
                const check=await L.settings(store);
                if (check?.key!==saved.key || !check.allowed.includes(target)) throw Error();
                tell('batch',{batch});
                if (batch.done) {
                    finished=true;
                    show('Last batch sent. Check the copy result on the destination Drop.');
                    return;
                }
            }
            ask();
        } catch (_) {
            stop('Copy stopped. Verify the Jet, approved address and saved data.');
        } finally {checking=false;}
    });
    show('Checking saved recovery settings…');
    start(window.indexedDB).catch(()=>stop('Try opening the original address separately.'));
})();
