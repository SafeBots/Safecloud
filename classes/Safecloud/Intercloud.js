'use strict';
// Promise-based entry works on supported Node 22 as well as newer Node releases.
// No require(ESM) assumption and no separate Activity implementation.
let loaded;
exports.load = () => loaded || (loaded = import('./Intercloud/index.mjs'));
