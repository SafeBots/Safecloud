'use strict';
(function(global){
    const A=global.SafecloudArchive;
    const {check,base64,binary}=A;
    const text=str=>new TextEncoder().encode(str);
    const usable=()=>global.isSecureContext&&global.PublicKeyCredential&&navigator.credentials&&
        !/^[0-9.]+$/.test(location.hostname)&&!location.hostname.includes(':');
    const wrap=(key,label,bytes)=>A.seal(key,bytes,['safecloud:factor:1',label]).then(base64);
    async function unwrap(key,label,value){
        try{return await A.unseal(key,binary(value,60),['safecloud:factor:1',label]);}
        catch(_){throw Error('The selected key cannot open this volume.');}
    }
    async function deviceKey(create){
        check(global.indexedDB,'Browser storage is unavailable. Use a portable password.');
        const fresh=create?await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']):null;
        const db=await new Promise((resolve,reject)=>{
            const open=indexedDB.open('safecloud-local-files',1);
            open.onupgradeneeded=()=>open.result.createObjectStore('keys');
            open.onerror=()=>reject(Error('Could not open this browser’s key store.'));
            open.onsuccess=()=>resolve(open.result);
        });
        try{
            return await new Promise((resolve,reject)=>{
                const tx=db.transaction('keys',create?'readwrite':'readonly'),keys=tx.objectStore('keys');
                const get=keys.get('device');
                let record;
                get.onsuccess=()=>{
                    record=get.result;
                    if(!record&&create){
                        record={key:fresh,id:A.hex(A.random(16))};
                        keys.add(record,'device');
                    }
                };
                tx.oncomplete=()=>record?resolve(record):reject(Error('Use the original browser profile on the original device.'));
                tx.onabort=()=>reject(Error('The browser could not keep the device key. Use a portable password.'));
            });
        }finally{db.close();}
    }
    async function device(create){
        const {key,id}=await deviceKey(create);
        check(key.type==='secret'&&!key.extractable,'This browser cannot save a device key.');
        return {kind:'device',password:'',
            async seal(label,factor){return {id,sealed:await wrap(key,label,factor)};},
            async unseal(label,box){
                check(box?.id===id,'Use the original browser profile on the original device.');
                return unwrap(key,label,box.sealed);
            }};
    }
    const recordName='safecloud.files.credential.v1';
    const prfInput=()=>crypto.subtle.digest('SHA-256',text('safecloud:files:prf:v1:'+location.hostname));
    async function prfKey(assertion){
        const value=assertion.getClientExtensionResults().prf?.results?.first;
        check(value?.byteLength===32,'Use a passkey and browser with WebAuthn PRF support.');
        try{
            const seed=await crypto.subtle.importKey('raw',value,'HKDF',false,['deriveKey']);
            return await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:text(location.hostname),
                info:text('safecloud:browser-volume:1')},seed,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
        }finally{new Uint8Array(value).fill(0);}
    }
    async function tap(id){
        const a=await navigator.credentials.get({publicKey:{
            rpId:location.hostname,challenge:A.random(32),userVerification:'required',timeout:60000,
            allowCredentials:[{type:'public-key',id:binary(id,1024)}],extensions:{prf:{eval:{first:await prfInput()}}}
        }});
        check(a&&base64(new Uint8Array(a.rawId))===id,'Choose the passkey used for this archive.');
        return prfKey(a);
    }
    async function make(){
        const name='Safecloud Files · '+location.hostname;
        const a=await navigator.credentials.create({publicKey:{
            rp:{name:'Safecloud Files',id:location.hostname},
            user:{id:A.random(32),name,displayName:name},challenge:A.random(32),
            pubKeyCredParams:[{type:'public-key',alg:-7}],timeout:60000,attestation:'none',
            authenticatorSelection:{residentKey:'required',userVerification:'required'},
            extensions:{prf:{eval:{first:await prfInput()}}}
        }});
        check(a?.getClientExtensionResults().prf?.enabled,'Choose a passkey with WebAuthn PRF support.');
        const id=base64(new Uint8Array(a.rawId));
        const key=a.getClientExtensionResults().prf?.results?.first?await prfKey(a):await tap(id);
        try{localStorage.setItem(recordName,id);}catch(_){}
        return {key,id};
    }
    function remembered(){
        try{return localStorage.getItem(recordName)||null;}catch(_){return null;}
    }
    function passkey(password,newKey=false){
        check(usable(),'Use the original HTTPS website and a browser with passkey support.');
        const known=new Map();
        return {kind:'passkey',password,
            async seal(label,factor){
                let id=remembered(),key;
                if(id&&!newKey)key=await tap(id);else ({key,id}=await make());
                return {host:location.hostname,id,sealed:await wrap(key,label,factor)};
            },
            async unseal(label,box){
                check(box?.host===location.hostname,'This passkey belongs to another website. Open the archive on its original site.');
                if(!known.has(box.id))known.set(box.id,tap(box.id));
                return unwrap(await known.get(box.id),label,box.sealed);
            }};
    }
    // Existing Jet app accounts use their origin-approved, PRF-unlocked vault.
    // The same volume factor can be recovered through an explicitly linked alias.
    async function login(record,user,stream){
        const protocol=global.SafecloudIdentityProtocol;
        check(usable()&&protocol&&global.SafecloudIdentity&&record?.origin===location.origin&&
            typeof record?.id==='string'&&record.id.length<=2048&&protocol.resource(user,stream),
            'Choose the public passkey record for this Jet, your account and stream.');
        const session=await global.SafecloudIdentity.login(record.id,{publisherId:user,streamName:stream,operations:['stream.read']});
        try{
            check(session.vault&&session.session.userId===user&&session.session.scope.streamName===stream,
                'An enrolled passkey with a Jet account vault is required.');
            const status=await session.vault.status();
            check(status.linked,'Create or link your vault in App account first.');
            await session.vault.verify();
            return session;
        }catch(e){await session.logout().catch(()=>{});throw e;}
    }
    function account(session,password){
        check(session?.vault&&session.session.exp*1000>Date.now(),'Sign in to your Jet account with its passkey first.');
        return {kind:'account',password,seal:(label,bytes)=>session.vault.seal(label,bytes),
            unseal:(label,box)=>session.vault.unseal(label,box)};
    }
    global.SafecloudFileKeys={device,passkey,login,account,remembered,usable};
})(globalThis);
