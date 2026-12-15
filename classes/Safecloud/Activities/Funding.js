'use strict';
const E=require('ethers');
const S=require('../DB/Signed'),C=require('./Compute');
const {check,object,hex,exact,own,root,snapshot}=require('./Values');
const identity=require('../../../web/js/identity-protocol');

// Access to a single relayer and ledger is serialized locally. The ledger
// survives a restart before broadcast, after mining or before Activity commit.
const lanes=new WeakMap();
function serialized(db,task) {
    const previous=lanes.get(db)||Promise.resolve();
    const result=previous.then(task);
    lanes.set(db,result.then(()=>{},()=>{}));
    return result;
}
function billing(spec,users) {
    check(object(users)&&Object.keys(users).length>0&&Object.keys(users).length<=256);
    for(const [actor,g] of Object.entries(users))
        check(identity.user(actor)&&exact(g,['key','limit','quota'])&&hex(g.key)&&C.positive(g.limit)&&
            Number.isSafeInteger(g.quota)&&g.quota>0&&g.quota<=1000000,'Invalid compute grant',402);
    return snapshot(C.valid({...spec,quotas:root('compute.quotas',users,131072)}));
}
function capacity(grants,ledger,actor,price) {
    const u=grants[actor],used=ledger.usage[actor]||{spent:'0',count:0};
    check(used.count<u.quota && BigInt(used.spent)+BigInt(price)<=BigInt(u.limit),'User budget or quota exhausted',402);
    return {spent:String(BigInt(used.spent)+BigInt(price)),count:used.count+1};
}
class Funding {
    #db;#provider;#relayer;#users;#channel;#id;#identity;
    constructor({db,provider,relayer,channel,users}) {
        check(db.open&&db._io?.protected&&relayer.provider===provider,'Separate protected funding ledger required',402);
        this.#db=db;this.#provider=provider;this.#relayer=relayer;
        this.#users=snapshot(users,131072);
        this.#channel=billing(channel,this.#users);
        const c=this.#channel;
        this.#identity=root('compute.channel',c);
        this.#id=root('compute.line',[c.chainId,c.rail,c.payer,c.line]);
        db.exec('CREATE TABLE IF NOT EXISTS compute_lines (id TEXT PRIMARY KEY, doc TEXT NOT NULL);'+
            'CREATE TABLE IF NOT EXISTS compute_receipts (id TEXT PRIMARY KEY, doc TEXT NOT NULL)');
        if(!this.#row()) {
            const doc={identity:this.#identity,spent:'0',usage:{},pending:null};
            db.prepare('INSERT INTO compute_lines VALUES (?,?)').run(this.#id,JSON.stringify(doc));
        }
        this.#load();
    }
    get channel() {return this.#channel;}
    #row() {return this.#db.prepare('SELECT doc FROM compute_lines WHERE id=?').get(this.#id);}
    #load() {
        const l=JSON.parse(this.#row().doc);
        check(l.identity===this.#identity,'This line already belongs to a different funding profile',402);
        return l;
    }
    #save(l) {
        check(this.#db.prepare('UPDATE compute_lines SET doc=? WHERE id=?').run(JSON.stringify(l),this.#id).changes===1);
    }
    #gate(policy,request) {
        const actor=request.claim.stm.actor;
        check(own(this.#users,actor)&&this.#users[actor].key===policy.grants[actor]?.key &&
            root('compute.channel',policy.billing)===this.#identity,'No funding authority',402);
    }
    #receipt(id) {
        const row=this.#db.prepare('SELECT doc FROM compute_receipts WHERE id=?').get(id);
        return row?JSON.parse(row.doc):null;
    }
    status() {
        const {usage,spent,pending}=this.#load();
        return snapshot({spent,usage,pending:pending?{transaction:pending.transaction,request:pending.id}:null},131072);
    }
    async #ready(ledger,q) {
        check(!ledger.pending && q.prior===ledger.spent,'Unresolved settlement or outdated watermark',409);
        capacity(this.#users,ledger,q.actor,q.price);
        const chain=await C.lineState(this.#provider,this.#channel);
        check(chain.spent===ledger.spent && chain.allowance>=BigInt(q.price)&&chain.funds>=BigInt(q.price),
            'Line divergence, insufficient balance or allowance',402);
    }
    quote(signer,policy,request) {
        return serialized(this.#db,async()=>{
            require('./Policy').authorize(policy,request);
            this.#gate(policy,request);
            const l=this.#load(),q=C.statement(policy,request,l.spent);
            check(!this.#receipt(q.request) && S.publicKey(signer)===policy.issuer,'Job already funded or wrong executor',409);
            await this.#ready(l,q);
            const nbf=S.seconds(),exp=Math.min(request.claim.exp,nbf+120);
            check(exp>nbf,'Expired job',402);
            return S.sign(signer,C.quoteSubject,q,{nbf,exp});
        });
    }
    charge(policy,request,approval) {
        return serialized(this.#db,async()=>{
            this.#gate(policy,request);
            const id=C.requestId(request),l=this.#load();
            const old=this.#receipt(id);
            if(old) {
                await C.verifyOnChain(this.#provider,policy,request,old);
                return old;
            }
            if(l.pending) {
                check(l.pending.id===id,'Another payment is unresolved',409);
                return this.#complete(l);
            }
            const q=C.verifyApproval(policy,request,approval,S.seconds());
            await this.#ready(l,q);
            const tx=await this.#relayer.populateTransaction({to:this.#channel.rail,
                data:C.calldata(this.#channel,approval),value:0n});
            const raw=await this.#relayer.signTransaction(tx),transaction=E.keccak256(raw);
            const prepared=S.seconds();
            C.verifyApproval(policy,request,approval,prepared);
            l.pending={id,approval,policy,request,prepared,transaction,raw};
            this.#save(l);
            return this.#complete(l);
        });
    }
    recover() {
        return serialized(this.#db,async()=>{
            const l=this.#load();
            return l.pending?this.#complete(l):null;
        });
    }
    async #complete(l) {
        const {id,policy,request,approval,prepared,transaction,raw}=l.pending;
        const q=C.verifyApproval(policy,request,approval,prepared);
        this.#gate(policy,request);
        const tx=E.Transaction.from(raw);
        check(id===q.request && tx.hash===transaction && tx.to===this.#channel.rail && tx.value===0n &&
            tx.chainId===BigInt(this.#channel.chainId) && tx.data===C.calldata(this.#channel,approval) &&
            tx.from===await this.#relayer.getAddress() && q.prior===l.spent,'Funding journal mismatch',402);
        const usage=capacity(this.#users,l,q.actor,q.price);
        const confirmations=this.#channel.confirmations,provider=this.#provider;
        let rc=await provider.getTransactionReceipt(transaction);
        if(!rc) {
            const pending=await provider.getTransaction(transaction);
            if(!pending) {
                C.verifyApproval(policy,request,approval,S.seconds());
                await this.#ready({...l,pending:null},q);
                const sent=await provider.broadcastTransaction(raw);
                check(sent.hash===transaction,'Unexpected settlement transaction',402);
            }
        }
        if(!rc || await provider.getBlockNumber()-rc.blockNumber+1<confirmations)
            rc=await provider.waitForTransaction(transaction,confirmations,60000);
        check(rc && rc.status===1,'Settlement is unconfirmed or reverted',402);
        const [payment]=C.events(rc,this.#channel.rail,C.rail,'PaymentsExecuted');
        const proof={approval,prepared,transaction,block:rc.blockNumber,blockHash:rc.blockHash,index:payment?.index};
        await C.verifyOnChain(provider,policy,request,proof);
        l.spent=q.max;l.usage[q.actor]=usage;l.pending=null;
        this.#db.transaction(()=>{
            this.#db.prepare('INSERT INTO compute_receipts VALUES (?,?)').run(id,JSON.stringify(proof));
            this.#save(l);
        })();
        return proof;
    }
}
module.exports={Funding,billing};
