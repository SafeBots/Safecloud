'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const os=require('node:os'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const group=require('../../classes/Safecloud/SwarmProfile');
const rawCID=require('../../classes/Safecloud/RawCID');
const O=require('../../classes/Safecloud/PeerObject');
const B=require('../../classes/Safecloud/NetworkBootstrap');
const telemetry=require('../../classes/Safecloud/NetworkStats');
const registration=require('../../classes/Safecloud/Registration/Protocol');

test('private discovery needs a private group, explicit bootstrap and different approved keys',t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-peers-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const cfg=path.join(dir,'app.json'),mode={mode:'private'},base={enabled:true,privateMesh:true,
        networkId:'private:lab',trustedPeers:[crypto.randomBytes(32).toString('hex')],
        bootstrap:[{host:'10.0.8.2',port:49737}],shareCiphertext:true};
    const read=(update={},extra={})=>group.resolve({network:mode,swarm:{...base,...update},...extra},cfg);
    assert.equal(group.resolve({},cfg),null);
    assert.equal(read({enabled:false}),null);
    assert.equal(read({privateMesh:false}),null);
    assert.equal(read({},{ui:{mode:'local'}}),null);
    assert.throws(()=>read(),/swarm-key/);
    const id=group.identity(cfg).publicKey.toString('hex');
    assert.equal(read().keyPair.publicKey.toString('hex'),id);
    assert.throws(()=>read({networkId:'safecloud:jet:v1'}),/separate/);
    assert.throws(()=>read({trustedPeers:[]}),/approved/);
    assert.throws(()=>read({trustedPeers:[id]}),/other/);
    assert.throws(()=>read({bootstrap:[]}),/nonempty/);
    for(const host of ['bootstrap.example.org','203.0.113.42','172.32.10.2'])
        assert.throws(()=>read({bootstrap:[{host,port:124}]}),/private IPv4/);
    assert.throws(()=>read({},{network:{mode:'public'}}),/requires/);
    assert.throws(()=>read({},{requireGrants:true}),/unpaid/);
    assert.throws(()=>read({},{requirePayment:true}),/unpaid/);
    assert.throws(()=>read({},{safebux:{perChunkWei:'1'}}),/unpaid/);
    for(const c of [{network:mode,swarm:base},{network:{mode:'public'},swarm:base}]) {
        const on={...c,jetRegistration:{enabled:true},networkStats:{enabled:true}};
        assert.equal(telemetry.enabled(on),false);
        assert.equal(registration.managed(on),false);
    }
});
test('public opt-in and alternative HTTP origins are independent of private discovery state',()=>{
    const seed=crypto.randomBytes(32).toString('hex');
    const publicJet=group.resolve({network:{mode:'public'},swarm:{enabled:true,seed}});
    assert.equal(publicJet.networkId,'safecloud:jet:v1');
    assert(!publicJet.privateMesh&&!publicJet.shareCiphertext);
    const urls=['https://studio.example.org','https://alternate.example.net:4443'];
    B.init({mode:'public'});
    const other=B.serialize();
    B.init({mode:'private',privateJetUrls:urls,networkId:'private:studio'});
    B.restore(other);B.cacheJet({url:'https://unrelated.example.org'});
    B.updateDirectory([{url:'https://another.example.org'}]);
    assert.deepEqual(B.getJetList().map(j=>j.url),urls);
    assert.equal(B.stats().directoryCount,0);
    assert.equal(B.stats().bootstrapCount,2);
    assert.equal(B.embedUrl('a/b'),urls[0]+'/player/a%2Fb');
    assert.throws(()=>B.init({mode:'private',privateJetUrls:['http://studio.example.org']}),/HTTPS/);
    assert.throws(()=>B.init({mode:'private',privateJetUrls:urls.concat(urls[0])}),/distinct/);
    B.init({mode:'private'});
    assert.throws(()=>B.getJetList(),/requires/);
    assert.throws(()=>B.embedUrl('a'),/private player/);
    B.init({});
});
test('free raw ciphertext has to match its address, sharing choice and exact group',()=>{
    const ct=crypto.randomBytes(164),mac=crypto.randomBytes(16);
    const cid=rawCID(crypto.createHash('sha256').update(ct).update(mac).digest());
    const item={cid,ciphertext:ct.toString('base64'),tag:mac.toString('base64'),iv:crypto.randomBytes(12).toString('base64')};
    const link=['track','data'],p={shareWithPeers:true,rootCid:cid,chunks:[item]};
    assert.deepEqual(O.verified(cid,{...item,extra:123}),item);
    assert(O.offer(p,link));
    assert(!O.offer(p,['track','db']));
    for(const change of [{grants:[{}]},{payments:[{}]},{publisherId:'studio'},{shareWithPeers:false},
        {treeN:4},{chunks:[item,item]},{chunkOffset:2},{chunks:[{...item,tag:item.iv}]}])
        assert(!O.offer({...p,...change},link));
    const index={[cid]:{'track/data':[cid],_peerNetwork:'private:lab'}};
    assert(O.published(index,cid,'private:lab'));
    assert(!O.published(index,cid,'safecloud:jet:v1'));
    index[cid]._metaCid=cid;
    assert(!O.published(index,cid,'private:lab'));
});
