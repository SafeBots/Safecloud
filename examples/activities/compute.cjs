'use strict';
// Standalone local chain. Never use real currency or a personal wallet here.
const assert=require('node:assert/strict'),path=require('node:path');
const E=require('ethers'),ganache=require('ganache');
const artifacts=require('../../tests/evm/artifacts.json');
const {Compute,Funding,Package,Policy,History}=require('../../classes/Safecloud/Activities');
const S=require('../../classes/Safecloud/DB/Signed');
const {key,createFixture,spec}=require('../../tests/activities/fixture.cjs');

async function localChain() {
    const keys=Array.from({length:4},()=>E.Wallet.createRandom());
    const chainId=31337;
    const server=ganache.server({chain:{chainId,networkId:chainId,time:new Date(Date.now()-5000)},logging:{quiet:true},
        wallet:{accounts:keys.map(k=>({secretKey:k.privateKey,balance:'0x56BC75E2D63100000'}))}});
    await server.listen(0,'127.0.0.1');
    const provider=new E.JsonRpcProvider('http://127.0.0.1:'+server.address().port,undefined,
        {cacheTimeout:-1,batchMaxCount:1,pollingInterval:100});
    const [relayer,payer,recipient,self]=keys.map(k=>k.connect(provider));
    async function deploy(name) {
        const {abi,bytecode}=artifacts[name];
        const app=await new E.ContractFactory(abi,bytecode,relayer).deploy();
        await app.waitForDeployment();return app;
    }
    async function close(){provider.destroy();await server.close();}
    try {
        const oc=await deploy('OpenClaiming'),coin=await deploy('TestToken');
        const rail=await oc.getAddress(),token=await coin.getAddress();
        await (await coin.mint(payer.address,1000n)).wait();
        await (await coin.connect(payer).approve(rail,50n)).wait();
        const channel={chainId,rail,railHash:E.keccak256(await provider.getCode(rail)),token,
            tokenHash:E.keccak256(await provider.getCode(token)),recipient:recipient.address,payer:payer.address,
            line:'731',cap:'50',limit:'21',confirmations:1};
        return {provider,relayer,payer,recipient,self,channel,oc,coin,close};
    } catch(e){await close();throw e;}
}
async function main() {
    const native=process.argv.includes('--native');
    const f=createFixture(null,native?{native:path.resolve('dist/native/safecloud-client')}:{});
    const chain=await localChain();
    const {provider,payer,relayer,recipient,oc,channel,coin}=chain;
    try {
        const pack=Package.loadDirectory(path.resolve(__dirname,'counter'));
        const keys={alice:f.owner,bob:key(),cara:key(),dave:key()};
        const grants=Object.fromEntries(Object.entries(keys).map(([actor,k])=>[actor,{key:S.publicKey(k),methods:['add']}]));
        const users={alice:{key:grants.alice.key,quota:1,limit:'21'},bob:{key:grants.bob.key,quota:4,limit:'7'},
            cara:{key:grants.cara.key,quota:2,limit:'14'}};
        const db=()=>f.database('ledger');
        let account,policies;
        const deploy=create=>{
            account=new Funding({db:db(),provider,relayer,channel,users});
            f.host.install(pack,pack.cid);
            policies={};
            for(const id of ['north','south','east']) {
                const p=spec(pack,f.owner,id,{grants,prices:{add:'7'},billing:account.channel});
                policies[id]=f.host.deploy(p,f.database(id),{create,funding:account});
            }
        };
        deploy(true);
        const job=(actor,id,delta=1)=>Policy.request(keys[actor],policies[id],{actor,method:'add',
            expectedVersion:f.host.inspect(id).version,input:{delta}},{exp:S.seconds()+240});
        const approve=async req=>Compute.approve(payer,policies[req.claim.stm.activity],req,await f.host.quote(req));
        const alice=job('alice','north',5),bob=job('bob','south',2);
        const evaluations=()=>f.scheduler.stats().evaluations;
        await assert.rejects(f.host.quote(alice),/Dedicated capped/);
        await (await oc.connect(payer).lineOpen(payer.address,channel.line,channel.cap)).wait();
        const payment=await approve(alice);
        await assert.rejects(f.host.invoke(alice),/approval required/);
        await assert.rejects(f.host.invoke(job('dave','north'),{payment}),/funding authority/);
        await assert.rejects(f.host.invoke(bob,{payment}));
        const changed=structuredClone(payment);changed.quote.stm.max='50';
        await assert.rejects(f.host.invoke(alice,{payment:changed}));
        const unrelated=await approve(bob);
        await assert.rejects(f.host.invoke(alice,{payment:{...payment,assignment:unrelated.assignment}}),/payer approval/);
        await assert.rejects(Compute.approve(recipient,policies.north,alice,payment.quote),/funding account/);
        assert.equal(evaluations(),0);
        // Lose the RPC response after the signed transaction has actually
        // been mined. No worker starts until the confirmed receipt is checked.
        const broadcast=provider.broadcastTransaction.bind(provider);
        provider.broadcastTransaction=async raw=>{
            const tx=await broadcast(raw);await tx.wait();
            throw Error('Simulated lost RPC response');
        };
        await assert.rejects(f.host.invoke(alice,{payment}),/lost RPC response/);
        provider.broadcastTransaction=broadcast;
        assert.equal(await coin.balanceOf(channel.recipient),7n);
        assert.ok(account.status().pending);
        assert.equal(evaluations(),0);
        await f.stop();f.open();deploy(false);
        const recovered=await account.recover();
        assert.equal(recovered.transaction,(await Compute.verifyOnChain(provider,policies.north,alice,recovered)).transaction);
        assert.equal(await account.recover(),null);
        const result=await f.host.invoke(alice,{payment});
        assert.equal(result.result.count,5);
        assert.deepEqual(await f.host.invoke(alice),result);
        assert.equal(await coin.balanceOf(channel.recipient),7n);
        await assert.rejects(f.host.quote(job('alice','south')),/quota exhausted/);
        await assert.rejects(f.host.invoke(bob,{payment:unrelated}),/outdated watermark/);
        const fraud=structuredClone(recovered);fraud.blockHash=E.ZeroHash;
        await assert.rejects(Compute.verifyOnChain(provider,policies.north,alice,fraud));
        const computed=await f.host.invoke(bob,{payment:await approve(bob)});
        assert.equal(computed.payment.approval.quote.stm.max,'14');
        await assert.rejects(f.host.quote(job('bob','east')),/budget or quota/);
        // Race two valid jobs on separate Activity lanes for the last seven
        // units of the sponsor's shared budget.
        const jobs=[job('cara','north'),job('cara','east')];
        const approvals=await Promise.all(jobs.map(approve));
        const race=await Promise.allSettled(jobs.map((r,i)=>f.host.invoke(r,{payment:approvals[i]})));
        assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
        assert.equal(race.filter(r=>r.status==='rejected' && r.reason.status===409).length,1);
        await assert.rejects(f.host.quote(job('cara','south')),/budget exhausted/);
        assert.equal((await oc.lines(channel.payer,channel.line)).spent,21n);
        assert.equal(await coin.balanceOf(channel.recipient),21n);
        assert.equal(await coin.balanceOf(channel.payer),979n);
        assert.equal(await oc.receivedTotal(channel.token,channel.recipient),21n);
        assert.equal(account.status().spent,'21');
        assert.equal(account.status().pending,null);
        for(const name of Object.keys(users))assert.deepEqual(account.status().usage[name],{count:1,spent:'7'});
        await f.stop();f.open();deploy(false);
        const receipts=[],entries=[],categories=new Map();
        for(const [id,policy] of Object.entries(policies)) {
            const records=f.host.history(id);
            await History.replay({policy,records,packages:[pack],expected:f.host.inspect(id),scheduler:f.scheduler});
            categories.set(Policy.audience(policy),'computeFees');
            for(const {body:{auth}} of records) {
                receipts.push(await Compute.verifyOnChain(provider,policy,auth.request,auth.payment));
                entries.push({policy,request:auth.request,payment:auth.payment});
            }
        }
        const {payments}=require('../../classes/Safecloud/Intercloud/Participation');
        const fees=await payments({provider,categories,records:entries});
        assert.deepEqual(fees,{settled:[{category:'computeFees',chainId:31337,token:channel.token,
            recipient:channel.recipient,legs:3,amount:'21'}],stake:null,forfeitures:null});
        await assert.rejects(payments({provider,categories,records:[entries[0],entries[0]]}),/Duplicate/);
        await assert.rejects(payments({provider,categories:new Map(),records:entries}),/Unassigned/);
        assert.equal(new Set(receipts.map(x=>x.transaction)).size,3);
        assert.equal(account.status().spent,'21');
        // Second, unsponsored line. Only the owner's approved attempt can
        // be charged. A deterministic rule rejection does consume one fee.
        const {self}=chain;
        const personal={...channel,payer:self.address,line:'732',limit:'10',cap:'10'};
        const single={alice:{...users.alice,quota:2,limit:'10'}};
        await (await coin.mint(personal.payer,10n)).wait();
        await (await coin.connect(self).approve(personal.rail,10n)).wait();
        await (await oc.connect(self).lineOpen(personal.payer,personal.line,personal.cap)).wait();
        const privateDB=f.database('personal1');
        const ownAccount=new Funding({db:privateDB,provider,relayer,channel:personal,users:single});
        assert.throws(()=>new Funding({db:privateDB,provider,relayer,channel:{...personal,limit:'11'},users:single}));
        assert.throws(()=>new Funding({db:privateDB,provider,relayer,channel:{...personal,recipient:payer.address},users:single}));
        await assert.rejects(Compute.lineState(provider,{...personal,railHash:E.ZeroHash}),/Unapproved/);
        policies.personal=f.host.deploy(spec(pack,f.owner,'personal',{prices:{add:'5'},billing:ownAccount.channel}),
            f.database('personalActivity'),{create:true,funding:ownAccount});
        const rejected=job('alice','personal',-1);
        const approveSelf=async r=>Compute.approve(self,policies.personal,r,await f.host.quote(r));
        const auth=await approveSelf(rejected);
        for(let i=0;i<2;i++)await assert.rejects(f.host.invoke(rejected,{payment:auth}),e=>e.phase==='REQUIRE');
        assert.equal(f.host.inspect('personal').version,0);
        assert.equal(ownAccount.status().spent,'5');
        const accepted=job('alice','personal',2);
        const final=await f.host.invoke(accepted,{payment:await approveSelf(accepted)});
        assert.equal(final.result.count,2);
        assert.equal(await coin.balanceOf(personal.payer),0n);
        assert.equal((await oc.lines(personal.payer,personal.line)).spent,10n);
        assert.equal(await coin.balanceOf(channel.recipient),31n);
        console.log(JSON.stringify({native,chain:channel.chainId,profile:'local ERC-20 OpenClaiming',attempts:3,
            charged:account.status(),totalRecipientBalance:String(await coin.balanceOf(channel.recipient)),personal:ownAccount.status(),
            watermarks:receipts.map(x=>Number(x.watermark)).sort((a,b)=>a-b),sponsoredConfirmed:receipts.length,
            lostResponseRecovered:true,concurrentLastSlotWinners:1}));
    } finally {await f.close();await chain.close();}
}
if(require.main===module)main().catch(e=>{console.error(e.shortMessage||e.message?.slice(0,200),e.stack?.split('\n').filter(s=>s.trim().startsWith('at ')).slice(0,5));process.exitCode=1;});
module.exports={localChain};
