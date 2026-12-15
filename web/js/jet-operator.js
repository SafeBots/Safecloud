'use strict';
(() => {
    const $=id=>document.getElementById(id);
    const base=location.pathname.replace(/\/$/,'');
    const dec=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(s.length/4)*4,'=')),c=>c.charCodeAt(0));
    const enc=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    const hex=b=>Array.from(new Uint8Array(b),n=>n.toString(16).padStart(2,'0')).join('');
    const random=()=>crypto.getRandomValues(new Uint8Array(32));
    const run=(button,handler)=>button.onclick=async()=>{
        button.disabled=true;
        $('error').textContent='';
        try {await handler();}
        catch(e){$('error').textContent=e.name==='NotAllowedError'?'Passkey operation cancelled. Try again when ready.':e.message;}
        finally{button.disabled=false;}
    };
    if ($('create-key')) {
        $('domain').textContent='For '+location.origin;
        $('op-login').href=base.slice(0,-6);
        run($('create-key'),async()=>{
            if (!window.PublicKeyCredential || location.protocol!=='https:') throw Error('Use a passkey-capable browser on the exact HTTPS address.');
            const c=await navigator.credentials.create({publicKey:{
                challenge:random(),rp:{id:location.hostname,name:'Safecloud Jet'},
                user:{id:random(),name:'Operator at '+location.host,displayName:'Safecloud Jet operator'},
                pubKeyCredParams:[{type:'public-key',alg:-7}],
                authenticatorSelection:{userVerification:'required',residentKey:'preferred'},
                timeout:90000,attestation:'none'
            }});
            const key=c.response.getPublicKey?.();
            if (!key || c.response.getPublicKeyAlgorithm()!==-7) throw Error('Your browser must support exporting an ES256 public key.');
            const fingerprint=hex(await crypto.subtle.digest('SHA-256',key)).slice(0,24);
            $('fingerprint').textContent=fingerprint.match(/.{4}/g).join(' ');
            $('record-data').value=JSON.stringify({origin:location.origin,id:c.id,publicKeySpki:hex(key)});
            $('create-key').hidden=true;
            $('record').hidden=false;
        });
        run($('copy-key'),async()=>{
            try{await navigator.clipboard.writeText($('record-data').value);$('error').textContent='Record copied.';}
            catch(_){$('record-data').select();$('error').textContent='Copy the selected record.';}
        });
        return;
    }
    run($('signin'),async()=>{
        const r=await fetch(base+'/options',{cache:'no-store'});
        if (!r.ok) throw Error(r.status===403?'The Jet owner has not approved a passkey here.':'Challenge unavailable.');
        const pk=await r.json();
        pk.challenge=dec(pk.challenge);
        pk.allowCredentials.forEach(c=>c.id=dec(c.id));
        const a=await navigator.credentials.get({publicKey:pk});
        const response={clientDataJSON:enc(a.response.clientDataJSON),authenticatorData:enc(a.response.authenticatorData),signature:enc(a.response.signature)};
        const login=await fetch(base+'/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:a.id,response})});
        if (!login.ok) throw Error('Passkey not accepted.');
        location.reload();
    });
})();
