#!/usr/bin/env node
'use strict';
// Single authoritative writer. Deploy on a dedicated trusted origin, direct TLS.
const fs=require('node:fs'),path=require('node:path'),https=require('node:https'),express=require('express');
const P=require('../classes/Safecloud/Registration/Protocol');
const dir=process.env.SAFECLOUD_REGISTRAR_DIR;
if(!dir||!path.isAbsolute(dir))throw Error('Set SAFECLOUD_REGISTRAR_DIR to a private absolute directory');
if(process.argv[2]==='--print-key'){console.log(P.identity(dir).id);process.exit(0)}
const config=JSON.parse(fs.readFileSync(path.join(dir,'config.json'),'utf8'));
const mode=config.dnsBackend||'cloudflare';
if(!['cloudflare','powerdns'].includes(mode))throw Error('Unknown DNS backend');
const backend=mode==='powerdns'?require('../classes/Safecloud/Registration/Dns').create({url:config.powerdnsUrl,apiKey:process.env.SAFECLOUD_POWERDNS_KEY}):require('../classes/Safecloud/Registration/Cloudflare').create({zoneId:config.cloudflareZoneId,token:process.env.SAFECLOUD_CLOUDFLARE_TOKEN});
const tls={key:fs.readFileSync(config.tlsKey),cert:fs.readFileSync(config.tlsCert),minVersion:'TLSv1.2'};
const app=express(),reg=require('../classes/Safecloud/Registration/Registrar').create({dir,dnsBackend:backend,allowedJetKeys:config.allowOpenRegistration===true?null:(config.allowedJetKeys||[])});
if(process.argv[2]==='--retire'){(async()=>{try{if(process.argv[4]!=='--permanently-retire')throw Error('Usage: --retire JET_PUBLIC_KEY --permanently-retire');console.log(JSON.stringify(await reg.adminRetire(process.argv[3])))}catch(e){console.error(e.message);process.exitCode=1}finally{await reg.close()}})();return;}
reg.mount(app,express);
const server=https.createServer(tls,app);server.requestTimeout=10000;server.headersTimeout=5000;server.maxConnections=128;
server.listen(config.port||443,config.host||'0.0.0.0',()=>console.log('[Registrar] Public key '+reg.id));
let closing=false;async function stop(){if(closing)return;closing=true;server.close();server.closeAllConnections();await reg.close()}
for(const sig of ['SIGTERM','SIGINT'])process.on(sig,()=>void stop());
server.on('error',e=>{console.error(e.message);process.exitCode=1;void stop()});
