'use strict';
// Real Client SQL, two local Jet/Drop process pairs and a cold recovery.
const DB=require('../../classes/Safecloud/DB');
const {connect}=require('../../classes/Safecloud/DB/JetStorage');
const {cluster,native}=require('../support/cluster.cjs');
const mysql=require('mysql2/promise'),assert=require('node:assert/strict');
const path=require('node:path'),crypto=require('node:crypto');
const c=cluster('sc-bench-');
const N=100000, now=()=>performance.now();
const elapsed=at=>Math.round((now()-at)*100)/100;
const key=()=>crypto.randomBytes(32);
const sign=()=>crypto.generateKeyPairSync('ed25519').privateKey;
const opts={dir:path.join(c.dir,'owner'),key:key()};
const stores=[],clients=[];
const out={rows:N,node:process.version,native,platform:process.platform,arch:process.arch};
let m,server,copy;
const quantile=(times,q)=>times.sort((a,b)=>a-b)[Math.ceil(q*times.length)-1];
async function main() {
    m=new DB.DatabaseManager({...opts,create:true});
    m.create('sales');
    let db=m.database('sales');
    db.exec('CREATE TABLE purchases (id INT PRIMARY KEY, qty INT, category TEXT, customer TEXT)');
    const start=now();
    const put=db.prepare('INSERT INTO purchases VALUES (?,?,?,?)');
    const batch=db.transaction(off=>{
        for (let i=off;i<off+2500;i++) put.run(i,i%100,'c'+(i%50),'client-'+i);
    });
    for (let off=0;off<N;off+=2500) batch(off);
    db.exec('CREATE INDEX by_customer ON purchases (customer)');
    out.loadAndIndexMs=elapsed(start);
    out.afterInsert={...db.stats(),rss:process.memoryUsage().rss};
    m.close();
    const at=now();
    m=new DB.DatabaseManager(opts);
    db=m.database('sales');
    const find=db.prepare('SELECT * FROM purchases WHERE id=?');
    assert.equal(find.get(50000).customer,'client-50000');
    out.reopenAndFirstReadMs=elapsed(at);
    const scan=now();
    const agg=db.prepare('SELECT SUM(qty) AS total, COUNT(DISTINCT category) AS categories, COUNT(*) AS n FROM purchases').get();
    out.aggregateMs=elapsed(scan);
    assert.deepEqual({...agg},{total:4950000,categories:50,n:N});
    const {user,password}=m.issue({user:'bench',scopes:{sales:'write'},perMinute:5000});
    server=new DB.DBServer(m);
    await new Promise((r,j)=>server.listen(e=>e?j(e):r()));
    const config={host:'127.0.0.1',port:server.address().port,user,password,database:'sales'};
    for(let i=0;i<4;i++) clients.push(await mysql.createConnection(config));
    const reads=[],writes=[],begin=now();
    await Promise.all(clients.map(async(s,index)=>{
        for (let i=0;i<30;i++) {
            const id=i*149+1,started=now();
            if(index) {
                const [r]=await s.execute('SELECT id,category,customer FROM purchases WHERE id=?',[id]);
                assert.equal(r[0].customer,'client-'+id);
                reads.push(elapsed(started));
            } else {
                await s.execute('UPDATE purchases SET qty=? WHERE id=?',[i+100,id]);
                writes.push(elapsed(started));
            }
        }
    }));
    const rwMs=elapsed(begin);
    out.concurrentMySQL={readers:3,writers:1,readCount:reads.length,writeCount:writes.length,
        readP50Ms:quantile(reads,.5),readP95Ms:quantile(reads,.95),writeP50Ms:quantile(writes,.5),
        writeP95Ms:quantile(writes,.95),elapsedMs:rwMs,opsPerSec:Math.round(120000/rwMs)};
    assert.equal(find.get(1).qty,100);
    await Promise.all(clients.splice(0).map(s=>s.end()));
    await new Promise(r=>server.close(r));server=null;

    await Promise.all([0,1].map(async i=>{
        const n=await c.create('bench'+i);
        await c.start(n,{dbTrack:{enabled:true}});
        await c.drop(n);
        stores.push(await connect(n.url));
    }));
    const pub=DB.DBReplicator.fromManager(m,'sales',{writer:sign(),stores});
    const t=now(),head=await pub.publish();
    out.semiSync={ms:elapsed(t),objects:head.objects,perReplica:head.replicas};
    db.prepare('UPDATE purchases SET qty=? WHERE id=?').run(501,7);
    const updated=now(),next=await pub.publish();
    out.incremental={ms:elapsed(updated),objects:next.objects,perReplica:next.replicas};
    const box=crypto.createECDH('prime256v1');box.generateKeys();
    const recipient=require('../../classes/Safecloud/DB/Signed').publicKey(sign());
    const project=now(),share=await DB.DBGrant.issue(pub,{table:'purchases',columns:['id','qty'],recipient,box});
    out.shareMs=elapsed(project);
    const first=now();
    const view=await DB.DBGrant.receive({...share,pin:next.pin,box,recipient,stores});
    const subset=await Array.fromAsync(view.rows({from:7,limit:1}));
    out.projectionAndFirstPageMs=elapsed(first);
    assert.equal(subset[0].qty,501);
    const all=now();
    let count=0,sum=0;
    for await (const row of view.rows()) {count++;sum+=row.qty;}
    out.projectedScanMs=elapsed(all);
    assert.equal(count,N);
    assert.equal(sum,db.prepare('SELECT SUM(qty) AS total FROM purchases').get().total);
    view.close();
    const tenant=m._tenant('sales'),secret=Buffer.from(tenant.key,'hex');
    m.close();m=null;
    const startRestore=now();
    copy=new DB.DatabaseManager({dir:path.join(c.dir,'copy'),key:key(),create:true});
    const result=await DB.DBReplicator.recoverToManager(copy,'sales',{...next,stores:[stores[1]],key:secret});
    secret.fill(0);
    out.recovery={ms:elapsed(startRestore),objects:result.objects,bytes:result.bytes};
    assert.equal(copy.database('sales').prepare('SELECT qty FROM purchases WHERE customer=?').get('client-7').qty,501);
    assert.equal(copy.database('sales').prepare('SELECT COUNT(*) AS n FROM purchases').get().n,N);
    out.peakClientRssKiB=process.resourceUsage().maxRSS;
    console.log(JSON.stringify(out,null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
    for(const s of clients) s.destroy();
    if (server) await new Promise(r=>server.close(r));
    for (const s of stores) s.close();
    m?.close();copy?.close();
    await c.close();
});
