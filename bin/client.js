#!/usr/bin/env node
'use strict';
if (require('./about.cjs')('client', process.argv[2])) return;
if (process.argv[2] === 'app') {
    require('../classes/Safecloud/Activities/CLI').run(process.argv.slice(3),'client').catch(error=>{
        console.error('[Safecloud application] ' + error.message);
        process.exitCode=1;
    });
    return;
}
if (process.argv[2] === '--activity-worker') {
    require('../classes/Safecloud/Activities/PhaseWorker').serve();
    return;
}
const runtime=require('../desktop/client-runtime');
const args=process.argv.slice(2);if(args.includes('--version')){console.log('safecloud-client '+require('../package.json').version);process.exit(0)}
if (args[0] === 's3') {
 require('../classes/Safecloud/Storage/PrivateS3').run(args.slice(1)).catch(e=>{
   console.error('[Safecloud Client S3] '+e.message);process.exitCode=1;
 });
} else if (args[0] === 'db') {
 require('../classes/Safecloud/DB/ClientCLI').run(args.slice(1)).catch(e=>{
   console.error('[Safecloud Client DB] '+e.message);process.exitCode=1;
 });
} else {
const opts={noOpen:args.includes('--no-open'),discover:args.includes('--discover'),onClose:()=>process.exit(0)};for(let i=0;i<args.length;i++){if(args[i]==='--data-dir')opts.dir=args[++i];else if(args[i]==='--port'){opts.port=Number(args[++i]);if(!Number.isInteger(opts.port)||opts.port<0||opts.port>65535)throw Error('Invalid port')}}
runtime.start(opts).then(app=>{
    // This explicit terminal option is the only place to print a login link.
    if(opts.noOpen)console.log('[Safecloud Client] Open '+app.url);
    if(app.existing)return;
    for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>app.close().then(()=>process.exit(0)));
}).catch(e=>{console.error('[Safecloud Client] '+e.message);process.exitCode=1});
}
