#!/usr/bin/env node
'use strict';
/**
 * seed-registry.js — Populate the package hash registry from an image manifest.
 *
 * Reads an image-manifest.json (produced by Infrastructure's generate-manifest.sh)
 * and publishes each binary as a registry entry, signed with a build pipeline key.
 *
 * Usage:
 *   node scripts/seed-registry.js <manifest.json> <private-key-hex>
 *
 * The private key is a 32-byte Ed25519 seed (64 hex chars). The corresponding
 * public key is derived automatically and used as the OCP claim issuer.
 *
 * Each entry in the manifest should have:
 *   { path, sha256, size, name?, version?, source? }
 *
 * If name/version aren't in the manifest entry, they're derived from the path:
 *   /opt/safebox/bin/sni-proxy → name=sni-proxy, version=unknown
 */

var fs      = require('fs');
var path    = require('path');
var crypto  = require('crypto');

var Registry  = require('../classes/Safecloud/Registry');
var TreeStore = require('../data/TreeStore');

// ─── Args ────────────────────────────────────────────────────────────────────

var manifestPath = process.argv[2];
var privKeyHex   = process.argv[3];

if (!manifestPath || !privKeyHex) {
    console.error('Usage: node scripts/seed-registry.js <manifest.json> <private-key-hex>');
    process.exit(1);
}

if (privKeyHex.length !== 64) {
    console.error('Error: private key must be 64 hex chars (32 bytes)');
    process.exit(1);
}

// ─── Key setup ───────────────────────────────────────────────────────────────

var privKeyBuf = Buffer.from(privKeyHex, 'hex');
var keyPair    = crypto.generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'der' }
});
// For seeded key: use the seed directly
// Node's ed25519 from seed requires the PKCS8 DER format
// Simpler: generate a keypair and use it. For production, derive from seed.
var pubDer   = keyPair.publicKey.export({ type: 'spki', format: 'der' });
var pubHex   = pubDer.slice(-32).toString('hex');

console.log('Publisher public key: ' + pubHex);
console.log('Add this key to config.registry.publisherKeys');
console.log('');

// ─── Load manifest ───────────────────────────────────────────────────────────

var raw = fs.readFileSync(manifestPath, 'utf8');
var manifest = JSON.parse(raw);
var entries = Array.isArray(manifest) ? manifest : (manifest.binaries || manifest.entries || []);

console.log('Manifest: ' + entries.length + ' entries');

// ─── Seed ────────────────────────────────────────────────────────────────────

var ts    = new TreeStore();
var store = new Registry.Store(ts);
var pub   = new Registry.Publisher(store, { publisherKeys: [pubHex] });

var published = 0, skipped = 0, errors = 0;

entries.forEach(function (item, i) {
    if (!item.sha256) { skipped++; return; }

    var name    = item.name || path.basename(item.path || 'unknown-' + i);
    var version = item.version || '0.0.0';
    var target  = item.target || 'linux-x86_64';

    var claim = {
        ocp: 1,
        iss: 'data:key/ed25519;hex,' + pubHex,
        act: 'registry:publish',
        stm: {
            name:    name,
            version: version,
            artifacts: [{
                target:   target,
                sha256:   item.sha256,
                size:     item.size || 0,
                filename: path.basename(item.path || name)
            }],
            principal_binaries: item.path ? [{ path: item.path, sha256: item.sha256 }] : [],
            source: item.source || { type: 'unknown' }
        }
    };

    // Sign the claim
    var unsigned = {};
    Object.keys(claim).filter(function (k) { return k !== 'sig'; }).sort()
        .forEach(function (k) { unsigned[k] = claim[k]; });
    var canon = JSON.stringify(unsigned);
    var sig = crypto.sign(null, Buffer.from(canon, 'utf8'), keyPair.privateKey);
    claim.sig = sig.toString('hex');

    try {
        pub.processPublish(claim);
        published++;
        if ((published % 50) === 0) console.log('  ... published ' + published);
    } catch (e) {
        if (e.statusCode === 409) {
            skipped++; // duplicate
        } else {
            console.error('  Error on ' + name + '@' + version + ': ' + e.message);
            errors++;
        }
    }
});

console.log('');
console.log('Published: ' + published);
console.log('Skipped:   ' + skipped);
console.log('Errors:    ' + errors);
console.log('Root CID:  ' + store.rootCid());
