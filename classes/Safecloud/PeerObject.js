'use strict';

// The only cross-Jet object is a deliberately shared, free, self-addressed
// encrypted piece. Every response is checked against the exact requested CID.
const crypto=require('node:crypto'),rawCID=require('./RawCID');
const address=id=>typeof id==='string'&&/^bafkrei[a-z2-7]{52}$/.test(id);
const direct=link=>Array.isArray(link)&&link.length===2&&link[0]==='track'&&link[1]==='data';
function verified(cid,chunk) {
    if(!address(cid)||!chunk||chunk.cid!==cid)return null;
    const {ciphertext,iv,tag}=chunk;
    if(typeof ciphertext!=='string'||!ciphertext.length||ciphertext.length>349528||
        typeof iv!=='string'||iv.length!==16||typeof tag!=='string'||tag.length!==24)return null;
    const [ct,nonce,mac]=[ciphertext,iv,tag].map(x=>Buffer.from(x,'base64'));
    if(!ct.length||ct.length>262144||nonce.length!==12||mac.length!==16||
        ct.toString('base64')!==ciphertext||nonce.toString('base64')!==iv||mac.toString('base64')!==tag||
        rawCID(crypto.createHash('sha256').update(ct).update(mac).digest())!==cid)return null;
    return {cid,ciphertext,iv,tag};
}
function request(payload,link) {
    return direct(link)&&address(payload.rootCid)&&!payload.streamName&&!payload.publisherId&&
        !payload.revenue&&!payload.payments?.length&&!payload.grants?.length&&!payload.treeDepth&&!payload.treeN;
}
function offer(payload,link) {
    return request(payload,link)&&payload.shareWithPeers===true&&payload.chunks?.length===1&&
        !payload.chunkOffset&&(!payload.totalChunks||payload.totalChunks===1)&&!payload.chunks[0]?.tags?.length&&
        !!verified(payload.rootCid,payload.chunks[0]);
}
function published(index,cid,network) {
    const item=address(cid)&&index[cid];
    return !!(item&&network&&item._peerNetwork===network&&!item._metaCid&&!item._perChunkWei&&
        item['track/data']?.length===1&&item['track/data'][0]===cid);
}
module.exports={address,verified,request,offer,published};
