'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const crypto=require('node:crypto'),https=require('node:https'),fs=require('node:fs'),path=require('node:path');
const {once}=require('node:events');
const certificate=require('../support/tls.cjs');
const S=require('../../classes/Safecloud/DB/Signed');
const Wrap=require('../../classes/Safecloud/Keys/SafeBoxDelegate');
const Store=require('../../classes/Safecloud/Attestation/TrustStore');
const Trust=require('../../classes/Safecloud/Activities/Trust');
const Policy=require('../../classes/Safecloud/Activities/Policy');
const V=require('../../classes/Safecloud/Activities/Values');
const {key,spec,counter}=require('./fixture.cjs');
const tls=certificate();
async function provider(t,attested=false) {
    const signer=key(),issuer=S.publicKey(signer);
    const policy=spec(counter(),key(),'one',{role:'client',visibility:'private',
        trust:attested?'attested':'operator',environment:attested?'safebox':'server'});
    const tlsKey=Trust.spki(tls.cert);
    const pin={version:0,root:V.cid('first')},current=()=>({...pin});
    const session={pin};
    const server=https.createServer(tls,async(req,res)=>{
        try {
            assert.equal(req.method,'POST');assert.equal(req.url,Trust.route);
            const chunks=[];for await(const chunk of req)chunks.push(chunk);
            const challenge=JSON.parse(Buffer.concat(chunks));
            const ecdh=crypto.createECDH('prime256v1'),box=ecdh.generateKeys('hex');
            const reply=Trust.responseData({socket:req.socket,challenge,policy,signer,box,current,endpoint,tlsKey});
            const response={statement:reply.statement,evidence:session.evidence??null};
            session.last={response,ecdh,challenge,reply};
            res.writeHead(200,{'Content-Type':'application/json'});
            res.end(JSON.stringify(session.replace?.(response)??response));
        } catch {res.writeHead(403);res.end();}
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    const endpoint='https://127.0.0.1:'+server.address().port;
    session.options={policy,issuer,endpoint,tlsKey,certificate:tls.cert,current};
    return session;
}
test('TLS exporter, explicit operator, checkpoint, one-shot ECDH key release and replay rejection',async t=>{
    const s=await provider(t),{policy,issuer}=s.options;
    const handle=await Trust.connect(s.options);
    const {ecdh,response,reply}=s.last;
    assert.equal(handle.profile,'operator');
    assert.equal(Policy.audience(Policy.admit(policy,issuer)),handle.audience);
    assert.throws(()=>Trust.requireAttested(handle,policy,issuer));
    const secret=crypto.randomBytes(32);
    assert.throws(()=>Trust.release({...handle},policy,issuer,secret));
    assert.throws(()=>Trust.release(handle,{...policy,activity:'two'},issuer,secret));
    const delegation=Trust.release(handle,policy,issuer,secret);
    const unsealed=Wrap.verify(delegation.delegation,ecdh);
    assert.deepEqual(unsealed.key,secret);
    assert.equal(unsealed.scope,'sha256:'+reply.userData.toString('hex'));
    assert.ok(Date.parse(unsealed.expiry)<=handle.expires);
    assert.throws(()=>Trust.release(handle,policy,issuer,secret));
    s.replace=()=>response;
    await assert.rejects(Trust.connect(s.options),/stale/);
    delete s.replace;
    const other=await Trust.connect(s.options);
    s.pin.version++;
    assert.throws(()=>Trust.release(other,policy,issuer,secret));
    const third=await Trust.connect(s.options);
    Trust.close(third);
    assert.throws(()=>Trust.release(third,policy,issuer,secret));
    await assert.rejects(Trust.connect({...s.options,tlsKey:V.cid('unapproved')}),/TLS key mismatch/);
    await assert.rejects(Trust.connect({...s.options,current:()=>({version:0,root:s.pin.root})}));
    await assert.rejects(Trust.connect({...s.options,endpoint:s.options.endpoint+'/path'}));
    await assert.rejects(Trust.connect({...s.options,policy:{...policy,trust:'attested'}}));
});
test('Nitro profile refuses signed operator assertion alone, test fixture and mock session',async t=>{
    const s=await provider(t,true),{policy,issuer}=s.options;
    assert.equal(V.cid(Store.nitroRoot()),'sha256:641a0321a3e244efe456463195d606317ed7cdcc3c1756e09893f3c68f79bb5b');
    await assert.rejects(Trust.connect(s.options),/Hardware attestation required/);
    s.evidence=fs.readFileSync(path.join(__dirname,'../fixtures/nitro/doc.bin')).toString('base64');
    await assert.rejects(Trust.connect(s.options));
    assert.throws(()=>Policy.admit(policy,issuer,{attested:true,verified:true,evidence:s.evidence}));
    assert.throws(()=>Trust.release({attested:true},policy,issuer,crypto.randomBytes(32)));
    const {reply,challenge}=s.last;
    assert.equal(reply.nonce.toString('hex'),challenge.nonce);
    assert.equal(reply.publicKey.toString('hex'),reply.statement.stm.box);
    assert.equal(reply.userData.toString('hex'),reply.statement.stm.binding.slice(7));
});
