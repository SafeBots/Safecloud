'use strict';

/**
 * Opt-in Jet peer discovery and one-hop reads. Noise authenticates the
 * connected Jet. Private groups also require a locally approved key.
 * No client address, session, grant or payment material crosses this link.
 * Peers can observe their own connections, the CIDs requested and timing.
 */
const crypto=require('node:crypto');
const Hyperswarm=require('hyperswarm');
const profile=require('./SwarmProfile');
const objects=require('./PeerObject');
const VERSION=2,MAX_FRAME=384*1024,MAX_BATCH=8,MAX_ATTEMPTS=6;
const HELLO_MS=10000,READ_MS=4500,TOTAL_MS=13500;
const hash=(...xs)=>xs.reduce((h,x)=>h.update(x),crypto.createHash('sha256')).digest();
const idOf=(pk,network)=>hash(pk,network).toString('hex');
const peers=new Map(),pending=new Map();
let swarm,local,network=null,ranges=[],members=null,serve=null,state='off';
const ready=()=>[...peers.values()].filter(p=>p.ready&&!p.conn.destroyed);
const accepted=key=>Buffer.isBuffer(key)&&key.length===32&&(!members||members.has(key.toString('hex')));
const validRanges=rs=>Array.isArray(rs)&&rs.length<=64&&rs.every(r=>r&&typeof r==='object'&&
    (r.start===null||objects.address(r.start))&&(r.end===null||objects.address(r.end))&&
    Number.isSafeInteger(r.count)&&r.count>=0);
const covers=(peer,cid)=>peer.ranges.some(r=>r.count&&(!r.start||r.start<=cid)&&(!r.end||r.end>=cid));
function send(peer,value) {
    if(peer.conn.destroyed||peer.conn.writableLength>4*MAX_FRAME)return false;
    try{
        const msg=JSON.stringify(value)+'\n';
        if(Buffer.byteLength(msg)>MAX_FRAME)return false;
        peer.conn.write(msg);
        return true;
    }catch(_){peer.conn.destroy();return false;}
}
function forget(peer) {
    clearTimeout(peer.timer);
    if(peers.get(peer.hex)===peer)peers.delete(peer.hex);
    peer.ready=false;
    for(const p of pending.values())if(p.peer===peer)p.finish();
}
function open(conn) {
    const pk=conn.remotePublicKey;
    conn.on('error',()=>conn.destroy());
    if(!accepted(pk)||!local||pk.equals(local.publicKey))return conn.destroy();
    const hex=pk.toString('hex');
    const old=peers.get(hex);
    if(old&&!old.conn.destroyed)return conn.destroy();
    const peer={hex,conn,pk,connectedAt:Date.now(),ready:false,ranges:[],inflight:0,
        nodeId:idOf(pk,network),timer:setTimeout(()=>conn.destroy(),HELLO_MS)};
    peers.set(hex,peer);
    conn.once('close',()=>forget(peer));
    send(peer,{type:'hello',version:VERSION,network,pubkey:pkText(local.publicKey),
        nodeId:idOf(local.publicKey,network),ranges,canServe:!!serve});
    let tail=Buffer.alloc(0);
    conn.on('data',data=>{
        if(conn.destroyed||peers.get(hex)!==peer)return;
        let start=0;
        while(start<data.length){
            const nl=data.indexOf(10,start),end=nl<0?data.length:nl;
            if(tail.length+end-start>MAX_FRAME)return conn.destroy();
            tail=Buffer.concat([tail,data.subarray(start,end)]);
            if(nl<0)return;
            try{dispatch(peer,JSON.parse(tail.toString('utf8')));}
            catch(_){return conn.destroy();}
            if(conn.destroyed)return;
            tail=Buffer.alloc(0);
            start=nl+1;
        }
    });
}
const pkText=pk=>pk.toString('base64');
function dispatch(peer,m) {
    if(!m||typeof m!=='object')return peer.conn.destroy();
    if(!peer.ready){
        if(m.type!=='hello'||m.version!==VERSION||m.network!==network||
            m.pubkey!==pkText(peer.pk)||m.nodeId!==peer.nodeId||!validRanges(m.ranges)||
            typeof m.canServe!=='boolean')return peer.conn.destroy();
        clearTimeout(peer.timer);
        peer.ready=true;peer.ranges=m.ranges;peer.canServe=m.canServe;
        console.log('[JetSwarm] Connected Jet '+peer.hex.slice(0,16)+'…');
        send(peer,{type:'range',ranges});
        return;
    }
    if(m.type==='range'){
        if(!validRanges(m.ranges))return peer.conn.destroy();
        peer.ranges=m.ranges;
        return;
    }
    if(typeof m.requestId!=='string'||!/^[0-9a-f]{32}$/.test(m.requestId))return peer.conn.destroy();
    if(m.type==='fetch'){
        if(!serve||!Array.isArray(m.cids)||!m.cids.length||m.cids.length>MAX_BATCH||
            !m.cids.every(objects.address)||new Set(m.cids).size!==m.cids.length||peer.inflight>=4){
            send(peer,{type:'deny',requestId:m.requestId});
            return;
        }
        void reply(peer,m);
        return;
    }
    const p=pending.get(m.requestId);
    if(!p||p.peer!==peer)return;
    if(m.type==='deny')return p.finish();
    if(!['chunk','miss'].includes(m.type)||!p.missing.delete(m.cid))return;
    const piece=m.type==='chunk'&&objects.verified(m.cid,m.chunk);
    if(piece)p.results.set(m.cid,piece);
    if(!p.missing.size)p.finish();
}
async function reply(peer,{requestId,cids}) {
    peer.inflight++;
    try{
        const results=await serve(cids);
        for(const [i,cid] of cids.entries()){
            const chunk=objects.verified(cid,results?.[i]);
            if(!send(peer,chunk?{type:'chunk',requestId,cid,chunk}:{type:'miss',requestId,cid}))break;
        }
    }catch(_){send(peer,{type:'deny',requestId});}
    finally{peer.inflight--;}
}
function request(peer,cids,timeout) {
    return new Promise(resolve=>{
        const requestId=crypto.randomBytes(16).toString('hex');
        const results=new Map();
        if(!peer.ready||pending.size>=256)return resolve(results);
        const finish=()=>{
            clearTimeout(timer);
            if(pending.delete(requestId))resolve(results);
        };
        const timer=setTimeout(finish,Math.max(1,timeout));
        pending.set(requestId,{peer,finish,results,missing:new Set(cids)});
        if(!send(peer,{type:'fetch',requestId,cids}))finish();
    });
}
async function fetchChunks(cids) {
    if(!Array.isArray(cids)||cids.length>MAX_BATCH||!cids.every(objects.address))
        throw Error('Expected up to eight encrypted raw CIDs');
    const order=ready().filter(p=>p.canServe),start=Date.now();
    const found=new Map(),choices=new Map();
    let offset=0;
    for(const cid of new Set(cids)){
        const sorted=[...order.slice(offset),...order.slice(0,offset)];
        sorted.sort((a,b)=>Number(covers(b,cid))-Number(covers(a,cid)));
        choices.set(cid,sorted);
        offset=order.length?(offset+1)%order.length:0;
    }
    for(let i=0;i<Math.min(order.length,MAX_ATTEMPTS);i++){
        const time=TOTAL_MS-(Date.now()-start);
        if(time<=0||found.size===choices.size)break;
        const jobs=new Map();
        for(const [cid,peers] of choices){
            const peer=peers[i];
            if(found.has(cid)||!peer.ready)continue;
            if(!jobs.has(peer))jobs.set(peer,[]);
            jobs.get(peer).push(cid);
        }
        await Promise.all([...jobs].map(async([peer,ids])=>{
            for(const [cid,chunk] of await request(peer,ids,Math.min(time,READ_MS)))found.set(cid,chunk);
        }));
    }
    return {chunks:cids.map(cid=>found.get(cid)||null)};
}
function announceRanges(next) {
    if(!swarm||!validRanges(next))return;
    ranges=next;
    for(const peer of ready())send(peer,{type:'range',ranges});
}
function stats() {
    const active=ready();
    return {state,privateMesh:!!members,canServe:!!serve,networkId:network,
        nodeId:local?idOf(local.publicKey,network):null,pubkeyHex:local?.publicKey.toString('hex')||null,
        peerCount:active.length,localRanges:ranges,peers:active.map(p=>({
            pubkeyHex:p.hex.slice(0,16)+'…',nodeId:p.nodeId.slice(0,16)+'…',
            connectedAt:p.connectedAt,ranges:p.ranges,canServe:p.canServe
        }))};
}
async function destroy() {
    const previous=swarm;
    swarm=null;
    for(const peer of peers.values()){forget(peer);peer.conn.destroy();}
    for(const p of pending.values())p.finish();
    local=null;members=null;network=null;serve=null;ranges=[];state='off';
    if(previous)await previous.destroy();
}
async function init(options={}) {
    if(swarm)return;
    if(options.secureIds)throw Error('Epoch-bound Jet peering is unavailable.');
    const restricted=options.privateMesh===true;
    const topic=options.networkId||profile.MAIN;
    const bootstrap=profile.endpoints(options.bootstrap,restricted);
    if(restricted&&(!options.keyPair||!Array.isArray(options.trustedPeers)||!options.trustedPeers.length||
        !topic.startsWith('private:'))||!restricted&&topic!==profile.MAIN)
        throw Error('Inconsistent Jet network settings.');
    network=topic;
    local=options.keyPair||require('hypercore-crypto').keyPair(options.seed);
    members=restricted?new Set(options.trustedPeers):null;
    serve=options.shareCiphertext&&typeof options.onChunkRequest==='function'?options.onChunkRequest:null;
    state='joining';
    const current=swarm=new Hyperswarm({keyPair:local,bootstrap,maxPeers:64,firewall:pk=>!accepted(pk)});
    current.on('connection',conn=>current===swarm?open(conn):conn.destroy());
    try{
        const discovery=current.join(hash(network),{server:true,client:true});
        await discovery.flushed();
        if(current===swarm){state='ready';console.log('[JetSwarm] Joined '+(restricted?'private':'public')+' Jet topic.');}
    }catch(e){
        if(current===swarm){await destroy();state='offline';throw e;}
    }
}
module.exports={init,destroy,stats,announceRanges,fetchChunks};
