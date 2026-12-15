'use strict';
// From the root of the repository after npm ci:
// node verification/5.0-update/safebux-split.cjs
// Uses only an in-memory chain and newly generated test accounts. No network,
// RPC endpoint, external wallet, persistent signing material or live funds.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const req = require('node:module').createRequire(path.resolve('package.json'));
const ganache = req('ganache');
const ethers = req('ethers');
const solc = req('solc');
const read = name => fs.readFileSync(name, 'utf8');
const sha = data => crypto.createHash('sha256').update(data).digest('hex');

async function withChain(budget, run) {
  // The only mode here is a fresh, disposable chain with temporary actors.
  // No option takes a real address, signer, RPC endpoint or payment request.
  const src = read('references/OpenClaiming.sol');
  assert.equal(src, read('local-evm/contracts/OpenClaiming.sol'));
  const token = read('local-evm/artifacts/Safebux.json');
  const sb = JSON.parse(token);
  const contract = JSON.parse(solc.compile(JSON.stringify({
    language:'Solidity', sources:{'OpenClaiming.sol':{content:src}},
    settings:{optimizer:{enabled:true, runs:200}, viaIR:true, evmVersion:'shanghai',
      outputSelection:{'*':{'OpenClaiming':['abi','evm.bytecode.object']}}}
  })));
  assert.deepEqual((contract.errors || []).filter(e=>e.severity==='error'), []);
  const oc = contract.contracts['OpenClaiming.sol'].OpenClaiming;
  const chainId = 31337;
  const rpc = ganache.provider({chain:{chainId,hardfork:'shanghai'},logging:{quiet:true},
    wallet:{totalAccounts:2}, miner:{instamine:'eager'}});
  const evm = new ethers.BrowserProvider(rpc, chainId, {cacheTimeout:-1});
  evm.pollingInterval = 40;
  try {
    const issuer = await evm.getSigner(0);
    const operator = await evm.getSigner(1);
    const payer = ethers.Wallet.createRandom();
    const author = ethers.Wallet.createRandom().address;
    const jet = await operator.getAddress();
    const before = ethers.parseEther('1000');
    const price = ethers.parseEther(budget);
    const sbx = await new ethers.ContractFactory(sb.abi, sb.bytecode,issuer).deploy(before);
    await sbx.waitForDeployment();
    assert.equal(await sbx.symbol(),'SBUX');
    assert.equal(await sbx.decimals(),18n);
    assert.equal(await sbx.totalSupply(),before);
    const ledger = await new ethers.ContractFactory(oc.abi, '0x'+oc.evm.bytecode.object,issuer).deploy();
    await ledger.waitForDeployment();
    const address = await ledger.getAddress();
    // The issuer is only used to seed a test balance and a little local gas.
    await (await issuer.sendTransaction({to:payer.address,value:ethers.parseEther('1')})).wait();
    await (await sbx.transfer(payer.address,price)).wait();
    await (await sbx.connect(payer.connect(evm)).approve(address, price)).wait();
    const split = {payees:[author,jet],fractions:[9000n,1000n],dynamicBps:0n,
                   dynamicConstraint:ethers.ZeroHash,targets:[]};
    const recipientsHash = await ledger.hashPolicy(split);
    const domain = {name:'OpenClaiming',version:'1',chainId,verifyingContract:address};
    const types = {Payment:['payer address','token address','recipientsHash bytes32',
      'max uint256','line uint256','nbf uint256','exp uint256','contract address']
      .map(k=>{const [name,type]=k.split(' ');return {name,type};})};
    const balances = () => Promise.all([payer.address, author, jet].map(a=>sbx.balanceOf(a)));
    const inputs = {'references/OpenClaiming.sol':sha(src), 'local-evm/artifacts/Safebux.json':sha(token)};
    const identity = {chainId, compiler:solc.version(), contract:'OpenClaiming', symbol:'SBUX', inputs};
    const sign = async (amount,line) => {
      const now = (await evm.getBlock('latest')).timestamp;
      // A zero maximum in OpenClaiming is unlimited, so never sign one.
      assert.ok(amount > 0n && amount <= ethers.parseEther('100') && line > 0n);
      const exact = {payer:payer.address,token:await sbx.getAddress(),recipientsHash,max:amount,
                     line,nbf:0n,exp:BigInt(now+300),contract:address};
      const signature = await payer.signTypedData(domain,types,exact);
      const payment = {...exact,contractAddr:address};
      delete payment.contract;
      return {payment, signature};
    };
    const settle = async (amount,line) => {
      const {payment, signature} = await sign(amount,line);
      const previous = await balances();
      const tx = await ledger.connect(operator).paymentsExecutePolicy(
        payment,signature,amount,split,ethers.ZeroAddress,[],{gasLimit:580000n});
      const receipt = await tx.wait();
      assert.equal(receipt.status,1);
      const [left,creator,service] = await balances();
      const authorShare = (amount * 9000n) / 10000n;
      assert.deepEqual([left,creator,service],
        [previous[0]-amount,previous[1]+authorShare,previous[2]+amount-authorShare]);
      assert.equal(await sbx.totalSupply(),before);
      const logged = receipt.logs.filter(l=>l.address===address)
        .map(l=>ledger.interface.parseLog(l)).filter(event=>event?.name==='PaymentsExecuted');
      assert.equal(logged.length,2);
      for (const event of logged) {
        assert.equal(event.args[0],payer.address);
        assert.equal(event.args[1],payment.token);
        assert.equal(event.args[3],line);
        assert.equal(event.args[5],amount);
        assert.equal(event.args[7],recipientsHash);
      }
      return receipt;
    };
    await run({identity, balances, settle, supply:()=>sbx.totalSupply()});
  } finally {
    evm.destroy();
    await rpc.disconnect();
  }
}
module.exports = {withChain};
async function main() {
  await withChain('100',async({identity, balances, settle, supply})=>{
    const before = await supply();
    const price = ethers.parseEther('100');
    assert.deepEqual(await balances(),[price,0n,0n]);
    const receipt = await settle(price,7n);
    const [unspent,creator,service] = await balances();
    assert.deepEqual([unspent, creator, service], [0n,ethers.parseEther('90'),ethers.parseEther('10')]);
    assert.equal(creator+service,price);
    const after = await supply();
    assert.equal(after,before);
    const num = n=>Number(ethers.formatEther(n));
    const report = {
      scope:'Single signed payment on a new local blockchain. Licensing and reservations are separate.',
      ...identity,
      unit:'Test Safebux', paid:num(price-unspent),author:num(creator),jet:num(service),
      supplyBefore:num(before),supplyAfter:num(after),mintedDuringPayment:num(after-before),
      transaction:receipt.hash,gasUsed:Number(receipt.gasUsed),passed:true
    };
    console.log(JSON.stringify(report,null,2));
  });
}
if (require.main===module) main().catch(error=>{console.error(error.message);process.exitCode=1;});
