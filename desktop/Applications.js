'use strict';
// Only the two packages shipped with this Client can be launched by the
// desktop. Deployment keys and encrypted databases live outside Jet data.
const fs=require('node:fs'),path=require('node:path'),sea=require('node:sea');
const {initKey,readKey}=require('../classes/Safecloud/DB/DatabaseManager');
const {LocalApp}=require('../classes/Safecloud/Activities/LocalApp');
const History=require('../classes/Safecloud/Activities/History');
const Package=require('../classes/Safecloud/Activities/Package');
const {hex,check,own}=require('../classes/Safecloud/Activities/Values');
const D=require('../classes/Safecloud/DB/DurableFile');
const catalog={
    tally:{source:'counter',label:'Tally',type:'counter',methods:['add']},
    pocket:{source:'pocket',label:'Pocket',type:'book',methods:['rename'],vault:'write'}
};
function load(spec) {
    if(!sea.isSea())return Package.loadDirectory(path.join(__dirname,'../examples/activities',spec.source));
    const pack=JSON.parse(Buffer.from(sea.getAsset('dist/apps/'+spec.source+'.json')).toString('utf8'));
    return Package.verify(pack,pack.cid);
}
class Applications {
    constructor(dir) {
        this.root=path.join(dir,'private-apps');
        this.keys=path.join(dir,'private-keys');
        this.items=new Map();
        for(const [id,spec] of Object.entries(catalog)) {
            const pack=load(spec);
            this.items.set(id,{id,spec,pack,dir:path.join(this.root,id),keyFile:path.join(this.keys,id+'.key')});
        }
        this.tail=Promise.resolve();this.closed=false;
    }
    summary() {
        return Array.from(this.items.values(),({id,spec,dir,pack,app,verified})=>{
            const common={id,label:spec.label,cid:pack.cid,methods:spec.methods,vault:spec.vault||'none'};
            if(!app)return {...common,state:fs.existsSync(path.join(dir,'deployment.sdb'))?'stopped':'available'};
            const {version,root,grants,approvedUntil,online}=app.describe();
            return {...common,state:'running',version,root,grants,online,approvedUntil,
                verified:verified?.root===root?verified.at:null};
        });
    }
    command(id,command,body={}) {
        check(!this.closed&&own(catalog,id),'Unknown desktop app',404);
        const op=this.tail.then(()=>this.run(this.items.get(id),command,body));
        this.tail=op.catch(()=>{});return op;
    }
    async run(item,command,body) {
        const {id,spec,dir,keyFile,pack}=item;
        check(!this.closed);
        if(command==='open') {
            if(item.app && item.app.approvedUntil<=Math.floor(Date.now()/1000)) {
                const expired=item.app;
                item.app=null;item.verified=null;
                await expired.close();
            }
            if(!item.app) {
                D.mkdir(this.root);D.mkdir(this.keys);
                const first=!fs.existsSync(path.join(dir,'deployment.sdb'));
                if(first&&!fs.existsSync(keyFile))initKey(keyFile);
                const key=readKey(keyFile);
                let app;
                try {
                    if(first) {
                        await LocalApp.initialize({dir,key,pack,activity:id,type:spec.type,users:{owner:spec.methods},
                            spec:spec.vault?{vault:{owner:{collections:['notes'],objects:true}}}:undefined});
                    } else {
                        LocalApp.renew({dir,key,expectedCID:pack.cid});
                    }
                    app=LocalApp.open({dir,key});
                    check(app.pack.cid===pack.cid&&app.activity===id&&app.policy.type===spec.type &&
                        app.policy.trust==='owner','Desktop package changed');
                    await app.start();
                    item.app=app;
                } catch(e) {await app?.close();throw e;}
                finally {key.fill(0);}
            }
            return item.app.invite('owner',{methods:spec.methods,vault:spec.vault,ttl:3600});
        }
        const {app}=item;
        check(app,'Start this application first',409);
        if(command==='stop') {
            item.app=null;item.verified=null;await app.close();return {stopped:true};
        }
        if(command==='revoke') {
            check(hex(body.id),'Invalid grant',400);
            app.devices.revoke(body.id);return {revoked:true};
        }
        if(command==='verify') {
            const expected=app.host.inspect(id);
            const records=app.host.history(id);
            check(records.length<=2048,'Use offline verification for long histories',413);
            const verified=await History.replay({policy:app.policy,packages:[pack],records,expected,scheduler:app.host.scheduler});
            check(app.host.inspect(id).root===verified.root,'State changed during verification. Try again.',409);
            item.verified={root:verified.root,at:Date.now()};
            return {root:verified.root,transitions:records.length};
        }
        check(false,'Unknown app action',404);
    }
    async close() {
        this.closed=true;
        await this.tail;
        await Promise.all([...this.items.values()].map(item=>item.app?.close()));
    }
}
module.exports={Applications};
