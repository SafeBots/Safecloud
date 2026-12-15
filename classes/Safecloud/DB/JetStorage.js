'use strict';
const {io}=require('socket.io-client');
const CIDStore=require('../CIDStore');
const Track=require('./Track');

function socketFor(url) {
    const u=new URL(url);
    if (u.protocol!=='http:' || u.hostname!=='127.0.0.1' || u.username || u.password ||
        !u.port || u.pathname!=='/' || u.search || u.hash) throw Error('Use an isolated loopback Jet');
    return io(u.origin+'/Safecloud/cloud',{transports:['websocket'],forceNew:true,
        reconnection:true,timeout:5000,autoConnect:false});
}
function request(socket,event,payload,timeout=12000) {
    return new Promise((resolve,reject)=>{
        if (!socket.connected) return reject(Error('Jet unavailable'));
        socket.timeout(timeout).emit('Safecloud/'+event,payload,(error,failure,ok)=>{
            if (error || failure) return reject(Object.assign(Error('Jet object request failed'),{code:failure?.error?.code}));
            resolve(ok);
        });
    });
}
async function connect(url) {
    const socket=socketFor(url);
    await new Promise((resolve,reject)=>{
        socket.once('connect',resolve);
        socket.once('connect_error',()=>{socket.disconnect();reject(Error('Jet unavailable'));});
        socket.connect();
    });
    socket.removeAllListeners('connect_error');
    const jets={
        id:new URL(url).origin,
        async put(bytes) {
            const rootCid=Track.address(bytes),item=Track.chunk(bytes);
            const r=await request(socket,'subtree/put',{rootCid,link:['track','db'],chunks:[item]});
            if (r?.results?.[0]?.cid!==item.cid || r.results[0].stored!==true) throw Error('Drop did not store encrypted object');
            return rootCid;
        },
        async get(id) {
            Track.cid(id);
            try {
                const r=await request(socket,'subtree/get',{rootCid:id,link:['track','db']});
                if (r?.chunks?.length!==1) throw Error('Missing DB object');
                return Track.decode(r.chunks[0],id);
            } catch (e) { if (e.code==='NotFound') return null; throw e; }
        }
    };
    const store=new CIDStore({backend:'drops',jets});
    store.id=jets.id;
    store.close=()=>socket.disconnect();
    return store;
}
module.exports={socketFor,request,connect};
