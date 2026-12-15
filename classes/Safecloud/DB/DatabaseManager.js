'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('./Database');
const {ProtectedFiles} = require('./ProtectedFiles');
const Durable = require('./DurableFile');
const Lock = require('./WriterLock');
const {settings} = require('./Budget');
const {hex, randomId, seconds, verify} = require('./Signed');

const role = new Map([['read',1],['write',2],['admin',3]]);
const nameOK = name => typeof name === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(name) &&
    !['safecloud','mysql','information_schema','performance_schema','sys','constructor','prototype'].includes(name);
const hash = (algorithm,value) => crypto.createHash(algorithm).update(value).digest();
const verifier = (algorithm,value) => hash(algorithm,hash(algorithm,value)).toString('hex');
function check(value) {
    if (!value) throw Object.assign(Error('Database scope denied'), {mysqlCode:1044,sqlState:'42000'});
}
function readKey(file) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || (process.platform !== 'win32' &&
        (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw Error('Client key file must be private');
    const key = Durable.read(file, 128).toString('utf8').trim();
    if (!hex(key)) throw Error('Expected a 256-bit hex Client key');
    return Buffer.from(key,'hex');
}
function initKey(file) {
    Durable.mkdir(path.dirname(path.resolve(file)));
    const fd = fs.openSync(file,'wx',0o600);
    try { fs.writeFileSync(fd,randomId()+'\n'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    Durable.syncDir(path.dirname(path.resolve(file)));
}

// The authorized Client is the only owner of this registry. It is outside
// every tenant DB and never included in a remotely replicated snapshot.
class DatabaseManager {
    constructor({dir,key,limits={},maxTenants=32,create=false}) {
        this.dir = path.resolve(dir);
        this.limits = settings(limits);
        this.maxTenants = maxTenants;
        this.databases = new Map();
        this.challenges = new Map();
        this.requests = new Map();
        this.file = path.join(this.dir,'tenants.sdb');
        Durable.mkdir(this.dir);
        const st = fs.lstatSync(this.dir);
        if (process.platform !== 'win32' && ((st.mode & 0o077) || st.uid !== process.getuid())) throw Error('Client data directory must be private');
        this._unlock = Lock.acquire(this.dir,{requireOS:true});
        try {
            this._io = new ProtectedFiles(this.dir,key,'registry');
            if (fs.existsSync(this.file)) {
                if (create) throw Error('Client registry already exists');
                this.state = JSON.parse(this._io.read(this.file,4*1024*1024));
                if (this.state.version !== 1 || !hex(this.state.audience) || !Array.isArray(this.state.tenants) ||
                    !Array.isArray(this.state.accounts) || !Array.isArray(this.state.signers)) throw Error('Invalid registry');
                const names = new Set(), ids = new Set();
                for (const t of this.state.tenants) {
                    check(hex(t.id) && hex(t.key) && nameOK(t.name) && !names.has(t.name) && !ids.has(t.id));
                    names.add(t.name); ids.add(t.id);
                }
            } else {
                if (!create || fs.existsSync(path.join(this.dir,'data'))) throw Error('Missing Client registry');
                this.state = {version:1,audience:randomId(),tenants:[],accounts:[],signers:[]};
                this._save(this.state);
            }
        } catch (error) { this._io?.close(); this._unlock(); throw error; }
    }

    get audience() { return this.state.audience; }
    _save(next) {
        check(!this.closed && !this.poisoned);
        const data = JSON.stringify(next);
        if (Buffer.byteLength(data) > 4*1024*1024) throw Error('Registry capacity exceeded');
        try { this._io.atomic(this.file,data); }
        catch (cause) { this.poisoned = true; throw Error('Registry outcome unknown. Reopen Client.',{cause}); }
        this.state = next;
    }

    _tenant(name) {
        check(!this.closed && !this.poisoned && nameOK(name));
        const t = this.state.tenants.find(t => t.name === name);
        check(t && (!t.view || t.view.expires>seconds()));
        return t;
    }

    _directory(t) {
        check(hex(t.id));
        return path.join(this.dir,'data',t.id);
    }

    create(name, {limits={},owner}={}) {
        check(nameOK(name) && !this.state.tenants.some(t => t.name === name) &&
            this.state.tenants.length < this.maxTenants);
        const configured = settings({...this.limits,...limits});
        for (const [k,v] of Object.entries(configured)) check(v <= this.limits[k]);
        const t = {name,id:randomId(),key:randomId(),limits:configured};
        const db = this._open(t);
        try {
            db.flush();
            const accounts = this.state.accounts.map(a => a.id === owner ?
                {...a,grants:[...a.grants,{tenant:t.id,role:'admin'}]} : a);
            this._save({...this.state,accounts,tenants:[...this.state.tenants,t]});
            this.databases.set(t.id,db);
            return t.id;
        } catch (error) { db.close(); throw error; }
    }

    drop(name) {
        const t = this._tenant(name);
        const db = this.databases.get(t.id);
        if (db?._engine._deltaIndex.active.size || db?._engine._inTx) throw Error('Database is busy');
        const remove = a => ({...a,grants:a.grants.filter(g => g.tenant !== t.id)});
        // Remove the key and authority atomically. Unreferenced encrypted
        // generations can be garbage-collected offline without changing ACLs.
        this._save({...this.state,tenants:this.state.tenants.filter(x=>x.id!==t.id),
            accounts:this.state.accounts.map(remove),signers:this.state.signers.map(remove)});
        db?.close();
        this.databases.delete(t.id);
    }

    _open(t) {
        const key = Buffer.from(t.key,'hex');
        try {
            return new Database(this._directory(t), {key,tenant:t.id,limits:t.limits,requireOSWriterLock:true});
        } finally { key.fill(0); }
    }

    database(name) {
        const t = this._tenant(name);
        if (!this.databases.has(t.id)) {
            for (const file of ['catalog.json','wal.ndjson']) {
                if (!fs.existsSync(path.join(this._directory(t),file))) throw Error('Missing tenant database file');
            }
            this.databases.set(t.id,this._open(t));
        }
        return this.databases.get(t.id);
    }

    describe() {
        return this.state.tenants.map(({name,id,limits}) => ({name,id,limits:{...limits}}));
    }

    _grants(scopes) {
        check(scopes && typeof scopes === 'object' && !Array.isArray(scopes) && Object.keys(scopes).length);
        return Object.entries(scopes).map(([name,permission]) => {
            const t=this._tenant(name);
            check(role.has(permission) && (!t.view || permission==='read'));
            return {tenant:t.id,role:permission};
        });
    }

    issue({user,scopes,expires=seconds()+3600,perMinute=600,manage=false,tokenFile,signer}) {
        check(nameOK(user) && Number.isSafeInteger(expires) && expires > seconds() && expires <= seconds()+366*86400 &&
            Number.isSafeInteger(perMinute) && perMinute > 0 && perMinute <= 60000 && typeof manage === 'boolean');
        const grants = this._grants(scopes);
        check(!manage || grants.every(g=>g.role==='admin'));
        const password = crypto.randomBytes(32).toString('base64url');
        const account = {user,id:randomId(),expires,perMinute,grants,manage,signer,
            native:verifier('sha1',password),sha2:verifier('sha256',password)};
        const accounts = this.state.accounts.filter(a=>a.user!==user && a.expires>seconds());
        check(accounts.length < 1024);
        accounts.push(account);
        this._save({...this.state,accounts});
        if (tokenFile) {
            try {
                const absolute = path.resolve(tokenFile);
                check(absolute !== this.dir && !absolute.startsWith(this.dir + path.sep));
                if (fs.existsSync(absolute)) check(fs.lstatSync(absolute).isFile());
                Durable.atomic(absolute,password+'\n');
            } catch (error) { this.revoke(user); throw error; }
        }
        return {user,password,expires};
    }

    revoke(user) {
        this._save({...this.state,accounts:this.state.accounts.filter(a=>a.user!==user)});
    }

    enroll(publicKey, scopes) {
        check(hex(publicKey));
        const signers = this.state.signers.filter(s=>s.publicKey!==publicKey);
        if (scopes) signers.push({publicKey,grants:this._grants(scopes)});
        this._save({...this.state,signers,accounts:this.state.accounts.filter(a=>a.signer!==publicKey)});
        for (const [id,c] of this.challenges) if (c.publicKey===publicKey) this.challenges.delete(id);
    }

    challenge({publicKey,database,operation}) {
        const t = this._tenant(database);
        const signer = this.state.signers.find(s=>s.publicKey===publicKey);
        check(role.has(operation) && signer?.grants.some(g=>g.tenant===t.id && role.get(g.role)>=role.get(operation)));
        for (const [id,c] of this.challenges) if (c.expires<=seconds()) this.challenges.delete(id);
        check(this.challenges.size < 512);
        const c = {audience:this.audience,tenant:t.id,operation,publicKey,nonce:randomId(),expires:seconds()+60};
        this.challenges.set(c.nonce,c);
        return {...c};
    }

    exchange(claim) {
        const c = this.challenges.get(claim?.stm?.nonce);
        check(c && c.expires>seconds());
        const fields = Object.keys(c);
        const stm = verify(claim,{issuer:c.publicKey,sub:'safecloud:db:login',fields,maxAge:60});
        check(fields.every(k=>stm[k]===c[k]) && claim.exp<=c.expires);
        this.challenges.delete(c.nonce);
        const t = this.state.tenants.find(t=>t.id===c.tenant);
        check(t);
        return this.issue({user:'ocp_'+randomId().slice(0,24),expires:claim.exp,signer:c.publicKey,scopes:{[t.name]:c.operation}});
    }

    authenticate({user,authResp,scramble,pluginName,database}) {
        const a = this.state.accounts.find(a=>a.user===user);
        check(a && a.expires>seconds());
        const native = pluginName === 'mysql_native_password';
        check(native || pluginName === 'caching_sha2_password');
        const algo = native ? 'sha1' : 'sha256';
        const stage2 = Buffer.from(native ? a.native : a.sha2,'hex');
        const pad = hash(algo, Buffer.concat(native ? [scramble,stage2] : [stage2,scramble]));
        check(pad.length === authResp.length);
        for (let i=0;i<pad.length;i++) pad[i] ^= authResp[i];
        check(crypto.timingSafeEqual(hash(algo,pad),stage2));
        const granted = this.allowed(a.id);
        const name = database || granted[0];
        check(granted.includes(name));
        return {account:a.id,user:a.user,name,method:native?'native':'sha2'};
    }

    live(id, meter=false) {
        const now = seconds();
        const a = this.state.accounts.find(a=>a.id===id);
        check(!this.closed && !this.poisoned && a && a.expires>now);
        if (meter) {
            for (const [key,entry] of this.requests) if (entry.start+60<=now) this.requests.delete(key);
            const entry = this.requests.get(id) || {start:now,count:0};
            if (++entry.count > a.perMinute) throw Error('Database rate limit');
            this.requests.set(id,entry);
        }
        return a;
    }

    allowed(id) {
        const a = this.live(id);
        return this.state.tenants.filter(t=>(!t.view || t.view.expires>seconds()) && a.grants.some(g=>g.tenant===t.id)).map(t=>t.name);
    }

    require(id, name, permission) {
        const a = this.live(id);
        const t = this._tenant(name);
        check((!t.view || permission==='read') && a.grants.some(g=>g.tenant===t.id && role.get(g.role)>=role.get(permission)));
        return t.id;
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        const errors = [];
        for (const db of this.databases.values()) {
            try { db.close(); } catch (error) { errors.push(error); }
        }
        this._io.close(); this._unlock();
        this.state = null;
        if (errors.length) throw new AggregateError(errors,'Failed to close tenant databases');
    }
}
module.exports = {DatabaseManager, initKey, readKey, check, nameOK};
