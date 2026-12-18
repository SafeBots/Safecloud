'use strict';
// No public servers. Both discovery topics use the same disposable local
// HyperDHT. Each peer is a standalone Jet process and stores its own index.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {once}=require('node:events');
const dgram=require('node:dgram');
const {cluster,until,native}=require('../support/cluster.cjs');
const {socketFor,request}=require('../../classes/Safecloud/DB/JetStorage');
const rawCID=require('../../classes/Safecloud/RawCID');
const {digest}=require('../../classes/Safecloud/DB/Signed');
const {keyPair}=require('hypercore-crypto');

async function key(c,n) {
    const p=c.processFor('jet',['--swarm-key'],n.cwd);
    const [rc]=await once(p.child,'exit');
    assert.equal(rc,0,p.log.slice(-250));
    const id=p.log.match(/Swarm public key: ([a-f0-9]{64})/)?.[1];
    const seed=fs.readFileSync(path.join(n.cwd,'local/jet-swarm.seed'));
    assert(!p.log.includes(seed.toString('hex')));
    assert.equal(id,keyPair(seed).publicKey.toString('hex'));
    assert(!p.log.includes('Jet listening on'));
    return id;
}
function group(bootstrap,networkId,trustedPeers) {
    return {network:{mode:'private',networkId},swarm:{enabled:true,networkId,bootstrap,
        trustedPeers,privateMesh:true,shareCiphertext:true},networkStats:{enabled:true},jetRegistration:{enabled:true}};
}
function publicCfg(bootstrap) {
    return {network:{mode:'public'},swarm:{enabled:true,bootstrap,shareCiphertext:true}};
}
async function socket(n) {
    const s=socketFor(n.url);
    s.io.reconnection(false);
    const live=once(s,'connect');
    s.connect();await live;
    return s;
}
async function fixture(n,map) {
    const s=await socket(n);
    s.on('Safecloud/drop/put',({chunks},ack)=>ack(null,{results:chunks.map(chunk=>{
        map.set(chunk.cid,chunk);
        return {cid:chunk.cid,stored:true};
    })}));
    s.on('Safecloud/drop/get',({cids},ack)=>ack(null,{chunks:cids.map(cid=>map.get(cid)||null)}));
    await request(s,'drop/register',{dropId:'store-'+n.name,storage:{GB:0.5},minPerChunkWei:'0',used:0});
    return s;
}
function encrypted(length=262144) {
    const key=crypto.randomBytes(32),nonce=crypto.randomBytes(12),clear=crypto.randomBytes(length);
    const cipher=crypto.createCipheriv('aes-256-gcm',key,nonce);
    const ct=Buffer.concat([cipher.update(clear),cipher.final()]),mac=cipher.getAuthTag();
    const cid=rawCID(digest(Buffer.concat([ct,mac])));
    return {chunk:{cid,iv:nonce.toString('base64'),ciphertext:ct.toString('base64'),tag:mac.toString('base64')},
        check(value) {
            assert.equal(value?.cid,cid);
            const decrypt=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(value.iv,'base64'));
            decrypt.setAuthTag(Buffer.from(value.tag,'base64'));
            assert(Buffer.concat([decrypt.update(Buffer.from(value.ciphertext,'base64')),decrypt.final()]).equals(clear));
        }};
}
async function upload(s,file,shareWithPeers) {
    const r=await request(s,'subtree/put',{rootCid:file.chunk.cid,link:['track','data'],chunks:[file.chunk],shareWithPeers});
    assert.equal(r.results[0]?.stored,true);
}
async function read(s,file,allowPeerFetch=true) {
    const r=await request(s,'subtree/get',{rootCid:file.chunk.cid,link:['track','data'],allowPeerFetch},18000);
    file.check(r.chunks[0]);
}
const miss=e=>['NotFound','ServiceUnavailable'].includes(e.code);
const connected=(n,other)=>n.process.log.includes('Connected Jet '+other.slice(0,16));
async function main() {
    const c=cluster('sc5-private-'),net={bootstrap:[]},wires=[];
    async function bootstrap() {
        const reserve=dgram.createSocket('udp4');
        reserve.bind(0,'127.0.0.1');await once(reserve,'listening');
        const port=reserve.address().port,host='127.0.0.1';
        reserve.close();await once(reserve,'close');
        const args=[host+':'+port,...net.bootstrap.map(n=>n.host+':'+n.port)];
        const p=c.processFor('jet',['--swarm-bootstrap',...args],c.dir);
        await until(()=>p.child.exitCode!==null||p.log.includes('Private discovery ready'),20000);
        assert(p.log.includes('Private discovery ready'),p.log.slice(-400));
        assert(!p.log.includes('Jet listening'));
        net.bootstrap.push({host,port});
    }
    const open=async p=>{const s=await p;wires.push(s);return s;};
    const cfg=publicCfg(net.bootstrap);
    try{
        await bootstrap();await bootstrap();await bootstrap();
        const [a,b,x,u,v]=await Promise.all(['A','B','Unlisted','P','Q'].map(id=>c.create(id)));
        const keys=await Promise.all([a,b,x,u,v].map(n=>key(c,n)));
        const [ka,kb,kx,ku,kv]=keys;
        assert.equal(new Set(keys).size,5);
        const id='private:film-cooperative';
        await Promise.all([
            c.start(a,group(net.bootstrap,id,[kb])),c.start(b,group(net.bootstrap,id,[ka])),
            c.start(x,group(net.bootstrap,id,[ka,kb])),
            c.start(u,cfg),c.start(v,cfg)
        ]);
        for(const n of [a,b,x]){
            assert.equal((await fetch(n.url+'/Safecloud/api/network-stats')).status,404);
            const data=await (await fetch(n.url+'/Safecloud/api/status')).json();
            assert.equal(data.dashboard,'private');
            assert(!('mesh' in data));
            assert(!fs.existsSync(path.join(n.cwd,'local/network-stats')));
            assert(!fs.existsSync(path.join(n.cwd,'local/jet-registration')));
        }
        await until(()=>[a,b,x,u,v].every(n=>n.process.log.includes('[JetSwarm] Joined')),40000);
        await until(()=>connected(a,kb)&&connected(b,ka)&&connected(u,kv)&&connected(v,ku),90000);
        console.log('PASS Two approved private Jets and two public-profile Jets connected via separate topics on an isolated DHT.');
        const home=new Map(),publicStore=new Map();
        const owner=await open(fixture(a,home)),pub=await open(fixture(u,publicStore));
        const privateWriter=await open(socket(a)),publicWriter=await open(socket(u));
        const reader=await open(socket(b)),publicReader=await open(socket(v)),unlisted=await open(socket(x));
        const first=encrypted(),second=encrypted(120148),local=encrypted(14081);
        await upload(privateWriter,first,true);
        await upload(publicWriter,second,true);
        await upload(privateWriter,local,false);
        await read(privateWriter,local,false);
        await read(reader,first);
        await read(publicReader,second);
        await assert.rejects(read(reader,first,false),miss);
        await assert.rejects(read(reader,local),miss);
        await assert.rejects(read(publicReader,first),miss);
        await assert.rejects(read(reader,second),miss);
        await assert.rejects(read(unlisted,first),miss);
        assert(!connected(a,kx)&&!connected(b,kx)&&!connected(x,ka)&&!connected(x,kb));
        assert(!connected(a,ku)&&!connected(v,kb));
        console.log('PASS Decrypted exact full-size pieces from a second Jet on each network. Ordinary, unlisted, unrequested and cross-network reads stayed unavailable.');
        owner.disconnect();privateWriter.disconnect();
        await c.stop(a.process);
        assert.equal(await key(c,a),ka);
        await c.start(a);
        await open(fixture(a,home));
        await until(()=>connected(a,kb),60000);
        await until(async()=>{await read(reader,first);return true;},45000);
        await assert.rejects(read(reader,local),miss);
        pub.disconnect();
        console.log((native?'Native':'Source')+' PASS Jet restarted with its own identity, retained sharing choices and served the original piece without a directory.');
    }catch(e){
        for(const n of c.nodes)if(n.log)console.error(path.basename(n.cwd),n.log.split('\n')
            .filter(t=>/JetSwarm|peer|[Ee]rror|exception|ailed/.test(t)).slice(-6).join('\n').slice(-750));
        throw e;
    }finally{
        for(const w of wires)w.disconnect();
        await c.close();
    }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
