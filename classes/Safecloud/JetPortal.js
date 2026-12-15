'use strict';
// The standalone Jet is public by default. Local mode is an explicit operator choice.
const started=Date.now(), traffic={bytesPushed:0,bytesServed:0};
function local(req){
 const h=req.headers||{};
 return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket&&req.socket.remoteAddress)
   && /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(h.host||'')
   && !Object.keys(h).some(k=>/^(forwarded$|x-forwarded-|x-real-ip$|cf-|via$)/i.test(k));
}
function localMode(config){return config.ui&&config.ui.mode==='local'}
function guard(config){return (req,res,next)=>{
 let p;try{p=decodeURIComponent(req.path).toLowerCase().replace(/\\/g,'/').replace(/\/{2,}/g,'/')}catch(_){return res.sendStatus(400)}
 // Reject traversal/encoded double traversal rather than rely on differing normalizers.
 if(p.split('/').some(x=>x==='..'||x==='.')||/%[0-9a-f]{2}/i.test(p))return res.sendStatus(400);
 const direct=localMode(config)&&local(req);
 // Legacy one-time registration never confers ownership to a visitor, even on loopback.
 if(/\/(?:streams\/)?admin\/register(?:-options)?(?:\/|$)/.test(p))return res.sendStatus(404);
 const admin=/^\/(?:safecloud\/)?(?:player\/)?(?:console\/)?admin(?:\.html|\/|$)/.test(p)||/^\/(?:action\.php\/)?(?:streams\/admin|safecloud\/streams\/admin)(?:\/|$)/.test(p);
 if(/^\/(?:safecloud\/player\/)?desktop(?:\/|$)/.test(p))return res.sendStatus(404);
 const client=/^\/(?:safecloud\/player\/)?(?:console\/)?(?:control-panel|author-panel|file-browser|intercloud|archive|backup|author|files)\.html(?:\/|$)/.test(p)||/^\/safecloud\/author\/panel(?:\/|$)/.test(p);
 // In the public role, legacy key custody is disabled even if misconfigured.
 const custody=/^\/(?:safecloud\/)?(?:registerrootkey|key|fragment)(?:\/|$)/.test(p);
 if(admin&&!(direct&&config.admin&&config.admin.localAccess===true&&config.admin.token))return res.sendStatus(404);
 if((client||custody)&&!direct)return res.sendStatus(404);
 next();
}}
function chunkBytes(c){if(!c||typeof c!=='object')return 0;const x=c.ciphertext||c.data;return Buffer.isBuffer(x)||x instanceof Uint8Array?x.length:typeof x==='string'?Buffer.byteLength(x,'base64'):0}
function note(method,payload,result){
 if(method==='Safecloud/drop/put'&&Array.isArray(payload&&payload.chunks)){
  const yes=new Set((Array.isArray(result&&result.results)?result.results:[]).filter(x=>x&&x.stored===true).map(x=>x.cid));
  for(const c of payload.chunks)if(c&&yes.has(c.cid))traffic.bytesPushed+=chunkBytes(c);
 }else if(method==='Safecloud/drop/get'&&Array.isArray(result&&result.chunks))for(const c of result.chunks)traffic.bytesServed+=chunkBytes(c);
}
const Dashboard = require('./JetDashboard');
const {welcome,shell} = require('./JetViews');
const drop = require('./JetDropView');
function status(opts) { return Dashboard.measure(opts, traffic, Date.now() - started); }

function noStore(req,res,next) {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    next();
}

function registerRoutes(app,opts,access = Dashboard.policy({ui:{mode:opts.mode}})) {
    require('./DropShell').register(app,noStore);
    const view = Dashboard.monitor(() => status(opts),access,Date.now,opts.mesh);
    app.get('/',(req,res)=>res.redirect('/Safecloud/'));
    app.get('/Safecloud/',noStore,(req,res)=>{
        const direct = local(req);
        res.type('html').send(welcome(opts.mode === 'local' && direct, {
            dashboard:access.mode, direct, account:!!opts.accountPageAllowed?.(req)
        }));
    });
    if (opts.accountPageAllowed) app.get('/Safecloud/account/', noStore, (req,res)=>{
        if (!opts.accountPageAllowed(req)) return res.sendStatus(404);
        res.removeHeader('Access-Control-Allow-Origin');
        res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
        res.setHeader('Permissions-Policy','publickey-credentials-get=(self), publickey-credentials-create=(self)');
        res.type('html').send(require('./Identity/AccountView')());
    });
    app.get('/Safecloud/api/addresses',noStore,(req,res)=>res.json({addresses:opts.addresses?.()||[]}));
    app.get('/Safecloud/api/status',noStore,(req,res)=>res.json(view.current()));
    app.get('/Safecloud/api/usage',noStore,(req,res)=>{
        if (!access.public) return res.sendStatus(404);
        const data = view.history(req.query.range ?? '5m');
        if (!data) return res.sendStatus(400);
        res.json(data);
    });
    app.get(['/Drop','/safecloud/drop','/console/drop-panel.html','/Safecloud/player/console/drop-panel.html'],
        noStore,(req,res)=>{
            // The narrow /Drop worker scope is case-sensitive, even though
            // Express and the older links accept alternative spellings.
            if (req.path !== '/Drop') return res.redirect(302,'/Drop');
            return res.type('html').send(drop());
        });
    return view;
}
module.exports={registerRoutes,guard,local,note,status,welcome,drop,shell,noStore};
