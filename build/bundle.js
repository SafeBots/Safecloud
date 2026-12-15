#!/usr/bin/env node
'use strict';

/**
 * build/bundle.js — esbuild bundle for Safecloud Jet SEA binary
 *
 * Bundles bin/jet.js into a single CJS file with:
 *   - Q module resolution via plugin (SEA-compatible, no Module._load needed)
 *   - Platform-specific externals (fsevents, bufferutil, etc.)
 *   - AWS SDK external (optional runtime dependency)
 */

var esbuild = require('esbuild');
var qPlugin = require('./esbuild-q-plugin');
var path = require('node:path');
var addonPlugin = {name:'sea-native-addons',setup(build){
    build.onLoad({filter:/[\\/]node_modules[\\/](sodium-native|udx-native)[\\/]binding\.js$/},args=>{
        var name=path.basename(path.dirname(args.path));
        return {contents:'module.exports = require('+JSON.stringify(path.resolve(__dirname,'../classes/Safecloud/SeaNativeAddon.js'))+')('+JSON.stringify(name)+');',loader:'js',resolveDir:path.dirname(args.path)};
    });
}};
require('./intercloud')().then(async browser => {
const {room,cfg} = require('./prepare-5-runtime');
const result = await esbuild.build({
    metafile: true,
    entryPoints: ['bin/jet.js'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: 'bin/jet-bundle.cjs',
    // The package's UMD entry passes require to a wrapper. A Node SEA can
    // only resolve built-ins at runtime, so bundle the static ESM imports.
    alias: {'jsonc-parser':require.resolve('jsonc-parser/lib/esm/main.js')},
    external: [
        'fsevents',
        'bufferutil',
        'utf-8-validate',
        '@aws-sdk/client-s3'
    ],
    plugins: [qPlugin, addonPlugin]
});
    require('./license-text.cjs').write('jet', cfg.assets, result.metafile, browser, room);
    require('node:fs').writeFileSync('sea-config.generated.json', JSON.stringify(cfg,null,2));
    if (result.errors.length) {
        console.error('Build failed');
        process.exit(1);
    }
    console.log('Bundle created: bin/jet-bundle.cjs');
}).catch(function (err) {
    console.error(err);
    process.exit(1);
});
