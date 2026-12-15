'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const D=require('../../classes/Safecloud/JetDashboard'),Sites=require('../../classes/Safecloud/JetDomains');
const Protocol=require('../../classes/Safecloud/Registration/Protocol');
const temp=t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-controls-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    return path.join(dir,'app.json');
};
const credential=()=>({id:crypto.randomBytes(64).toString('base64url'),publicKeySpki:crypto.generateKeyPairSync('ec',
    {namedCurve:'prime256v1'}).publicKey.export({format:'der',type:'spki'}).toString('hex')});

test('fresh Jet, private network, persistent preference and explicit startup flags',t=>{
    const cfg=temp(t);
    assert.equal(D.policy({}, {},cfg).mode,'public');
    assert.equal(D.policy({network:{mode:'private'}},{},cfg).mode,'private');
    assert.equal(D.policy({ui:{mode:'local'}},{},cfg).mode,'private');
    const read=D.policy({}, {},cfg);
    read.set('private');
    assert.equal(D.policy({}, {},cfg).mode,'private');
    const forced=D.policy({ui:{dashboard:'private'}},D.flags(['--dashboard=public','--manage']),cfg);
    assert(forced.public);
    assert.throws(()=>forced.set('private'),/startup/);
    assert.equal(D.policy({}, {},cfg).mode,'private');
    assert.equal(D.flags(['--private']).dashboard,'private');
    for(const input of [['--dashboard'],['--dashboard=all'],['--private','--dashboard','public'],['--manage=false']])
        assert.throws(()=>D.flags(input));
    fs.writeFileSync(path.join(path.dirname(cfg),'jet-dashboard.json'),'{"version":1,"dashboard":"unknown"}');
    assert.throws(()=>D.policy({}, {},cfg));
});
test('automatic naming requires explicit public profile and registrar pin, with opt out',()=>{
    const cfg={network:{mode:'public'},jetRegistration:{registrarKey:'a'.repeat(64),registrarUrl:'https://example.org'}};
    assert(Protocol.managed(cfg));
    assert(!Protocol.managed({...cfg,jetRegistration:{registrarUrl:'https://example.org'}}));
    assert(!Protocol.managed({...cfg,network:{mode:'private'}}));
    assert(!Protocol.managed({...cfg,network:{mode:'hybrid'}}));
    assert.throws(()=>D.policy(cfg,{dashboard:'private'}),/jetRegistration/);
    assert(!Protocol.managed({...cfg,jetRegistration:{...cfg.jetRegistration,enabled:false}}));
    assert(Protocol.managedHost('silver-otter-8f2c41a9d0-jet.safecloud.network'));
    assert(!Protocol.managedHost('silver-otter-8f2c41a9d0-jet.safecloud.tech'));
});
test('samples remain bounded and privacy changes reset counters, even across a clock change',t=>{
    let now=1800000000000, bytes=0;
    const policy=D.policy({}, {},temp(t));
    const view=D.monitor(()=>({bytesPushed:bytes,bytesServed:bytes,clients:3,activeAccounts:1,signing:true,
        online:true,version:'5',capacityBytes:42,storedBytes:14,requiresPayment:false,paymentsConfigured:false}),
        policy,()=>now);
    t.after(()=>view.close());
    for(let i=0;i<18000;i++) {now+=5000;bytes+=4096;view.sample();}
    for(const [range,[interval,max]] of Object.entries(D.ranges)) {
        const h=view.history(range);
        assert(h.points.length>=max && h.points.length<=max+1);
        assert(h.points[0].at>=now-interval*max);
        h.points.at(-1).clients=99;
        assert.equal(view.history(range).points.at(-1).clients,3);
    }
    view.change('private');
    assert.equal(view.history('5m'),null);
    assert.equal(view.current().clients,undefined);
    assert.equal(view.current(true).bytesPushed,0);
    bytes+=50;now+=5000;view.sample();
    assert.equal(view.current(true).bytesPushed,50);
    view.change('public');
    assert.equal(view.history('24h').points.length,1);
    assert.equal(view.current().bytesPushed,0);
    now-=15000;bytes+=10;view.sample();
    assert.equal(view.history('5m').points[0].bytesServed,10);
});
test('active storage clients and browser Drops are distinct, disconnected and malformed counters are bounded',()=>{
    const socket={connected:true};
    const jets={drops:{one:{socket,storage:{GB:1},used:9e9},two:{socket,offlineSince:1},three:{socket,_local:true}}};
    const snapshot=D.measure({jets,sockets:()=>new Map([[1,socket],[2,{}],[3,{connected:false}]]),
        accounts:()=>4},{bytesPushed:Infinity,bytesServed:-8},1000);
    assert.deepEqual([snapshot.clients,snapshot.drops,snapshot.activeAccounts,snapshot.capacityBytes,snapshot.storedBytes,
        snapshot.bytesPushed,snapshot.bytesServed],[1,1,4,2**30,2**30,0,0]);
});
test('local owner enrollment persists only exact sites, revisions, and independent ES256 public keys',t=>{
    const cfg=temp(t);
    assert.equal(Sites.create({},cfg),null);
    const api=Sites.create({},cfg,true),origin='https://jet-one.example.test',record={origin,...credential()};
    const initial=api.info();
    const update=(p,caller)=>api.change({origin,revision:api.info().revision,...p},caller);
    for(const invalid of ['http://example.test','https://admin.example.test/user','https://admin.example.test/',
        'https://*.example.test','https://Jet.example.test','https://127.0.0.1','https://user@jet.example.test'])
        assert.throws(()=>update({action:'add',origin:invalid}));
    update({action:'add'});
    assert.equal(api.byHost('jet-one.example.test').credentials.length,0);
    assert.deepEqual(api.addresses(),[]);
    assert.throws(()=>api.change({action:'remove',origin,revision:initial.revision}),/Refresh/);
    update({action:'approve',record});
    assert.throws(()=>update({action:'approve',record}));
    assert(!JSON.stringify(api.info()).includes(record.id));
    update({action:'advertise',advertise:true});
    assert.deepEqual(api.addresses(),[origin]);
    const reboot=Sites.create({},cfg);
    assert.deepEqual(reboot.info(),api.info());
    const key=reboot.info().sites[0].keys[0];
    assert.throws(()=>update({action:'revoke',key},{origin,key}));
    update({action:'revoke',key});
    assert.deepEqual(api.byHost('jet-one.example.test').credentials,[]);
    update({action:'remove'});
    assert.equal(Sites.create({},cfg).info().sites.length,0);
    const pinned=Sites.create({path:initial.path,sites:[{origin,credentials:[credential()]}]},cfg);
    assert.throws(()=>pinned.change({revision:pinned.info().revision,action:'remove',origin}),/configuration/);
});
