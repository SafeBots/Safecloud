'use strict';
const path=require('node:path'),fs=require('node:fs');
const {check,hex,isCid}=require('./Values');
const {LocalApp,signingKey}=require('./LocalApp');
const P=require('./Package'),D=require('./Distribution');
const {initKey,readKey}=require('../DB/DatabaseManager');
const S=require('../DB/Signed'),Disk=require('../DB/DurableFile');
const log=obj=>process.stdout.write(JSON.stringify(obj)+'\n');
function write(file,text) {
    const fd=fs.openSync(path.resolve(file),'wx',0o600);
    try{fs.writeFileSync(fd,text+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function parse(args) {
    const out=Object.create(null);
    const known=['dir','key-file','source','out','cid','publisher','peers','peer','app','version','actor','methods',
        'activity','type','site-port','api-port','invite-file','ttl','grant','min-version','vault','collections','objects','registrar-key'];
    for(let i=0;i<args.length;i+=2) {
        const k=args[i].slice(2);
        check(args[i].startsWith('--')&&known.includes(k)&&!out[k]&&args[i+1]&&!args[i+1].startsWith('--'),'Invalid application option');
        out[k]=args[i+1];
    }
    return out;
}
async function run([op,...args],role) {
    const o=parse(args);
    if(op==='build') {
        const pack=P.loadDirectory(o.source);
        if(o.out)write(o.out,JSON.stringify(pack));
        return log({cid:pack.cid,manifest:pack.manifest});
    }
    if(op==='directory') {
        check(hex(o['registrar-key']),'Pin the registrar public key');
        return log(await require('../../../web/js/jet-directory').read({peer:o.peer,registrarKey:o['registrar-key']}));
    }
    if(op==='discover'||op==='fetch') {
        const matches=await D.discover((o.peers||'').split(','),{publisher:o.publisher,app:o.app,
            version:o.version?Number(o.version):undefined,minimum:Number(o['min-version']||1)});
        if(op==='discover')return log(matches);
        check(hex(o.publisher)&&isCid(o.cid)&&o.out,'Pin the publisher and content ID and choose --out');
        const item=matches.find(x=>x.announcement.stm.cid===o.cid);
        check(item,'Pinned package unavailable');
        let pack;
        for(const peer of item.peers) {
            try {pack=await D.retrieve(peer,item.announcement,o.publisher);break;}
            catch { /* only a verified package can be returned */ }
        }
        check(pack,'All package replicas failed verification');
        write(o.out,JSON.stringify({pack,announcement:item.announcement}));
        return log({cid:pack.cid,publisher:o.publisher});
    }
    check(o['key-file'],'Supply a separate --key-file');
    const keyFile=path.resolve(o['key-file']);
    if(op==='publish') {
        const pack=P.loadDirectory(o.source);
        if(!fs.existsSync(keyFile))initKey(keyFile);
        const seed=readKey(keyFile);
        try {
            const key=signingKey(seed,'publisher');
            const result=await D.publish(o.peer,D.announce(key,pack),pack);
            return log({...result,publisher:S.publicKey(key)});
        } finally {seed.fill(0);}
    }
    check(o.dir,'Provide --dir');
    const dir=path.resolve(o.dir);
    check(!keyFile.startsWith(dir+path.sep)&&keyFile!==dir,'Use a separate owner key');
    if(op==='init') {
        let pack,announcement;
        if(o.publisher) {
            check(hex(o.publisher) && isCid(o.cid),'Pin publisher and CID');
            ({pack,announcement}=JSON.parse(Disk.read(o.source,3*1024*1024)));
            D.validate(announcement,pack,o.publisher);
            check(pack.cid===o.cid,'Unexpected package');
        } else {
            pack=P.loadDirectory(o.source);
            check(!o.cid || o.cid===pack.cid,'Unexpected package');
        }
        check(o.actor && o.methods && o.type && o.activity,'Set --actor, --methods, --type and --activity');
        if(!fs.existsSync(keyFile)) initKey(keyFile);
        const key=readKey(keyFile);
        try {
            const explicit=value=>{if(value===undefined)return;check(/^[0-9]+$/.test(value));return Number(value);};
            check(!o.objects||o.objects==='yes','Use --objects yes');
            const spec=o.collections||o.objects?{vault:{[o.actor]:{
                collections:o.collections?o.collections.split(','):[],objects:o.objects==='yes'}}}:undefined;
            return log(await LocalApp.initialize({role,dir,key,pack,publisher:o.publisher,announcement,spec,
                type:o.type,activity:o.activity,users:{[o.actor]:o.methods.split(',')},
                sitePort:explicit(o['site-port']),apiPort:explicit(o['api-port'])}));
        } finally {key.fill(0);}
    }
    const key=readKey(keyFile);
    let app;
    try {
        if(op==='renew') {
            check(isCid(o.cid),'Specify the approved package --cid');
            return log({approvedUntil:LocalApp.renew({dir,key,role,expectedCID:o.cid,ttl:o.ttl?Number(o.ttl):undefined})});
        }
        app=LocalApp.open({dir,key,role});
    }
    finally {key.fill(0);}
    try {
        if(op==='inspect')return log(app.describe());
        if(op==='revoke'){app.devices.revoke(o.grant);return log({revoked:o.grant});}
        check(['invite','serve','open'].includes(op),'Unknown application operation');
        if(op!=='invite')await app.start();
        if(o.actor) {
            check(o['invite-file']||op==='open','Choose a private --invite-file');
            const {url}=app.invite(o.actor,{ttl:Number(o.ttl||3600),vault:o.vault});
            if(o['invite-file'])write(o['invite-file'],url);
            if(op==='open')require('../../../desktop/client-runtime').launchBrowser(url);
        } else if(op==='open')require('../../../desktop/client-runtime').launchBrowser(app.site+'/');
        else check(op!=='invite','Choose --actor');
        log(app.describe());
        if(op!=='invite')await new Promise(resolve=>{
            const stop=()=>{process.off('SIGINT',stop);process.off('SIGTERM',stop);resolve();};
            process.on('SIGINT',stop);process.on('SIGTERM',stop);
        });
    } finally {await app.close();}
}
module.exports={run};
