'use strict';
// A small, local, path-style S3 profile for trusted Client applications.
// It is independent of the optional S3 *backend* used for opaque Drop data.
// No public listener, ambient AWS credentials, raw SQL or owner key exposure.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const D=require('../DB/DurableFile'),DB=require('../DB/Database');
const {derive}=require('../DB/ProtectedFiles');
const {initKey,readKey}=require('../DB/DatabaseManager');
const {seconds}=require('../DB/Signed');
const cap=256*1024,total=32*1024*1024,region='us-east-1';
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const mac=(k,s)=>crypto.createHmac('sha256',k).update(s).digest();
const xml=x=>String(x).replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'})[c]);
const encode=s=>encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
const compare=(a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b));
function expect(ok,status=403,code='AccessDenied') {
    if(!ok)throw Object.assign(Error(code),{status,code});
}
function validKey(s,partial=false) {
    if(typeof s!=='string'||Buffer.byteLength(s)>320 || s!==s.normalize('NFC') || /[\\\x00-\x1f\x7f\ufffd\ufffe\uffff]/u.test(s))return false;
    if(partial&&s==='')return true;
    const parts=s.split('/');
    if(partial&&parts.at(-1)==='')parts.pop();
    return parts.length>0 && parts.every(x=>x!==''&&x!=='.'&&x!=='..');
}
function dateTime(stamp) {
    const m=/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(stamp);
    expect(m);
    const ms=Date.UTC(...m.slice(1).map((s,i)=>Number(s)-(i===1?1:0)));
    expect(new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g,'')===stamp);
    return ms/1000;
}
function signed(req,b,account,bucket,rec) {
    const {method,headers:h}=req;
    const raw=req.url.split('?');
    expect(raw.length<=2&&req.url.length<=4096);
    let route;
    try {route=raw[0].split('/').map(decodeURIComponent);}
    catch {expect(false);}
    expect(raw[0]===route.map(encode).join('/')&&route[0]===''&&route[1]===bucket);
    const key=route.slice(2).join('/');
    const listing=!key&&method==='GET';
    expect(listing || validKey(key));
    const pairs=[...new URLSearchParams(raw[1]||'')],names=pairs.map(p=>p[0]);
    expect(new Set(names).size===names.length);
    const allowed=listing?['list-type','prefix','max-keys','continuation-token','encoding-type','x-id']:['x-id'];
    expect(names.every(k=>allowed.includes(k)),400,'InvalidArgument');
    const params=Object.fromEntries(pairs);
    const query=pairs.map(([k,v])=>encode(k)+'='+encode(v)).sort().join('&');
    expect(account && (listing?validKey(params.prefix||'',true) && (params.prefix||'').startsWith(account.scope)
        : key.startsWith(account.scope)));
    expect(['GET','HEAD'].includes(method)||account.permission==='write'&&['PUT','DELETE'].includes(method));
    expect(method==='PUT'||b.length===0);
    const [,id,day,fields,sig]=rec,stamp=h['x-amz-date'];
    const when=dateTime(stamp),now=seconds();
    expect(stamp.slice(0,8)===day && Math.abs(when-now)<=120 && when>=account.issued &&
        when<account.expires && now<account.expires && account.identity===id);
    const keys=fields.split(';');
    expect([...new Set(keys)].sort().join(';')===fields && ['host','x-amz-date','x-amz-content-sha256']
        .every(k=>keys.includes(k)) && keys.every(k=>k!=='authorization'&&typeof h[k]==='string'));
    const digest=sha(b);
    expect(h['x-amz-content-sha256']===digest);
    const canonical=keys.map(k=>k+':'+h[k].trim().replace(/\s+/g,' ')+'\n').join('');
    const request=[method,raw[0],query,canonical,fields,digest].join('\n');
    const scope=day+'/'+region+'/s3/aws4_request';
    const signingKey=[day,region,'s3','aws4_request'].reduce((k,s)=>mac(k,s),'AWS4'+account.secret);
    try {
        const expected=mac(signingKey,['AWS4-HMAC-SHA256',stamp,scope,sha(request)].join('\n'));
        expect(crypto.timingSafeEqual(expected,Buffer.from(sig,'hex')));
    } finally {signingKey.fill(0);}
    // The v3 SDK adds CRC32 by default. Check the advertised digest as
    // well as the signed payload hash and reject other checksum profiles.
    if(h['x-amz-checksum-crc32']||h['x-amz-sdk-checksum-algorithm']) {
        const crc=Buffer.alloc(4);
        crc.writeUInt32BE(require('node:zlib').crc32(b));
        expect((!h['x-amz-sdk-checksum-algorithm']||h['x-amz-sdk-checksum-algorithm']==='CRC32')&&
            crc.toString('base64')===h['x-amz-checksum-crc32'],400,'BadDigest');
    }
    expect(!Object.keys(h).some(k=>k.startsWith('x-amz-checksum-') && !['x-amz-checksum-mode','x-amz-checksum-crc32'].includes(k)),400,'InvalidArgument');
    expect(!h['content-md5']||h['content-md5']===crypto.createHash('md5').update(b).digest('base64'),400,'BadDigest');
    // Reject options whose semantics we cannot provide.
    expect(!Object.keys(h).some(k=>/^(if-|range$|x-amz-(?:copy|server-side|meta-|acl|security-token|tagging|trailer|storage-class))/.test(k)),
        400,'InvalidArgument');
    return {key,listing,params,sig,when,digest};
}
function listed(rows,bucket,q) {
    expect(q['list-type']==='2' && (!q['encoding-type']||q['encoding-type']==='url'),400,'InvalidArgument');
    const max=Number(q['max-keys']??1000),prefix=q.prefix||'';
    expect(Number.isInteger(max)&&max>=1&&max<=1000,400,'InvalidArgument');
    const token=q['continuation-token'];
    const after=token?Buffer.from(token,'base64url').toString('utf8'):'';
    expect(!token || validKey(after)&&after.startsWith(prefix)&&Buffer.from(after).toString('base64url')===token,400,'InvalidToken');
    const results=rows.filter(r=>r.label.startsWith(prefix)&&compare(r.label,after)>0).sort((a,b)=>compare(a.label,b.label));
    const page=results.slice(0,max),more=results.length>max;
    const show=s=>q['encoding-type']?encode(s):xml(s);
    return '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'+
        '<Name>'+xml(bucket)+'</Name><Prefix>'+show(prefix)+'</Prefix><KeyCount>'+page.length+'</KeyCount>'+
        '<MaxKeys>'+max+'</MaxKeys><IsTruncated>'+more+'</IsTruncated>'+
        (q['encoding-type']?'<EncodingType>url</EncodingType>':'')+
        (token?'<ContinuationToken>'+xml(token)+'</ContinuationToken>':'')+
        (more?'<NextContinuationToken>'+Buffer.from(page.at(-1).label).toString('base64url')+'</NextContinuationToken>':'')+
        page.map(r=>'<Contents><Key>'+show(r.label)+'</Key><Size>'+r.bytes+'</Size><ETag>&quot;'+r.digest+
            '&quot;</ETag><LastModified>'+new Date(r.modified).toISOString()+'</LastModified><StorageClass>STANDARD</StorageClass></Contents>').join('')+
        '</ListBucketResult>';
}

class Bucket {
    constructor(dir,key,bucket,create=false) {
        expect(typeof bucket==='string' && /^[a-z][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket),400,'InvalidBucketName');
        this.name=bucket;
        const where=path.resolve(dir);
        if(create)expect(!fs.existsSync(where)||fs.readdirSync(where).length===0,409,'BucketAlreadyExists');
        else expect(['catalog.json','wal.ndjson'].every(x=>fs.existsSync(path.join(where,x))),404,'NoSuchBucket');
        const dataKey=derive(key,['client-s3',bucket]);
        try {this.db=new DB(where,{key:dataKey,tenant:'s3-'+bucket,requireOSWriterLock:true});}
        finally {dataKey.fill(0);}
        try {
            if(create)this.db.exec(`CREATE TABLE clients (identity TEXT PRIMARY KEY, secret TEXT NOT NULL, scope TEXT NOT NULL,
                permission TEXT NOT NULL, issued INT NOT NULL, expires INT NOT NULL);
                CREATE TABLE objects (ref TEXT PRIMARY KEY, label TEXT NOT NULL, bytes INT NOT NULL, digest TEXT NOT NULL,
                modified INT NOT NULL, payload TEXT NOT NULL);
                CREATE TABLE receipts (signature TEXT PRIMARY KEY, expires INT NOT NULL);`);
            this.db.prepare('SELECT COUNT(*) AS n FROM clients').get();
            this.db.flush();
        } catch(e){this.db.close();throw e;}
    }
    issue(scope,permission,ttl,file) {
        expect(validKey(scope,true) && (!scope||scope.endsWith('/')) && ['read','write'].includes(permission) &&
            Number.isSafeInteger(ttl) && ttl>=30 && ttl<=86400 && file,400,'InvalidGrant');
        const accessKeyId='SC'+crypto.randomBytes(12).toString('hex').toUpperCase();
        const secretAccessKey=crypto.randomBytes(32).toString('base64url'),when=seconds(),expires=when+ttl;
        const item={accessKeyId,secretAccessKey,region,bucket:this.name,prefix:scope,permission,expires};
        this.db.prepare('DELETE FROM clients WHERE expires<=?').run(when);
        expect(this.db.prepare('SELECT COUNT(*) AS n FROM clients').get().n<128,429,'SlowDown');
        const fd=fs.openSync(file,'wx',0o600);
        try {fs.writeFileSync(fd,JSON.stringify(item)+'\n');fs.fsyncSync(fd);}
        finally {fs.closeSync(fd);}
        D.syncDir(path.dirname(file));
        this.db.prepare('INSERT INTO clients VALUES (?,?,?,?,?,?)').run(accessKeyId,secretAccessKey,scope,permission,when,expires);
        return {accessKeyId,expires};
    }
    revoke(id) {
        expect(/^SC[A-F0-9]{24}$/.test(id));
        this.db.prepare('DELETE FROM clients WHERE identity=?').run(id);
    }
    handle(req,res,data) {
        const db=this.db;
        const match=/^AWS4-HMAC-SHA256 Credential=(SC[A-F0-9]{24})\/(\d{8})\/us-east-1\/s3\/aws4_request,\s*SignedHeaders=([a-z0-9;-]+),\s*Signature=([a-f0-9]{64})$/
            .exec(req.headers.authorization);
        expect(match);
        const account=db.prepare('SELECT * FROM clients WHERE identity=?').get(match[1]);
        const {listing,params,key,sig,digest,when}=signed(req,data,account,this.name,match);
        if(listing) {
            const rows=db.prepare('SELECT label,bytes,digest,modified FROM objects').all();
            const doc=listed(rows,this.name,params);
            res.setHeader('Content-Type','application/xml');res.end(doc);return;
        }
        const ref=sha(key);
        if(req.method==='GET'||req.method==='HEAD') {
            const row=db.prepare('SELECT * FROM objects WHERE ref=?').get(ref);
            expect(row,404,'NoSuchKey');
            const b=Buffer.from(row.payload,'base64');
            expect(row.label===key&&row.bytes===b.length&&row.digest===sha(b),500,'InternalError');
            res.writeHead(200,{'Content-Length':row.bytes,'Content-Type':'application/octet-stream','ETag':'"'+row.digest+'"',
                'Last-Modified':new Date(row.modified).toUTCString()});
            res.end(req.method==='GET'?b:undefined);
            return;
        }
        db.transaction(()=>{
            db.prepare('DELETE FROM receipts WHERE expires<=?').run(seconds());
            if(db.prepare('SELECT signature FROM receipts WHERE signature=?').get(sig))return;
            expect(db.prepare('SELECT COUNT(*) AS n FROM receipts').get().n<2048,429,'SlowDown');
            const before=db.prepare('SELECT bytes FROM objects WHERE ref=?').get(ref);
            if(req.method==='PUT') {
                const rows=db.prepare('SELECT bytes FROM objects').all();
                expect((before||rows.length<1024)&&rows.reduce((s,r)=>s+r.bytes,0)-(before?.bytes||0)+data.length<=total,507,'InsufficientStorage');
                const args=[data.length,digest,Date.now(),data.toString('base64')];
                if(before)db.prepare('UPDATE objects SET bytes=?,digest=?,modified=?,payload=? WHERE ref=?').run(...args,ref);
                else db.prepare('INSERT INTO objects VALUES (?,?,?,?,?,?)').run(ref,key,...args);
            } else if(before)db.prepare('DELETE FROM objects WHERE ref=?').run(ref);
            db.prepare('INSERT INTO receipts VALUES (?,?)').run(sig,when+121);
        })();
        if(req.method==='PUT')res.setHeader('ETag','"'+digest+'"');
        else res.statusCode=204;
        res.end();
    }
    server() {
        const server=http.createServer({maxHeaderSize:16384},async(req,res)=>{
            res.setHeader('Cache-Control','no-store');
            res.setHeader('X-Content-Type-Options','nosniff');
            try {
                expect(req.socket.remoteAddress==='127.0.0.1'&&req.headers.host==='127.0.0.1:'+server.address().port &&
                    !Object.keys(req.headers).some(k=>/^(origin$|forwarded$|x-forwarded-|x-real-ip$|via$|sec-fetch-)/.test(k)));
                expect(!Object.values(req.headersDistinct).some(x=>x.length>1));
                const length=Number(req.headers['content-length']||0);
                expect(!req.headers['transfer-encoding']&&Number.isSafeInteger(length)&&length>=0&&length<=cap,413,'EntityTooLarge');
                const chunks=[];let size=0;
                for await(const b of req){size+=b.length;expect(size<=cap,413,'EntityTooLarge');chunks.push(b);}
                expect(length===size,400,'IncompleteBody');
                this.handle(req,res,Buffer.concat(chunks));
            } catch(err) {
                if(res.headersSent)return res.destroy();
                const known=err.status && /^[a-zA-Z]+$/.test(err.code);
                const code=known?err.code:'InternalError';
                res.writeHead(known?err.status:500,{'Content-Type':'application/xml','Connection':'close'});
                res.end('<Error><Code>'+code+'</Code><Message>'+code+'</Message></Error>');
            }
        });
        server.maxConnections=24;server.requestTimeout=10000;server.headersTimeout=8000;
        server.setTimeout(12000,s=>s.destroy());
        return server;
    }
    close(){this.db.close();}
}
async function run([op,...args]) {
    const opts=Object.create(null);
    for(let i=0;i<args.length;i+=2) {
        const k=args[i];
        expect(/^--(?:dir|key-file|bucket|role|ttl|prefix|access-file|id|port)$/.test(k)&&!Object.hasOwn(opts,k)&&
            args[i+1]&&!args[i+1].startsWith('--'),400,'InvalidOption');
        opts[k]=args[i+1];
    }
    expect(opts['--key-file']&&opts['--dir']&&opts['--bucket'],400,'MissingArguments');
    const dir=path.resolve(opts['--dir']),keyFile=path.resolve(opts['--key-file']);
    const file=opts['--access-file']&&path.resolve(opts['--access-file']);
    for(const target of [keyFile,file])if(target)expect(target!==dir&&!target.startsWith(dir+path.sep));
    if(op==='init')initKey(keyFile);
    const key=readKey(keyFile);
    let store;
    try {store=new Bucket(dir,key,opts['--bucket'],op==='init');}finally{key.fill(0);}
    const log=value=>process.stdout.write(JSON.stringify(value)+'\n');
    let serving=false;
    try {
        if(op==='init')return log({bucket:store.name});
        if(op==='issue')return log(store.issue(opts['--prefix']||'',opts['--role']||'read',Number(opts['--ttl']||3600),file));
        if(op==='revoke'){store.revoke(opts['--id']);return log({revoked:true});}
        expect(op==='serve',400,'InvalidOperation');
        const server=store.server();
        await new Promise((resolve,reject)=>server.once('error',reject).listen(Number(opts['--port']||0),'127.0.0.1',resolve));
        const close=()=>{if(!serving)return;serving=false;server.close();server.closeAllConnections();store.close();};
        serving=true;
        process.once('SIGINT',close);process.once('SIGTERM',close);
        log({host:'127.0.0.1',port:server.address().port,bucket:store.name,region});
    } finally {if(!serving)store.close();}
}
module.exports={Bucket,run};
