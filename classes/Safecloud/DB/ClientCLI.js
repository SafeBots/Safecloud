'use strict';
const path = require('node:path');
const http = require('node:http');
const {DatabaseManager, initKey, readKey} = require('./DatabaseManager');
const DBServer = require('./DBServer');

// Local machine-to-machine challenge endpoint. No browser CORS, forwarding,
// SQL, key-export or password-file operations are available over HTTP.
function loginServer(manager) {
    const server = http.createServer(async (req,res) => {
        const send = (status,data) => {
            res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
            res.end(JSON.stringify(data));
        };
        try {
            if (req.method !== 'POST' || req.headers.host !== '127.0.0.1:'+server.address().port ||
                req.headers.origin || req.headers['content-type'] !== 'application/json' ||
                Object.keys(req.headers).some(k=>/^(forwarded|x-forwarded-|via)/.test(k))) return send(403,{error:'Denied'});
            let size = 0;
            const chunks = [];
            for await (const chunk of req) {
                if ((size += chunk.length) > 16384) return send(413,{error:'Too large'});
                chunks.push(chunk);
            }
            const body = JSON.parse(Buffer.concat(chunks));
            if (req.url === '/v1/db/challenge') return send(200,manager.challenge(body));
            if (req.url === '/v1/db/login') return send(200,manager.exchange(body));
            send(404,{error:'Unknown operation'});
        } catch { send(403,{error:'Authorization denied'}); }
    });
    server.maxConnections = 32;
    server.requestTimeout = 10000;
    return server;
}

function parse(args) {
    const out = Object.create(null);
    for (let i=0;i<args.length;i+=2) {
        const key=args[i];
        if (!/^--(?:dir|key-file|name|user|role|token-file|port|login-port|public-key|ttl|per-minute|peers|recipient|table|columns|packet|pin|out|grant)$/.test(key) ||
            Object.hasOwn(out,key) || !args[i+1] || args[i+1].startsWith('--')) throw Error('Invalid Client database arguments');
        out[key]=args[i+1];
    }
    return out;
}

async function run([op,...args]) {
    const opts = parse(args);
    if (!opts['--dir'] || !opts['--key-file']) throw Error('Provide --dir and a separate --key-file');
    const dir = path.resolve(opts['--dir']);
    const keyFile = path.resolve(opts['--key-file']);
    const tokenFile = opts['--token-file'] && path.resolve(opts['--token-file']);
    const name = opts['--name'], user = opts['--user'];
    if (keyFile === dir || keyFile.startsWith(dir+path.sep) || tokenFile===keyFile) throw Error('Separate user key and app token files from tenant data');
    if (op==='init') initKey(keyFile);
    const key = readKey(keyFile);
    let manager;
    try { manager = new DatabaseManager({dir,key,create:op==='init'}); }
    finally { key.fill(0); }
    const log = value => process.stdout.write(JSON.stringify(value)+'\n');
    const scopes = {[name]:opts['--role'] || 'read'};
    try {
        if (['device','replicate','restore','share','receive','unshare','update','apply'].includes(op)) {
            return log(await require('./Transfer').transfer(manager,op,opts));
        }
        if (op === 'init' && !name) return log({created:true});
        if (op === 'serve') {
            const db = new DBServer(manager,{port:Number(opts['--port'] || 0)});
            const httpd = opts['--login-port'] ? loginServer(manager) : null;
            let stopping = false;
            function close() {
                if (stopping) return;
                stopping=true;
                db.close();
                httpd?.close(); httpd?.closeAllConnections();
                manager.close();
            }
            try {
                await new Promise((resolve,reject)=>db.listen(err=>err?reject(err):resolve()));
                if (httpd) await new Promise((resolve,reject)=>httpd.once('error',reject).listen(
                    Number(opts['--login-port']),'127.0.0.1',resolve));
                process.once('SIGINT',close);
                process.once('SIGTERM',close);
                log({host:'127.0.0.1',port:db.address().port,loginPort:httpd?.address().port,audience:manager.audience});
                return;
            } catch (error) { close(); throw error; }
        }
        if (op === 'init' || op === 'create') log({id:manager.create(name),name});
        else if (op === 'list') log(manager.describe());
        else if (op === 'issue') {
            if (!tokenFile) throw Error('Missing --token-file');
            const {expires} = manager.issue({user,scopes,tokenFile,
                expires:Math.floor(Date.now()/1000)+Number(opts['--ttl'] || 3600),
                perMinute:Number(opts['--per-minute'] || 600)});
            log({user,expires});
        } else if (op === 'revoke') { manager.revoke(user); log({revoked:user}); }
        else if (op === 'enroll' || op === 'unenroll') {
            manager.enroll(opts['--public-key'],op==='enroll'?scopes:null);
            log({operation:op});
        } else throw Error('Unknown Client database command');
    } finally { if (op!=='serve') manager.close(); }
}
module.exports = {run,loginServer};
