'use strict';
// Client-only key custody and sealed device-to-device packets. All device
// private keys are inside the encrypted local registry, outside snapshots.
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {DBReplicator,verify}=require('./DBReplicator');
const Grants=require('./DBGrant');
const Wrap=require('../Keys/SafeBoxDelegate');
const S=require('./Signed'), B=require('./RemoteBlocks');
const Disk=require('./DurableFile');
const {connect}=require('./JetStorage');
const {check,hash,json}=B;
const label='safecloud.device.recovery.v1';

function device(manager) {
    const box=crypto.createECDH('prime256v1');
    let record=manager.state.device;
    if (!record) {
        box.generateKeys();
        const key=crypto.generateKeyPairSync('ed25519').privateKey;
        record={box:box.getPrivateKey().toString('hex'),signer:key.export({format:'der',type:'pkcs8'}).toString('hex')};
        manager._save({...manager.state,device:record});
    }
    box.setPrivateKey(Buffer.from(record.box,'hex'));
    const signer=crypto.createPrivateKey({key:Buffer.from(record.signer,'hex'),format:'der',type:'pkcs8'});
    return {box,signer,public:{box:box.getPublicKey().toString('hex'),signer:S.publicKey(signer)}};
}
function sealRecovery(manager,name,signer,recipient,head,ttl=7*86400) {
    const t=manager._tenant(name);
    check(S.hex(recipient?.signer) && /^04[a-f0-9]{128}$/.test(recipient.box) &&
        Number.isSafeInteger(ttl) && ttl>0 && ttl<=31*86400,'Invalid recovery recipient or lifetime');
    const nbf=S.seconds();
    const claim=S.sign(signer,label,{tenant:t.id,recipient:recipient.signer,box:recipient.box,
        key:hash(Buffer.from(t.key,'hex')),head:hash(json(head))},{nbf,exp:nbf+ttl});
    return Wrap.delegate(json({claim,key:t.key,head}),Buffer.from(recipient.box,'hex'),
        {scope:label,expiryHours:ttl/3600}).delegation.toString('base64url');
}
async function restore(manager,name,identity,packet,pin,stores) {
    const opened=Wrap.verify(Buffer.from(packet,'base64url'),identity.box);
    check(opened.scope===label,'Wrong device packet');
    const {claim,key,head}=JSON.parse(opened.key);
    opened.key.fill(0);
    const stmt=S.verify(claim,{sub:label,issuer:pin.writer,fields:['tenant','recipient','box','key','head'],maxAge:31*86400});
    check(S.hex(key) && stmt.tenant===pin.tenant && stmt.box===identity.public.box &&
        stmt.recipient===identity.public.signer && stmt.key===hash(Buffer.from(key,'hex')) &&
        stmt.head===hash(json(head)),'Device or checkpoint mismatch');
    verify(head,pin);
    const secret=Buffer.from(key,'hex');
    try { return await DBReplicator.recoverToManager(manager,name,{key:secret,head,pin,stores}); }
    finally { secret.fill(0); }
}
async function transfer(manager,op,opts) {
    const identity=device(manager);
    if (op==='device') return identity.public;
    const read=file=>Disk.read(path.resolve(file),1024*1024).toString('utf8').trim();
    const write=(file,data)=>{
        const abs=path.resolve(file);
        check(abs!==path.resolve(opts['--key-file']) && !abs.startsWith(manager.dir+path.sep) && !fs.existsSync(abs),
            'Use a new packet path outside Client storage');
        const fd=fs.openSync(abs,'wx',0o600);
        try { fs.writeFileSync(fd,data+'\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        Disk.syncDir(path.dirname(abs));
    };
    const name=opts['--name'];
    const urls=(opts['--peers']||'').split(',').filter(Boolean);
    check(urls.length>0 && urls.length<=16 && new Set(urls).size===urls.length,'Provide distinct --peers');
    const stores=[];
    try {
        for (const url of urls) stores.push(await connect(url));
        if (['replicate','share','apply','unshare'].includes(op)) {
            const pub=DBReplicator.fromManager(manager,name,{stores,writer:identity.signer});
            if (op==='apply') return Grants.apply(pub,identity.box,read(opts['--packet']));
            if (op==='unshare') return {keyEpoch:Grants.revoke(pub,opts['--grant'])};
            const receipt=await pub.publish();
            if (op==='replicate' && !opts['--recipient'] && !opts['--packet']) return receipt.pin;
            const recipient=JSON.parse(read(opts['--recipient']));
            if (op==='replicate') {
                const ttl=Number(opts['--ttl']||7*86400);
                write(opts['--packet'],sealRecovery(manager,name,identity.signer,recipient,receipt.head,ttl));
                return receipt.pin;
            }
            const share=await Grants.issue(pub,{recipient:recipient.signer,box:Buffer.from(recipient.box,'hex'),
                table:opts['--table'],columns:opts['--columns']?.split(',')||'*',operation:opts['--role']||'read',
                primaryBox:identity.box,ttl:Number(opts['--ttl']||3600)});
            write(opts['--packet'],share.envelope);
            return {...receipt.pin,grant:share.id,expires:share.expires};
        }
        const packet=read(opts['--packet']);
        const pin=JSON.parse(read(opts['--pin']));
        if (op==='restore') return await restore(manager,name,identity,packet,pin,stores);
        const view=await Grants.receive({pin,box:identity.box,recipient:identity.public.signer,stores,envelope:packet});
        try {
            if (op==='receive') return {id:await view.register(manager,name),...view.describe()};
            check(op==='update');
            const data=[];let bytes=0;
            for await (const buf of process.stdin) { bytes+=buf.length; check(bytes<=65536); data.push(buf); }
            const {row,patch}=JSON.parse(Buffer.concat(data));
            write(opts['--out'],view.update(identity.signer,row,patch));
            return {sealed:true};
        } finally { view.close(); }
    } finally { for (const store of stores) store.close(); }
}
module.exports={device,sealRecovery,restore,transfer};
