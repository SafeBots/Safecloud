'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),cp=require('node:child_process');
const {native,cluster,until,command}=require('../support/cluster.cjs');
const aws=require('@aws-sdk/client-s3'),S3=require('../../classes/Safecloud/Storage/S3');
const c=cluster('sc-checkout-');
const clients=[];
const file=x=>path.join(c.dir,x);
const args=k=>['--dir',file(k), '--key-file',file(k+'.key'),...(k==='s3'?['--bucket','receipts']:[])];
const run=(kind,op,...rest)=>{
    const [exe,options]=command('client',[kind,op,...args(kind),...rest]);
    return JSON.parse(cp.execFileSync(exe,options,{cwd:c.dir,encoding:'utf8'}));
};
async function start(k) {
    const p=c.processFor('client',[k,'serve',...args(k),'--port','0'],c.dir);
    const info=await until(()=>JSON.parse(p.log.split('\n').find(s=>s.startsWith('{"host"'))));
    assert.equal(info.host,'127.0.0.1');
    assert.ok(info.port>0);
    return {p,port:info.port,endpoint:'http://127.0.0.1:'+info.port};
}
function client(endpoint,item,changes={}) {
    const credentials={...item,...changes};
    const store=new aws.S3Client({endpoint,region:item.region,credentials,forcePathStyle:true,maxAttempts:1});
    clients.push(store);
    return store;
}
const issue=(n,role)=>{
    const f=file(n+'.json');
    const {accessKeyId}=run('s3','issue','--prefix','checkout/','--role',role,'--access-file',f);
    const options=JSON.parse(fs.readFileSync(f));
    assert.equal(accessKeyId,options.accessKeyId);
    if(process.platform!=='win32')assert.equal(fs.statSync(f).mode & 0o777,0o600);
    return options;
};
const get=(a,Key)=>a.send(new aws.GetObjectCommand({Bucket:'receipts',Key})).then(r=>r.Body.transformToString());
const denied=e=>e.$metadata?.httpStatusCode===403;
async function main() {
    assert.ok(run('db','init','--name','orders').id);
    run('db','issue','--name','orders','--user','checkout','--role','admin','--token-file',file('sql'));
    run('db','issue','--name','orders','--user','receipt','--role','read','--token-file',file('read'));
    assert.equal(run('s3','init').bucket,'receipts');
    const writer=issue('writer','write'),reader=issue('reader','read');
    const [sql,objects]=await Promise.all([start('db'),start('s3')]);
    const php=(file,...args)=>JSON.parse(cp.execFileSync('php',[path.join(__dirname,'../../examples/safedb/',file),...args.map(String)],{encoding:'utf8'}));
    const order=php('orders.php',sql.port,'checkout',file('sql'));
    const print=()=>php('receipt.php',sql.port,'receipt',file('read'),objects.port,file('writer.json'),order.id);
    const first=print();
    assert.deepEqual(print(),first);
    assert.equal(first.verified,true);
    const read=client(objects.endpoint,reader),write=client(objects.endpoint,writer);
    const row=JSON.parse(await get(read,first.key));
    assert.equal(row.order,Number(order.id));assert.equal(row.amount,Number(order.amount));
    assert.equal(row.item,order.item);
    const Bucket='receipts',Key='checkout/travel & café.txt',Body=Buffer.from('receipt 78254');
    const put=(a,params={})=>a.send(new aws.PutObjectCommand({Bucket,Key,Body,...params}));
    await assert.rejects(put(read),denied);
    await assert.rejects(put(write,{Key:'other/note'}),denied);
    await assert.rejects(put(write,{Bucket:'accounts'}),denied);
    await assert.rejects(put(write,{Body:Buffer.alloc(262145)}),e=>e.$metadata?.httpStatusCode===413);
    await assert.rejects(get(client(objects.endpoint,reader,{secretAccessKey:'unused-local-test'}),first.key),denied);
    assert.equal((await fetch(objects.endpoint+'/receipts/'+first.key)).status,403);
    await assert.rejects(put(write,{ChecksumCRC32:'AAAAAA=='}),e=>e.$metadata?.httpStatusCode===400);
    await put(write);
    assert.equal(await get(read,Key),Body.toString());
    const args={Bucket,Prefix:'checkout/',MaxKeys:1};
    await assert.rejects(read.send(new aws.ListObjectsV2Command({Bucket})),denied);
    const p1=await read.send(new aws.ListObjectsV2Command(args));
    assert.ok(p1.IsTruncated && p1.NextContinuationToken);
    const p2=await read.send(new aws.ListObjectsV2Command({...args,ContinuationToken:p1.NextContinuationToken}));
    assert.deepEqual([p1,p2].map(p=>p.Contents[0].Key).sort(),[Key,first.key].sort());
    assert.equal(p2.IsTruncated,false);
    assert.equal((await read.send(new aws.HeadObjectCommand({Bucket,Key}))).ContentLength,Body.length);
    // Exercise Safecloud's existing S3 backend using a real S3 HTTP service.
    S3.init({...writer,endpoint:objects.endpoint,forcePathStyle:true});
    const key='checkout/roundtrip';
    await S3.put(key,Body);
    assert.ok(await S3.has(key));assert.deepEqual(await S3.get(key),Body);
    assert.ok((await S3.list('checkout/')).includes(key));
    await S3.delete(key);assert.equal(await S3.has(key),false);assert.equal(await S3.get(key),null);
    S3._client.destroy();S3._reset();
    await c.stop(objects.p,'SIGKILL');
    run('s3','revoke','--id',writer.accessKeyId);
    const again=await start('s3');
    await assert.rejects(get(client(again.endpoint,writer),first.key),denied);
    const valid=client(again.endpoint,reader);
    assert.deepEqual(JSON.parse(await get(valid,first.key)),row);
    await assert.rejects(valid.send(new aws.DeleteObjectCommand({Bucket,Key})),denied);
    await c.stop(again.p);await c.stop(sql.p);
    for(const folder of ['db','s3'])for(const e of fs.readdirSync(file(folder),{recursive:true,withFileTypes:true}))if(e.isFile()) {
        const bytes=fs.readFileSync(path.join(e.parentPath,e.name));
        for(const marker of [reader.secretAccessKey,writer.secretAccessKey,Key,first.key,Body,order.item])assert.ok(!bytes.includes(marker));
    }
    console.log(JSON.stringify({native,phpPDO:true,phpSigV4:true,awsSDK:true,existingBackend:true,scoped:true,
        methods:['PUT','GET','HEAD','ListObjectsV2','DELETE'],pagination:true,revoked:true,restart:true,private:true}));
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
    for(const client of clients)client.destroy();S3._client?.destroy();await c.close();
});
