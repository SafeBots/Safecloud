'use strict';
// Local single-engine WAL. New commit records checksum exact mutation bytes.
// This detects corruption, not malicious storage or rollback.
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const Durable=require('./DurableFile');
const MAX=256*1024*1024;
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const line=r=>JSON.stringify(r)+'\n';
function parse(raw){
    const end=raw.lastIndexOf(10)+1, text=raw.subarray(0,end).toString('utf8');
    const records=[];let last=-1,done=false,mutations=[],ckpt=0;
    for(const s of text.split('\n').slice(0,-1)){
        if(!s)throw Error('Empty WAL record');
        const r=JSON.parse(s);
        if(!r||!Number.isSafeInteger(r.tx)||r.tx<0||r.tx<last)throw Error('Invalid WAL sequence');
        if(r.tx!==last){last=r.tx;done=false;mutations=[];}
        if(r.op==='checkpoint'){
            if(records.length||Object.keys(r).length!==2)throw Error('Invalid WAL checkpoint');ckpt=r.tx;done=true;
        }else if(r.op==='commit'){
            if(done||r.tx===0||r.tx<=ckpt)throw Error('Invalid WAL commit');
            if(Object.keys(r).length!==2&&(Object.keys(r).length!==4||r.count!==mutations.length||r.hash!==hash(mutations.join(''))))throw Error('WAL transaction checksum mismatch');
            done=true;
        }else if(r.op==='set'||r.op==='delete'){
            if(done||r.tx===0||r.tx<=ckpt||typeof r.table!=='string'||typeof r.key!=='string'||(r.op==='set'&&(!r.row||typeof r.row!=='object'||Array.isArray(r.row))))throw Error('Invalid WAL mutation');
            if (r.next!==undefined && (!Number.isSafeInteger(r.next)||r.next<1)) throw Error('Invalid row counter');
            mutations.push(s+'\n');
        }else throw Error('Unknown WAL operation');
        records.push({r,s:s+'\n'});
    }
    return {records,end,last,ckpt};
}
function read(file,io){return fs.existsSync(file)?io.read(file,MAX):Buffer.alloc(0);}
function rowFromJSON(row){const out=Object.create(null);for(const [k,v] of Object.entries(row)){out[k]=v&&v.type==='Buffer'&&Array.isArray(v.data)?Buffer.from(v.data):v;}return out;}
class WAL {
    constructor(file,io=Durable){this.io=io;this._path=file;this._fd=-1;this._nextTxId=1;this._lastCkpt=0;}
    open(){
        const raw=read(this._path,this.io),p=parse(raw);
        this._nextTxId=Math.max(1,p.last+1);this._lastCkpt=p.ckpt;
        Durable.mkdir(path.dirname(this._path));
        const existed=fs.existsSync(this._path);
        if (this.io.protected) {
            if (p.end !== raw.length) throw Error('Malformed encrypted WAL');
            if (!existed) this.io.atomic(this._path, raw);
            return;
        }
        this._fd=fs.openSync(this._path,'a+',0o600);
        try{if(p.end!==raw.length){fs.ftruncateSync(this._fd,p.end);fs.fsyncSync(this._fd);}if(!existed)Durable.syncDir(path.dirname(this._path));}
        catch(e){this.close();throw e;}
    }
    close(){if(this._fd>=0){fs.closeSync(this._fd);this._fd=-1;}}
    beginTx(){if(!Number.isSafeInteger(this._nextTxId))throw Error('WAL transaction counter exhausted');return this._nextTxId++;}
    commit(tx,entries){
        const body=entries.map(e=>line({op:e.op,tx,table:e.table,key:e.key,next:e.next,...(e.row==null?{}:{row:e.row})})).join('');
        const out=body+line({op:'commit',tx,count:entries.length,hash:hash(body)});
        if (this.io.protected) {
            // Checkpointing after each transaction bounds the encrypted log.
            // Replace atomically, without a plaintext append or a reused IV.
            const prefix = read(this._path,this.io);
            if (prefix.length + Buffer.byteLength(out) > MAX) throw Error('WAL size limit');
            this.io.atomic(this._path, Buffer.concat([prefix, Buffer.from(out)]));
            return;
        }
        if(Buffer.byteLength(out)+fs.fstatSync(this._fd).size>MAX)throw Error('WAL size limit');
        fs.writeFileSync(this._fd,out);fs.fdatasyncSync(this._fd);
    }
    replay(getStore){
        const p=parse(read(this._path,this.io)),committed=new Set(p.records.filter(x=>x.r.op==='commit').map(x=>x.r.tx));let applied=0;
        for(const {r} of p.records){if(r.tx<=p.ckpt||!committed.has(r.tx)||!['set','delete'].includes(r.op))continue;
            const store=getStore(r.table,r.next);if(!store)throw Error('Committed WAL references missing table');
            if(r.op==='set')store.set(r.key,rowFromJSON(r.row));else store.delete(r.key);applied++;
        }
        return applied>0;
    }
    checkpoint(tx){
        if(!Number.isSafeInteger(tx)||tx<this._lastCkpt)throw Error('Invalid checkpoint transaction');
        const p=parse(read(this._path,this.io));
        const out=line({op:'checkpoint',tx})+p.records.filter(x=>x.r.tx>tx).map(x=>x.s).join('');
        this.close();this.io.atomic(this._path,out);this._lastCkpt=tx;if(!this.io.protected)this._fd=fs.openSync(this._path,'a',0o600);
    }
}
module.exports=WAL;
