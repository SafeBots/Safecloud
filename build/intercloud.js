'use strict';
const path = require('node:path');
const {build} = require('esbuild');
const {root, verify} = require('./upstreams');

async function main() {
  verify('intercloud');
  const entryPoints = [path.join(root, 'classes/Safecloud/Intercloud/index.mjs')];
  const common = {entryPoints, bundle: true, target: 'es2022', legalComments: 'eof', sourcemap: true};
  const out = path.join(root, 'dist/intercloud');
  await build({...common, platform: 'node', format: 'cjs', outfile: path.join(out, 'index.cjs')});
  await build({...common, platform: 'node', format: 'esm', outfile: path.join(out, 'index.mjs')});
  const {metafile} = await build({...common, metafile: true, platform: 'browser', format: 'iife', globalName: 'SafecloudIntercloud',
    outfile: path.join(out, 'browser.js'), inject: [path.join(__dirname, 'browser-globals.mjs')],
    define: {global: 'globalThis'}, alias: {
      crypto: require.resolve('crypto-browserify'), stream: require.resolve('stream-browserify'),
      buffer: require.resolve('buffer/'), process: require.resolve('process/browser'),
      events: require.resolve('events/'), vm: require.resolve('vm-browserify')
    }});
  require('node:fs').copyFileSync(path.join(out,'browser.js'),path.join(root,'web/js/intercloud-runtime.generated.js'));
  console.log('Built canonical Intercloud: Node CommonJS, Node ESM, browser IIFE');
  return metafile;
}
module.exports = main;
if (require.main === module) main().catch(e => {console.error(e); process.exitCode = 1});
