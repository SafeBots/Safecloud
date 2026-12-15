'use strict';
// Pure fixed-price quote and cumulative watermark arithmetic. Does not verify
// EIP-712, move money, reserve tokens or call a blockchain. Not a payment gate.
const MAX=(1n<<256n)-1n;
function uint(v,label) {
 if(typeof v!=='string'||v.length>78||! /^(0|[1-9][0-9]*)$/.test(v))throw Error('Invalid '+label);
 const n=BigInt(v);if(n>MAX)throw Error(label+' exceeds uint256');return n;
}
function fixedPrice(policy,handler) {
 if(policy.computePrices===undefined)return '0';
 const prices=policy.computePrices;
 if(!prices||typeof prices!=='object'||Array.isArray(prices))throw Error('Invalid compute prices');
 if(!Object.prototype.hasOwnProperty.call(prices,handler))return '0';
 return uint(prices[handler],'compute price').toString();
}
// One dedicated explicitly capped line per payer/recipient/token/chain/rail.
// A caller must first verify the actual line, signature and funds. Outstanding
// signed watermarks cannot be revoked by resetting this function's inputs.
function advance({line,spent,lastSigned,lineMax,sessionMax,price}) {
 if(uint(line,'line')===0n)throw Error('Compute requires a dedicated line');
 const s=uint(spent,'spent'),w=uint(lastSigned,'lastSigned'),l=uint(lineMax,'lineMax'),b=uint(sessionMax,'sessionMax'),p=uint(price,'price');
 if(l===0n||b===0n||p===0n||s>w||w>l||w>b)throw Error('Invalid or uncapped compute channel');
 const next=w+p;
 if(next>l||next>b||next>MAX)throw Error('Compute budget exhausted');
 return {max:next.toString(),outstanding:(next-s).toString(),additional:p.toString()};
}
module.exports={fixedPrice,advance};
