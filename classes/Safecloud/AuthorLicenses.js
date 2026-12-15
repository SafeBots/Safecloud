'use strict';

// One writer of record for domain licenses and short-lived playback permits.
// Budget is committed when a permit is signed. It never silently rolls back
// when a ticket is unused or an external payment provider is unavailable.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const S=require('./DB/Signed');
const {originOf}=require('./JetDomains');

const TITLE='safecloud:domain-license:v1';
const PLAY='safecloud:playback-permit:v1';
const revokeTitle='safecloud:license-revocation:v1';
const licenseFields=['id','title','rootCid','origin','minutesPerDay','safebuxMicrosPerDay','clock'];
const playFields=['licenseId','requestId','origin','rootCid','segment','seconds','safebuxMicros','utcDay'];
const DAY=86400;
function fail(message,status=400) {throw Object.assign(Error(message),{status});}
function micros(amount) {
    if(typeof amount!=='string' || !/^(0|[1-9]\d{0,17})(?:\.\d{1,6})?$/.test(amount))
        fail('Use a nonnegative Safebux amount with up to six decimal places.');
    const [whole,part='']=amount.split('.');
    return 1000000n*BigInt(whole)+BigInt(part.padEnd(6,'0'));
}
function amount(units) {
    const x=BigInt(units);
    if(x<0n)fail('Inconsistent usage.',500);
    return (x/1000000n).toString()+('.'+(x%1000000n).toString().padStart(6,'0')).replace(/\.?0+$/,'');
}
function clock(t) {
    if(!Number.isSafeInteger(t) || t<0 || t>253402300799)fail('Enter a valid UTC time.');
    return t;
}
function utc(t) {return new Date(1000*clock(t)).toISOString().slice(0,10);}
function validRoot(id) {
    return S.hex(id) || typeof id==='string' && /^b(?:afkrei|afybei|afyrei)[a-h][a-z2-7]{50}[aeimquy4]$/.test(id);
}
function text(value,limit) {
    return typeof value==='string' && !!value && value===value.trim() && value.length<=limit &&
        !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value);
}
function validUnits(value) {return typeof value==='string' && /^(0|[1-9]\d{0,23})$/.test(value);}
function validateDetails(m) {
    if(!S.hex(m.id) || !text(m.title,100))fail('Enter a title of up to 100 characters.');
    originOf(m.origin);
    if(!validRoot(m.rootCid))fail('Enter a SHA-256 root in lowercase hex or a complete CIDv1.');
    if(!Number.isSafeInteger(m.minutesPerDay) || m.minutesPerDay<1 || m.minutesPerDay>100000000)
        fail('Enter a whole daily playback allowance of 1 to 100,000,000 minutes.');
    if(!validUnits(m.safebuxMicrosPerDay) || m.clock!=='UTC')fail('Invalid daily allowance.');
}
function verifyCertificate(cert,issuer,at=S.seconds()) {
    const m=S.verify(cert,{issuer,sub:TITLE,fields:licenseFields,now:clock(at),maxAge:253402300799});
    clock(cert.nbf);clock(cert.exp);validateDetails(m);
    return m;
}
function verifyPermit(cert,proof,{issuer,origin,rootCid,segment,at=S.seconds()}) {
    const grant=verifyCertificate(cert,issuer,at);
    const m=S.verify(proof,{issuer,sub:PLAY,fields:playFields,now:at,maxAge:DAY});
    if(grant.id!==m.licenseId || !S.hex(m.requestId) || origin!==grant.origin || origin!==m.origin ||
        rootCid!==grant.rootCid || rootCid!==m.rootCid || m.segment!==segment || !text(segment,128) ||
        !Number.isSafeInteger(m.seconds) || m.seconds<1 || m.seconds>grant.minutesPerDay*60 ||
        m.utcDay!==utc(proof.nbf) || utc(proof.exp-1)!==m.utcDay || proof.nbf<cert.nbf ||
        proof.exp>cert.exp || proof.exp-proof.nbf!==m.seconds ||
        !validUnits(m.safebuxMicros) || BigInt(m.safebuxMicros)>BigInt(grant.safebuxMicrosPerDay))
        fail('This permit does not cover the requested playback.',403);
    return m;
}
function privateFile(file,type) {
    const stat=fs.lstatSync(file);
    if(!stat[type]() || (type==='isFile'&&stat.nlink!==1) ||
        process.platform!=='win32' && (stat.mode&0o077 || stat.uid!==process.getuid()))
        fail('Use a private application folder for the author key and ledger.',500);
}
function setup(dir) {
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    privateFile(dir,'isDirectory');
    const keyfile=path.join(dir,'author.pk8'),file=path.join(dir,'licenses.sqlite');
    if(fs.existsSync(keyfile) && !fs.existsSync(file))fail('Restore the original usage ledger before issuing licenses.',500);
    if(!fs.existsSync(keyfile)) {
        if(fs.existsSync(file))fail('Restore the original author key before opening this ledger.',500);
        const key=crypto.generateKeyPairSync('ed25519').privateKey;
        fs.writeFileSync(keyfile,key.export({format:'der',type:'pkcs8'}),{mode:0o600,flag:'wx',flush:true});
    }
    privateFile(keyfile,'isFile');
    const key=crypto.createPrivateKey({key:fs.readFileSync(keyfile),type:'pkcs8',format:'der'});
    const issuer=S.publicKey(key);
    if(!fs.existsSync(file))fs.closeSync(fs.openSync(file,'wx',0o600));
    privateFile(file,'isFile');
    const db=new DatabaseSync(file);
    try {
        db.exec(`PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;
          CREATE TABLE IF NOT EXISTS author(singleton INTEGER PRIMARY KEY CHECK(singleton=1), issuer TEXT NOT NULL,
            lastTime INTEGER NOT NULL);
          CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY, origin TEXT NOT NULL, root TEXT NOT NULL,
            nbf INTEGER NOT NULL, exp INTEGER NOT NULL, claim TEXT NOT NULL, revoked INTEGER, cancellation TEXT);
          CREATE INDEX IF NOT EXISTS license_scopes ON grants(origin,root,nbf,exp);
          CREATE TABLE IF NOT EXISTS daily(origin TEXT,root TEXT,day TEXT,seconds INTEGER NOT NULL,micros TEXT NOT NULL,
            PRIMARY KEY(origin,root,day));
          CREATE TABLE IF NOT EXISTS permits(request TEXT PRIMARY KEY,license TEXT NOT NULL REFERENCES grants(id),
            proof TEXT NOT NULL, redeemed INTEGER);
          CREATE INDEX IF NOT EXISTS permit_history ON permits(license);
        `);
        db.prepare('INSERT OR IGNORE INTO author VALUES(1,?,0)').run(issuer);
        if(db.prepare('SELECT issuer FROM author').get().issuer!==issuer)fail('The signing identity does not own this ledger.',500);
    } catch(e) {db.close();throw e;}
    return {db,key,issuer};
}

function open(dir,{now=S.seconds}={}) {
    const {db,key,issuer}=setup(dir);
    function transaction(fn) {
        db.exec('BEGIN IMMEDIATE');
        try {
            const at=clock(now());
            const clockChanged=db.prepare('UPDATE author SET lastTime=? WHERE singleton=1 AND lastTime<=?').run(at,at);
            if(!clockChanged.changes)fail('System time moved backwards. Correct the clock and try again.',409);
            const answer=fn(at);
            db.exec('COMMIT');
            return answer;
        } catch(e) {db.exec('ROLLBACK');throw e;}
    }
    function find(id) {
        if(!S.hex(id)) fail('Choose a valid license.');
        const row=db.prepare('SELECT * FROM grants WHERE id=?').get(id);
        if(!row)fail('License not found.',404);
        return row;
    }
    function usage(origin,root,day) {
        return db.prepare('SELECT seconds,micros FROM daily WHERE origin=? AND root=? AND day=?').get(origin,root,day)
            || {seconds:0,micros:'0'};
    }
    function parse(row) {
        const cert=JSON.parse(row.claim);
        const s=verifyCertificate(cert,issuer,cert.nbf);
        if(row.id!==s.id || row.origin!==s.origin || row.root!==s.rootCid || row.nbf!==cert.nbf || row.exp!==cert.exp)
            fail('License ledger mismatch.',500);
        return cert;
    }
    function status(row,t) {
        return row.revoked!==null?'revoked':t<row.nbf?'scheduled':t>=row.exp?'expired':'active';
    }
    function view(row,t) {
        const certificate=parse(row);
        const daily=usage(row.origin,row.root,utc(t));
        const grant=certificate.stm;
        const balance=BigInt(grant.safebuxMicrosPerDay)-BigInt(daily.micros);
        return {certificate,status:status(row,t),revoked:row.revoked,revocation:row.cancellation?JSON.parse(row.cancellation):null,
            safebuxPerDay:amount(grant.safebuxMicrosPerDay),
            today:{seconds:daily.seconds,safebux:amount(daily.micros),
                secondsLeft:Math.max(0,grant.minutesPerDay*60-daily.seconds),safebuxLeft:amount(balance<0n?0n:balance)}};
    }
    function active(id,t) {
        const row=find(id);
        const state=status(row,t);
        if(state!=='active')fail('This license is '+state+'.',403);
        return parse(row);
    }
    function list() {
        const at=clock(now());
        return {issuer,at,day:utc(at),resets:(Math.floor(at/DAY)+1)*DAY,
            licenses:db.prepare('SELECT * FROM grants ORDER BY rowid DESC').all().map(row=>view(row,at))};
    }
    function issue(body) {
        if(!S.exact(body,['title','rootCid','origin','start','end','minutesPerDay','safebuxPerDay']))fail('Invalid license fields.');
        const {title,rootCid,origin,start,end,minutesPerDay}=body;
        if(clock(start)>=clock(end))fail('The end must be after the start.');
        const grant={id:S.randomId(),title,rootCid,origin,minutesPerDay,
            safebuxMicrosPerDay:String(micros(body.safebuxPerDay)),clock:'UTC'};
        validateDetails(grant);
        return transaction(t=>{
            if(t>=end)fail('The end must still be in the future.');
            if(db.prepare('SELECT 1 FROM grants WHERE root=? AND origin=? AND revoked IS NULL AND nbf<? AND exp>?').get(rootCid,origin,end,start))
                fail('Another license for this title and origin overlaps these dates. End or revoke it first.',409);
            const cert=S.sign(key,TITLE,grant,{nbf:start,exp:end});
            db.prepare('INSERT INTO grants(id,origin,root,nbf,exp,claim) VALUES(?,?,?,?,?,?)')
                .run(grant.id,origin,rootCid,start,end,JSON.stringify(cert));
            return view(find(grant.id),t);
        });
    }
    function revoke(id) {
        return transaction(t=>{
            const row=find(id);
            if(row.revoked===null) {
                parse(row);
                if(row.exp<=t)fail('This license has already expired.',409);
                const cancellation=S.sign(key,revokeTitle,{licenseId:id,origin:row.origin,rootCid:row.root},{nbf:t,exp:row.exp});
                db.prepare('UPDATE grants SET revoked=?,cancellation=? WHERE id=?').run(t,JSON.stringify(cancellation),id);
            }
            return view(find(id),t);
        });
    }
    function authorize(input) {
        if(!S.exact(input,['licenseId','requestId','origin','rootCid','segment','seconds','safebux']) ||
            !S.hex(input.requestId)||!text(input.segment,128)||!Number.isSafeInteger(input.seconds)||input.seconds<1||input.seconds>DAY)
            fail('Enter the segment, a unique request and 1 to 86,400 whole playback seconds.');
        const {licenseId,requestId,origin,rootCid,segment,seconds}=input;
        const cost=micros(input.safebux);
        return transaction(at=>{
            const cert=active(licenseId,at),g=cert.stm,day=utc(at);
            if(g.origin!==origin || g.rootCid!==rootCid)fail('Domain or content does not match this license.',403);
            const m={licenseId,requestId,origin,rootCid,segment,seconds,safebuxMicros:String(cost),utcDay:day};
            const old=db.prepare('SELECT proof FROM permits WHERE request=?').get(requestId);
            if(old) {
                const proof=JSON.parse(old.proof);
                if(JSON.stringify(proof.stm)!==JSON.stringify(m))fail('This request ID is already in use.',409);
                return proof;
            }
            if(at+seconds>cert.exp || utc(at+seconds-1)!==day)fail('Split playback at midnight UTC or the license end.',409);
            const used=usage(origin,rootCid,day);
            const newTime=used.seconds+seconds,newCost=BigInt(used.micros)+cost;
            if(newTime>g.minutesPerDay*60)fail('Daily playback limit reached.',429);
            if(newCost>BigInt(g.safebuxMicrosPerDay))fail('Daily Safebux cap reached.',429);
            const proof=S.sign(key,PLAY,m,{nbf:at,exp:at+seconds});
            db.prepare('INSERT INTO permits(request,license,proof) VALUES(?,?,?)').run(requestId,licenseId,JSON.stringify(proof));
            db.prepare(`INSERT INTO daily VALUES(?,?,?,?,?) ON CONFLICT(origin,root,day)
                DO UPDATE SET seconds=excluded.seconds,micros=excluded.micros`).run(origin,rootCid,day,newTime,String(newCost));
            return proof;
        });
    }
    // The trusted media server supplies the authenticated site and actual
    // segment metadata. It checks online immediately before releasing bytes.
    function redeem(proof,resource) {
        return transaction(at=>{
            if(!S.exact(resource,['origin','rootCid','segment','seconds','safebux']))fail('Expected the publisher’s exact segment terms.');
            const cert=active(proof?.stm?.licenseId,at);
            let m;
            try {m=verifyPermit(cert,proof,{...resource,issuer,at});}
            catch(_){fail('Invalid or expired playback permit.',403);}
            if(m.seconds!==resource.seconds || BigInt(m.safebuxMicros)!==micros(resource.safebux))
                fail('Playback terms do not match the approved segment.',403);
            if(!db.prepare('UPDATE permits SET redeemed=? WHERE request=? AND proof=? AND redeemed IS NULL')
                .run(at,m.requestId,JSON.stringify(proof)).changes)fail('The permit is unknown or already used.',409);
            return {allowed:true,requestId:m.requestId,validUntil:proof.exp};
        });
    }
    function history(id) {
        find(id);
        return db.prepare('SELECT proof,redeemed FROM permits WHERE license=? ORDER BY rowid DESC LIMIT 100').all(id)
            .map(r=>({proof:JSON.parse(r.proof),redeemed:r.redeemed}));
    }
    function reservation(input){return require('./Reservations').request(key,input,clock(now()));}
    function protect(claim,payload){return require('./Reservations').signBatch(key,claim,payload,clock(now()));}
    return {issuer,list,issue,revoke,authorize,redeem,history,reservation,protect,close:()=>db.close()};
}
module.exports={open,verifyCertificate,verifyPermit,validRoot,amount,micros};
