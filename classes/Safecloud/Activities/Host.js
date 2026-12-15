'use strict';
const {EventEmitter}=require('node:events');
const {check,own}=require('./Values');
const S=require('../DB/Signed');
const {Journal}=require('./Journal');
const {Scheduler}=require('./Scheduler');
const Policy=require('./Policy'),History=require('./History'),Events=require('./Events');
const Package=require('./Package'),Transition=require('./Transition');
function clone(value) {
    const json=JSON.stringify(value);
    check(json && Buffer.byteLength(json)<128*1024,'Activity request limit',413);
    return JSON.parse(json);
}
function response(record) {
    const {output}=record.body;
    return {result:structuredClone(output.result),version:record.body.frame.version,
        ...record.body.auth.payment?{payment:structuredClone(record.body.auth.payment)}:{},
        root:History.recordHash(record.claim),receipt:structuredClone(record.claim)};
}
class Host {
    constructor({key,scheduler,resources=new Policy.Resources(),trust}={}) {
        this.issuer=S.publicKey(key);this.key=key;
        this.scheduler=scheduler||new Scheduler();
        this.ownScheduler=!scheduler;
        this.packs=new Map();this.instances=new Map();
        this.resources=resources;this.trust=trust;
        this.events=new EventEmitter();this.events.setMaxListeners(256);
        this.deliveries=new Set();
    }
    install(pack,expected) {
        const p=Package.verify(pack,expected);
        this.packs.set(p.cid,p);return p;
    }
    deploy(spec,db,options={}) {
        const policy=Policy.admit(spec,this.issuer,this.trust);
        const id=policy.activity;
        check(!this.closed && !this.instances.has(id) && this.packs.has(policy.package),'Activity not admitted');
        const journal=new Journal(db,policy,this.packs,options);
        const instance={policy,journal,db,writer:options.writer,permit:options.permit,funding:options.funding};
        this.instances.set(id,instance);return policy;
    }
    instance(id) {
        const item=this.instances.get(id);
        check(!this.closed && item,'Unknown Activity',404);
        if(item.policy.trust==='attested')require('./Trust').requireAttested(this.trust,item.policy,this.issuer);
        return item;
    }
    #authorize(item,request) {
        const m=Policy.authorize(item.policy,request);
        if(item.permit) item.permit(request,m);
        return m;
    }
    inspect(id) { return this.instance(id).journal.current; }
    history(id) { return this.instance(id).journal.history(); }
    read(input,operation='read') {
        const request=clone(input);
        const item=this.instance(request.claim?.stm?.activity);
        const {journal}=item;
        const m=this.#authorize(item,request);
        check(m.operation===operation && ['read','subscribe','unsubscribe'].includes(operation) &&
            m.package===journal.current.package);
        return journal.current;
    }
    async quote(value) {
        const request=clone(value);
        const item=this.instance(request.claim?.stm?.activity);
        const m=this.#authorize(item,request);
        check(m.operation==='call' && item.funding instanceof require('./Funding').Funding &&
            own(item.policy.prices||{},m.method),'No paid offer',402);
        check(m.expectedVersion===item.journal.current.version && m.package===item.journal.current.package &&
            this.packs.get(m.package)?.manifest.types[item.policy.type].methods[m.method],'Stale or invalid offer',409);
        return item.funding.quote(this.key,item.policy,request);
    }
    async invoke(value,{payment}={}) {
        const approval=payment?clone(payment):undefined;
        const request=clone(value);
        const item=this.instance(request.claim?.stm?.activity);
        const {policy,journal}=item;
        const m=this.#authorize(item,request);
        check(m.operation==='call'||m.operation==='migrate');
        const id=policy.activity;
        return this.scheduler.schedule(id,async worker=>{
            this.instance(id);
            this.#authorize(item,request);
            const seen=journal.previous(m.actor,m.nonce);
            if(seen) {
                check(seen.body.auth.kind==='request' && JSON.stringify(seen.body.auth.request.claim)===JSON.stringify(request.claim)
                    && History.same(seen.body.auth.request.input,request.input),'Conflicting Activity nonce',409);
                return response(seen);
            }
            const prev=journal.current;
            check(prev.version===m.expectedVersion,'Stale Activity version',409);
            const pack=this.packs.get(m.package);
            check(pack,'Package not admitted',403);
            if(m.operation==='migrate') {
                check(!journal.more(),'Drain the outbox before migration',409);
                History.migration(pack,prev,m.method,this.packs.get(prev.package));
            } else check(m.package===prev.package,'Wrong application version',409);
            const auth={kind:'request',request};
            if(own(policy.prices||{},m.method)) {
                check(item.funding instanceof require('./Funding').Funding,'Verified payment required',402);
                check(own(pack.manifest.types[policy.type].methods,m.method),'Unknown paid method',404);
                item.writer?.();
                auth.payment=await item.funding.charge(policy,request,approval);
                this.instance(id);
                this.#authorize(item,request);
            } else check(!approval,'Unpriced operation',402);
            const resources=await this.resources.capture(policy,m,request.input);
            const args={...m,trigger:m.operation==='call'?'call':'migration',input:request.input,resources};
            const {record}=await this.#execute(worker,item,args,auth);
            return response(record);
        });
    }
    async #execute(worker,item,args,auth) {
        const {policy,journal,writer}=item,prev=journal.current;
        if(writer)writer();
        const frame={activity:policy.activity,type:policy.type,method:args.method,package:args.package??prev.package,
            actor:args.actor,nonce:args.nonce,version:prev.version+1,previous:prev.action,before:prev.stateRoot,
            input:args.input,resources:args.resources||{},trigger:args.trigger};
        const pack=this.packs.get(frame.package);
        const output=await Transition.run(worker,pack,frame,prev.state);
        const at=S.seconds();
        this.instance(policy.activity);
        if(writer)writer();
        if(auth.kind==='request')this.#authorize(item,auth.request);
        const outgoing=Events.messages(this.key,policy,frame,output,at);
        const record=History.entry(this.key,policy,prev,{frame,output,auth,at,outgoing});
        const next=History.verifyRecord(policy,prev,record,pack);
        const ack=auth.kind==='incoming'?Events.outcome(this.key,auth.packet,'applied',next,at):null;
        journal.commit(record,{ack});
        // EventEmitter callbacks cannot turn a durable success into a retry.
        for(const listener of this.events.listeners(policy.activity)) {
            try { listener({activity:policy.activity,version:next.version,root:next.root}); }
            catch { /* subscribers resynchronize from the signed journal */ }
        }
        return {record,ack};
    }
    async receive(value) {
        const packet=clone(value),id=packet.claim?.stm?.target;
        const item=this.instance(id);
        const {policy,journal}=item;
        // Check historical authenticity before looking up an old outcome.
        // A retry may be past expiry and must still learn a committed result.
        const m=Events.inbound(policy,packet,packet.claim?.nbf);
        return this.scheduler.schedule(id,async worker=>{
            this.instance(id);
            const old=journal.inbox(m.id);
            if(old) {
                check(Events.fingerprint(old.packet)===Events.fingerprint(packet),'Conflicting event',409);
                return old.ack;
            }
            check(m.package===journal.current.package && !own(policy.resources,m.operation) &&
                !own(policy.prices||{},m.operation),'Event target denied');
            const refuse=reason=>{
                item.writer?.();
                const ack=Events.outcome(this.key,packet,reason,journal.current,S.seconds());
                journal.refuse(packet,ack);
                return ack;
            };
            if(packet.claim.exp<=S.seconds())return refuse('expired');
            Events.inbound(policy,packet,S.seconds());
            try {
                const result=await this.#execute(worker,item,{method:m.operation,actor:'activity:'+m.source,
                    nonce:m.id,input:packet.input,trigger:'event'},{kind:'incoming',packet});
                return result.ack;
            } catch(e) {
                // A deterministic rule rejection is terminal. A process,
                // storage or transport failure is retryable and never refunds.
                if(e.status===422 && !e.cause && ['WHEN','VALIDATE','REQUIRE'].includes(e.phase))return refuse('refused');
                throw e;
            }
        });
    }
    async settle(id,eventId,value) {
        const item=this.instance(id),ack=clone(value),{policy,journal}=item;
        return this.scheduler.schedule(id,async worker=>{
            this.instance(id);
            const row=journal.get(eventId);
            check(row,'Unknown delivery');
            const packet=JSON.parse(row.packet);
            const args=Events.callback(policy,packet,ack);
            if(row.outcome) {
                check(JSON.stringify(ack)===row.outcome,'Competing delivery receipt');
                return false;
            }
            if(args.method) {
                check(!own(policy.resources,args.method) && !own(policy.prices||{},args.method));
                await this.#execute(worker,item,args,{kind:'outcome',packet,ack});
            } else { item.writer?.();journal.finish(ack); }
            return true;
        });
    }
    async pump(id,send=packet=>this.receive(packet),limit=16) {
        const {journal}=this.instance(id);
        const stats={delivered:0,deferred:0};
        for(const row of journal.due(S.seconds(),limit)) {
            const key=id+'/'+row.eventid;
            if(this.deliveries.has(key)) continue;
            this.deliveries.add(key);
            try {
                const ack=await send(JSON.parse(row.packet));
                if(await this.settle(id,row.eventid,ack))stats.delivered++;
            } catch {
                journal.retry(row,S.seconds());stats.deferred++;
            } finally {this.deliveries.delete(key);}
        }
        return stats;
    }
    async close() {
        check(!this.deliveries.size,'Delivery in progress');
        if(this.closed)return;
        this.closed=true;
        await this.scheduler.idle();
        this.events.removeAllListeners();
        if(this.ownScheduler)await this.scheduler.close();
    }
}
module.exports={Host,response};
