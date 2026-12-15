'use strict';
const rawCID=require('./RawCID');
const S=require('./DB/Signed');
const MAX=256*1024;
function piece(data,id) {
    const decode=(x,n,exact=true)=>{
        if(typeof x!=='string'||x.length>4*Math.ceil(n/3))throw Error('Invalid encrypted file part.');
        const b=Buffer.from(x,'base64');
        if(!b.length||b.length>n||exact&&b.length!==n||b.toString('base64')!==x)throw Error('Invalid encrypted file part.');
        return b;
    };
    const ciphertext=decode(data?.ciphertext,MAX,false),tag=decode(data?.tag,16);
    decode(data?.iv,12);
    const cid=rawCID(S.digest(Buffer.concat([ciphertext,tag])));
    if(id && (id!==cid || data.cid!==id))throw Error('The Jet returned different data from the requested part.');
    return {iv:data.iv,tag:data.tag,ciphertext:data.ciphertext,cid,size:ciphertext.length+28};
}
module.exports={piece,MAX};
