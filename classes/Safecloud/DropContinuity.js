'use strict';

// Public, short-lived, directional authorizations for browser Drop recovery.
// Never sign arbitrary browser content or reuse a wallet, login or swarm key.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {originOf} = require('./JetDomains');
const {exact,hex,publicKey} = require('./DB/Signed');

const NOTICE = '/Drop/continuity/notice', PROOF = '/Drop/continuity/proof';
const POLICY = 'drop-continuity.json', KEY = 'drop-continuity-key.json';
const LOOPBACK = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const DURATION = 60000;

function read(file, secret) {
    // A damaged policy never falls back to a stale approval. Read one bounded
    // owner-controlled document and check its identity on the open handle.
    const st = fs.lstatSync(file);
    const bad = () => Error('Invalid Drop continuity file or permissions on '+path.basename(file));
    if (!st.isFile() || st.nlink!==1 || st.size>(secret ? 1024 : 65536)) throw bad();
    if (process.platform!=='win32' && ((st.mode & (secret ? 0o077 : 0o022)) ||
        (st.uid!==process.geteuid() && st.uid!==0))) throw bad();
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) |
        (fs.constants.O_NONBLOCK || 0));
    try {
        const current = fs.fstatSync(fd);
        if (current.dev!==st.dev || current.ino!==st.ino || current.size!==st.size ||
            current.mode!==st.mode || current.uid!==st.uid || current.nlink!==1) throw bad();
        const bytes = Buffer.alloc(st.size);
        if (fs.readSync(fd, bytes, 0, st.size, 0)!==st.size) throw bad();
        try { return JSON.parse(bytes.toString('utf8')); }
        catch (_) { throw bad(); } // No parser excerpts of private keys in logs.
    } finally { fs.closeSync(fd); }
}

function identity(dir) {
    const file = path.join(dir,KEY);
    let saved;
    try { saved = read(file,true); }
    catch (e) {
        if (e.code!=='ENOENT') throw e;
        // Exclusive creation prevents parallel Jets from overwriting each other.
        // A partial file after a crash requires operator intervention.
        const {privateKey} = crypto.generateKeyPairSync('ed25519');
        const record = {
            version:1, publicKey:publicKey(privateKey),
            privateKey:privateKey.export({type:'pkcs8',format:'der'}).toString('hex')
        };
        fs.writeFileSync(file, JSON.stringify(record)+'\n', {flag:'wx',mode:0o600,flush:true});
        saved = read(file,true);
    }
    if (!exact(saved,['version','publicKey','privateKey']) || saved.version!==1 || !hex(saved.publicKey) ||
        typeof saved.privateKey!=='string' || !/^302e020100300506032b657004220420[0-9a-f]{64}$/.test(saved.privateKey))
        throw Error('Invalid Drop continuity key. Restore the original private file.');
    const key = crypto.createPrivateKey({key:Buffer.from(saved.privateKey,'hex'),type:'pkcs8',format:'der'});
    if (publicKey(key)!==saved.publicKey) throw Error('Drop continuity key mismatch.');
    return {publicKey:saved.publicKey, sign(payload) {
        return crypto.sign(null, Buffer.from(payload,'utf8'), key).toString('hex');
    }};
}

function validate(policy) {
    const required = ['origins','transfers'];
    if (!exact(policy,required) && !exact(policy,[...required,'retiredSources']))
        throw Error('Expected Drop continuity origins, transfers and optional retiredSources.');
    const {origins,retiredSources=[],transfers} = policy;
    if (!Array.isArray(origins) || !origins.length || !Array.isArray(retiredSources) ||
        origins.length+retiredSources.length>16 || !Array.isArray(transfers) || transfers.length>64)
        throw Error('List 1–16 Drop recovery sites and up to 64 transfers.');
    const all = new Set([...origins,...retiredSources].map(originOf));
    if (all.size!==origins.length+retiredSources.length)
        throw Error('Expected distinct active and retired Drop sites.');
    const routes = new Set();
    for (const edge of transfers) {
        if (!exact(edge,['from','to']) || !all.has(edge.from) || !origins.includes(edge.to) ||
            edge.from===edge.to || routes.has(edge.from+' '+edge.to))
            throw Error('Every Drop transfer needs a listed source and a different, active destination.');
        routes.add(edge.from+' '+edge.to);
    }
    return {origins,transfers};
}

function configure(cfg,configPath,host) {
    if (cfg===undefined || cfg?.enabled===false) return null;
    if (cfg?.enabled!==true) throw Error('Set Safecloud.dropContinuity.enabled explicitly.');
    const {enabled,allowLoopbackTlsProxy=false,policyFile=false,...inline} = cfg;
    if (typeof allowLoopbackTlsProxy!=='boolean' || typeof policyFile!=='boolean')
        throw Error('Invalid Drop recovery options.');
    if (allowLoopbackTlsProxy && !['127.0.0.1','::1','localhost'].includes(host))
        throw Error('Drop recovery behind a local TLS proxy requires a loopback listener.');
    if (policyFile && Object.keys(inline).length)
        throw Error('Choose an inline Drop policy or policyFile, not both.');
    const dir = path.dirname(path.resolve(configPath));
    const load = () => validate(read(path.join(dir,POLICY),false));
    const initial = policyFile ? load() : validate(inline);
    const signer = identity(dir);
    return {allowLoopbackTlsProxy,signer,policy:policyFile ? load : () => initial};
}

function mount(app,cfg,configPath,host) {
    const service = configure(cfg,configPath,host);
    // Reserve only these two routes before the Jet's general CORS middleware.
    app.all([NOTICE,PROOF], (req,res) => {
        res.setHeader('Cache-Control','no-store');
        res.setHeader('X-Content-Type-Options','nosniff');
        res.setHeader('Referrer-Policy','no-referrer');
        res.setHeader('Vary','Host, Origin');
        if (!service) return res.sendStatus(404);
        if (req.method!=='GET') return res.set('Allow','GET').sendStatus(405);
        const [route,query] = req.originalUrl.split('?');
        if (route!==NOTICE && route!==PROOF) return res.sendStatus(404);
        if (!query || query.length>1024 || req.originalUrl!==route+'?'+query) return res.sendStatus(400);
        if (req.headersDistinct.host?.length!==1 || req.headersDistinct.origin?.length>1)
            return res.sendStatus(400);
        const proxy = service.allowLoopbackTlsProxy && LOOPBACK.includes(req.socket.remoteAddress) &&
            req.headers['x-forwarded-proto']==='https';
        if (!req.socket.encrypted && !proxy) return res.sendStatus(404);
        const origin = 'https://'+req.headers.host;
        const caller = req.headers.origin;
        const qp = new URLSearchParams(query);
        const nonce = qp.get('nonce'), from = qp.get('from');
        if (!hex(nonce) || (route===NOTICE ? qp.size!==1 : qp.size!==2 || !from))
            return res.sendStatus(400);
        let active;
        try { active = service.policy(); }
        catch (_) { return res.sendStatus(503); }
        if (!active.origins.includes(origin)) return res.sendStatus(404);
        // A same-origin browser GET normally omits Origin. Only the explicitly
        // approved source can read a proof across origins, without credentials.
        const remote = route===PROOF && caller===from;
        if (caller!==undefined && caller!==origin && !remote) return res.sendStatus(403);
        if (caller===undefined && ['same-site','cross-site'].includes(req.headers['sec-fetch-site']))
            return res.sendStatus(403);
        const {origins,transfers} = active;
        const issuedAt = Date.now();
        const fields = {
            v:1,kind:route===NOTICE?'safecloud.drop.notice':'safecloud.drop.proof',
            nonce,origin,issuedAt,expiresAt:issuedAt+DURATION
        };
        if (route===NOTICE) {
            fields.sources = transfers.filter(t=>t.to===origin).map(t=>t.from);
            fields.targets = transfers.filter(t=>t.from===origin).map(t=>t.to);
            fields.origins = origins;
        } else {
            if (!transfers.some(t=>t.from===from && t.to===origin)) return res.sendStatus(403);
            if (remote) res.setHeader('Access-Control-Allow-Origin',from);
            fields.from = from;
            fields.scope = 'drop-recovery';
        }
        const payload = JSON.stringify(fields);
        const {signer} = service;
        res.json({payload,publicKey:signer.publicKey,signature:signer.sign(payload)});
    });
}

module.exports = {mount};
