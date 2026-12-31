'use strict';
// Packs everything into one .mcpb file, which Claude Desktop installs with a double-click.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const dist=path.join(__dirname,'dist'),out=path.join(dist,'safecloud');
fs.rmSync(dist,{recursive:true,force:true});fs.mkdirSync(out,{recursive:true});
require('esbuild').buildSync({entryPoints:[path.join(__dirname,'server.js')],bundle:true,platform:'node',target:'node20',outfile:path.join(out,'server.js'),legalComments:'eof'});
for(const f of ['manifest.json','icon.png'])fs.copyFileSync(path.join(__dirname,f),path.join(out,f));
fs.copyFileSync(path.join(__dirname,'../../LICENSE'),path.join(out,'LICENSE'));
const v=require('./package.json').version;if(require('./manifest.json').version!==v)throw Error('manifest.json and package.json have different versions');
execFileSync('npx',['--yes','@anthropic-ai/mcpb@2','pack',out,path.join(dist,`safecloud-${v}.mcpb`)],{stdio:'inherit',shell:process.platform==='win32'});
