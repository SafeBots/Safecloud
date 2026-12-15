'use strict';

const {check,snapshot}=require('./Values');
const Policy=require('./Policy'),H=require('./History'),Events=require('./Events'),T=require('./Transition');
const schema=`
CREATE TABLE IF NOT EXISTS act_state (id INT PRIMARY KEY, authority TEXT NOT NULL, doc TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS act_history (seq INT PRIMARY KEY, opid TEXT UNIQUE NOT NULL, doc TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS act_inbox (eventid TEXT PRIMARY KEY, doc TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS act_outbox (eventid TEXT PRIMARY KEY, seq INT NOT NULL, attempts INT NOT NULL,
    due INT NOT NULL, packet TEXT NOT NULL, outcome TEXT NOT NULL);
`;
const json=JSON.stringify;
const read=row=>row?JSON.parse(row.doc):null;

class Journal {
    constructor(db,policy,packs,{create=false,expected}={}) {
        this.db=db;this.policy=policy;
        check(db.open && db._io?.protected,'Encrypted Activity storage required');
        if(create)db.exec(schema);
        const authority=Policy.audience(policy);
        const saved=db.prepare('SELECT * FROM act_state WHERE id=1').get();
        const books=H.books(policy,packs);
        let state=books.initial;
        if (!saved) {
            check(create && this.history().length===0,'Missing Activity genesis');
            db.prepare('INSERT INTO act_state VALUES (1,?,?)').run(authority,json(state));
        } else {
            check(saved.authority===authority,'Wrong deployment authority');
            const events=new Map(),delivered=new Map(),received=new Map();
            for (const record of this.history()) {
                state=books.accept(state,record);
                const {outgoing,auth}=record.body;
                for(const packet of outgoing)events.set(packet.claim.stm.id,packet);
                if(auth.kind==='outcome')delivered.set(auth.ack.stm.id,auth.ack);
                if(auth.kind==='incoming')received.set(auth.packet.claim.stm.id,{packet:auth.packet,state});
            }
            check(H.same(JSON.parse(saved.doc),state),'Activity state does not match journal');
            for(const row of db.prepare('SELECT * FROM act_outbox').all()) {
                const packet=events.get(row.eventid);
                check(packet && row.packet===json(packet) && row.seq===packet.claim.stm.version &&
                    Number.isSafeInteger(row.due) && row.due>=packet.claim.nbf,'Outbox divergence');
                if(row.outcome) {
                    const ack=JSON.parse(row.outcome);
                    Events.checkOutcome(packet,ack);
                    if(Events.callback(policy,packet,ack).method)
                        check(json(delivered.get(row.eventid))===row.outcome,'Missing signed outcome transition');
                } else check(!delivered.has(row.eventid),'Reopened completed event');
                events.delete(row.eventid);
            }
            check(!events.size,'Missing durable event');
            for(const row of db.prepare('SELECT * FROM act_inbox').all()) {
                const {packet,ack}=read(row);
                const previous=received.get(row.eventid);
                const m=Events.inbound(policy,packet,packet.claim.nbf);
                const receipt=Events.checkOutcome(packet,ack);
                check(row.eventid===m.id && m.recipient===policy.issuer,'Invalid inbox');
                if(receipt.verdict==='applied')check(previous && json(previous.packet)===json(packet) &&
                    previous.state.root===receipt.root && previous.state.version===receipt.revision,'Unknown applied event');
                else check(!previous,'Conflicting receipt');
                received.delete(row.eventid);
            }
            check(!received.size,'Missing event receipt');
        }
        if(expected)check(expected.version===state.version && expected.root===state.root,'Stale Activity checkpoint');
        this.current=snapshot(state,T.maxFrame);
    }
    history() {
        // Keyset pagination keeps each SafeDB result below the result budget.
        const records=[];
        for(;;) {
            const rows=this.db.prepare('SELECT seq,opid,doc FROM act_history WHERE seq>? ORDER BY seq LIMIT 32').all(records.length);
            for(const row of rows) {
                const record=read(row),frame=record.body.frame;
                check(row.seq===records.length+1 && row.opid===H.requestId(frame.actor,frame.nonce),'Broken Activity journal order');
                records.push(record);
            }
            if(rows.length<32)return records;
        }
    }
    previous(actor,nonce) {
        const row=this.db.prepare('SELECT doc FROM act_history WHERE opid=?').get(H.requestId(actor,nonce));
        return read(row);
    }
    inbox(id) { return read(this.db.prepare('SELECT doc FROM act_inbox WHERE eventid=?').get(id)); }
    #receive(packet,ack) {
        this.db.prepare('INSERT INTO act_inbox VALUES (?,?)').run(packet.claim.stm.id,json({packet,ack}));
    }
    refuse(packet,ack) {
        check(ack.stm.verdict!=='applied');
        this.db.transaction(()=>this.#receive(packet,ack))();
    }
    #finish(ack) {
        const result=this.db.prepare("UPDATE act_outbox SET outcome=? WHERE eventid=? AND outcome=''").run(json(ack),ack.stm.id);
        check(result.changes===1,'Unknown or completed delivery');
    }
    finish(ack) { this.db.transaction(()=>this.#finish(ack))(); }
    get(id) { return this.db.prepare('SELECT * FROM act_outbox WHERE eventid=?').get(id); }
    due(now,n=16) {
        check(Number.isSafeInteger(n) && n>=1 && n<=64,'Invalid delivery batch');
        return this.db.prepare("SELECT * FROM act_outbox WHERE outcome='' AND due<=? ORDER BY due,seq,eventid LIMIT ?").all(now,n);
    }
    more() { return !!this.db.prepare("SELECT eventid FROM act_outbox WHERE outcome='' LIMIT 1").get(); }
    retry(row,now) {
        const n=Math.min(30,row.attempts+1);
        this.db.prepare("UPDATE act_outbox SET attempts=?,due=? WHERE eventid=? AND outcome=''")
            .run(n,now+Math.min(300,2**(n-1)),row.eventid);
    }
    commit(record,{ack}={}) {
        const {frame,auth,outgoing}=record.body;
        const next=snapshot(H.stateOf(record),T.maxFrame);
        check(next.version===this.current.version+1 && record.claim.stm.previous===this.current.root,'Conflicting revision',409);
        const bytes=json(record);
        check(Buffer.byteLength(bytes)<=512*1024,'Activity record limit',413);
        this.db.transaction(()=>{
            this.db.prepare('INSERT INTO act_history VALUES (?,?,?)')
                .run(frame.version,H.requestId(frame.actor,frame.nonce),bytes);
            this.db.prepare('UPDATE act_state SET doc=? WHERE id=1').run(json(next));
            for(const packet of outgoing)
                this.db.prepare('INSERT INTO act_outbox VALUES (?,?,?,?,?,?)')
                    .run(packet.claim.stm.id,frame.version,0,packet.claim.nbf,json(packet),'');
            if(auth.kind==='incoming')this.#receive(auth.packet,ack);
            if(auth.kind==='outcome')this.#finish(auth.ack);
        })();
        this.current=next;
        return next;
    }
}
module.exports={Journal};
