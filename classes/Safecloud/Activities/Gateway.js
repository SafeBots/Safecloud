'use strict';
const path=require('node:path'),fs=require('node:fs'),http=require('node:http'),sea=require('node:sea');
const express=require('express'),{Server}=require('socket.io');
const S=require('../DB/Signed'),Package=require('./Package'),P=require('./Policy');
const {check,exact}=require('./Values');
function asset(name) {
    const key='web/'+name;
    return sea.isSea()?Buffer.from(sea.getAsset(key)):fs.readFileSync(path.join(__dirname,'../../..',key));
}
function local(url) {
    const u=new URL(url);
    check(u.protocol==='http:' && u.hostname==='127.0.0.1' && u.port && u.origin===url &&
        Number(u.port)>=1024,'Local Activity origin required');
    return u;
}
function allowed(req,origin) {
    return req.headers.host===origin.host &&
        !Object.keys(req.headers).some(k=>k==='forwarded'||k.startsWith('x-forwarded-'));
}
function listen(server,port) {
    server.maxConnections=128;server.maxHeadersCount=64;server.headersTimeout=10000;server.requestTimeout=20000;
    return new Promise((resolve,reject)=>{
        server.once('error',reject);
        server.listen(Number(port),'127.0.0.1',()=>{server.off('error',reject);resolve();});
    });
}
async function stop(server) {
    if(!server.listening)return;
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
}

async function serve({host,activity,devices,pack,site,api,live,extensions}) {
    const front=local(site),back=local(api);
    check(front.port!==back.port,'Separate application and API origins required');
    const {policy}=host.instance(activity);
    check(pack.cid===policy.package && pack.cid===host.inspect(activity).package && pack.manifest.assets['index.html'],
        'A pinned frontend is required');
    const bootstrap={version:1,activity,audience:P.audience(policy),package:pack.cid,issuer:host.issuer,api,site};
    const js=new Map([
        ['/_safe/client.js',asset('js/activity-client.js')],
        ['/_safe/sdk.js',asset('js/safecloud-sdk.js')],
        ['/_safe/socket.io.js',asset('socket.io.js')]
    ]);
    let closing=false;
    const frontend=http.createServer((req,res)=>{
        res.setHeader('Cache-Control','no-store');
        res.setHeader('X-Content-Type-Options','nosniff');
        res.setHeader('X-Frame-Options','DENY');
        res.setHeader('Referrer-Policy','no-referrer');
        res.setHeader('Cross-Origin-Opener-Policy','same-origin');
        res.setHeader('Cross-Origin-Resource-Policy','same-origin');
        res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=(), usb=()');
        res.setHeader('Content-Security-Policy',[
            "default-src 'none'","script-src 'self'","style-src 'self'","img-src 'self'","font-src 'self'",
            "connect-src 'self' "+api+' ws://'+back.host,"base-uri 'none'","frame-ancestors 'none'",
            "object-src 'none'","form-action 'none'","worker-src 'none'"].join('; '));
        function send(status,type,body='') {
            res.writeHead(status,{'Content-Type':type+'; charset=utf-8'});res.end(body);
        }
        if(closing || !allowed(req,front) || req.method!=='GET' ||
            req.headers.origin && req.headers.origin!==site)return send(403,'text/plain');
        try {live();}catch{return send(403,'text/plain');}
        if(req.url==='/_safe/bootstrap.json')return send(200,'application/json',JSON.stringify(bootstrap));
        if(js.has(req.url))return send(200,'text/javascript',js.get(req.url));
        const name=req.url==='/'?'index.html':req.url.slice(1);
        if(!Package.assetOK(name) || !Object.hasOwn(pack.manifest.assets,name))return send(404,'text/plain');
        send(200,Package.media(name),pack.objects[pack.manifest.assets[name]]);
    });
    const app=express();
    app.disable('x-powered-by');
    const backend=http.createServer(app);
    let count=0,since=0;
    function requestOK(req) {
        if(Date.now()-since>=1000){since=Date.now();count=0;}
        try { live(); } catch { return false; }
        return !closing && allowed(req,back) && req.headers.origin===site && ++count<=100;
    }
    app.use((req,res,next)=>{
        res.set('Cache-Control','no-store');res.set('X-Content-Type-Options','nosniff');
        res.set('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");
        if(!requestOK(req))return res.sendStatus(403);
        res.set('Access-Control-Allow-Origin',site);
        res.set('Vary','Origin');
        res.set('Access-Control-Allow-Methods','POST');
        res.set('Access-Control-Allow-Headers','Content-Type');
        if(req.method==='OPTIONS')return res.sendStatus(204);
        if(req.method!=='POST'||!req.is('application/json'))return res.sendStatus(415);
        next();
    });
    app.use(express.json({strict:true,limit:128*1024,inflate:false}));
    function match(request) {
        check(request?.claim?.stm?.activity===activity && request.claim.stm.package===pack.cid);
        devices.permit(request);live();
    }
    function post(url,handler) {
        app.post('/v1/'+url,async(req,res,next)=>{
            try {const result=await handler(req.body);res.json(result);}
            catch(e){next(e);}
        });
    }
    post('pair',body=>devices.pair(body));
    post('read',request=>{
        match(request);
        const current=host.read(request);
        const {version,root,stateRoot}=current;
        const statement={audience:bootstrap.audience,nonce:request.claim.stm.nonce,version,root,stateRoot};
        return {current,receipt:S.sign(host.key,'safecloud:activity:read:v1',statement)};
    });
    post('invoke',async request=>{
        match(request);
        const response=await host.invoke(request);
        const nbf=S.seconds();
        const binding=S.sign(host.key,'safecloud:activity:reply:v1',{
            audience:bootstrap.audience,nonce:request.claim.stm.nonce,version:response.version,root:response.root,
            result:require('./Values').root('activity.result',response.result,16384)
        },{nbf,exp:nbf+60});
        return {...response,binding};
    });
    if(policy.vault) {
        const vault=new (require('./Vault').Vault)({db:host.instance(activity).db,policy,signer:host.key});
        post('vault',request=>{match(request);return vault.execute(request);});
    }
    if(extensions)extensions({post,match,activity,host});
    app.use((_req,res)=>res.sendStatus(404));
    app.use((err,req,res,_next)=>{
        const code=err.status||403;
        if(code===429)res.set('Retry-After','1');
        res.status(code).json({error:({400:'Invalid request',409:'Version conflict',422:'Activity rejected',
            429:'Please retry',503:'Unavailable'})[code]||'Activity access denied'});
    });
    const sockets=new Set();
    const io=new Server(backend,{path:'/v1/events',serveClient:false,transports:['websocket'],allowUpgrades:false,
        perMessageDeflate:false,maxHttpBufferSize:32768,allowRequest:(req,callback)=>callback(null,requestOK(req))});
    const verify=socket=>{
        const request=socket.handshake.auth;
        match(request);host.read(request,'subscribe');
    };
    io.use((socket,next)=>{
        try {check(sockets.size<64);verify(socket);next();}
        catch{next(Error('Subscription denied'));}
    });
    io.on('connection',socket=>{
        try {verify(socket);}
        catch {socket.disconnect(true);return;}
        sockets.add(socket);
        socket.once('disconnect',()=>sockets.delete(socket));
        const {version,root}=host.inspect(activity);
        socket.emit('head',{activity,version,root});
    });
    function sweep(change) {
        for (const s of sockets) {
            try {verify(s);check(s.conn.writeBuffer.length<16);}
            catch {s.disconnect(true);continue;}
            if(change)s.emit('head',change);
        }
    }
    const timer=setInterval(sweep,1000);timer.unref();
    host.events.on(activity,sweep);
    async function close() {
        if(closing)return;
        closing=true;clearInterval(timer);
        host.events.off(activity,sweep);
        io.disconnectSockets(true);
        // Socket.IO also closes its HTTP server. If we await it first, an
        // unused browser preconnection can keep that callback pending. Stop
        // both listeners and drain upgraded sockets in the same shutdown.
        await Promise.all([stop(frontend),stop(backend),io.close()]);
    }
    try {
        await listen(backend,back.port);
        await listen(frontend,front.port);
        return {site,api,close,online:()=>sockets.size};
    } catch(error) { await close();throw error; }
}
module.exports={serve,local};
