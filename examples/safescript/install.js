'use strict';
// Produces public object files; prints a config fragment for deliberate operator approval.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(process.argv[2]||'local/apps');fs.mkdirSync(path.join(root,'objects'),{recursive:true,mode:0o700});
function put(b){const id=crypto.createHash('sha256').update(b).digest('hex');fs.writeFileSync(path.join(root,'objects',id),b);return 'sha256:'+id}
const handlers={'POST /increment':put(fs.readFileSync(path.join(__dirname,'counter.safe'))),'GET /status':put(fs.readFileSync(path.join(__dirname,'status.safe')))};
const app=put(Buffer.from(JSON.stringify({v:2,engine:'safescript',name:'public-counter',handlers})));
console.log(JSON.stringify({Safecloud:{apps:{enabled:true,directory:root,allowedApps:{[app]:{publicWrite:true,writeHandlers:['POST /increment']}}}}},null,2));
