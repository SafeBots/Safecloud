'use strict';
/**
 * Safecloud Registry — public API.
 *
 * Usage:
 *   var Registry  = require('./classes/Safecloud/Registry');
 *   var TreeStore = require('./data/TreeStore');
 *
 *   var ts    = new TreeStore();
 *   var store = new Registry.Store(ts);
 *   var pub   = new Registry.Publisher(store, config);
 *   var ver   = new Registry.Verifier(store, threshold);
 *
 * @module Registry
 */

module.exports = {
    PackageEntry: require('./PackageEntry'),
    Store:        require('./RegistryStore'),
    Verifier:     require('./RegistryVerifier'),
    Publisher:    require('./Publisher')
};
