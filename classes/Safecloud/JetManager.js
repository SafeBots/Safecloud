'use strict';

// The management link has its own randomly assigned loopback origin. It
// isn't mounted on the published Jet, even for a loopback reverse proxy.
const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const portal = require('./JetPortal');
const views = require('./JetViews');

function api(app,base,allow,origin,view,editable,sites) {
    const same=req=>req.headers.origin === (typeof origin==='function'?origin(req):origin);
    if (sites) {
        app.get(base+'/domains',allow,(_req,res)=>res.json(sites.info()));
        app.post(base+'/domains',allow,(req,res)=>{
            if (!same(req) || !req.is('application/json') || req.headers['x-safecloud-action']!=='domains')
                return res.sendStatus(403);
            try {res.json(sites.change(req.body,req.operatorSession));}
            catch(e){
                if ([400,409].includes(e.status)) return res.status(e.status).json({error:e.message});
                res.status(500).json({error:'Unable to persist the domain settings.'});
            }
        });
    }
    app.get(base+'/snapshot',allow,(req,res)=>{
        const history = view.history(req.query.range ?? '5m', true);
        if (!history) return res.sendStatus(400);
        res.json({status:view.current(true),history,settings:view.settings(editable)});
    });
    app.post(base+'/visibility',allow,(req,res)=>{
        if (!editable || !same(req) || !req.is('application/json')
            || req.headers['x-safecloud-action'] !== 'visibility') return res.sendStatus(403);
        if (!req.body || !['public','private'].includes(req.body.dashboard)) return res.sendStatus(400);
        const settings = view.settings();
        if (settings.locked || req.body.previous !== settings.dashboard) return res.sendStatus(409);
        try { res.json(view.change(req.body.dashboard)); }
        catch (_) { res.status(500).json({error:'Could not save the dashboard preference.'}); }
    });
}
function start(view,visitorURL,sites,pool) {
    const app = express();
    app.disable('x-powered-by');
    const key = crypto.randomBytes(32).toString('base64url');
    let origin;
    const assets = new Set(['/safecloud.svg','/css/jet.css','/css/stars.svg','/js/jet-chart.js',
        '/js/jet-welcome.js','/developers/fonts/inter.woff2']);
    app.use(portal.noStore);
    app.use((req,res,next)=>{
        if (!origin || !portal.local(req) || 'http://'+req.headers.host !== origin ||
            (req.headers.origin && req.headers.origin !== origin)) return res.sendStatus(403);
        res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
        next();
    });
    app.use('/Safecloud/player',(req,res,next)=>assets.has(req.path) ? next() : res.sendStatus(404),
        require('./JetAssets')(),express.static(path.join(__dirname,'../../web'),{index:false,redirect:false}));
    app.get('/',(_req,res)=>res.type('html').send(views.operator({local:true, editable:true, jetURL:visitorURL,manageDomains:!!sites,reservations:!!pool})));
    app.use(express.json({limit:'96kb'}));
    const server = app.listen(0,'127.0.0.1',()=>{
        origin = 'http://127.0.0.1:'+server.address().port;
        const allow=(req,res,next)=>{
            const proof = req.headers['x-safecloud-manager'];
            if (typeof proof !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(proof)
                || !crypto.timingSafeEqual(Buffer.from(key),Buffer.from(proof))) return res.sendStatus(401);
            next();
        };
        api(app,'',allow,origin,view,true,sites);
        if(pool) {
            app.get('/reservations',allow,(_req,res)=>res.json(pool.info()));
            app.post('/reservations',allow,(req,res)=>{
                if(req.headers.origin!==origin || req.headers['x-safecloud-action']!=='reservations' ||
                    !req.is('application/json'))return res.sendStatus(403);
                try {res.json(pool.change(req.body));}
                catch(e){
                    if ([400,409].includes(e.status)) return res.status(e.status).json({error:e.message});
                    res.status(500).json({error:'Could not save the reservation.'});
                }
            });
        }
        const url=origin+'/#'+key;
        if (process.env.SAFECLOUD_DESKTOP_CHILD==='1' && process.send) process.send({type:'jetManager',url});
        else console.log('[Safecloud] Private local manager (do not share): '+url);
    });
    server.on('error',e=>console.error('[Safecloud] Local management unavailable:',e.code));
    return server;
}
module.exports = {start,api};
