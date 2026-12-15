'use strict';
// Dedicated, nonzero, explicitly capped ERC-20 OpenClaiming lines only.
// A settlement pays for one authorized attempt. The Activity program never
// sees payment keys, signatures, RPC clients, relayer handles or account data.
const E=require('ethers');
const {check,object,exact,hex,name,isCid,own,cid,root,snapshot,canonical}=require('./Values');
const S=require('../DB/Signed'),Price=require('../Jets/ComputePayments');
const quoteSubject='safecloud:compute:quote:v1';
const fields=['request','authority','channel','actor','method','price','prior','max'];
const types={Payment:[
    {name:'payer',type:'address'},{name:'token',type:'address'},{name:'recipientsHash',type:'bytes32'},
    {name:'max',type:'uint256'},{name:'line',type:'uint256'},{name:'nbf',type:'uint256'},
    {name:'exp',type:'uint256'},{name:'contract',type:'address'}]};
const rail=new E.Interface([
    'function lines(address payer,uint256 line) view returns(uint256 max,uint256 spent,bool open,bool closed)',
    'function paymentsExecute((address payer,address token,bytes32 recipientsHash,uint256 max,uint256 line,uint256 nbf,uint256 exp,address contractAddr) p,address[] recipients,bytes sig,address recipient,uint256 amount,address hook) payable returns(bool)',
    'event PaymentsExecuted(address indexed payer,address indexed token,address indexed recipient,uint256 line,uint256 amount,uint256 newSpent,address target,bytes32 recipientsHash)']);
const token=new E.Interface([
    'function balanceOf(address) view returns(uint256)','function allowance(address,address) view returns(uint256)',
    'event Transfer(address indexed from,address indexed to,uint256 value)']);
const hash=v=>typeof v==='string'&&/^0x[0-9a-f]{64}$/.test(v);
const positive=v=>typeof v==='string' && /^[1-9][0-9]{0,77}$/.test(v) && BigInt(v)<=E.MaxUint256;
const address=v=>typeof v==='string'&&E.isAddress(v)&&E.getAddress(v)===v&&v!==E.ZeroAddress;
const requestId=req=>cid('safecloud.compute.request.v1\n'+JSON.stringify([req.claim,req.device||null,canonical(req.input,16384)]));
const intent=q=>'Safecloud compute attempt v1\n'+cid(JSON.stringify(q));
const billingKeys=['chainId','rail','railHash','token','tokenHash','payer','recipient','line','cap','limit','confirmations','quotas'];
function valid(config) {
    const c=config;
    check(exact(c,billingKeys) && [c.rail,c.token,c.payer,c.recipient].every(address) &&
        new Set([c.rail,c.token,c.payer,c.recipient]).size===4 && hash(c.railHash)&&hash(c.tokenHash)&&
        Number.isSafeInteger(c.chainId)&&c.chainId>0 && Number.isSafeInteger(c.confirmations)&&
        c.confirmations>0 && c.confirmations<=4096 && isCid(c.quotas) &&
        [c.line,c.cap,c.limit].every(positive) && BigInt(c.limit)<=BigInt(c.cap),'Invalid compute channel',402);
    return c;
}
function validatePolicy(p) {
    check(object(p.prices)&&Object.keys(p.prices).length>0&&
        Object.entries(p.prices).every(([m,price])=>name(m)&&m!=='migrate'&&positive(price)),'Invalid compute prices',402);
    valid(p.billing);
}
function watermark(c,prior,price) {
    return Price.advance({line:c.line,spent:prior,lastSigned:prior,lineMax:c.cap,sessionMax:c.limit,price}).max;
}
function statement(policy,request,prior) {
    const m=request.claim.stm,c=valid(policy.billing);
    const price=Price.fixedPrice({computePrices:policy.prices},m.method);
    check(m.operation==='call' && positive(price),'Method has no paid offer',402);
    return {request:requestId(request),authority:require('./Policy').audience(policy),channel:root('compute.channel',c),
        actor:m.actor,method:m.method,price,prior,max:watermark(c,prior,price)};
}
function verifyQuote(policy,request,quote,at=S.seconds()) {
    require('./Policy').authorize(policy,request,at);
    const q=S.verify(quote,{sub:quoteSubject,issuer:policy.issuer,fields,now:at,maxAge:120});
    check(quote.exp<=request.claim.exp && request.claim.nbf<=quote.nbf &&
        canonical(statement(policy,request,q.prior))===canonical(q),'Wrong compute quote',402);
    return q;
}
// RPC gas estimation often uses the previous block. Bound the chain
// allowance for clock lag to 30s. The host still checks both live OCP
// windows against its own clock before signing or broadcasting anything.
const start=quote=>Math.max(1,quote.nbf-30);
function typed(c,quote) {
    const recipientsHash=E.keccak256(E.AbiCoder.defaultAbiCoder().encode(['address[]'],[[c.recipient]]));
    return {domain:{name:'OpenClaiming',version:'1',chainId:c.chainId,verifyingContract:c.rail},
        value:{payer:c.payer,token:c.token,recipientsHash,max:quote.stm.max,line:c.line,
            nbf:String(start(quote)),exp:String(quote.exp),contract:c.rail}};
}
async function approve(wallet,policy,request,quote) {
    verifyQuote(policy,request,quote);
    check(await wallet.getAddress()===policy.billing.payer,'Wrong funding account',402);
    const {domain,value}=typed(policy.billing,quote);
    // The contract authorizes cumulative value. A separate payer signature
    // explicitly assigns this increase to this exact authenticated job.
    const assignment=await wallet.signMessage(intent(quote));
    const signature=await wallet.signTypedData(domain,types,value);
    return {quote,signature,assignment};
}
function verifyApproval(policy,request,approval,at) {
    check(exact(approval,['quote','signature','assignment']) &&
        [approval.signature,approval.assignment].every(s=>typeof s==='string'&&/^0x[a-f0-9]{130}$/.test(s)),
        'Payment approval required',402);
    const {quote,signature,assignment}=approval;
    const q=verifyQuote(policy,request,quote,at);
    const c=policy.billing,{domain,value}=typed(c,quote);
    check(E.verifyTypedData(domain,types,value,signature)===c.payer &&
        E.verifyMessage(intent(quote),assignment)===c.payer,'Wrong payer approval',402);
    return q;
}
function calldata(c,approval) {
    const {value}=typed(c,approval.quote);
    return rail.encodeFunctionData('paymentsExecute',[{...value,contractAddr:c.rail},[c.recipient],
        approval.signature,c.recipient,approval.quote.stm.price,E.ZeroAddress]);
}
function verifyReceipt(policy,request,payment,at) {
    check(exact(payment,['approval','prepared','transaction','block','blockHash','index']) &&
        hash(payment.transaction)&&hash(payment.blockHash)&&Number.isSafeInteger(payment.block)&&payment.block>0&&
        Number.isSafeInteger(payment.index)&&payment.index>=0&&Number.isSafeInteger(payment.prepared)&&payment.prepared<=at,
        'Missing settlement evidence',402);
    return verifyApproval(policy,request,payment.approval,payment.prepared);
}
async function verifyCode(provider,c,blockTag='latest') {
    const [network,railCode,tokenCode]=await Promise.all([
        provider.getNetwork(),provider.getCode(c.rail,blockTag),provider.getCode(c.token,blockTag)]);
    check(network.chainId===BigInt(c.chainId) && railCode!=='0x' && tokenCode!=='0x' &&
        E.keccak256(railCode)===c.railHash && E.keccak256(tokenCode)===c.tokenHash,'Unapproved payment chain or code',402);
}
async function lineState(provider,c) {
    await verifyCode(provider,c);
    const oc=new E.Contract(c.rail,rail,provider),coin=new E.Contract(c.token,token,provider);
    const [line,funds,allowance]=await Promise.all([
        oc.lines(c.payer,c.line),coin.balanceOf(c.payer),coin.allowance(c.payer,c.rail)]);
    check(line.open && !line.closed && line.max===BigInt(c.cap),'Dedicated capped line required',402);
    return {spent:String(line.spent),funds,allowance};
}
function events(receipt,address,abi,name) {
    return receipt.logs.filter(log=>log.address===address && log.topics[0]===abi.getEvent(name).topicHash)
        .map(log=>({index:log.index,value:abi.parseLog(log).args}));
}
// Independent chain verification is separate from deterministic rule replay.
async function verifyOnChain(provider,policy,request,payment) {
    const q=verifyReceipt(policy,request,payment,S.seconds()),c=policy.billing;
    const [rc,tx,block,height]=await Promise.all([
        provider.getTransactionReceipt(payment.transaction),provider.getTransaction(payment.transaction),
        provider.getBlock(payment.block),provider.getBlockNumber(),verifyCode(provider,c,payment.block)]);
    check(rc && tx && block && rc.status===1 && rc.hash===payment.transaction && tx.hash===rc.hash &&
        rc.blockHash===payment.blockHash && block.hash===rc.blockHash && tx.blockHash===block.hash &&
        rc.blockNumber===payment.block && tx.chainId===BigInt(c.chainId) && height-payment.block+1>=c.confirmations &&
        tx.to===c.rail && tx.value===0n && tx.data===calldata(c,payment.approval) &&
        block.timestamp>=start(payment.approval.quote) && block.timestamp<=payment.approval.quote.exp,
        'Unconfirmed, mismatched or reorganized compute payment',402);
    const legs=events(rc,c.rail,rail,'PaymentsExecuted'),transfers=events(rc,c.token,token,'Transfer');
    check(legs.length===1&&transfers.length===1&&legs[0].index===payment.index,'Unexpected settlement legs',402);
    const leg=legs[0].value,move=transfers[0].value;
    check(leg.payer===c.payer && leg.recipient===c.recipient && leg.token===c.token &&
        leg.line===BigInt(c.line) && leg.amount===BigInt(q.price) && leg.newSpent===BigInt(q.max) &&
        leg.target===E.ZeroAddress && leg.recipientsHash===typed(c,payment.approval.quote).value.recipientsHash &&
        move.from===c.payer && move.to===c.recipient && move.value===leg.amount,'Wrong payment transfer',402);
    return {transaction:rc.hash,amount:q.price,watermark:q.max,actor:q.actor,block:rc.blockNumber};
}
module.exports={valid,validatePolicy,requestId,statement,verifyQuote,approve,verifyApproval,verifyReceipt,verifyOnChain,
    lineState,calldata,quoteSubject,positive,events,rail};
