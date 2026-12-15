'use strict';
// Build-only dependency preparation. Fetch fixed revisions, not floating main.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const upstreams=require('./upstreams');
const root=path.resolve(__dirname,'..');
const SCRIPT='d135ed18360f6ad2b6661e6d3565e3e2eacef4f6', Q='2157bd4e302d4f5864be14d34e553b96f43e867f';
function checkout(repo,rev,fn){const name=repo==='SafeScript/safescript'?'safescript':'qbix-platform';if(upstreams.lock.dependencies[name].revision!==rev)throw Error('Runtime pin mismatch');fn(upstreams.verify(name))}
checkout('SafeScript/safescript',SCRIPT,d=>{
 const b=fs.readFileSync(path.join(d,'safescript.min.js'));
 const h=crypto.createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');if(h!=='da7deb53c2a096e85d90fd569efb29d63cfda636')throw Error('SafeScript Git blob mismatch');
 const target=path.join(root,'vendor','safescript');fs.mkdirSync(target,{recursive:true});fs.writeFileSync(path.join(target,'runtime-source.json'),JSON.stringify({revision:SCRIPT,source:b.toString('utf8')}));fs.copyFileSync(path.join(d,'LICENSE'),path.join(target,'LICENSE'));
});
checkout('Qbix/Platform',Q,d=>{
 const src=path.join(d,'platform','plugins','Q','web'),target=path.join(root,'web','q-runtime');
 if(!fs.existsSync(path.join(src,'js','Q.js')))throw Error('Pinned Q browser runtime missing');fs.rmSync(target,{recursive:true,force:true});fs.mkdirSync(target,{recursive:true});
 for(const dir of ['js','text','img','css'])if(fs.existsSync(path.join(src,dir)))fs.cpSync(path.join(src,dir),path.join(target,dir),{recursive:true});
 fs.writeFileSync(path.join(target,'SOURCE.txt'),'Qbix/Platform '+Q+'\n');if(fs.existsSync(path.join(d,'LICENSE')))fs.copyFileSync(path.join(d,'LICENSE'),path.join(target,'LICENSE.txt'));
 // Q.Text resolves namespace-relative resources from one static directory on
 // the standalone Jet. Copy actual translations from their canonical sources.
 const texts=path.join(root,'web','text');fs.mkdirSync(texts,{recursive:true});
 fs.cpSync(path.join(d,'platform','plugins','Q','text','Q'),path.join(texts,'Q'),{recursive:true});
 fs.cpSync(path.join(root,'text','Safecloud'),path.join(texts,'Safecloud'),{recursive:true});
});
const socketDir=path.dirname(require.resolve('socket.io-client/package.json'));
fs.copyFileSync(path.join(socketDir,'dist','socket.io.min.js'),path.join(root,'web','socket.io.js'));
// Use the same lockfile-pinned Yjs in the browser and room validator.
const room=require('esbuild').buildSync({metafile:true,entryPoints:[require.resolve('yjs')],bundle:true,minify:true,
    platform:'browser',format:'iife',globalName:'Y',outfile:path.join(root,'web','js','room-yjs.generated.js')});
// SEA resources are addressed by immutable, root-relative asset keys.
const cfg=JSON.parse(fs.readFileSync(path.join(root,'sea-config.json')));const assets={};
function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isSymbolicLink()||e.name.startsWith('.'))continue;if(e.isDirectory())walk(p);else if(e.isFile()){const k=path.relative(root,p).split(path.sep).join('/');if(!/(^|\/)drop-panel\.html$/i.test(k)&&!k.startsWith('web/desktop/'))assets[k]=k}}}
walk(path.join(root,'web'));
// Prebuilds come from the locked npm dependencies, selected for the target.
const platform = require('./target.cjs')();
for (const name of ['sodium-native','udx-native']) {
  const key = 'native/' + platform.node + '/' + name + '.node';
  let file = 'node_modules/' + name + '/prebuilds/' + platform.node + '/' + name + '.node';
  if (!fs.existsSync(path.join(root, file))) throw Error('Missing embedded addon ' + file);
  // Hardened macOS library validation requires the Team ID of the enclosing Jet.
  const id = process.env.SAFECLOUD_MAC_ADDON_IDENTITY;
  if (id) {
    if (process.platform !== 'darwin' || platform.os !== 'darwin' || !id.startsWith('Developer ID Application: ')) {
      throw Error('Use a local Apple Developer ID Application identity on macOS');
    }
    const dest = 'dist/addons/' + key;
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.copyFileSync(file,dest);
    const exec = require('node:child_process').execFileSync;
    exec('codesign',['--force','--timestamp','--options','runtime','--sign',id,dest],{stdio:'inherit'});
    exec('codesign',['--verify','--strict',dest],{stdio:'inherit'});
    file = dest;
  }
  assets[key] = file;
}
cfg.assets=assets;fs.writeFileSync(path.join(root,'sea-config.generated.json'),JSON.stringify(cfg,null,2));
module.exports={room:room.metafile,cfg};
console.log('Prepared pinned SafeScript + Q browser runtime and '+Object.keys(assets).length+' SEA assets');
