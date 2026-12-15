'use strict';
// A local example of selective reading. The two clients use SafeDB's existing
// block codec. The Jet and Drop processes are given only encrypted envelopes.
const assert = require('node:assert/strict');
const {randomBytes, createHash} = require('node:crypto');
const {once} = require('node:events');
const testnet = require('hyperdht/testnet');
const {keyPair} = require('hypercore-crypto');
const C = require('../../classes/Safecloud/CryptoAgility');
const B = require('../../classes/Safecloud/DB/RemoteBlocks');
const Track = require('../../classes/Safecloud/DB/Track');
const {socketFor, request} = require('../../classes/Safecloud/DB/JetStorage');
const {cluster, until, native} = require('../../tests/support/cluster.cjs');

const kem = 'ml-kem-768', signature = 'ml-dsa-65';
const format = 'Safecloud/example/dataset/1';
const bytes = 32 * 1024 * 1024;   // Two equal partitions, with separate keys.
const pageSize = 262080;          // Room for the authenticated block envelope.
const pages = Math.ceil(bytes / pageSize);
const link = ['track','data'];
const context = (id, name, key, i) => ({tenant:id, epoch:1, key, identity:[format,name,i]});
const pub = seed => keyPair(seed).publicKey.toString('hex');

async function socket(jet) {
    const s = socketFor(jet.url);
    s.io.reconnection(false);
    const connected = once(s,'connect',{signal:AbortSignal.timeout(12000)});
    s.connect();
    try {await connected;return s;} catch(err){s.disconnect();throw err;}
}

// A fresh encapsulation per recipient and partition. The public keys are
// passed directly by the test controller, never learned from a storage peer.
async function publish(wire, id, name, recipient, signer, expected) {
    const box = C.encapsulate(recipient,kem);
    const key = B.domain(box.sharedSecret,id,1);
    box.sharedSecret.fill(0);
    const refs = [];
    let uploaded = 0;
    try {
        for (let i=0; i<pages; i++) {
            const plain = randomBytes(Math.min(pageSize,bytes-i*pageSize));
            expected(i,plain);
            const chunks = B.seal(context(id,name,key,i),plain);
            assert.equal(chunks.length,1);
            const chunk = Track.chunk(chunks[0]);
            const result = await request(wire,'subtree/put',{
                rootCid:chunk.cid,link,shareWithPeers:true,chunks:[chunk]
            },20000);
            assert.equal(result.results[0]?.cid,chunk.cid);
            assert.equal(result.results[0]?.stored,true);
            refs.push(B.hash(chunks[0]));
            uploaded += chunks[0].length;
        }
    } finally {key.fill(0);}
    const statement = B.json([format,id,name,B.hash(recipient),box.ciphertext.toString('base64'),bytes,pageSize,refs]);
    const proof = C.sign(statement,signer,signature).signature;
    return {statement,proof,uploaded};
}

function reader({statement,proof}, id, name, publisher, recipient, load) {
    if (statement.length>65536 || !C.verify(statement,proof,publisher,signature))
        throw Error('Invalid publisher signature');
    const [version,dataset,partition,who,encapsulation,size,stride,refs] = JSON.parse(statement);
    if (version!==format || dataset!==id || partition!==name || who!==B.hash(recipient.publicKey) ||
        size!==bytes || stride!==pageSize || !B.refOK(refs) || refs.length!==pages)
        throw Error('Unexpected dataset, partition or reader');
    const secret = C.decapsulate(Buffer.from(encapsulation,'base64'),recipient.privateKey,kem);
    const key = B.domain(secret,id,1);
    secret.fill(0);
    let closed = false;
    async function read(start,length) {
        if (closed || !Number.isSafeInteger(start) || !Number.isSafeInteger(length) ||
            start<0 || length<1 || length>size-start) throw Error('Invalid range');
        const output = [];
        for (let i=Math.floor(start/stride); i*stride<start+length; i++) {
            const page = await B.open(context(id,name,key,i),[refs[i]],load);
            if (page.length!==Math.min(stride,size-i*stride)) throw Error('Unexpected page length');
            output.push(page.subarray(Math.max(0,start-i*stride),start+length-i*stride));
        }
        return Buffer.concat(output);
    }
    return {read,close(){key.fill(0);closed=true;}};
}

async function run() {
    const lab = cluster('sc5-dataset-');
    const wires = [];
    let mesh;
    try {
        mesh = await testnet(3);
        const seeds = [randomBytes(32),randomBytes(32)];
        const networkId = 'private:dataset-example';
        const [a,b] = await Promise.all(['west','east'].map(async (name,i)=>{
            const jet = await lab.create(name);
            await lab.start(jet,{
                network:{mode:'private',networkId},
                swarm:{enabled:true,privateMesh:true,networkId,shareCiphertext:true,
                    bootstrap:mesh.bootstrap,seed:seeds[i].toString('hex'),trustedPeers:[pub(seeds[1-i])]}
            });
            return jet;
        }));
        const connected = (jet,key) => jet.process.log.includes('Connected Jet '+pub(key).slice(0,16));
        await until(()=>connected(a,seeds[1]) && connected(b,seeds[0]),50000);
        const drop = await lab.drop(a,'research-drop');
        const writer = await socket(a);
        wires.push(writer);
        const id = randomBytes(32).toString('hex');
        const author = C.generateKeyPair(signature);
        const research = C.generateKeyPair(kem), audit = C.generateKeyPair(kem);
        // The harness keeps only the digests of the ranges it will test.
        const ranges = [[pageSize-4096,98304],[bytes-8192,8192]];
        const digests = ranges.map(()=>createHash('sha256'));
        const retain = (page,clear) => ranges.forEach(([start,len],i)=>{
            const offset = page*pageSize;
            if (start<offset+clear.length && start+len>offset)
                digests[i].update(clear.subarray(Math.max(0,start-offset),start+len-offset));
        });
        const one = await publish(writer,id,'research',research.publicKey,author.privateKey,retain);
        const two = await publish(writer,id,'audit',audit.publicKey,author.privateKey,()=>{});
        console.log('PASS published two independently encrypted 32 MiB partitions to a private Jet and filesystem Drop');
        writer.disconnect();
        await lab.stop(drop);
        await lab.drop(a,'research-drop'); // Reopen the same durable files.
        const remote = await socket(b);
        wires.push(remote);
        let fetched=0,received=0;
        async function load(hash) {
            const response = await request(remote,'subtree/get',{
                rootCid:Track.cid(hash),link,allowPeerFetch:true
            },20000);
            assert.equal(response.chunks.length,1);
            const envelope = Track.decode(response.chunks[0],hash);
            fetched++;
            received+=envelope.length;
            return envelope;
        }
        const open = (record,who=research,name='research') => reader(record,id,name,author.publicKey,who,load);
        assert.throws(()=>open(two,research,'audit'),/reader/);
        assert.throws(()=>open(one,research,'audit'),/partition/);
        const changed = Buffer.from(one.statement);
        changed[changed.length-1]^=1;
        assert.throws(()=>open({...one,statement:changed}),/signature/);
        const view = open(one);
        await assert.rejects(view.read(bytes-1,2),/range/);
        assert.equal(fetched,0);
        for(const [i,[start,length]] of ranges.entries()){
            const value = await view.read(start,length);
            assert.equal(value.length,length);
            assert.equal(B.hash(value),digests[i].digest('hex'));
        }
        view.close();
        await assert.rejects(view.read(0,1),/range/);
        assert.equal(fetched,3);
        const receivedData=received;
        assert.ok(receivedData<1024*1024);
        console.log('PASS 106496 selected bytes matched across a page boundary and at EOF via a second Jet after Drop restart');
        // Even if local caller checks were skipped, the other partition's
        // private key cannot decrypt a page. This is an extra negative read.
        const wrong = open(one,{publicKey:research.publicKey,privateKey:audit.privateKey});
        await assert.rejects(wrong.read(0,1),/authenticat/i);
        wrong.close();
        assert.equal(fetched,4);
        console.log('PASS wrong reader, wrong partition, changed signed manifest, wrong decryption key and invalid range rejected');
        console.log(JSON.stringify({native,bytes:2*bytes,partitions:2,pages:pages*2,uploaded:one.uploaded+two.uploaded,
            requested:ranges.reduce((s,v)=>s+v[1],0),dataPages:3,receivedData,negativeRead:received-receivedData,
            kem,signature,passed:true}));
    } finally {
        wires.forEach(w=>w.disconnect());
        await lab.close();
        if(mesh)await mesh.destroy();
    }
}
run().catch(err=>{console.error(err);process.exitCode=1;});
