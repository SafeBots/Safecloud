'use strict';
// One approved application per stable site/API pair. The UI has no admin
// routes. Device enrollment, approval and revocation use a local owner port.
const path=require('node:path'),fs=require('node:fs'),net=require('node:net'),crypto=require('node:crypto');
const {once}=require('node:events');
const DB=require('../DB/Database'),S=require('../DB/Signed'),D=require('../DB/DurableFile');
const {ProtectedFiles,derive}=require('../DB/ProtectedFiles');
const Lock=require('../DB/WriterLock');
const {check,name,hex,own,snapshot}=require('./Values');
const Gateway=require('./Gateway'),Admission=require('./Admission'),Policy=require('./Policy');
const {Host}=require('./Host');
const Distribution=require('./Distribution');
const max=3*1024*1024;
const file='deployment.sdb',registry='devices.sdb';
function signingKey(key,domain) {
    const seed=derive(key,['activity',domain]);
    const raw=Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),seed]);
    try{return crypto.createPrivateKey({key:raw,type:'pkcs8',format:'der'});}
    finally{seed.fill(0);raw.fill(0);}
}
async function availablePorts() {
    const servers=[];
    try {
        for(let i=0;i<2;i++) {
            const s=net.createServer();s.listen(0,'127.0.0.1');servers.push(s);await once(s,'listening');
        }
        return servers.map(s=>s.address().port);
    } finally {for(const s of servers)s.close();}
}
function secret(dir,key) {
    const io=new ProtectedFiles(dir,key,'local.activity.v1');
    return {io,service:signingKey(key,'executor'),owner:signingKey(key,'admission'),storage:derive(key,['activity','database'])};
}
function tenant(policy) { return Policy.audience(policy).slice(7); }
function createDB(dir,policy,storage) {
    return new DB(path.join(dir,'state'),{tenant:tenant(policy),key:storage,requireOSWriterLock:true});
}
class LocalApp {
    static async initialize({dir,key,pack,announcement,publisher,role='client',activity,type,users,sitePort,apiPort,
        spec,ttl,trust}) {
        dir=path.resolve(dir);
        check(!fs.existsSync(dir) || !fs.readdirSync(dir).length,'Use a new application directory');
        D.mkdir(dir);
        const unlock=Lock.acquire(dir,{requireOS:true});
        const {io,service,owner,storage}=secret(dir,key);
        let db,host;
        try {
            const [appPort,serverPort]=await availablePorts();
            const site='http://127.0.0.1:'+(sitePort||appPort),api='http://127.0.0.1:'+(apiPort||serverPort);
            Gateway.local(site);Gateway.local(api);
            const issuer=S.publicKey(service),authority=S.publicKey(owner);
            if(!announcement) {
                check(!publisher,'Missing signed package announcement');
                const localPublisher=signingKey(key,'local-package');
                publisher=S.publicKey(localPublisher);
                announcement=Distribution.announce(localPublisher,pack);
            }
            const kind=pack.manifest.types[type];
            check(name(type)&&kind && name(activity),'Unknown Activity type');
            const grants={};
            for(const [actor,methods] of Object.entries(users||{})) {
                check(name(actor) && Array.isArray(methods) && methods.every(m=>m!=='migrate' && own(kind.methods,m)),
                    'Invalid method grant');
                grants[actor]={key:issuer,methods,read:true,subscribe:true};
            }
            check(['client','jet'].includes(role) && Object.keys(grants).length>0,'Explicit application grants required');
            const deployment={activity,type,package:pack.cid,role,environment:role==='jet'?'server':'device',
                trust:role==='jet'?'replay':'owner',visibility:role==='jet'?'public':'private',grants,...spec};
            check(deployment.role===role&&deployment.activity===activity&&deployment.type===type);
            const policy=Policy.admit(deployment,issuer,trust);
            const approval=Admission.approve(owner,policy,{publisher,site,api,ttl});
            const config={approval,policy,publisher,announcement,pack,site,api};
            const verified=Admission.validate({...config,owner:authority});
            check(own(verified.manifest.assets,'index.html'),'Application has no frontend');
            db=createDB(dir,policy,storage);
            host=new Host({key:service,trust});
            host.install(verified,policy.package);
            host.deploy(policy,db,{create:true});
            if(policy.vault)require('./Vault').initialize(db);
            db.flush();
            io.atomic(path.join(dir,registry),JSON.stringify(Admission.Devices.empty(policy)));
            io.atomic(path.join(dir,file),JSON.stringify(config));
            return {activity,authority,site,api,cid:policy.package,approvedUntil:approval.exp,role};
        } finally {
            try {await host?.close();db?.close();}
            finally {io.close();storage.fill(0);unlock();}
        }
    }
    // An explicit owner reapproval of the identical package and authority.
    // A changed package still requires a separately authorized migration.
    static renew({dir,key,expectedCID,role='client',ttl}) {
        dir=path.resolve(dir);
        const unlock=Lock.acquire(dir,{requireOS:true});
        const {io,service,owner,storage}=secret(dir,key);
        try {
            const target=path.join(dir,file);
            const cfg=JSON.parse(io.read(target,max)),now=S.seconds();
            const policy=Policy.admit(cfg.policy,S.publicKey(service));
            check(cfg.pack.cid===expectedCID&&policy.role===role&&cfg.approval.nbf<=now,'Different package or owner');
            Admission.validate({...cfg,policy,owner:S.publicKey(owner)},cfg.approval.nbf);
            cfg.approval=Admission.approve(owner,policy,{publisher:cfg.publisher,site:cfg.site,api:cfg.api,ttl});
            io.atomic(target,JSON.stringify(cfg));
            return cfg.approval.exp;
        } finally {io.close();storage.fill(0);unlock();}
    }
    static open({dir,key,role='client',scheduler,resources,trust}) {
        dir=path.resolve(dir);
        const unlock=Lock.acquire(dir,{requireOS:true});
        const {io,service,owner,storage}=secret(dir,key);
        let db,host;
        try {
            const cfg=JSON.parse(io.read(path.join(dir,file),max));
            const policy=Policy.admit(cfg.policy,S.publicKey(service),trust);
            check(policy.role===role,'Different host role required');
            const verified=Admission.validate({...cfg,policy,owner:S.publicKey(owner)});
            const devices=new Admission.Devices({policy,signer:service,
                load:()=>JSON.parse(io.read(path.join(dir,registry),1024*1024)),
                save:next=>io.atomic(path.join(dir,registry),JSON.stringify(next))});
            const live=()=>check(cfg.approval.exp>S.seconds(),'Expired deployment');
            for(const n of ['wal.ndjson','catalog.json'])check(fs.existsSync(path.join(dir,'state',n)),'Missing Activity volume');
            db=createDB(dir,policy,storage);
            host=new Host({key:service,scheduler,resources,trust});
            host.install(verified,policy.package);
            host.deploy(policy,db,{permit:request=>{live();devices.permit(request);}});
            const app=new LocalApp();
            const {activity}=policy;
            Object.assign(app,{dir,io,db,unlock,host,devices,live,activity,pack:verified,policy,
                site:cfg.site,api:cfg.api,approvedUntil:cfg.approval.exp,publisher:cfg.publisher});
            return app;
        } catch(err) {
            try {db?.close();void host?.close();}
            finally {io.close();unlock();}
            throw err;
        } finally {storage.fill(0);}
    }
    invite(actor,options) {
        this.live();
        const {token,id,expires}=this.devices.issue(actor,options);
        return {url:this.site+'/#pair='+token,id,expires};
    }
    describe() {
        const {site,api,policy,activity,publisher,approvedUntil}=this;
        const {version,root}=this.host.inspect(activity);
        return {activity,site,api,role:policy.role,visibility:policy.visibility,version,root,package:policy.package,
            publisher,approvedUntil,actors:Object.keys(policy.grants),grants:this.devices.list(),online:this.server?.online()||0};
    }
    async start() {
        check(!this.closed && !this.server && !this.starting,'Application busy');
        this.starting=true;
        try {this.server=await Gateway.serve(this);return this.describe();}
        finally {this.starting=false;}
    }
    async close() {
        if(this.closed)return;
        this.closed=true;
        try {await this.server?.close();await this.host.close();}
        finally {try{this.db.close();}finally{this.io.close();this.unlock();}}
    }
}
module.exports={LocalApp,signingKey};
