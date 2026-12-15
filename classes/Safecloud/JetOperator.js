// Recovered from the verified Turn 16 bundled module; see recovery/reconstruct-runtime.cjs.
"use strict";
    var crypto2 = require("node:crypto");
    var Portal = require("./JetPortal.js");
    var hash3 = (b) => crypto2.createHash("sha256").update(b).digest();
    var dec = (s) => Buffer.from(s, "base64url");
    var rnd = () => crypto2.randomBytes(32).toString("base64url");
    function verify4(body, challenge, origin, credentials) {
      try {
        const cred = credentials.find((c) => c.id === body.id);
        if (!cred) return false;
        const r = body.response, cd = dec(r.clientDataJSON), d = JSON.parse(cd), ad = dec(r.authenticatorData);
        if (d.type !== "webauthn.get" || d.challenge !== challenge || d.origin !== origin || d.crossOrigin === true || d.topOrigin) return false;
        if (ad.length < 37 || !ad.subarray(0, 32).equals(hash3(new URL(origin).hostname)) || (ad[32] & 5) !== 5) return false;
        const pub = crypto2.createPublicKey({ key: Buffer.from(cred.publicKeySpki, "hex"), format: "der", type: "spki" });
        return pub.asymmetricKeyType === "ec" && pub.asymmetricKeyDetails.namedCurve === "prime256v1" && crypto2.verify("sha256", Buffer.concat([ad, hash3(cd)]), pub, dec(r.signature));
      } catch (_) {
        return false;
      }
    }

const domains = require('./JetDomains');
const views = require('./JetViews');
const cookie = req => /(?:^|;\s*)__Host-safecloud_operator=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
const proxyOnHost = req => ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress)
    && req.headers['x-forwarded-proto']==='https';

function register(app,cfg={},dashboard,sites=domains.create(cfg)) {
    if (!sites) return false;
    const p = sites.base, challenges=new Map(), sessions=new Map();
    const editable=cfg.allowDashboardChanges===true;
    const manageDomains=sites.editable && cfg.allowDomainChanges===true;
    function prune(map) {
        for (const [k,v] of map) if (v.expires<=Date.now()) map.delete(k);
    }
    function approved(s,site) {
        return !!s && site?.origin===s.origin && site.credentials.some(c=>c.id===s.id && domains.fingerprint(c)===s.key);
    }
    sites.watch(()=>{
        challenges.clear();
        for(const [k,s] of sessions) if(!approved(s,sites.byHost(new URL(s.origin).host))) sessions.delete(k);
    });
    function protect(req,res,next) {
        Portal.noStore(req,res,()=>{});
        res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
        res.removeHeader('Access-Control-Allow-Origin');
        res.removeHeader('Access-Control-Allow-Credentials');
        const site=sites.byHost(req.headers.host);
        if (!site || !(req.socket?.encrypted || proxyOnHost(req))) return res.sendStatus(404);
        if ((req.method!=='GET' || req.headers.origin) && req.headers.origin!==site.origin) return res.sendStatus(403);
        req.operatorSite=site;
        prune(sessions);
        const session=sessions.get(cookie(req));
        if (approved(session,site)) req.operatorSession=session;
        next();
    }
    function signedIn(req,res,next) {
        protect(req,res,()=>req.operatorSession?next():res.sendStatus(401));
    }
    app.get(p,protect,(req,res)=>{
        res.type('html').send(req.operatorSession
            ? views.operator({path:p,editable,manageDomains})
            : views.signIn());
    });
    // This page creates an enrollment record entirely in the browser. There
    // is deliberately no public endpoint for submitting it or claiming a Jet.
    app.get(p+'/setup',protect,(_req,res)=>res.type('html').send(views.enroll()));
    if (dashboard) require('./JetManager').api(app,p,signedIn,req=>req.operatorSite.origin,
        dashboard,editable,manageDomains?sites:null);
    app.get(p+'/options',protect,(req,res)=>{
        const site=req.operatorSite;
        if (!site.credentials.length) return res.sendStatus(403);
        prune(challenges);
        if(challenges.size>=256)return res.sendStatus(429);
        const challenge=rnd();
        challenges.set(challenge,{origin:site.origin,expires:Date.now()+120000});
        res.json({challenge,rpId:new URL(site.origin).hostname,userVerification:'required',timeout:60000,
            allowCredentials:site.credentials.map(c=>({id:c.id,type:'public-key'}))});
    });
    app.post(p+'/login',protect,(req,res)=>{
        const site=req.operatorSite;
        let nonce;
        try {nonce=JSON.parse(dec(req.body.response.clientDataJSON)).challenge;}
        catch(_){return res.sendStatus(401);}
        const pending=challenges.get(nonce);
        challenges.delete(nonce);
        if (!pending || pending.origin!==site.origin || pending.expires<=Date.now()
            || !verify4(req.body,nonce,site.origin,site.credentials)) return res.sendStatus(401);
        if (sessions.size>=256) return res.sendStatus(429);
        const token=rnd(), id=req.body.id;
        const key=domains.fingerprint(site.credentials.find(c=>c.id===id));
        sessions.set(token,{origin:site.origin,id,key,expires:Date.now()+3600000});
        res.setHeader('Set-Cookie','__Host-safecloud_operator='+token+'; Path=/; Max-Age=3600; Secure; HttpOnly; SameSite=Strict');
        res.json({ok:true});
    });
    app.post(p+'/logout',signedIn,(req,res)=>{
        sessions.delete(cookie(req));
        res.setHeader('Set-Cookie','__Host-safecloud_operator=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict');
        res.redirect(303,p);
    });
    return true;
}
module.exports={verify:verify4,register};
