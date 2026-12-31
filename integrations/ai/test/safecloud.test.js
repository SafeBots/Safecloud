'use strict';
// Real encrypted archives, and a real Jet from this repository.
const assert=require('node:assert/strict'),{test,after}=require('node:test');
const crypto=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js'),{InMemoryTransport}=require('@modelcontextprotocol/sdk/inMemory.js'),{StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
const {Vault}=require('../vault'),{create}=require('../server'),{cluster}=require('../../../tests/support/cluster.cjs');
const A=require('../../../web/archive/codec'),N=require('../../../web/archive/network');

const jets=cluster('sc-ai-');after(()=>jets.close());
const person=async(more={})=>{
    const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'home-'))),vault=new Vault({home,...more}),c=new Client({name:'t',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair();
    await create(vault).connect(a);await c.connect(b);after(()=>{fs.rmSync(home,{recursive:true,force:true});});
    const put=(p,d)=>{const f=path.join(home,p);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,d);return f;};
    return {home,vault,client:c,put,call:async(name,args={})=>{const r=await c.callTool({name,arguments:args}),t=r.content[0].text;return r.isError?{failed:t}:JSON.parse(t);}};
};

test('files and folders come back exactly, and only encrypted data is kept',async()=>{
    const p=await person(),video=crypto.randomBytes(5*1024**2+7);p.put('Movies/holiday.mp4',video);p.put('Trip/a/plan.txt','Meet at the pier');p.put('Trip/empty.txt','');p.put('Trip/.secret','no');
    const s=await p.call('save',{name:'Summer: 2026/trip',paths:['~/Movies/holiday.mp4','Trip'],texts:[{path:'poem.md',content:'Café 😀'}]});
    assert.equal(s.saved,'Summer 2026 trip');assert.equal(s.files,4);assert.match(s.recovery_words,/recovery-words\.txt$/);
    const raw=fs.readFileSync(s.file);for(const t of ['Meet at the pier','plan.txt','holiday','Café'])assert.ok(!raw.includes(t),t);
    assert.deepEqual((await p.call('look_inside',{name:'summer 2026 TRIP'})).files.map(f=>f.path).sort(),['Trip/a/plan.txt','Trip/empty.txt','holiday.mp4','poem.md']);
    const g=await p.call('get_back',{name:s.saved});assert.ok(fs.readFileSync(path.join(g.folder,'holiday.mp4')).equals(video));assert.equal(fs.readFileSync(path.join(g.folder,'poem.md'),'utf8'),'Café 😀');assert.equal(fs.readFileSync(path.join(g.folder,'Trip/empty.txt'),'utf8'),'');
    const one=await p.call('get_back',{name:s.saved,only:['Trip/a']});assert.equal(one.files,1);assert.notEqual(one.folder,g.folder,'never into a folder that is already there');
    assert.equal((await p.call('save',{name:s.saved,texts:[{path:'x.txt',content:'2'}]})).saved,'Summer 2026 trip (2)','never replaces a save');
});

test('the recovery words stay private, are made once, and open saves in the Safecloud app',async()=>{
    const p=await person(),said=[];const say=async(...a)=>{const r=await p.call(...a);said.push(JSON.stringify(r));return r;};
    const s=await say('save',{name:'One',texts:[{path:'a.txt',content:'hi'}]}),w=await p.vault.words();await say('save',{name:'Two',texts:[{path:'a.txt',content:'hi'}]});await say('my_saves');
    assert.equal(await p.vault.words(),w);assert.equal(w.split(' ').length,7);assert.ok(!said.join().includes(w));
    if(process.platform!=='win32'){assert.equal(fs.statSync(p.vault.wordsFile).mode&0o777,0o600);assert.equal(fs.statSync(s.file).mode&0o777,0o600);}
    const {opened}=await A.open(A.asSource(await fs.openAsBlob(s.file)),w);assert.equal(opened[0].label,'One');
    fs.writeFileSync(p.vault.wordsFile,'oops');assert.match((await p.call('look_inside',{name:'One'})).failed,/have been changed/);
});

test('it won\'t touch keys, settings or anything outside the home folder',async()=>{
    const p=await person();p.put('.ssh/config','x');p.put('Library/Cookies','x');p.put('Desktop/id_ed25519','x');p.put('ok/server.pem','x');p.put('ok/fine.txt','x');fs.symlinkSync('/etc',path.join(p.home,'etc'));fs.symlinkSync('/etc/passwd',path.join(p.home,'ok/link'));
    for(const x of ['~/.ssh','~/.ssh/config','Library/Cookies','Desktop/id_ed25519','etc/passwd','/etc/passwd','~','../..','nowhere.txt','Safecloud'])assert.ok((await p.call('save',{name:'x',paths:[x]})).failed,x);
    const s=await p.call('save',{name:'ok',paths:['ok']});assert.deepEqual((await p.call('look_inside',{name:'ok'})).files.map(f=>f.path),['ok/fine.txt'],JSON.stringify(s));
    for(const bad of ['../x.txt','a/../../x','/etc/x/..'])assert.ok((await p.call('save',{name:'x',texts:[{path:bad,content:'1'}]})).failed,bad);
    assert.match((await p.call('get_back',{name:'../ok'})).failed,/no save called/);assert.match((await p.call('save',{name:'...',texts:[{path:'a',content:'1'}]})).failed,/Give it a name/);assert.match((await p.call('save',{name:'e'})).failed,/no files/);
});

test('sharing sends only encrypted data, with separate words, and says when it ends',async()=>{
    const j=await jets.create('Jet');await jets.start(j);const jet=j.url.replace('127.0.0.1','localhost'),p=await person({jet}),video=crypto.randomBytes(3*1024**2);p.put('v.mp4',video);await p.call('save',{name:'Clip',paths:['v.mp4'],texts:[{path:'private.txt',content:'not this'}]});
    const sent=[],real=globalThis.fetch;globalThis.fetch=(u,o)=>{sent.push(String(o?.body));return real(u,o);};let r;try{r=await p.call('share',{name:'Clip',only:['v.mp4']});}finally{globalThis.fetch=real;}
    assert.ok(r.link_file,JSON.stringify(r));const how=fs.readFileSync(r.how_to_open,'utf8'),pass=/password:\n\n(.+)\n/.exec(how)[1],mine=await p.vault.words();
    assert.notEqual(pass,mine);for(const t of [pass,mine,'v.mp4','Clip'])assert.ok(!sent.join().includes(t)&&!(JSON.stringify(r).includes(pass)),t);assert.ok(!how.includes(mine));
    assert.ok(new Date(r.until)>new Date()&&new Date(r.until)<Date.now()+2*3600e3);
    const link=JSON.parse(fs.readFileSync(r.link_file,'utf8')),{opened}=await A.open(await N.source(N.connection(jet),link),pass),files=opened[0].entries.filter(e=>e.kind==='file');assert.deepEqual(files.map(f=>f.path),['v.mp4']);
    const h=crypto.createHash('sha256');for(let at=0;at<files[0].size;at+=A.CHUNK)h.update(await files[0].read(at,Math.min(A.CHUNK,files[0].size-at)));assert.equal(h.digest('hex'),crypto.createHash('sha256').update(video).digest('hex'));
    p.put('big.bin',Buffer.alloc(140*1024**2));await p.call('save',{name:'Big',paths:['big.bin']});assert.match((await p.call('share',{name:'Big'})).failed,/too big to share for free/);
    await jets.stop(j.process);assert.match((await p.call('share',{name:'Clip'})).failed,/Could not reach this Jet/);
    assert.match((await (await person()).call('share',{name:'Clip'})).failed,/needs the address of a Jet/);
});

test('long jobs carry on and report progress, and a damaged save says so',async()=>{
    const p=await person();let go;const slow=p.vault.run('save','film',pr=>{pr(.4);return new Promise(r=>{go=r;});},20);assert.equal((await slow).percent,40);assert.equal((await p.call('my_saves')).in_progress[0].state,'working');
    await assert.rejects(p.vault.run('save','film',async()=>1),/already being done/);go({saved:'film'});await new Promise(r=>setTimeout(r,5));assert.equal((await p.call('my_saves')).in_progress[0].state,'done');assert.equal((await p.call('my_saves')).in_progress,undefined);
    const s=await p.call('save',{name:'d',texts:[{path:'a.txt',content:'hello'}]}),whole=fs.readFileSync(s.file),start=whole.indexOf('─\n')+4;
    for(let at=start;at<start+33;at+=8){const b=Buffer.from(whole);b[at]^=1;fs.writeFileSync(s.file,b);const r=await p.call('get_back',{name:'d'});assert.ok(r.failed&&!/at \w+ \(/.test(r.failed),at+JSON.stringify(r));}
    fs.writeFileSync(s.file,whole.subarray(0,whole.length-50));assert.ok((await p.call('look_inside',{name:'d'})).failed);
});

test('the packed extension starts by itself',{skip:!fs.existsSync(path.join(__dirname,'../dist/safecloud/server.js'))},async()=>{
    const home=fs.mkdtempSync(path.join(os.tmpdir(),'home-')),dir=fs.mkdtempSync(path.join(os.tmpdir(),'ext-'));fs.copyFileSync(path.join(__dirname,'../dist/safecloud/server.js'),path.join(dir,'server.js'));
    const c=new Client({name:'t',version:'1'});await c.connect(new StdioClientTransport({command:process.execPath,args:[path.join(dir,'server.js')],env:{HOME:home,USERPROFILE:home,PATH:process.env.PATH,SAFECLOUD_JET:'',SAFECLOUD_FOLDER:'${user_config.folder}'}}));
    assert.equal((await c.listTools()).tools.length,5);const r=await c.callTool({name:'save',arguments:{name:'hi',texts:[{path:'a.txt',content:'1'}]}});assert.ok(!r.isError,r.content[0].text);await c.close();
});
