'use strict';

// Owner-initiated file transfer for the local Client. The user chooses the
// Jet every time. Imported records never select a destination. No cookies,
// issuer material, plaintext, passphrase or local privileges go to a Jet.
const {io}=require('socket.io-client');
const {piece}=require('../classes/Safecloud/ArchivePiece');
function target(text) {
    let u;
    try { u=new URL(text); } catch(_) { throw Error('Enter the Jet origin.'); }
    if (u.username||u.password||u.pathname!=='/'||u.search||u.hash||
        (u.protocol!=='https:' && !(u.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(u.hostname) && u.port)))
        throw Error('Use an HTTPS Jet origin or a local HTTP Jet with its port. Omit paths, credentials and fragments.');
    return u.origin;
}
async function transfer(op,body,author,signal) {
    const storing=op==='store';
    const origin=target(body.origin);
    const item=storing?piece(body.chunk):null;
    const rootCid=item?.cid||body.cid;
    if(typeof rootCid!=='string'||!/^bafkrei[a-z2-7]{52}$/.test(rootCid))
        throw Error('Choose a valid Safecloud storage receipt.');
    const payload={rootCid,link:['track','data']};
    if(storing) {
        payload.chunks=[item];
        payload.shareWithPeers=body.shareWithPeers===true;
        payload.reservation=author.protect(body.request,payload);
    } else payload.allowPeerFetch=body.allowPeerFetch===true;
    const socket=io(origin+'/Safecloud/cloud',{transports:['websocket'],forceNew:true,
        reconnection:false,timeout:8000,autoConnect:false,followRedirects:false,maxPayload:1024*1024});
    let cancel;
    try {
        const failure=()=>Error('Could not reach this Jet. Check the address and its certificate.');
        const ack=await new Promise((resolve,reject)=>{
            cancel=()=>reject(Error('Transfer interrupted.'));
            if(signal?.aborted)return cancel();
            signal?.addEventListener('abort',cancel,{once:true});
            socket.once('connect_error',()=>reject(failure()));
            socket.once('disconnect',()=>reject(failure()));
            socket.once('connect',()=>{
                socket.timeout(30000).emit('Safecloud/subtree/'+(storing?'put':'get'),payload,(error,err,reply)=>{
                    if(error)return reject(failure());
                    if(err?.error?.code==='PeerSharingUnavailable')
                        return reject(Error('This Jet does not offer peer sharing. Check with its operator.'));
                    if(err?.error?.code==='ReservationDenied')
                        return reject(Error('The Jet did not accept this reservation. Check approval, expiry and Jet address.'));
                    if(err)return reject(Error(storing?'The Jet refused the upload.':'This part is unavailable. Check the Jet address and connected Drops.'));
                    resolve(reply);
                });
            });
            socket.connect();
        });
        if(!storing)return {chunk:piece(ack?.chunks?.[0],rootCid)};
        const r=ack?.results?.[0];
        if(r?.cid!==rootCid||r.stored!==true||r.reserved!==true)
            throw Error('No connected Drop could protect this part. Check available bytes on the assigned Drops.');
        return {cid:rootCid,size:item.size};
    } finally {
        if(cancel)signal?.removeEventListener('abort',cancel);
        socket.disconnect();
    }
}
module.exports={transfer,target,piece};
