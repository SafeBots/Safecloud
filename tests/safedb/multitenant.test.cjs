'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path'), fs = require('node:fs'), os = require('node:os');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');
const {DatabaseManager, DBServer} = require('../../classes/Safecloud/DB');
const {publicKey, sign, seconds, randomId} = require('../../classes/Safecloud/DB/Signed');
const {loginServer} = require('../../classes/Safecloud/DB/ClientCLI');

async function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(),'safeclient-db-'));
    const config = {dir:path.join(root,'vault'),key:crypto.randomBytes(32)};
    const manager = new DatabaseManager({...config,create:true});
    manager.create('blue');
    manager.create('gold');
    const server = new DBServer(manager);
    await new Promise((resolve,reject)=>server.listen(err=>err?reject(err):resolve()));
    const connect = ({user,password},database='blue') => mysql.createConnection({
        host:'127.0.0.1',port:server.address().port,user,password,database
    });
    t.after(async () => {
        await new Promise(r=>server.close(r));
        manager.close();
        fs.rmSync(root,{recursive:true,force:true});
    });
    return {manager,server,connect,root,config};
}

test('Client listener, per-connection catalog, native prepared bindings, tenant and SQL permissions',async t=>{
    const {manager,connect} = await fixture(t);
    assert.throws(()=>new DBServer(manager,{host:'0.0.0.0'}),/loopback/);
    const admin = manager.issue({user:'owner',scopes:{blue:'admin',gold:'admin'}});
    const limited = manager.issue({user:'reader',scopes:{blue:'read'}});
    const writer = manager.issue({user:'writer',scopes:{blue:'write'}});
    const a = await connect(admin), b = await connect(admin,'gold');
    await Promise.all([a,b].map(c=>c.query('CREATE TABLE notes (id INT PRIMARY KEY, note TEXT, data BLOB)')));
    const payload = Buffer.from([1,255,0,2,3]);
    const note = "A 'quoted' ? string ; with emoji 🦊 and slash \\";
    await a.execute('INSERT INTO notes VALUES (?,?,?)',[1,note,payload]);
    await b.execute('INSERT INTO notes VALUES (?,?,?)',[1,'other',null]);
    assert.deepEqual((await a.execute('SELECT note,data FROM notes WHERE id=?',[1]))[0],[{note,data:payload}]);
    assert.equal((await b.query('SELECT note FROM notes WHERE id=1'))[0][0].note,'other');
    const r=await connect(limited), w=await connect(writer);
    await assert.rejects(connect(limited,'gold'),/Access denied/);
    await assert.rejects(connect({...limited,password:randomId()}),/Access denied/);
    assert.deepEqual((await r.query('SHOW DATABASES'))[0],[{Database:'blue'}]);
    assert.equal((await r.query('SELECT DATABASE() AS current_db'))[0][0].current_db,'blue');
    assert.equal((await r.query('DESCRIBE notes'))[0].length,3);
    assert.match((await r.query('SHOW CREATE TABLE notes'))[0][0]['Create Table'],/CREATE TABLE/);
    assert.deepEqual((await r.execute("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? ORDER BY ORDINAL_POSITION",['blue','notes']))[0],
        [{COLUMN_NAME:'id'},{COLUMN_NAME:'note'},{COLUMN_NAME:'data'}]);
    assert.equal((await r.query("SELECT * FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='gold'"))[0].length,0);
    for(const sql of ['USE gold','SELECT * FROM gold.notes','UPDATE notes SET note=5','DROP TABLE notes','TRUNCATE TABLE notes',
        'BEGIN; UPDATE notes SET note=2','SELECT * FROM notes FOR UPDATE','CREATE DATABASE tenant','SET GLOBAL autocommit=1']) {
        await assert.rejects(r.query(sql),Error,sql);
    }
    await assert.rejects(r.execute('DELETE FROM notes WHERE id=?',[1]));
    await assert.rejects(w.query('ALTER TABLE notes DROP COLUMN data'));
    await w.execute('UPDATE notes SET note=? WHERE id=?',['written',1]);
    assert.equal((await r.query('SELECT note FROM notes'))[0][0].note,'written');
    await a.beginTransaction();
    await assert.rejects(a.query('USE gold'));
    await a.rollback();
    const statement = await a.prepare('SELECT note FROM notes WHERE id=?');
    await a.query('USE gold');
    await assert.rejects(statement.execute([1]),/Unknown prepared/);
    assert.equal((await a.query('SELECT note FROM notes'))[0][0].note,'other');
    assert.equal((await r.query('SELECT note FROM notes'))[0][0].note,'written');
    await Promise.all([a,b,r,w].map(c=>c.end()));
});

test('rotation, revocation, expiration, rate and stable IDs survive alias reuse',async t=>{
    const {manager,connect,root}=await fixture(t);
    const tokenFile=path.join(root,'app.token');
    const opts={user:'app',scopes:{blue:'admin'},tokenFile};
    const old=manager.issue(opts);
    assert.equal(fs.statSync(tokenFile).mode & 0o777,0o600);
    assert.equal(fs.readFileSync(tokenFile,'utf8').trim(),old.password);
    const a=await connect(old);
    await a.query('CREATE TABLE t(id INT PRIMARY KEY)');
    await a.beginTransaction();
    await a.query('INSERT INTO t VALUES(1)');
    const current=manager.issue(opts);
    assert.notEqual(old.password,current.password);
    await assert.rejects(a.commit(),/expired|revoked/);
    await assert.rejects(connect(old));
    const b=await connect(current);
    assert.equal((await b.query('SELECT COUNT(*) AS n FROM t'))[0][0].n,0);
    manager.revoke('app');
    await assert.rejects(b.query('SELECT * FROM t'));
    const metered=manager.issue({...opts,perMinute:1});
    const c=await connect(metered);
    await c.query('SELECT 1');
    await assert.rejects(c.query('SELECT 2'),/rate/);
    await c.end();
    assert.throws(()=>manager.issue({...opts,expires:seconds()-1}));
    const oldId=manager.describe()[0].id;
    manager.drop('blue');
    assert.notEqual(manager.create('blue'),oldId);
    await assert.rejects(connect(metered));
    for (const name of ['a/b','../blue','Blue','safecloud','information_schema','..','blue\u0000']) assert.throws(()=>manager.create(name));
    assert.throws(()=>manager.create('huge',{limits:{maxBytes:1e12}}));
});

test('CREATE and DROP DATABASE require explicit management permission and do not expand other grants', async t=>{
    const {manager,connect}=await fixture(t);
    const admin=await connect(manager.issue({user:'dbadmin',scopes:{blue:'admin'},manage:true}));
    const local=await connect(manager.issue({user:'dbowner',scopes:{blue:'admin'}}));
    await assert.rejects(local.query('CREATE DATABASE fresh'));
    await admin.query('CREATE DATABASE fresh');
    await admin.query('USE fresh');
    await admin.query('CREATE TABLE test_table (id INT PRIMARY KEY)');
    await assert.rejects(local.query('USE fresh'));
    await assert.rejects(admin.query('DROP DATABASE fresh'));
    await admin.query('USE blue');
    await admin.query('DROP DATABASE fresh');
    await assert.rejects(admin.query('USE fresh'));
    await assert.rejects(admin.query('DROP DATABASE gold'));
    await admin.end(); await local.end();
});

test('OCP login binds tenant, key, audience, operation and one-time challenge over local HTTP', async t=>{
    const {manager,connect} = await fixture(t);
    const server=loginServer(manager);
    await new Promise(r=>server.listen(0,'127.0.0.1',r));
    t.after(()=>server.close());
    const send=async (name,input)=> {
        const r=await fetch('http://127.0.0.1:'+server.address().port+'/v1/db/'+name,{
            method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input)});
        if (!r.ok) throw Error('Denied');
        return r.json();
    };
    const pair=crypto.generateKeyPairSync('ed25519'), issuer=publicKey(pair.publicKey);
    manager.enroll(issuer,{blue:'read'});
    const request={database:'blue',publicKey:issuer,operation:'read'};
    await assert.rejects(send('challenge',{...request,database:'gold'}));
    await assert.rejects(send('challenge',{...request,operation:'write'}));
    const c=await send('challenge',request);
    assert.equal(c.audience,manager.audience);
    const signLogin=(body,key=pair.privateKey)=>sign(key,'safecloud:db:login',body,{exp:c.expires});
    for (const k of ['tenant','audience','nonce','operation','publicKey','expires']) {
        await assert.rejects(send('login',signLogin({...c,[k]:randomId()})));
    }
    await assert.rejects(send('login',signLogin(c,crypto.generateKeyPairSync('ed25519').privateKey)));
    const proof=signLogin(c);
    const credentials=await send('login',proof);
    await assert.rejects(send('login',proof));
    const sql=await connect(credentials);
    assert.equal((await sql.query('SELECT 1 AS value'))[0][0].value,1);
    await assert.rejects(sql.query('CREATE TABLE t(id INT)'));
    manager.enroll(issuer,null);
    await assert.rejects(sql.query('SELECT 2'));
});
