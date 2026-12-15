'use strict';

// A hostname is a place to use a credential, never a source of authority.
// Only launcher-approved public keys are saved here. No cookies, PRF output,
// private keys or third-party attestations belong in this file.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const {save} = require('./OperatorFile');

const invalid = message => { throw Object.assign(Error(message),{status:400}); };
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fingerprint = credential => digest(Buffer.from(credential.publicKeySpki,'hex')).slice(0,24);
const MAX_SITES = 16, MAX_KEYS = 20;
function exact(value,fields) {
    return value && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).length === fields.length && fields.every(k=>Object.hasOwn(value,k));
}
function originOf(value) {
    const msg='Enter an exact HTTPS origin, such as https://jet.example.org, with no path.';
    if (typeof value!=='string' || value.length>270) invalid(msg);
    let u;
    try {u=new URL(value);} catch (_) {invalid(msg);}
    if (value!==u.origin || u.protocol!=='https:' || u.hostname.length>253 || net.isIP(u.hostname)
        || !u.hostname.includes('.') || !u.hostname.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
        invalid(msg);
    return value;
}
function credentialOf(c) {
    if (!exact(c,['id','publicKeySpki']) || typeof c.id!=='string' || !/^[a-zA-Z0-9_-]{1,2048}$/.test(c.id)
        || Buffer.from(c.id,'base64url').toString('base64url')!==c.id
        || typeof c.publicKeySpki!=='string' || !/^[0-9a-fA-F]{182}$/.test(c.publicKeySpki)) invalid('Invalid public passkey.');
    let key;
    const der=Buffer.from(c.publicKeySpki,'hex');
    try {key=crypto.createPublicKey({key:der,format:'der',type:'spki'});}
    catch (_) {invalid('Invalid public key.');}
    if (key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails.namedCurve!=='prime256v1'
        || !key.export({type:'spki',format:'der'}).equals(der)) invalid('Use an ES256 passkey.');
    return {id:c.id,publicKeySpki:der.toString('hex')};
}
function validate(sites) {
    if (!Array.isArray(sites) || sites.length>MAX_SITES) invalid('Up to 16 exact operator origins are supported.');
    const origins=new Set(), ids=new Set(), keys=new Set();
    return sites.map(site=>{
        if (!exact(site,['origin','credentials']) && !exact(site,['origin','credentials','advertise']))
            invalid('Configure each site with origin, credentials and optional advertise.');
        const origin=originOf(site.origin);
        if (origins.has(origin) || site.advertise!==undefined && typeof site.advertise!=='boolean') invalid('Invalid or duplicate origin.');
        origins.add(origin);
        if (!Array.isArray(site.credentials)||site.credentials.length>MAX_KEYS) invalid('Up to 20 keys per site are supported.');
        const credentials=site.credentials.map(value=>{
            const c=credentialOf(value);
            if (ids.has(c.id)||keys.has(c.publicKeySpki)) invalid('Each site needs its own passkey. This one is already approved.');
            ids.add(c.id); keys.add(c.publicKeySpki);
            return c;
        });
        return {origin,credentials,advertise:site.advertise===true};
    });
}
function route(value) {
    if (typeof value!=='string' || !/^\/operator-[A-Za-z0-9_-]{24,96}$/.test(value)) invalid('Invalid operator path.');
    return value;
}
function read(file) {
    let st;
    try {st=fs.lstatSync(file);} catch(e) {if(e.code==='ENOENT') return null; throw e;}
    if (!st.isFile() || st.size>1024*1024 || (process.platform!=='win32' && st.mode&0o022))
        throw Error('Invalid jet-domains.json file or permissions.');
    const d=JSON.parse(fs.readFileSync(file,'utf8'));
    if (!exact(d,['version','path','sites']) || d.version!==1) invalid('Unrecognized operator domain settings.');
    return {path:route(d.path),sites:validate(d.sites)};
}

function create(cfg={},configPath,manage=false) {
    const file=configPath && path.join(path.dirname(configPath),'jet-domains.json');
    const saved=file && read(file);
    const legacy=cfg.origin!==undefined || cfg.credentials!==undefined;
    if (!saved && !manage && !legacy && cfg.sites===undefined && !cfg.path) return null;
    if (cfg.sites!==undefined && !Array.isArray(cfg.sites)) invalid('Invalid operator sites.');
    const pinned=validate([...(legacy?[{origin:cfg.origin,credentials:cfg.credentials}]:[]),...(cfg.sites||[])]);
    if (legacy && !pinned[0].credentials.length) invalid('Expected pre-approved passkeys.');
    const base=route(cfg.path ?? saved?.path ?? (manage?'/operator-'+crypto.randomBytes(24).toString('base64url'):null));
    const store=sites=>save(file,{version:1,path:base,sites});
    let dynamic=saved?.sites||[], all=validate([...pinned,...dynamic]);
    if (file && !saved && manage) store(dynamic);
    const revision=()=>digest(JSON.stringify([base,all,pinned.length]));
    const onChange=new Set();
    function byHost(host) {
        if (typeof host!=='string') return;
        return all.find(s=>s.origin==='https://'+host);
    }
    function info() {
        return {path:base,revision:revision(),sites:all.map(({origin,credentials,advertise},index)=>({
            origin,advertise,pinned:index<pinned.length,keys:credentials.map(fingerprint)
        }))};
    }
    function change(request,caller) {
        if (!file) invalid('This host manages its own configuration.');
        if (!request || request.revision!==revision()) throw Object.assign(Error('The domain list changed. Refresh before editing.'),{status:409});
        const {action,origin}=request;
        originOf(origin);
        if (pinned.some(s=>s.origin===origin)) invalid('This site is managed in the Jet configuration.');
        const next=structuredClone(dynamic), site=next.find(s=>s.origin===origin);
        if (action==='add') {
            if (site) invalid('This origin is already listed.');
            next.push({origin,credentials:[],advertise:false});
        } else if (!site) invalid('Add the site first.');
        else if (action==='approve') {
            if (!exact(request.record,['origin','id','publicKeySpki']) || request.record.origin!==origin)
                invalid('The passkey needs to match this origin exactly.');
            const {id,publicKeySpki}=request.record;
            site.credentials.push(credentialOf({id,publicKeySpki}));
        } else if (action==='advertise' && typeof request.advertise==='boolean') {
            site.advertise=request.advertise;
        } else if (action==='revoke') {
            if (caller?.origin===origin && caller.key===request.key) invalid('Use local management to revoke your own active key.');
            const index=site.credentials.findIndex(c=>fingerprint(c)===request.key);
            if (index<0) invalid('Key not found.');
            site.credentials.splice(index,1);
        } else if (action==='remove') {
            if (caller?.origin===origin) invalid('Use local management to remove your current origin.');
            next.splice(next.indexOf(site),1);
        } else invalid('Unknown domain change.');
        const complete=validate([...pinned,...next]);
        store(next);
        dynamic=next;
        all=complete;
        for(const fn of onChange)fn();
        return info();
    }
    return {base,byHost,info,change,editable:!!file,
        watch(fn){onChange.add(fn);return ()=>onChange.delete(fn);},
        addresses:()=>all.filter(s=>s.advertise).map(s=>s.origin)};
}
module.exports={create,originOf,credentialOf,fingerprint};
