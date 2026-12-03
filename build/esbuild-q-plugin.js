/**
 * build/esbuild-q-plugin.js — esbuild plugin that resolves Q module imports
 *
 * In standalone (SEA) mode, `require('Q')` and `require('Q/*')` must resolve
 * at bundle time because Node SEA's embedderRequire bypasses Module._load.
 *
 * Strategy:
 *   require('Q')                      → virtual module that returns the Q shim
 *                                       (which jet.js populates at startup)
 *   require('Q/Data')                 → classes/Q/Data.js
 *   require('Q/Crypto')               → classes/Q/Crypto.js
 *   require('Q/Crypto/OpenClaim')     → classes/Q/Crypto/OpenClaim.js
 *   require('Q/Crypto/OpenClaim/EVM') → classes/Q/Crypto/OpenClaim/EVM.js
 */

var path = require('path');
var root = path.resolve(__dirname, '..');

module.exports = {
    name: 'q-resolve',
    setup: function (build) {
        // Bare 'Q' — resolve to a virtual module that re-exports the global Q shim.
        // jet.js sets `global.__safecloud_Q` before any require('Q') runs.
        build.onResolve({ filter: /^Q$/ }, function () {
            return { path: 'Q', namespace: 'q-shim' };
        });
        build.onLoad({ filter: /.*/, namespace: 'q-shim' }, function () {
            return {
                contents: 'module.exports = global.__safecloud_Q;',
                loader: 'js'
            };
        });

        // Q/* — map to vendored classes/Q/ files
        build.onResolve({ filter: /^Q\/(.+)$/ }, function (args) {
            var subpath = args.path.substring(2); // strip 'Q/'
            var resolved = path.join(root, 'classes', 'Q', subpath + '.js');
            return { path: resolved };
        });
    }
};
