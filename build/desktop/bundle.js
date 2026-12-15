'use strict';
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
(async()=>{const {metafile}=await require('esbuild').build({metafile:true,entryPoints:[path.join(root,'bin/client.js')],bundle:true,platform:'node',format:'cjs',outfile:path.join(root,'bin/client-bundle.cjs')});
 const assets={};for(const file of ['index.html','client.js','client.css','snapshot.js','authors.js','reserved.js']){const key='web/desktop/'+file;assets[key]=key}
 for(const file of ['codec.js','keys.js','sync.js','network.js','storage.js','ui.js','archive.css']){const key='web/archive/'+file;assets[key]=key}
 for(const key of ['web/developers/fonts/inter.woff2','web/js/activity-client.js','web/js/safecloud-sdk.js','web/socket.io.js'])assets[key]=key;
 for(const name of ['counter','pocket']) {
   const pack=require('../../classes/Safecloud/Activities/Package').loadDirectory(path.join(root,'examples/activities',name));
   fs.mkdirSync(path.join(root,'dist/apps'),{recursive:true});
   const key='dist/apps/'+name+'.json';
   fs.writeFileSync(path.join(root,key),JSON.stringify(pack));
   assets[key]=key;
 }
 require('../license-text.cjs').write('client',assets,metafile);
 fs.writeFileSync(path.join(root,'sea-client.generated.json'),JSON.stringify({main:'bin/client-bundle.cjs',output:'sea-client.blob',disableExperimentalSEAWarning:true,useSnapshot:false,useCodeCache:false,assets},null,2));
})().catch(e=>{console.error(e);process.exitCode=1});
