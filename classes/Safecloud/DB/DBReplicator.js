'use strict';

const fs = require('node:fs'), path = require('node:path');
const {ProtectedFiles,derive} = require('./ProtectedFiles');
const Database = require('./Database');
const Durable = require('./DurableFile');
const WAL = require('./WAL');
const Signed = require('./Signed');
const Snapshot = require('./Snapshot');
const B = require('./RemoteBlocks');
const {check,hash,json} = B;
const fields = ['tenant','epoch','writer','keyEpoch','commit','revision','previous','root'];
const sub = 'safecloud.db.checkpoint.v1';
const positive = n => Number.isSafeInteger(n) && n>0;
const HEAD_LIFE = 366 * 86400;
const STATE = 'replication.sdb';
const limit = 64*1024*1024;
const identifier = head => hash(json(head));
function verify(head,pin) {
    check(pin && Signed.hex(pin.tenant) && Signed.hex(pin.writer) && positive(pin.epoch) &&
        positive(pin.keyEpoch) && Signed.hex(pin.head),'Missing trusted checkpoint pin');
    const m = Signed.verify(head,{sub,fields,issuer:pin.writer,now:head.nbf,maxAge:HEAD_LIFE});
    check(identifier(head)===pin.head && m.tenant===pin.tenant && m.writer===pin.writer &&
        m.epoch===pin.epoch && m.keyEpoch===pin.keyEpoch && positive(m.revision) &&
        (m.commit===0 || positive(m.commit)) && B.refOK(m.root) &&
        (m.previous===null || Signed.hex(m.previous)),'Stale or mismatched database checkpoint');
    return m;
}
function pinOf(head) {
    const {tenant,writer,epoch,keyEpoch} = head.stm;
    return {tenant,writer,epoch,keyEpoch,head:identifier(head)};
}
function save(io,state) {
    const bytes=json(state);
    check(bytes.length<=limit,'Replication metadata capacity exceeded');
    io.atomic(path.join(io.root,STATE),bytes);
}
function recoveryState(head) {
    return {version:1,keyEpoch:head.stm.keyEpoch+1,head,refs:{},views:{},pending:null,grants:{}};
}

class DBReplicator {
    constructor({db,tenant,key,writer,epoch=1,stores,required=stores?.length,authority=null,
        maxBytes=512*1024*1024,maxFiles=65536}) {
        B.replicas(stores,required);
        db._checkOpen();
        check(db._io.protected && db._io.tenant===tenant && Signed.hex(tenant) && positive(epoch) &&
            db._io.key.equals(derive(key,['local',tenant])),'Wrong Client scope');
        check(!db._replicator,'Another publisher is attached');
        this.file=path.join(db._dbPath,STATE);
        this.state=fs.existsSync(this.file) ? JSON.parse(db._io.read(this.file,limit)) :
            {version:1,keyEpoch:1,head:null,refs:{},views:{},pending:null};
        check(this.state.version===1 && positive(this.state.keyEpoch),'Invalid replication registry');
        this.writer=Signed.publicKey(writer);
        this.signer=writer;
        this.key=Buffer.from(key);
        Object.assign(this,{db,tenant,epoch,stores,required,authority,maxBytes,maxFiles});
        db._replicator=this;
    }
    static fromManager(manager,name,options) {
        const t=manager._tenant(name);
        const key=Buffer.from(t.key,'hex');
        try { return new DBReplicator({...options,db:manager.database(name),tenant:t.id,key}); }
        finally { key.fill(0); }
    }
    _save(next) {
        try { save(this.db._io,next); }
        catch (cause) { this.poisoned=true; throw Error('Replication state outcome unknown. Reopen the Client.',{cause}); }
        this.state=next;
    }
    assertCurrent() {
        check(!this.closed && !this.poisoned && this.db.open && this.db._replicator===this,'Closed publisher');
        const previous=this.state.head && identifier(this.state.head);
        if (this.authority) this.authority.assertWriter({tenant:this.tenant,writer:this.writer,epoch:this.epoch,previous,
            pending:this.state.pending && identifier(this.state.pending.head)});
        else if (this.state.head) {
            check(this.state.head.stm.writer===this.writer && this.state.head.stm.epoch===this.epoch,
                'Changing writer requires certified promotion');
        }
    }
    close() {
        if (this.closed) return;
        check(!this.busy,'Publication in progress');
        this.closed=true;
        this.key.fill(0);
        this.signer=null;
        if (this.db._replicator===this) delete this.db._replicator;
    }
    status() {
        const {head,pending,keyEpoch}=this.state;
        return {local:this.db.stats().checkpoint,lastReplicated:head?.stm.commit??null,
            head:head?identifier(head):null,keyEpoch,writerEpoch:this.epoch,pending:!!pending};
    }
    rotate() {
        this.assertCurrent();
        check(!this.busy && !this.state.pending && positive(this.state.keyEpoch+1),
            'Finish pending publication before rotation');
        this._save({...this.state,keyEpoch:this.state.keyEpoch+1,views:{},refs:{},grants:{}});
        return this.state.keyEpoch;
    }
    publish({mode='semi-sync'}={}) {
        this.assertCurrent();
        check(!this.busy && ['semi-sync','async'].includes(mode),'Publisher busy or invalid durability mode');
        if (!this.state.pending && Object.values(this.state.grants || {}).some(g=>g.exp<=Signed.seconds())) this.rotate();
        this.busy=true;
        const target={commit:this.db.stats().checkpoint,revision:this.db._catalog._revision};
        const ready=this._publish(target).finally(()=>{this.busy=false;});
        if (mode==='semi-sync') return ready;
        ready.catch(()=>{}); // caller can join the explicit completion handle
        return {local:this.db.stats().checkpoint,ready};
    }
    async _publish(target) {
        const {tenant,epoch,writer,key,db}=this;
        const keyEpoch=this.state.keyEpoch;
        const stage=new B.Staging({db,key,tenant,epoch:keyEpoch,previous:this.state.refs,
            maxBytes:this.maxBytes,maxFiles:this.maxFiles});
        let pending=this.state.pending;
        if (!pending) {
            // Capture all mutable references synchronously at one checkpoint.
            // Further SQL commits and local compaction may proceed during I/O.
            const snap=Snapshot.capture(db,stage);
            const {ref}=await Snapshot.build(stage,snap);
            const last=this.state.head;
            const {commit,revision}=snap;
            const unchanged=last && last.stm.epoch===epoch && last.stm.keyEpoch===keyEpoch &&
                last.stm.writer===writer && json(ref).equals(json(last.stm.root));
            const nbf=Signed.seconds();
            const head=unchanged ? last : Signed.sign(this.signer,sub,
                {tenant,epoch,writer,keyEpoch,commit,revision,previous:last&&identifier(last),root:ref},
                {nbf,exp:nbf+HEAD_LIFE});
            pending={head,refs:stage.refs,views:snap.views,unchanged:!!unchanged};
            this._save({...this.state,pending});
        }
        const {head,refs,views}=pending;
        verify(head,{tenant,epoch,writer,keyEpoch,head:identifier(head)});
        const objects=new Set(Object.values(refs).flat());
        check(objects.size<=this.maxFiles,'Pending object limit exceeded');
        const results=await B.copy(this.stores,this.required,objects,cid=>stage.read(cid));
        this.assertCurrent();
        const certificate=this.authority ? await this.authority.publish(head) : null;
        this._save({...this.state,version:1,keyEpoch,head,refs,views,pending:null});
        stage.compact(refs);
        if (target.commit>head.stm.commit || target.revision>head.stm.revision) {
            if (Object.values(this.state.grants || {}).some(g=>g.exp<=Signed.seconds())) {
                this._save({...this.state,keyEpoch:keyEpoch+1,views:{},refs:{},grants:{}});
            }
            return this._publish(target);
        }
        return {head:structuredClone(head),pin:pinOf(head),certificate,replicas:results,objects:objects.size,
            commit:head.stm.commit,unchanged:pending.unchanged};
    }

    // Offline restore requires an independently provisioned pin. For certified
    // operation the pin comes from the verified, monotonically stored history.
    static async recover({dest,key,stores,head,pin,authority,limits={},maxBytes=512*1024*1024,maxFiles=65536}) {
        B.replicas(stores,1);
        const expected=authority ? authority.pin() : pin;
        const meta=verify(head,expected);
        const tenant=meta.tenant;
        const output=path.resolve(dest);
        check(!fs.existsSync(output),'Refusing to replace a live database');
        Durable.mkdir(path.dirname(output));
        const stage=fs.mkdtempSync(path.join(path.dirname(output),'.recovery-'));
        const io=new ProtectedFiles(stage,key,tenant);
        try {
            const restored=await Snapshot.restore({stores,key,tenant,epoch:meta.keyEpoch,
                head:meta,io,maxBytes,maxFiles});
            // Start a fresh local WAL at the published high-water mark.
            const wal=new WAL(path.join(stage,'wal.ndjson'),io);
            wal.checkpoint(meta.commit);
            wal.close();
            const db=new Database(stage,{tenant,key,limits,requireOSWriterLock:true});
            try { restored.validate(db); }
            finally { db.close(); }
            save(io,recoveryState(head));
            if (authority) verify(head,authority.pin());
            check(!fs.existsSync(output),'Recovery destination changed');
            fs.renameSync(stage,output);
            Durable.syncDir(path.dirname(output));
            return {tenant,commit:meta.commit,tree:restored.tree,bytes:restored.bytes,objects:restored.files};
        } finally {
            io.close();
            if (fs.existsSync(stage)) fs.rmSync(stage,{recursive:true,force:true});
        }
    }
    static async recoverToManager(manager,name,options) {
        const {nameOK}=require('./DatabaseManager');
        const expected=options.authority ? options.authority.pin() : options.pin;
        const {tenant}=verify(options.head,expected);
        check(nameOK(name) && manager.state.tenants.length<manager.maxTenants &&
            !manager.state.tenants.some(t=>t.id===tenant||t.name===name),'Duplicate recovery tenant or alias');
        const t={id:tenant,name,key:options.key.toString('hex'),limits:manager.limits};
        const result=await DBReplicator.recover({...options,dest:manager._directory(t),limits:t.limits});
        check(!manager.state.tenants.some(x=>x.id===tenant||x.name===name),'Recovery alias changed');
        manager._save({...manager.state,tenants:[...manager.state.tenants,t]});
        return result;
    }
}
module.exports={DBReplicator,verify,identifier,pinOf};
