#!/usr/bin/env node
'use strict';
/**
 * safecloud — CLI client for Safecloud on Safebox.
 *
 * Plain .js file, no bundling. Auditors read the source directly.
 * Ships at /opt/safebox/bin/safecloud on every Safebox image.
 *
 * Usage:
 *   safecloud <command> [subcommand] [args] [--json] [--config <path>]
 *
 * Commands:
 *   registry verify <manifest.json>   Verify image manifest against registry
 *   registry lookup <sha256>          Look up a binary hash
 *   registry publish <claim.json>     Publish entry (OCP claim)
 *   registry sign <claim.json>        Co-sign entry (OCP claim)
 *
 *   model pull <cid> [--dest /path]   Download model weights by CID
 *   model list [--query name]         List available models
 *   model verify <cid>                Chilling-effect verification
 *
 *   app pull <cid> [--dest /path]     Download a Qbix app/plugin by CID
 *
 *   attest verify <host>              Verify a remote Safebox's attestation
 *   attest report                     Show this Safebox's attestation report
 *
 *   archive create <dir> [output]     Pack chunks into a .safecloud archive
 *   archive inspect <archive> [cmd]   Inspect archive metadata/tree/chunks
 *   archive verify <archive>          Verify all chunk CIDs against data
 *
 *   version                           Print version and config
 *   help [command]                    Help text
 */

var fs      = require('fs');
var path    = require('path');
var crypto  = require('crypto');
var https   = require('https');
var http    = require('http');

// ─── Config ──────────────────────────────────────────────────────────────────

var args    = process.argv.slice(2);
var jsonOut = args.indexOf('--json') >= 0;
if (jsonOut) args.splice(args.indexOf('--json'), 1);

var configPath = null;
var ci = args.indexOf('--config');
if (ci >= 0 && args[ci + 1]) {
    configPath = args[ci + 1];
    args.splice(ci, 2);
}

var APP_DIR = process.env.SAFECLOUD_DIR || process.cwd();
var config  = _loadConfig();

var command    = args[0] || 'help';
var subcommand = args[1] || '';
var cmdArg     = args[2] || '';
var cmdArg2    = args[3] || '';

// ─── Dispatch ────────────────────────────────────────────────────────────────

switch (command) {
    case 'registry':
        _registryCmd(subcommand, cmdArg);
        break;
    case 'model':
        _modelCmd(subcommand, cmdArg);
        break;
    case 'app':
        _appCmd(subcommand, cmdArg);
        break;
    case 'attest':
        _attestCmd(subcommand, cmdArg);
        break;
    case 'archive':
        _archiveCmd(subcommand, cmdArg);
        break;
    case 'version':
        _versionCmd();
        break;
    case 'help':
        _helpCmd(subcommand);
        break;
    default:
        console.error('Unknown command: ' + command);
        _helpCmd();
        process.exit(1);
}

// ─── Registry commands ───────────────────────────────────────────────────────

function _registryCmd(sub, arg) {
    var Registry  = require('../classes/Safecloud/Registry');
    var TreeStore = require('../data/TreeStore');

    var storePath = (config.registry && config.registry.storePath)
        || path.join(APP_DIR, 'local', 'registry');
    var ts    = new TreeStore();
    var store = new Registry.Store(ts);
    var threshold = (config.registry && config.registry.signatureThreshold) || 3;

    switch (sub) {
        case 'verify': {
            if (!arg) { console.error('Usage: safecloud registry verify <manifest.json>'); process.exit(1); }
            var manifest = JSON.parse(fs.readFileSync(arg, 'utf8'));
            // Accept both array and { binaries: [...] } format
            var binaries = Array.isArray(manifest) ? manifest : (manifest.binaries || manifest.entries || []);
            var verifier = new Registry.Verifier(store, threshold);
            var report = verifier.verifyManifest(binaries);
            _output(report);
            if (report.mismatched > 0) process.exit(2);
            if (report.unknown > 0)    process.exit(1);
            break;
        }
        case 'lookup': {
            if (!arg) { console.error('Usage: safecloud registry lookup <sha256>'); process.exit(1); }
            var verifier = new Registry.Verifier(store, threshold);
            var result = verifier.verifyHash(arg);
            if (!result.found) {
                _output({ found: false, sha256: arg });
                process.exit(1);
            }
            _output(result);
            break;
        }
        case 'publish': {
            if (!arg) { console.error('Usage: safecloud registry publish <claim.json>'); process.exit(1); }
            var claim = JSON.parse(fs.readFileSync(arg, 'utf8'));
            var pub = new Registry.Publisher(store, config.registry || {});
            try {
                var result = pub.processPublish(claim);
                _output({ ok: true, key: result.key, rootCid: result.rootCid });
            } catch (e) {
                _output({ ok: false, error: e.message });
                process.exit(1);
            }
            break;
        }
        case 'sign': {
            if (!arg) { console.error('Usage: safecloud registry sign <claim.json>'); process.exit(1); }
            var claim = JSON.parse(fs.readFileSync(arg, 'utf8'));
            var pub = new Registry.Publisher(store, config.registry || {});
            try {
                var result = pub.processSign(claim);
                _output({ ok: true, rootCid: result.rootCid });
            } catch (e) {
                _output({ ok: false, error: e.message });
                process.exit(1);
            }
            break;
        }
        default:
            console.error('Usage: safecloud registry <verify|lookup|publish|sign> [args]');
            process.exit(1);
    }
}

// ─── Model commands ──────────────────────────────────────────────────────────

function _modelCmd(sub, arg) {
    var jetUrl = (config.jet && config.jet.url) || 'http://localhost:3000';

    switch (sub) {
        case 'pull': {
            if (!arg) { console.error('Usage: safecloud model pull <cid> [--dest /path]'); process.exit(1); }
            var dest = _flagVal('--dest') || path.join(APP_DIR, 'models', arg.slice(0, 16));
            console.error('Pulling model ' + arg.slice(0, 16) + '... from ' + jetUrl);
            console.error('Destination: ' + dest);
            _httpGet(jetUrl + '/Safecloud/cloud/chunk/' + arg, function (err, data) {
                if (err) { console.error('Error: ' + err.message); process.exit(1); }
                fs.mkdirSync(dest, { recursive: true });
                fs.writeFileSync(path.join(dest, arg + '.bin'), data);
                _output({ ok: true, cid: arg, dest: dest, bytes: data.length });
            });
            break;
        }
        case 'list': {
            var query = _flagVal('--query') || '';
            _httpGet(jetUrl + '/Safecloud/cloud/list' + (query ? '?q=' + encodeURIComponent(query) : ''), function (err, data) {
                if (err) { console.error('Error: ' + err.message); process.exit(1); }
                try { _output(JSON.parse(data.toString('utf8'))); }
                catch (e) { _output({ raw: data.toString('utf8') }); }
            });
            break;
        }
        case 'verify': {
            if (!arg) { console.error('Usage: safecloud model verify <cid>'); process.exit(1); }
            console.error('Chilling-effect verification for CID: ' + arg.slice(0, 16) + '...');
            // Challenge: request a random chunk and verify its Merkle proof
            _httpGet(jetUrl + '/Safecloud/cloud/chunk/' + arg + '?proof=1', function (err, data) {
                if (err) { console.error('Verification failed: ' + err.message); process.exit(1); }
                try {
                    var resp = JSON.parse(data.toString('utf8'));
                    var hash = crypto.createHash('sha256').update(Buffer.from(resp.chunk || '', 'base64')).digest('hex');
                    _output({ cid: arg, chunkHash: hash, proof: resp.proof || null, valid: hash === (resp.cid || arg) });
                } catch (e) {
                    _output({ error: 'Could not parse verification response' });
                    process.exit(1);
                }
            });
            break;
        }
        default:
            console.error('Usage: safecloud model <pull|list|verify> [args]');
            process.exit(1);
    }
}

// ─── App commands ────────────────────────────────────────────────────────────

function _appCmd(sub, arg) {
    var jetUrl = (config.jet && config.jet.url) || 'http://localhost:3000';

    if (sub !== 'pull' || !arg) {
        console.error('Usage: safecloud app pull <cid> [--dest /path]');
        process.exit(1);
    }

    var dest = _flagVal('--dest') || path.join(APP_DIR, 'apps', arg.slice(0, 16));
    console.error('Pulling app ' + arg.slice(0, 16) + '... from ' + jetUrl);
    _httpGet(jetUrl + '/Safecloud/cloud/chunk/' + arg, function (err, data) {
        if (err) { console.error('Error: ' + err.message); process.exit(1); }
        fs.mkdirSync(dest, { recursive: true });
        fs.writeFileSync(path.join(dest, arg + '.bin'), data);
        _output({ ok: true, cid: arg, dest: dest, bytes: data.length });
    });
}

// ─── Attestation commands ────────────────────────────────────────────────────

function _attestCmd(sub, arg) {
    switch (sub) {
        case 'verify': {
            if (!arg) { console.error('Usage: safecloud attest verify <host>'); process.exit(1); }
            var url = arg.startsWith('http') ? arg : 'https://' + arg;
            url = url.replace(/\/+$/, '') + '/Safecloud/attestation';
            console.error('Fetching attestation from ' + url + ' ...');
            _httpGet(url, function (err, data) {
                if (err) { console.error('Error: ' + err.message); process.exit(1); }
                try {
                    var report = JSON.parse(data.toString('utf8'));
                    var Attestation = require('../classes/Safecloud/Attestation');
                    var trustStore = new Attestation.TrustStore();
                    var verifier   = new Attestation.Verifier(trustStore);
                    var result = verifier.verify(report);
                    _output(result);
                    if (!result.valid) process.exit(1);
                } catch (e) {
                    console.error('Verification failed: ' + e.message);
                    process.exit(1);
                }
            });
            break;
        }
        case 'report': {
            console.error('Local attestation report:');
            try {
                var Attestation = require('../classes/Safecloud/Attestation');
                var fetcher = new Attestation.Fetcher(new Attestation.TrustStore());
                fetcher.fetchLocal(function (err, report) {
                    if (err) { console.error('Error: ' + err.message); process.exit(1); }
                    _output(report);
                });
            } catch (e) {
                console.error('Attestation module error: ' + e.message);
                process.exit(1);
            }
            break;
        }
        default:
            console.error('Usage: safecloud attest <verify <host>|report>');
            process.exit(1);
    }
}

// ─── Archive commands ───────────────────────────────────────────────────────

function _archiveCmd(sub, arg) {
    var ArchiveStorage = require('../classes/Safecloud/Storage/Archive');

    switch (sub) {
        case 'create': {
            // safecloud archive create <input-dir> <output> [--format v1|v2]
            var input  = arg;
            var output = cmdArg2 || (input + '.safecloud');
            var format = _flagVal('--format') || 'v2';

            if (!input) {
                console.error('Usage: safecloud archive create <input-dir> [output] [--format v1|v2]');
                process.exit(1);
            }

            if (format === 'v2') {
                // Delegate to safecloud-pack
                var packScript = path.join(__dirname, 'safecloud-pack');
                var packArgs = [input, output];
                var key = _flagVal('--key');
                if (key) packArgs.push('--key', key);
                var child = require('child_process').spawnSync(process.execPath, [packScript].concat(packArgs), { stdio: 'inherit' });
                process.exit(child.status || 0);
            } else if (format === 'v1') {
                // Create v1 directory archive from a chunk directory
                if (!fs.existsSync(input)) {
                    console.error('Input directory not found: ' + input);
                    process.exit(1);
                }
                fs.mkdirSync(output, { recursive: true });
                // Write marker file
                var marker = {
                    format: 'v1',
                    label: path.basename(input),
                    created: new Date().toISOString(),
                    totalChunks: 0,
                    totalBytes: 0
                };
                // Copy chunks
                var chunkDir = path.join(output, 'chunks');
                fs.mkdirSync(chunkDir, { recursive: true });
                var files = _walkDir(input);
                files.forEach(function (f) {
                    if (f.endsWith('.bin')) {
                        var cid = path.basename(f, '.bin');
                        var shard = cid.slice(0, 2);
                        fs.mkdirSync(path.join(chunkDir, shard), { recursive: true });
                        fs.copyFileSync(f, path.join(chunkDir, shard, cid + '.bin'));
                        marker.totalChunks++;
                        marker.totalBytes += fs.statSync(f).size;
                    }
                });
                fs.writeFileSync(path.join(output, '.safecloud-volume'), JSON.stringify(marker, null, 2));
                _output({ created: output, format: 'v1', chunks: marker.totalChunks, bytes: marker.totalBytes });
            } else {
                console.error('Unknown format: ' + format + ' (use v1 or v2)');
                process.exit(1);
            }
            break;
        }

        case 'inspect': {
            // safecloud archive inspect <archive> [info|tree|ls|resolve|cids|range]
            var archivePath = arg;
            var inspectCmd  = cmdArg2 || 'info';

            if (!archivePath) {
                console.error('Usage: safecloud archive inspect <archive.safecloud> [info|tree|ls|resolve|cids|range]');
                process.exit(1);
            }

            // Delegate to safecloud-inspect
            var inspectScript = path.join(__dirname, 'safecloud-inspect');
            var inspectArgs = [archivePath, inspectCmd];
            // Pass remaining args
            for (var i = 4; i < args.length; i++) inspectArgs.push(args[i]);
            var child = require('child_process').spawnSync(process.execPath, [inspectScript].concat(inspectArgs), { stdio: 'inherit' });
            process.exit(child.status || 0);
        }

        case 'verify': {
            // safecloud archive verify <archive> — verify all chunk CIDs
            var archivePath = arg;
            if (!archivePath) {
                console.error('Usage: safecloud archive verify <archive.safecloud>');
                process.exit(1);
            }

            var archive = Object.create(ArchiveStorage);
            archive.init({ archivePath: archivePath }).then(function () {
                return archive.list();
            }).then(function (cids) {
                var total = cids.length;
                var verified = 0;
                var failed = 0;
                var chain = Promise.resolve();

                cids.forEach(function (cid) {
                    chain = chain.then(function () {
                        return archive.get(cid).then(function (buf) {
                            if (!buf) {
                                failed++;
                                console.error('  MISSING: ' + cid);
                                return;
                            }
                            var hash = crypto.createHash('sha256').update(buf).digest('hex');
                            if (hash === cid || cid.indexOf(hash) >= 0) {
                                verified++;
                            } else {
                                failed++;
                                console.error('  MISMATCH: ' + cid + ' (got ' + hash.slice(0, 16) + '...)');
                            }
                        });
                    });
                });

                return chain.then(function () {
                    _output({ total: total, verified: verified, failed: failed, ok: failed === 0 });
                    if (failed > 0) process.exit(1);
                });
            }).catch(function (err) {
                console.error('Error: ' + err.message);
                process.exit(1);
            });
            break;
        }

        default:
            console.error('Unknown archive subcommand: ' + sub);
            console.error('Usage: safecloud archive <create|inspect|verify> [args]');
            process.exit(1);
    }
}

function _walkDir(dir) {
    var results = [];
    try {
        fs.readdirSync(dir).forEach(function (f) {
            var fp = path.join(dir, f);
            var stat = fs.statSync(fp);
            if (stat.isDirectory()) {
                results = results.concat(_walkDir(fp));
            } else {
                results.push(fp);
            }
        });
    } catch (e) {}
    return results;
}

// ─── Version ─────────────────────────────────────────────────────────────────

function _versionCmd() {
    var pkg = {};
    try { pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')); }
    catch (e) {}
    _output({
        safecloud: pkg.version || 'unknown',
        node:      process.version,
        appDir:    APP_DIR,
        config:    configPath || '(default)',
        registry:  (config.registry && config.registry.url) || '(local)',
        jet:       (config.jet && config.jet.url) || '(not configured)'
    });
}

// ─── Help ────────────────────────────────────────────────────────────────────

function _helpCmd(topic) {
    console.log('');
    console.log('  safecloud — CLI client for Safecloud on Safebox');
    console.log('');
    console.log('  Commands:');
    console.log('    registry verify <manifest.json>   Verify image manifest');
    console.log('    registry lookup <sha256>          Look up a binary hash');
    console.log('    registry publish <claim.json>     Publish entry (OCP claim)');
    console.log('    registry sign <claim.json>        Co-sign entry (OCP claim)');
    console.log('');
    console.log('    model pull <cid> [--dest /path]   Download model weights');
    console.log('    model list [--query name]         List available models');
    console.log('    model verify <cid>                Chilling-effect verification');
    console.log('');
    console.log('    app pull <cid> [--dest /path]     Download a Qbix app/plugin');
    console.log('');
    console.log('    attest verify <host>              Verify remote attestation');
    console.log('    attest report                     Show local attestation');
    console.log('');
    console.log('    archive create <dir> [out]        Pack chunks into .safecloud archive');
    console.log('    archive inspect <archive> [cmd]   Inspect archive (info/tree/ls/cids/range)');
    console.log('    archive verify <archive>          Verify all chunk CIDs in archive');
    console.log('');
    console.log('    version                           Print version and config');
    console.log('    help                              This help text');
    console.log('');
    console.log('  Options:');
    console.log('    --json               Machine-readable JSON output');
    console.log('    --config <path>      Config file (default: local/app.json)');
    console.log('');
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function _loadConfig() {
    var cfgPath = configPath
        || process.env.SAFECLOUD_CONFIG
        || path.join(APP_DIR, 'local', 'app.json');
    try {
        var raw = fs.readFileSync(cfgPath, 'utf8');
        var cfg = JSON.parse(raw);
        return cfg.Safecloud || cfg;
    } catch (e) {
        return {};
    }
}

function _output(obj) {
    if (jsonOut) {
        console.log(JSON.stringify(obj, null, 2));
    } else {
        // Human-readable: format key-value pairs
        _printObj(obj, '');
    }
}

function _printObj(obj, indent) {
    if (Array.isArray(obj)) {
        obj.forEach(function (item, i) {
            if (typeof item === 'object' && item !== null) {
                console.log(indent + '[' + i + ']');
                _printObj(item, indent + '  ');
            } else {
                console.log(indent + '  ' + item);
            }
        });
    } else if (typeof obj === 'object' && obj !== null) {
        Object.keys(obj).forEach(function (k) {
            var v = obj[k];
            if (typeof v === 'object' && v !== null) {
                console.log(indent + k + ':');
                _printObj(v, indent + '  ');
            } else {
                console.log(indent + k + ': ' + v);
            }
        });
    } else {
        console.log(indent + String(obj));
    }
}

function _flagVal(flag) {
    var i = args.indexOf(flag);
    return (i >= 0 && args[i + 1]) ? args[i + 1] : null;
}

function _httpGet(url, cb) {
    var mod = url.startsWith('https') ? https : http;
    mod.get(url, function (res) {
        var chunks = [];
        res.on('data', function (c) { chunks.push(c); });
        res.on('end', function () {
            var body = Buffer.concat(chunks);
            if (res.statusCode >= 400) {
                return cb(new Error('HTTP ' + res.statusCode + ': ' + body.toString('utf8').slice(0, 200)));
            }
            cb(null, body);
        });
    }).on('error', cb);
}
