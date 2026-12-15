'use strict';
// An original synthetic public data sample in an immutable Activity package.
// A verified read is a point-in-time observation, not a durability guarantee.
const assert=require('node:assert/strict'),path=require('node:path'),crypto=require('node:crypto');
const {cluster,native}=require('../../tests/support/cluster.cjs');
const S=require('../../classes/Safecloud/DB/Signed'),DB=require('../../classes/Safecloud/DB/Database');
const rawCID=require('../../classes/Safecloud/RawCID');
const {Distribution,Host,Package,Policy,History,Scheduler}=require('../../classes/Safecloud/Activities');
const key=()=>crypto.generateKeyPairSync('ed25519').privateKey;
async function run() {
    const c=cluster('sc-public-catalog-');
    const publisher=key(),observer=key(),scheduler=new Scheduler({workers:1,
        native:native?path.resolve('dist/native/safecloud-jet'):undefined});
    const host=new Host({key:key(),scheduler});
    let db;
    try {
        const jets=[];
        for(const label of ['primary','mirror'])jets.push(await c.start(await c.create(label),{packageStore:{enabled:true}}));
        const original=Package.loadDirectory(path.join(__dirname,'../activities/stations'));
        const announcement=Distribution.announce(publisher,original);
        await Distribution.publish(jets[0].url,announcement,original);
        await Distribution.mirror(jets[0].url,jets[1].url);
        db=new DB(path.join(c.dir,'catalog'),{key:crypto.randomBytes(32),tenant:'catalog',requireOSWriterLock:true});
        host.install(original,original.cid);
        const policy=host.deploy({role:'jet',environment:'server',trust:'replay',visibility:'public',activity:'stations',
            package:original.cid,type:'catalog',grants:{observer:{key:S.publicKey(observer),methods:['verify'],read:true}}},
            db,{create:true});
        const sign=(input,version)=>Policy.request(observer,policy,{actor:'observer',method:'verify',expectedVersion:version,input});
        for(let n=0;n<jets.length;n++) {
            const p=await Distribution.retrieve(jets[n].url,announcement,S.publicKey(publisher));
            const bytes=Buffer.from(p.objects[p.manifest.assets['samples.json']],'utf8');
            const digest=S.digest(bytes),claim={sha256:digest.toString('hex'),cid:rawCID(digest),bytes:bytes.length,checkedAt:Date.now()};
            const {record}=p.manifest.types.catalog.initial;
            assert.deepEqual([record.kind,record.license,record.bytes,record.sha256,record.cid],
                ['synthetic','CC0-1.0',claim.bytes,claim.sha256,claim.cid]);
            await assert.rejects(host.invoke(sign({...claim,bytes:claim.bytes+1},n)),/VALIDATE/);
            const receipt=await host.invoke(sign(claim,n));
            assert.equal(receipt.result.cid,record.cid);
            await c.stop(jets[n].process,'SIGKILL');
        }
        const expected=host.inspect('stations'),records=host.history('stations');
        await assert.rejects(Distribution.retrieve(jets[0].url,announcement,S.publicKey(publisher)));
        const verified=await History.replay({policy,packages:[original],records,expected,scheduler});
        assert.deepEqual(verified,expected);assert.equal(verified.state.checks,2);
        console.log(JSON.stringify({native,peers:jets.length,checks:verified.state.checks,record:verified.state.record,
            replayedAfterBothOffline:true}));
    } finally {await host.close();await scheduler.close();db?.close();await c.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
