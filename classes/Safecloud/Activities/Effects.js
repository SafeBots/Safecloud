'use strict';
// The package can emit only an approved symbolic channel and JSON payload.
// Destination addressing, TLS pins and service keys stay in trusted host code.
const https=require('node:https'),tls=require('node:tls');
const {check,name,own,object,isCid,root,hex,snapshot,exact}=require('./Values');
const S=require('../DB/Signed'),Events=require('./Events'),Trust=require('./Trust');
const path='/safecloud/effects';
const maxBytes=24576;
function approval(config) {
    const u=new URL(config.endpoint);
    check(u.origin===config.endpoint && u.protocol==='https:' && isCid(config.tlsKey),
        'An exact HTTPS service origin and TLS key pin are required');
    return Object.freeze({endpoint:u.origin,tlsKey:config.tlsKey,
        ca:config.certificate?Buffer.from(config.certificate):undefined});
}
function post(service,packet) {
    const body=Buffer.from(JSON.stringify(packet));
    check(body.length<=maxBytes,'Effect request too large',413);
    return new Promise((resolve,reject)=>{
        const req=https.request(service.endpoint+path,{method:'POST',agent:false,ca:service.ca,
            signal:AbortSignal.timeout(10000),minVersion:'TLSv1.3',rejectUnauthorized:true,
            checkServerIdentity:(host,cert)=>tls.checkServerIdentity(host,cert) ||
                (Trust.spki(cert.raw)===service.tlsKey?undefined:Error('Service TLS key mismatch')),
            headers:{'content-type':'application/json','content-length':body.length,accept:'application/json'}},res=>{
            if(res.statusCode!==200||!res.socket.authorized||res.headers['content-type']!=='application/json') {
                res.resume();reject(Error('Effect delivery declined'));return;
            }
            const parts=[];let size=0;
            res.on('data',c=>{
                if((size+=c.length)>maxBytes)res.destroy(Error('Effect response too large'));
                else parts.push(c);
            });
            res.once('error',reject);
            res.once('end',()=>{
                try {resolve(JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(parts))));}
                catch(e){reject(e);}
            });
        });
        req.once('error',reject);
        req.end(body);
    });
}
class Dispatcher {
    #routes=new Map();
    #policy;
    constructor(policy,services) {
        this.#policy=policy;
        for(const [channel,service] of Object.entries(services)) {
            check(own(policy.routes,channel)&&policy.routes[channel].kind==='effect','Unapproved effect channel');
            this.#routes.set(channel,approval(service));
        }
    }
    async send(packet) {
        const p=this.#policy;
        const m=Events.parse(packet,p.issuer,packet.claim.nbf);
        const target=this.#routes.get(m.channel),r=p.routes[m.channel];
        check(target && m.kind==='effect' && m.source===p.activity && m.recipient===r.key &&
            m.target===r.target && m.package===r.package && m.operation===r.method && r.from.includes(m.method) &&
            S.seconds()>=packet.claim.nbf,'Effect outside grant');
        const ack=await post(target,packet);
        Events.checkOutcome(packet,ack);
        return ack;
    }
    // One bounded batch at a time. The durable due time and retry count
    // live in SafeDB. Stopping the timer never discards pending work.
    start(host,{interval=1000,limit=16,events=packet=>host.receive(packet),onError=()=>{}}={}) {
        check(Number.isSafeInteger(interval)&&interval>=50&&interval<=60000 &&
            Number.isSafeInteger(limit)&&limit>0&&limit<=64 &&
            host.instance(this.#policy.activity).policy===this.#policy,'Wrong effect dispatcher');
        let running=null,closed=false;
        const tick=()=>{
            if(!closed&&!running)running=host.pump(this.#policy.activity,
                p=>p.claim.stm.kind==='effect'?this.send(p):events(p),limit)
                .catch(onError).finally(()=>{running=null;});
        };
        const timer=setInterval(tick,interval);timer.unref();tick();
        return async()=>{closed=true;clearInterval(timer);await running;};
    }
}

// A cooperating service stores the API mutation and its signed response in
// one local SafeDB transaction. Handlers are trusted, synchronous code that
// may only update this database. External systems must enforce the same
// idempotency key at the actual side-effect boundary.
class Service {
    #db; #signer; #config; #methods;
    constructor({db,signer,target,program,sources,methods}) {
        check(db.open&&db._io?.protected&&name(target)&&isCid(program)&&object(sources)&&object(methods));
        this.#config=snapshot({target,program,sources,issuer:S.publicKey(signer)});
        this.#db=db;this.#signer=signer;this.#methods=new Map(Object.entries(methods));
        for(const [channel,rule] of Object.entries(sources)) {
            check(name(channel)&&name(rule.source)&&hex(rule.key)&&isCid(rule.package)&&name(rule.operation)&&
                Array.isArray(rule.from)&&rule.from.length>0&&rule.from.every(name) &&
                typeof this.#methods.get(rule.operation)==='function','Invalid effect service scope');
        }
        db.exec('CREATE TABLE IF NOT EXISTS effect_receipts (eventid TEXT PRIMARY KEY, doc TEXT NOT NULL)');
    }
    handle(packet) {
        const c=this.#config,channel=packet?.claim?.stm?.channel;
        check(name(channel) && own(c.sources,channel),'Unauthorized effect sender');
        const grant=c.sources[channel];
        const m=Events.parse(packet,grant.key,packet.claim.nbf);
        check(m.kind==='effect'&&m.source===grant.source&&m.program===grant.package&&
            m.target===c.target&&m.package===c.program&&m.recipient===c.issuer&&
            grant.from.includes(m.method)&&m.operation===grant.operation,'Effect scope denied');
        const input=snapshot(packet.input,4096);
        const db=this.#db;
        return db.transaction(()=>{
            const cached=db.prepare('SELECT doc FROM effect_receipts WHERE eventid=?').get(m.id);
            if(cached) {
                const previous=JSON.parse(cached.doc);
                Events.checkOutcome(packet,previous);
                return previous;
            }
            const now=S.seconds();
            check(now>=packet.claim.nbf,'Scheduled effect not due');
            let result={verdict:'expired',data:{}};
            if(now<packet.claim.exp) {
                result=this.#methods.get(m.operation)({db,eventId:m.id,input});
                check(exact(result,['verdict','data']) && ['applied','refused'].includes(result.verdict) &&
                    object(result.data),'Invalid synchronous effect result');
            }
            const data=snapshot(result.data,8192);
            const ack=S.sign(this.#signer,Events.receipt,{id:m.id,eventHash:Events.fingerprint(packet),
                verdict:result.verdict,revision:m.version,root:root('activity.external',data,8192),data},
                {nbf:now,exp:now+1});
            Events.checkOutcome(packet,ack);
            db.prepare('INSERT INTO effect_receipts VALUES (?,?)').run(m.id,JSON.stringify(ack));
            return ack;
        })();
    }
    async http(req,res) {
        try {
            check(req.socket.encrypted && req.socket.getProtocol()==='TLSv1.3' &&
                req.method==='POST' && req.url===path && req.headers['content-type']==='application/json');
            const parts=[];let size=0;
            for await(const c of req) {
                check((size+=c.length)<=maxBytes,'Request too large',413);
                parts.push(c);
            }
            const ack=this.handle(JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(parts))));
            res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
            res.end(JSON.stringify(ack));
        } catch {
            res.writeHead(403,{'cache-control':'no-store','connection':'close'});res.end();
        }
    }
}
module.exports={Service,Dispatcher,path};
