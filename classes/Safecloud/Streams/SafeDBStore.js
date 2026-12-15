// Secure Streams persistence port, based on the verified Turn 18 candidate.
// No SQL endpoint, no prototype hooks. The existing SecureStore remains the
// only mutation policy authority. Linux trusted-host pilot, not private Client DBs.
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const DB=require('../DB'),Durable=require('../DB/DurableFile'),WriterLock=require('../DB/WriterLock');
const P=require('../../../web/js/identity-protocol'),OCP=require('../../../web/js/ocp');
const tables=['meta','streams_stream','streams_access','streams_subscription','streams_message','streams_intent'];
const q=s=>'`'+s.replace(/`/g,'``')+'`';
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const key=(...v)=>JSON.stringify(v);
const axes=['readLevel','writeLevel','adminLevel'];
const isLevel=n=>Number.isInteger(n)&&n>=0&&n<=40;
const fail=message=>{throw Error(message)};
const canonical=P.canonical;
const json=s=>{const v=JSON.parse(s);if(canonical(v)!==s)fail('Noncanonical state or payload');return v};
const base=root=>path.join(path.resolve(root),'local','secure-streams-safedb-v1');
const legacy=root=>path.join(path.resolve(root),'local','secure-streams-v1');
const target=root=>path.join(base(root),'data');
const cutover=root=>path.join(legacy(root),'safedb-cutover.json');
const isActivated=root=>fs.existsSync(target(root))||fs.existsSync(cutover(root));
function acquire(root){if(process.platform!=='linux')fail('SafeDB Streams pilot requires Linux flock');Durable.mkdir(legacy(root));return WriterLock.acquire(legacy(root),{requireOS:true});}
function regular(file){const s=fs.lstatSync(file);if(!s.isFile()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o077))fail('Unsafe Streams file: '+file);}
function verifyClaim(raw,sub,fields,repair){
 const c=JSON.parse(raw);
 if(!P.exact(c,['ocp','iss','sub','nbf','exp','stm','sig'])||c.ocp!==1||c.sub!==sub||!P.exact(c.stm,fields)||!Number.isSafeInteger(c.nbf)||!Number.isSafeInteger(c.exp)||c.exp<=c.nbf||c.exp-c.nbf>300||!P.hex(c.sig,128)||!/^data:key\/ed25519;hex,[a-f0-9]{64}$/.test(c.iss))fail('Invalid historical claim');
 if(!P.hex(c.stm.sessionId,64)||!P.hex(c.stm.nonce,64)||typeof c.stm.audience!=='string'||!c.stm.audience||!P.user(c.stm.byUserId)||!P.resource(c.stm.publisherId,c.stm.streamName))fail('Invalid historical claim binding');
 const k=crypto.createPublicKey({key:Buffer.from('302a300506032b6570032100'+c.iss.slice(-64),'hex'),format:'der',type:'spki'});
 const verify=x=>crypto.verify(null,Buffer.from(sha(OCP.canonicalize(x)),'hex'),k,Buffer.from(c.sig,'hex'));
 if(verify(c))return raw;
 if(repair&&canonical(c)===raw){const ordered={...c,stm:Object.fromEntries(fields.map(f=>[f,c.stm[f]]))};if(verify(ordered))return JSON.stringify(ordered);}
 fail('Historical OCP signature not reconstructible');
}
// SQLite declares references. The SafeDB adapter enforces the same relations
// in validate() inside its commit. General SQL foreign keys are unsupported.
function schemaSpec(schema){const s=new DatabaseSync(':memory:');try{s.exec(schema);const specs={};for(const t of tables){const info=s.prepare('PRAGMA table_info('+t+')').all();const pk=info.filter(c=>c.pk).sort((a,b)=>a.pk-b.pk).map(c=>c.name);const unique=s.prepare('PRAGMA index_list('+t+')').all().filter(i=>i.unique&&i.origin!=='pk').map(i=>s.prepare('PRAGMA index_info('+q(i.name)+')').all().map(c=>c.name));const fks=s.prepare('PRAGMA foreign_key_list('+t+')').all();const foreign=[...new Set(fks.map(f=>f.id))].map(id=>{const f=fks.filter(x=>x.id===id).sort((a,b)=>a.seq-b.seq);return {columns:f.map(x=>x.from),table:f[0].table,refs:f.map(x=>x.to)}});const defs=info.map(c=>q(c.name)+' '+c.type+(c.notnull?' NOT NULL':'')+(c.dflt_value!==null?' DEFAULT '+c.dflt_value:''));const ddl='CREATE TABLE '+q(t)+' ('+[...defs,'PRIMARY KEY ('+pk.map(q).join(',')+')',...unique.map(u=>'UNIQUE ('+u.map(q).join(',')+')')].join(',')+')';specs[t]={info,pk,unique,foreign,ddl};}return {specs,sqliteSchema:s.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all()};}finally{s.close()}}

function factory(schema){
 const {specs,sqliteSchema}=schemaSpec(schema);
 const all=(d,t)=>d.prepare('SELECT * FROM '+t).all();
 function validate(rows,{repairLegacy=false,repairs=[]}={}){
  const byTable={};for(const t of tables){const spec=specs[t],list=rows[t];if(!Array.isArray(list))fail('Missing table');const seen=new Set();byTable[t]=new Map();for(const r of list){if(Object.keys(r).length!==spec.info.length)fail('Unexpected row shape');for(const c of spec.info){const v=r[c.name];if(c.type==='TEXT'?typeof v!=='string':!Number.isSafeInteger(v))fail('Invalid column value: '+t+'.'+c.name)}const id=key(...spec.pk.map(k=>r[k]));if(seen.has(id))fail('Duplicate primary key');seen.add(id);byTable[t].set(id,r);}}
  if(rows.meta.length!==2||byTable.meta.get(key('schema'))?.value!=='secure-streams-v1')fail('Invalid metadata');
  const privateKey=crypto.createPrivateKey({key:Buffer.from(byTable.meta.get(key('signingKey'))?.value||'','hex'),format:'der',type:'pkcs8'});if(privateKey.asymmetricKeyType!=='ed25519')fail('Invalid signing key');const publicKey=crypto.createPublicKey(privateKey);
  const streams=byTable.streams_stream;if(streams.size>256||rows.streams_intent.length>8192)fail('Pilot capacity');
  for(const t of tables)for(const r of rows[t])for(const fk of specs[t].foreign)if(!byTable[fk.table].has(key(...fk.columns.map(c=>r[c]))))fail('Orphan '+t);
  const journals=new Map(),messages=new Map();
  for(const r of rows.streams_intent){const s=streams.get(key(r.publisherId,r.streamName));if(!s)fail('Orphan intent');const i=JSON.parse(r.intent),p=json(r.payload),g=JSON.parse(r.grant),a=json(r.authority),m=i.stm;if(!m||!P.resource(r.publisherId,r.streamName)||!P.user(m.byUserId)||m.publisherId!==r.publisherId||m.streamName!==r.streamName||m.sessionId!==r.sessionId||m.nonce!==r.nonce||m.payloadHash!==sha(canonical(p))||!['stream.create','stream.update','stream.access','stream.message','stream.subscribe','stream.unsubscribe'].includes(m.operation)||m.expectedVersion!==(r.version===1?null:r.version-1)||a.byUserId!==m.byUserId||a.owner!==(m.byUserId===r.publisherId)||a.previousVersion!==m.expectedVersion||!axes.every(k=>isLevel(a.levels?.[k])))fail('Invalid intent journal');const originalIntent=r.intent,originalGrant=r.grant;
  r.intent=verifyClaim(r.intent,'safecloud:identity:intent',P.intentFields,repairLegacy);
  if(g!==null){r.grant=verifyClaim(r.grant,'safecloud:identity:delegate',P.grantFields,repairLegacy);const a=g.stm;if(a.byUserId!==r.publisherId||a.delegateUserId!==m.byUserId||a.delegateSessionId!==m.sessionId||a.delegateKey!==i.iss.slice(-64)||a.audience!==m.audience||a.publisherId!==m.publisherId||a.streamName!==m.streamName||a.operation!==m.operation||g.exp<i.exp)fail('Historical grant mismatch');}
  if(originalIntent!==r.intent||originalGrant!==r.grant)repairs.push({publisherId:r.publisherId,streamName:r.streamName,version:r.version,intent:originalIntent!==r.intent,grant:originalGrant!==r.grant});
  const k=key(r.publisherId,r.streamName,r.version);if(journals.has(k))fail('Duplicate resource version');journals.set(k,{r,m,p,g,originalIntent,originalGrant});}
  for(const r of rows.streams_message){const j=journals.get(key(r.publisherId,r.streamName,r.version));if(!j||j.m.operation!=='stream.message'||j.m.byUserId!==r.byUserId||j.originalIntent!==r.intent||j.originalGrant!==r.grant||['type','content','instructions'].some(k=>j.p[k]!==r[k]))fail('Message journal mismatch');r.intent=j.r.intent;r.grant=j.r.grant;const {hash,sig,...fields}=r;fields.intent=JSON.parse(fields.intent);fields.grant=JSON.parse(fields.grant);if(hash!==sha('safecloud:streams:message:v1:'+canonical(fields))||!P.hex(sig,128)||!crypto.verify(null,Buffer.from(hash,'hex'),publicKey,Buffer.from(sig,'hex')))fail('Invalid message signature');const k=key(r.publisherId,r.streamName,r.version);if(messages.has(k))fail('Duplicate message version');messages.set(k,r);}
  for(const s of streams.values()){
   if(!P.resource(s.publisherId,s.name)||s.version<1||s.version>8192||s.messageCount<0||!axes.every(k=>isLevel(s[k]))||s.adminLevel!==0)fail('Invalid stream');json(s.attributes);
   function visit(n,trail,budget){if(trail.has(n)||trail.size>=8||++budget.n>64)fail('Invalid inheritance graph');const x=streams.get(key(s.publisherId,n));if(!x)fail('Missing inherited stream');const links=json(x.inheritAccess);if(!Array.isArray(links)||links.length>4)fail('Invalid inheritance');const seen=new Set();for(const e of links){if(!Array.isArray(e)||e.length!==3||e[0]!==s.publisherId||!P.stream(e[1])||!Array.isArray(e[2])||e[2].length!==3||!e[2].every(isLevel)||seen.has(e[1]))fail('Invalid inheritance');seen.add(e[1]);visit(e[1],new Set(trail).add(n),budget)}}visit(s.name,new Set(),{n:0});
   let content,policy,ordinal=0,prev='',acl=new Map(),subs=new Set();
   for(let v=1;v<=s.version;v++){const k=key(s.publisherId,s.name,v),j=journals.get(k);if(!j)fail('Missing intent version');const {m,p}=j;if(v===1){if(m.operation!=='stream.create'||m.byUserId!==s.publisherId)fail('Missing creation');content={type:p.type,title:p.title,content:p.content,attributes:canonical(p.attributes)};policy={...Object.fromEntries(axes.map(k=>[k,p[k]])),inheritAccess:canonical(p.inheritAccess)};}else if(m.operation==='stream.create')fail('Repeated creation');else if(m.operation==='stream.update'){if(Object.hasOwn(p,'title'))Object.assign(content,{title:p.title,content:p.content,attributes:canonical(p.attributes)});else policy={...Object.fromEntries(axes.map(k=>[k,p[k]])),inheritAccess:canonical(p.inheritAccess)};}else if(m.operation==='stream.access'){if(p.remove)acl.delete(p.ofUserId);else acl.set(p.ofUserId,{publisherId:s.publisherId,streamName:s.name,ofUserId:p.ofUserId,...Object.fromEntries(axes.map(k=>[k,p[k]])),grantedByUserId:m.byUserId});}else if(m.operation==='stream.subscribe')subs.add(m.byUserId);else if(m.operation==='stream.unsubscribe')subs.delete(m.byUserId);else if(m.operation==='stream.message'){const msg=messages.get(k);if(!msg||msg.ordinal!==++ordinal||msg.prev_hash!==prev)fail('Broken message chain');prev=msg.hash;messages.delete(k);}journals.delete(k);}
   if(ordinal!==s.messageCount||Object.entries({...content,...policy}).some(([k,v])=>s[k]!==v))fail('Stream state differs from journal');
   const actualACL=rows.streams_access.filter(r=>r.publisherId===s.publisherId&&r.streamName===s.name);if(actualACL.length!==acl.size||actualACL.some(r=>!P.user(r.ofUserId)||!axes.every(k=>isLevel(r[k]))||!acl.has(r.ofUserId)||canonical(r)!==canonical(acl.get(r.ofUserId))))fail('ACL differs from journal');
   const actualSubs=rows.streams_subscription.filter(r=>r.publisherId===s.publisherId&&r.streamName===s.name);if(actualSubs.length!==subs.size||actualSubs.some(r=>!subs.has(r.ofUserId)))fail('Subscriptions differ from journal');
  }
  if(journals.size||messages.size)fail('Unreferenced history');return true;
 }
 function rows(d){return Object.fromEntries(tables.map(t=>[t,all(d,t)]))}
 function snapshot(r){return Object.fromEntries(tables.map(t=>[t,r[t].map(canonical).sort()]))}
 function checkCatalog(d){const c=d._catalog;if(c.listTables().sort().join(',')!==tables.slice().sort().join(','))fail('Invalid catalog tables');for(const t of tables){const a=c.getTable(t),s=specs[t];if(a.primaryKey.join(',')!==s.pk.join(',')||a.columns.length!==s.info.length||a.columns.some((x,i)=>x.name!==s.info[i].name||x.type.toUpperCase()!==s.info[i].type||x.active===false))fail('Invalid catalog schema');const u=a.constraints.filter(x=>x.type==='unique').map(x=>x.columns.join(',')).sort();if(u.join('|')!==s.unique.map(x=>x.join(',')).sort().join('|'))fail('Invalid unique constraints');if(c.getTableIndexes(t).length)fail('Unexpected secondary index');}}

 function rawOpen(p){const st=fs.lstatSync(p);if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o077))fail('Unsafe SafeDB directory');regular(path.join(p,'catalog.json'));regular(path.join(p,'wal.ndjson'));const d=new DB(p,{requireOSWriterLock:true});try{checkCatalog(d);validate(rows(d));return d;}catch(e){d.close();throw e;}}
 function provision(root,migrate){
  const release=acquire(root);let stage,d;
  try {
   const dest=target(root),source=path.join(legacy(root),'streams.sqlite');
   if(isActivated(root))fail('SafeDB store already provisioned');
   if(!migrate&&fs.existsSync(source))fail('Legacy SQLite exists; explicit offline migration required');
   let r,repairs=[];
   if(migrate){
    regular(source);const s=new DatabaseSync(source,{readOnly:true});
    try{s.exec('BEGIN');if(s.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||s.prepare('PRAGMA foreign_key_check').all().length)fail('Invalid SQLite database');
     assert.deepEqual(s.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all(),sqliteSchema,'Unexpected SQLite schema');
     for(const t of tables){const max=t==='meta'?2:t==='streams_stream'?256:8192;if(s.prepare('SELECT count(*) AS n FROM '+t).get().n>max)fail('Legacy pilot capacity exceeded');}
     r=Object.fromEntries(tables.map(t=>[t,s.prepare('SELECT * FROM '+t).all()]));validate(r,{repairLegacy:true,repairs});s.exec('COMMIT');
    }finally{s.close();}
   }else{r=Object.fromEntries(tables.map(t=>[t,[]]));r.meta=[{name:'signingKey',value:crypto.generateKeyPairSync('ed25519').privateKey.export({format:'der',type:'pkcs8'}).toString('hex')},{name:'schema',value:'secure-streams-v1'}];}
   validate(r);Durable.mkdir(base(root));stage=fs.mkdtempSync(path.join(base(root),'stage-'));d=new DB(stage,{requireOSWriterLock:true});
   d.exec(tables.map(t=>specs[t].ddl).join(';'));
   d.transaction(()=>{for(const t of tables)for(const row of r[t]){const cols=specs[t].info.map(c=>c.name);d.prepare('INSERT INTO '+t+' ('+cols.map(q).join(',')+') VALUES ('+cols.map(()=>'?').join(',')+')').run(...cols.map(k=>row[k]));}})();
   checkCatalog(d);assert.deepEqual(snapshot(rows(d)),snapshot(r));d.close();d=null;
   d=rawOpen(stage);assert.deepEqual(snapshot(rows(d)),snapshot(r));d.close();d=null;
   const report={format:'secure-streams-safedb-v1',source:migrate?'sqlite-v1':'new',initialDigest:sha(JSON.stringify(snapshot(r))),rows:Object.fromEntries(tables.map(t=>[t,r[t].length])),repairs};
   Durable.atomic(path.join(stage,'activation.json'),JSON.stringify(report));fs.renameSync(stage,dest);stage=null;Durable.syncDir(base(root));Durable.atomic(cutover(root),JSON.stringify({format:report.format,initialDigest:report.initialDigest}));return report;
  }finally{try{if(d)d.close();}finally{try{if(stage)fs.rmSync(stage,{recursive:true,force:true});}finally{release();}}}
 }
 function open(root){
  const p=target(root),marker=path.join(p,'activation.json');regular(marker);const m=JSON.parse(fs.readFileSync(marker,'utf8'));
  if(m.format!=='secure-streams-safedb-v1'||!P.hex(m.initialDigest,64)||!['sqlite-v1','new'].includes(m.source))fail('Invalid activation marker');
  let d=rawOpen(p),tx=false,closed=false,poison=false;
  const check=()=>{if(closed||poison)fail('Secure Streams store unavailable')};
  const get=(s,...a)=>d.prepare(s).get(...a),run=(s,...a)=>d.prepare(s).run(...a);
  const aclUpsert='INSERT INTO streams_access VALUES (?,?,?,?,?,?,?) ON CONFLICT(publisherId,streamName,ofUserId) DO UPDATE SET readLevel=excluded.readLevel,writeLevel=excluded.writeLevel,adminLevel=excluded.adminLevel,grantedByUserId=excluded.grantedByUserId';
  function exec(sql){
   if(sql==='ROLLBACK'&&poison)return;check();
   if(sql==='BEGIN IMMEDIATE'){if(tx)fail('Nested transaction');d.exec('BEGIN IMMEDIATE');tx=true;return;}
   if(sql==='ROLLBACK'){if(tx){d.exec('ROLLBACK');tx=false;}return;}
   if(sql==='COMMIT'){if(!tx)fail('No transaction');validate(rows(d));try{d.exec('COMMIT');tx=false;}catch(e){poison=true;tx=false;throw e;}return;}
   fail('Unsupported adapter command');
  }
  function prepare(sql){check();return {
   get(...a){check();if(!/^SELECT\b/.test(sql))fail('Not a read');return get(sql,...a)},
   all(...a){check();if(!/^SELECT\b/.test(sql))fail('Not a read');return d.prepare(sql).all(...a)},
   run(...a){check();if(!tx)fail('Write outside transaction');
    if(sql===aclUpsert){const [p,n,u,r,w,ad,by]=a;if(!get('SELECT 1 FROM streams_stream WHERE publisherId=? AND name=?',p,n))fail('Missing ACL parent');if(get('SELECT 1 FROM streams_access WHERE publisherId=? AND streamName=? AND ofUserId=?',p,n,u))return run('UPDATE streams_access SET readLevel=?,writeLevel=?,adminLevel=?,grantedByUserId=? WHERE publisherId=? AND streamName=? AND ofUserId=?',r,w,ad,by,p,n,u);return run('INSERT INTO streams_access VALUES (?,?,?,?,?,?,?)',...a);}
    if(sql==='INSERT OR IGNORE INTO streams_subscription VALUES (?,?,?)'){if(!get('SELECT 1 FROM streams_stream WHERE publisherId=? AND name=?',a[0],a[1]))fail('Missing subscription parent');if(get('SELECT 1 FROM streams_subscription WHERE publisherId=? AND streamName=? AND ofUserId=?',...a))return {changes:0};return run('INSERT INTO streams_subscription VALUES (?,?,?)',...a);}
    if(!/^(INSERT INTO|UPDATE|DELETE FROM) streams_(stream|access|subscription|message|intent)\b/.test(sql))fail('Unsupported adapter write');return run(sql,...a);
   }
  };}
  return {prepare,exec,close(){if(closed)return;closed=true;d.close();}};
 }
 return {initialize:root=>provision(root,false),migrate:root=>provision(root,true),open,validate};
}
module.exports={factory,acquire,target,isActivated};
