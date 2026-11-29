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

esbuild.build({
    entryPoints: ['bin/jet.js'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: 'bin/jet-bundle.cjs',
    external: [
        'fsevents',
        'bufferutil',
        'utf-8-validate',
        '@aws-sdk/client-s3'
    ],
    plugins: [qPlugin]
}).then(function (result) {
    if (result.errors.length) {
        console.error('Build failed');
        process.exit(1);
    }
    console.log('Bundle created: bin/jet-bundle.cjs');
}).catch(function (err) {
    console.error(err);
    process.exit(1);
});
