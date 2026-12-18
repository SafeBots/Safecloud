'use strict';
const {cluster,until,native}=require('../support/cluster.cjs');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{once}=require('node:events');
const mysql=require('mysql2/promise');
const {readKey,DatabaseManager}=require('../../classes/Safecloud/DB/DatabaseManager');
const c=cluster('sc-db-live-');

function client(name) {
    const cwd=path.join(c.dir,name);
    fs.mkdirSync(cwd,{mode:0o700});
    const key=path.join(cwd,'key'),dir=path.join(cwd,'vault');
    const run=(op,args)=>c.processFor('client',['db',op,'--dir',dir,'--key-file',key,...args],cwd);
    const cmd=async(op,args=[],input)=>{
        const job=run(op,args);
        if (input) job.child.stdin.end(JSON.stringify(input));
        const [code]=await once(job.child,'close');
        if (code!==0) throw Error(op+' failed '+job.log.slice(-650));
        return JSON.parse(job.log.trim().split('\n').at(-1));
    };
    async function open(db) {
        const file=path.join(cwd,db+'.app');
        await cmd('issue',['--user','phpapp','--name',db,'--role','read','--token-file',file]);
        const job=run('serve',[]);
        const port=await until(()=>JSON.parse(job.log.trim().split('\n').at(-1)).port);
        const sql=await mysql.createConnection({host:'127.0.0.1',port,user:'phpapp',password:fs.readFileSync(file,'utf8').trim(),database:db});
        return {sql,close:async()=>{await sql.end();await c.stop(job);}};
    }
    return {cmd,key,dir,open};
}
async function main() {
    const jets=await Promise.all(['first','second'].map(n=>c.create(n)));
    await Promise.all(jets.map(n=>c.start(n,{dbTrack:{enabled:true}})));
    const drops=await Promise.all(jets.map(n=>c.drop(n)));
    const [a,b]=[client('writer'),client('reader')];
    await a.cmd('init',['--name','finance']);await b.cmd('init');
    const device=await b.cmd('device');
    const file=name=>path.join(c.dir,name);
    fs.writeFileSync(file('pub.json'),JSON.stringify(device));
    const key=readKey(a.key);
    const m=new DatabaseManager({dir:a.dir,key});
    key.fill(0);
    const db=m.database('finance');
    db.exec("CREATE TABLE invoices (id INT PRIMARY KEY, amount INT, remarks TEXT); INSERT INTO invoices VALUES (1,75,'private-order-number-fb993c'),(2,23,'private-address-444')");
    m.close();
    const targets=['--peers',jets.map(n=>n.url).join(',')];
    const send=['--name','finance',...targets,'--recipient',file('pub.json')];
    const invoice=['--packet',file('invoice.packet')];
    const share=await a.cmd('share',[...send,...invoice,'--table','invoices','--columns','id,amount','--role','update']);
    fs.writeFileSync(file('scope'),JSON.stringify(share));
    const args=[...targets,...invoice,'--pin',file('scope')];
    await b.cmd('receive',[...args,'--name','narrow']);
    let access=await b.open('narrow');
    const [rows,cols]=await access.sql.execute('SELECT * FROM invoices WHERE id=?',[1]);
    assert.deepEqual(rows[0],{id:1,amount:75});
    assert.deepEqual(cols.map(x=>x.name),['id','amount']);
    await assert.rejects(access.sql.query('UPDATE invoices SET amount=10'));
    await access.close();
    await b.cmd('update',[...args,'--out',file('change')],{row:rows[0],patch:{amount:121}});
    const apply=['--name','finance',...targets,'--packet',file('change')];
    assert.equal((await a.cmd('apply',apply)).changes,1);
    await assert.rejects(a.cmd('apply',apply),/Replayed/);
    const recovery=['--packet',file('recovery.packet')];
    const pin=await a.cmd('replicate',[...send,...recovery]);
    fs.writeFileSync(file('pin'),JSON.stringify(pin));
    for (const d of [drops[0].cwd,drops[1].cwd,...jets.map(j=>j.cwd)]) {
        for (const entry of fs.readdirSync(d,{recursive:true,withFileTypes:true})) {
            if (!entry.isFile()) continue;
            const bytes=fs.readFileSync(path.join(entry.parentPath,entry.name));
            for(const secret of ['invoices','private-order-number-fb993c','private-address-444',pin.tenant])
                assert.ok(!bytes.includes(secret),'Private tenant data found at a storage provider');
        }
    }
    for (const n of c.nodes) if (jets.some(j=>n.cwd===j.cwd)||drops.includes(n))
        assert.doesNotMatch(n.log,/private-order-number-fb993c|private-address-444|invoices/);
    fs.rmSync(a.dir,{recursive:true});
    fs.unlinkSync(a.key);
    await Promise.all([...drops,...jets.map(n=>n.process)].map(n=>c.stop(n,'SIGKILL')));
    await c.start(jets[1]);
    await c.drop(jets[1]);
    await new Promise(r=>setTimeout(r,2000));
    const restoreArgs=['--name','restored','--peers',jets[1].url,...recovery,'--pin',file('pin')];
    let result;
    for (let attempt=0;attempt<3;attempt++) {
        try { result=await b.cmd('restore',restoreArgs); break; }
        catch(e) { if (attempt===2) throw e; await new Promise(r=>setTimeout(r,3000)); }
    }
    assert.equal(result.tenant,pin.tenant);
    access=await b.open('restored');
    try {
        const [r]=await access.sql.execute('SELECT * FROM invoices WHERE id=?',[1]);
        assert.equal(r[0].remarks,'private-order-number-fb993c');
        assert.equal(r[0].amount,121);
    } finally { await access.close(); }
    console.log(JSON.stringify({native,clients:2,jets:2,drops:2,restoredObjects:result.objects,bytes:result.bytes,
        passed:'Encrypted registered view, signed update, restart, one surviving replica and cold recovery'}));
}
main().catch(e=>{
    for (const job of c.nodes) if (job.cwd.includes('storage-')||job.cwd.endsWith('first')||job.cwd.endsWith('second'))
        console.error(job.log.slice(-800));
    console.error(e);process.exitCode=1;
}).finally(c.close);
