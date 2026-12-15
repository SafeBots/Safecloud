'use strict';
// Buy two tickets at seven credits each with an initial balance of ten.
// Each party has its own signing key, encrypted database and worker pool.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {Host,Package,Policy,History}=require('../../classes/Safecloud/Activities');
const DB=require('../../classes/Safecloud/DB/Database'),S=require('../../classes/Safecloud/DB/Signed');
const policies=require('./market-policy.cjs');
const key=()=>crypto.generateKeyPairSync('ed25519').privateKey;

async function run() {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-tickets-'));
    const buyer=key(),inventory=new Host({key:key()}),wallet=new Host({key:key()});
    const program=Package.loadDirectory(path.join(__dirname,'market'));
    const specs=policies(program.cid,S.publicKey(buyer),inventory.issuer,wallet.issuer);
    const stores=[];
    function setup(host,spec) {
        const dirKey=crypto.randomBytes(32);
        const db=new DB(path.join(dir,spec.activity),{tenant:spec.activity,key:dirKey,requireOSWriterLock:true});
        dirKey.fill(0);stores.push(db);
        host.install(program,program.cid);
        return host.deploy(spec,db,{create:true});
    }
    const stock=()=>inventory.inspect('inventory'),balance=()=>wallet.inspect('wallet');
    try {
        const seller=setup(inventory,specs.inventory),bank=setup(wallet,specs.wallet);
        for(let attempt=1;attempt<=2;attempt++) {
            const request=Policy.request(buyer,seller,{actor:'buyer',method:'reserve',input:{quantity:1},expectedVersion:stock().version});
            const held=await inventory.invoke(request);
            assert.equal(held.result.status,'reserved');
            assert.equal(stock().state.held,1);
            const previous=balance().state.charged;
            // A remote transport could delay or redeliver this signed packet.
            const {delivered}=await inventory.pump('inventory',packet=>wallet.receive(packet));
            assert.equal(delivered,1);
            assert.equal(stock().state.held,0);
            console.log(JSON.stringify({attempt,status:balance().state.charged>previous?'sold':'released',
                remaining:stock().state.free,credit:balance().state.credit}));
        }
        assert.deepEqual(balance().state,{credit:3,charged:7});
        assert.deepEqual(stock().state,{free:2,held:0,sold:1,price:7});
        for(const [host,policy] of [[inventory,seller],[wallet,bank]]) {
            const expected=host.inspect(policy.activity);
            const replay=await History.replay({policy,packages:[program],records:host.history(policy.activity),expected,scheduler:host.scheduler});
            assert.deepEqual(replay,expected);
            console.log('Verified',policy.activity,'revision',replay.version,replay.root);
        }
    } finally {
        await Promise.all([inventory.close(),wallet.close()]);
        for(const db of stores)db.close();
        fs.rmSync(dir,{recursive:true,force:true});
    }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
