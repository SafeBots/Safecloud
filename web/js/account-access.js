/* Manage only this browser's app passkey. All account entitlements are
   preconfigured on the Jet. No secret, session, note or link goes in a URL. */
(() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const protocol = window.SafecloudIdentityProtocol;
    const sdk = window.SafecloudIdentity;
    const saved = 'safecloud.account.public.v1';
    const noteLabel = 'safecloud:account:note:v1';
    const hex = value => Array.from(new Uint8Array(value), b => b.toString(16).padStart(2,'0')).join('');
    const time = at => new Date(at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'});
    let record = null;
    let account = null;
    let pendingTimer, sessionTimer, busy = false;
    $('address').textContent = location.origin;

    function status(text, problem = false) {
        const el = $('account-status');
        el.classList.toggle('problem', problem);
        el.textContent = text;
        if (text && (el.getBoundingClientRect().bottom < 0 || el.getBoundingClientRect().top > innerHeight)) {
            el.scrollIntoView({block:'center'});
        }
    }
    function problem(text) {
        const error = Error(text);
        error.forVisitor = true;
        throw error;
    }
    function download(name, data) {
        const a = document.createElement('a');
        const url = URL.createObjectURL(new Blob([JSON.stringify(data,null,2)+'\n'], {type:'application/json'}));
        a.href = url;
        a.download = name;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
    async function loadFile(field, max) {
        const file = field.files[0];
        if (!file || file.size > max) problem('Choose a matching Safecloud JSON file.');
        const content = await file.text();
        try { return JSON.parse(content); }
        catch (_) { problem('The selected file is not a valid Safecloud record.'); }
    }
    function identity() {
        const publisherId = $('account-id').value.trim();
        const streamName = $('account-stream').value.trim();
        if (!protocol.resource(publisherId, streamName)) {
            problem('Enter the account ID and stream name your operator assigned.');
        }
        return {publisherId, streamName, operations:['stream.read']};
    }
    function origin(field) {
        let u;
        try { u = new URL($(field).value.trim()); }
        catch (_) { problem('Enter the other HTTPS address, including any port.'); }
        if (u.protocol !== 'https:' || u.origin === location.origin ||
                ![u.origin,u.origin+'/'].includes($(field).value.trim())) {
            problem('Check the other site’s exact HTTPS address. Leave out paths and private links.');
        }
        return u.origin;
    }
    function clearRequest() {
        clearTimeout(pendingTimer);
        $('challenge').hidden = true;
        $('linking-code').textContent = '';
        $('link-end').textContent = '';
        $('complete').disabled = true;
        $('request-link').textContent = 'Get linking code';
    }
    function clearPrivate() {
        const current = account;
        account = null;
        clearTimeout(sessionTimer);
        clearRequest();
        for (const id of ['approve','finish','note-form']) $(id).reset();
        for (const id of ['account-name','grant']) $(id).textContent = '';
        for (const id of ['signed-in','linked','pending','first']) $(id).hidden = true;
        $('signed-out').hidden = false;
        return current;
    }
    function forgetRecord() {
        record = null;
        $('login').reset();
        $('enrolled').hidden = true;
        $('fingerprint').textContent = '';
        $('forget').hidden = true;
        $('current-record').textContent = 'Choose the public record from this site, or create a new passkey.';
        try { localStorage.removeItem(saved); } catch (_) { /* Storage may be disabled. */ }
    }
    function validPublic(value) {
        return protocol.exact(value, ['id','origin','publicKeySpki']) && value.origin === location.origin &&
            typeof value.id === 'string' && /^[a-zA-Z0-9_-]{1,2048}$/.test(value.id) &&
            protocol.hex(value.publicKeySpki, 182);
    }
    function setRecord(key) {
        record = null;
        $('enrolled').hidden = true;
        $('current-record').textContent = 'Choose the record for this address.';
        if (!validPublic(key)) problem('Choose the public passkey record you created on this exact site.');
        record = key;
        $('current-record').textContent = 'Public record ready for ' + location.host + '.';
        $('forget').hidden = false;
    }
    function remember(scope) {
        try {
            if ($('remember').checked) localStorage.setItem(saved, JSON.stringify({
                user:scope.publisherId, stream:scope.streamName, record
            }));
            else localStorage.removeItem(saved);
        } catch (_) {
            if ($('remember').checked) {
                $('remember').checked = false;
                status('This browser cannot remember the public record. Keep your downloaded copy.',true);
            }
        }
    }
    function requireCurrent(current) {
        if (!current || account !== current || current.session.exp * 1000 <= Date.now()) {
            throw Object.assign(Error('Session expired'), {status:401});
        }
    }
    function bind(id, eventName, task, onError) {
        $(id).addEventListener(eventName, async event => {
            event.preventDefault();
            if (busy) return;
            busy = true;
            const root = document.querySelector('.account');
            root.setAttribute('aria-busy','true');
            const active = account;
            const controls = [...root.querySelectorAll('button:enabled,input:enabled,textarea:enabled')];
            for (const control of controls) control.disabled = true;
            status('');
            try {
                if (account) requireCurrent(account);
                await task(account);
            } catch (e) {
                if (active && e.status === 401) {
                    clearPrivate();
                    status('Your sign-in ended. Sign in again to continue.',true);
                } else if (e.forVisitor) status(e.message,true);
                else if (e.name === 'NotAllowedError') status('Passkey verification was cancelled or is unavailable. Try again with a compatible passkey.',true);
                else status(onError || 'Unable to complete the request. Check this address and sign in again.',true);
            } finally {
                for (const control of controls) control.disabled = false;
                $('complete').disabled = $('challenge').hidden;
                root.removeAttribute('aria-busy');
                busy = false;
            }
        });
    }

    if (!sdk || !protocol || !window.isSecureContext || location.protocol !== 'https:' ||
            !window.PublicKeyCredential || !navigator.credentials) {
        $('signed-out').hidden = true;
        status('Open a trusted HTTPS address in a browser with WebAuthn PRF support.',true);
        return;
    }
    try {
        const remembered = JSON.parse(localStorage.getItem(saved));
        if (remembered && validPublic(remembered.record) && protocol.resource(remembered.user, remembered.stream)) {
            $('account-id').value = remembered.user;
            $('account-stream').value = remembered.stream;
            setRecord(remembered.record);
            $('remember').checked = true;
        }
    } catch (_) { /* Explicit file selection works without local storage. */ }

    bind('public-file','change',async () => {
        record = null;
        $('current-record').textContent = 'Choose the correct public record before signing in.';
        $('enrolled').hidden = true;
        setRecord(await loadFile($('public-file'), 4096));
    });
    bind('new-key','click',async () => {
        const scope = identity();
        if (record && !confirm('Create a separate passkey? Save the existing public record first. The operator must approve the new one.')) return;
        const key = await navigator.credentials.create({publicKey:{
            rp:{id:location.hostname,name:'Safecloud app account'},
            user:{id:crypto.getRandomValues(new Uint8Array(32)),name:scope.publisherId,displayName:scope.publisherId},
            challenge:crypto.getRandomValues(new Uint8Array(32)),
            pubKeyCredParams:[{type:'public-key',alg:-7}],
            authenticatorSelection:{userVerification:'required',residentKey:'required'},
            timeout:60000,attestation:'none',extensions:{prf:{}}
        }});
        if (!key.getClientExtensionResults().prf?.enabled || !key.response.getPublicKey?.()) {
            problem('This passkey needs WebAuthn PRF and ES256 support. Try a compatible browser and authenticator.');
        }
        const publicKey = key.response.getPublicKey();
        $('public-file').value = '';
        setRecord({id:key.id, origin:location.origin, publicKeySpki:hex(publicKey)});
        $('fingerprint').textContent = hex(await crypto.subtle.digest('SHA-256',publicKey));
        $('enrolled').hidden = false;
        $('enrolled').scrollIntoView({block:'nearest'});
    },'Could not create a passkey. Check your browser and authenticator.');
    bind('save-public','click',() => {
        if (record) download('safecloud-public-'+location.hostname+'.json',record);
    });
    bind('forget','click',() => {
        forgetRecord();
        status('Removed the public record from this browser. The passkey and Jet account have not changed.');
    });
    async function showVault(current) {
        const result = await current.vault.status();
        if (result.linked) await current.vault.verify();
        requireCurrent(current);
        clearRequest();
        $('signed-out').hidden = true;
        $('signed-in').hidden = false;
        $('account-name').textContent = current.session.userId;
        $('grant').textContent = current.session.scope.streamName+' · Sign-in ends at '+time(current.session.exp*1000);
        $('first').hidden = result.initialized;
        $('linked').hidden = !result.linked;
        $('pending').hidden = !result.initialized || result.linked;
        $('signed-in').scrollIntoView({block:'nearest'});
    }
    bind('login','submit',async () => {
        const scope = identity();
        const selected = record;
        if (!selected) problem('Choose your public record or create a passkey first.');
        const logged = await sdk.login(selected.id,scope);
        account = logged;
        try {
            if (!logged.vault || logged.session.userId !== scope.publisherId ||
                    logged.session.scope.streamName !== scope.streamName) {
                problem('Use an approved account that owns this stream and a passkey with WebAuthn PRF support.');
            }
            await showVault(logged);
            remember(scope);
            sessionTimer = setTimeout(() => {
                if (account !== logged) return;
                clearPrivate();
                status('Your sign-in ended. Sign in again to continue.');
            },Math.max(1, logged.session.exp*1000 - Date.now()));
        } catch (e) {
            clearPrivate();
            await logged.logout().catch(() => {});
            throw e;
        }
    },'Sign-in did not finish. Confirm this public record, account ID and stream with your operator.');
    bind('create-vault','click',async current=>{
        await current.vault.initialize();
        await showVault(current);
        status('Vault created and verified. Link a second passkey while you have access.');
    });
    bind('request-link','click',async current=>{
        clearRequest();
        const result = await current.vault.requestLink();
        requireCurrent(current);
        $('linking-code').textContent = result.code.match(/.{4}/g).join(' ');
        $('link-end').textContent = 'Expires at '+time(result.expires)+'.';
        $('challenge').hidden = false;
        $('request-link').textContent = 'Replace code';
        pendingTimer = setTimeout(() => {
            if (account !== current) return;
            clearRequest();
            status('The code expired. Request another to continue.',true);
        },Math.max(1, result.expires - Date.now()));
    });
    bind('approve','submit',async current=>{
        const address = origin('destination');
        const code = $('pair-code').value.toLowerCase().replace(/\s/g,'');
        if (!protocol.hex(code,24) || !$('owner-confirm').checked) problem('Confirm the other site and enter all 24 characters of your code.');
        await current.vault.approveLink(code,address);
        requireCurrent(current);
        $('approve').reset();
        status('Approved. Choose Finish linking in your other browser.');
    },'Could not approve. Check the destination, code and account. Keep both tabs signed in.');
    bind('finish','submit',async current=>{
        await current.vault.finishLink(origin('source'));
        await showVault(current);
        $('finish').reset();
        status('Access verified on this address. Try opening a note from your other browser.');
    },'Check the approving site and complete approval there first. If the code expired, request another.');
    bind('verify-key','click',async current=>{
        await current.vault.verify();
        requireCurrent(current);
        status('Verified. This passkey opened the stream’s encryption key.');
    });
    bind('note-form','submit',async current=>{
        const bytes = new TextEncoder().encode($('vault-note').value);
        if (!bytes.length || bytes.length > 32768) problem('Enter a note of 1 to 32,768 UTF-8 bytes.');
        try {
            const box = await current.vault.seal(noteLabel,bytes);
            requireCurrent(current);
            download('safecloud-note.json',{format:'safecloud-note-v1',box});
            status('Encrypted note saved. Open the file on the other address to test access.');
        } finally { bytes.fill(0); }
    });
    bind('sealed-note','change',async current=>{
        const field = $('sealed-note');
        try {
            const file = await loadFile(field, 46080);
            if (!protocol.exact(file,['format','box']) || file.format !== 'safecloud-note-v1') {
                problem('Choose an encrypted note created on the account page.');
            }
            const data = await current.vault.unseal(noteLabel,file.box);
            try {
                requireCurrent(current);
                if ($('vault-note').value && !confirm('Replace the test note currently displayed?')) return;
                $('vault-note').value = new TextDecoder('utf-8',{fatal:true}).decode(data);
                status('Note verified and opened on this address.');
                requestAnimationFrame(() => { if (current === account) $('vault-note').focus(); });
            } finally { data.fill(0); }
        } finally { field.value=''; }
    },'Unable to verify the note. Check the file, account and stream.');
    bind('exit','click',async current=>{
        clearPrivate();
        if (!$('remember').checked) forgetRecord();
        await current.logout();
        status('You signed out. The test note was cleared from this page.');
    },'The tab signed out. The Jet could not confirm the sign-out. The session will expire.');
    window.addEventListener('pagehide',()=>{
        const current = clearPrivate();
        if (current) current.logout().catch(()=>{});
        if (!$('remember').checked) forgetRecord();
    });
})();
