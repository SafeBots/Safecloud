#!/usr/bin/env node
'use strict';
/**
 * git-remote-safecloud — Read-only git remote helper for Safecloud backups.
 *
 * Usage:
 *   git clone safecloud://<folderId>
 *   git log safecloud://<folderId>
 *   git diff HEAD~5..HEAD -- file.txt
 *
 * This helper materializes git objects on demand from the IPLD manifest tree
 * stored in Streams messages. Strictly read-only — no push support.
 *
 * Git invokes this binary with two arguments:
 *   git-remote-safecloud <remote-name> <url>
 *
 * Then sends commands on stdin, expects responses on stdout.
 */

var fs       = require('fs');
var path     = require('path');
var readline = require('readline');
var os       = require('os');
var GitView  = require('../classes/Safecloud/Backup/GitView');

// ── Parse arguments ──────────────────────────────────────────────────────────

var remoteName = process.argv[2] || 'origin';
var remoteUrl  = process.argv[3] || '';

// Extract folderId from URL: safecloud://<folderId> or safecloud://<userId>/<folderId>
var urlMatch = remoteUrl.match(/^safecloud:\/\/(.+)$/);
if (!urlMatch) {
    process.stderr.write('fatal: invalid safecloud URL: ' + remoteUrl + '\n');
    process.stderr.write('  expected: safecloud://<folderId> or safecloud://<userId>/<folderId>\n');
    process.exit(1);
}
var folderId = urlMatch[1];

// ── Cache directory ──────────────────────────────────────────────────────────

var cacheDir = path.join(os.homedir(), '.safecloud', 'git-cache', folderId.replace(/\//g, '_'));
if (!fs.existsSync(cacheDir)) {
    fs.mkdirSync(cacheDir, { recursive: true });
}

// ── Streams + Jets client stubs ──────────────────────────────────────────────
// In production these connect to the running Safecloud agent via its local API.
// The agent handles authentication and chunk decryption.

function getAgentPort() {
    var pidFile = path.join(os.homedir(), '.safecloud', 'agent.pid');
    if (fs.existsSync(pidFile)) {
        try {
            var info = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
            return info.port || 7291;
        } catch (e) {
            return 7291;
        }
    }
    return 7291;
}

var agentPort = getAgentPort();
var http = require('http');

function agentRequest(endpoint, callback) {
    var opts = {
        hostname: '127.0.0.1',
        port: agentPort,
        path: endpoint,
        method: 'GET',
        headers: { 'Accept': 'application/json' }
    };
    var req = http.request(opts, function (res) {
        var body = '';
        res.on('data', function (chunk) { body += chunk; });
        res.on('end', function () {
            try {
                callback(null, JSON.parse(body));
            } catch (e) {
                callback(new Error('Invalid JSON from agent: ' + body));
            }
        });
    });
    req.on('error', function (err) {
        callback(err);
    });
    req.end();
}

function agentRequestAsync(endpoint) {
    return new Promise(function (resolve, reject) {
        agentRequest(endpoint, function (err, data) {
            if (err) { reject(err); } else { resolve(data); }
        });
    });
}

// ── Commit materialization ───────────────────────────────────────────────────

var commitCache = {};  // ordinal → { sha, treeSha }

async function materializeCommits() {
    var messages;
    try {
        messages = await agentRequestAsync('/api/git/commits?folder=' + encodeURIComponent(folderId));
    } catch (e) {
        process.stderr.write('warning: could not reach safecloud agent at localhost:' + agentPort + '\n');
        process.stderr.write('  make sure the agent is running: safecloud-agent start\n');
        return [];
    }

    if (!Array.isArray(messages)) {
        messages = messages.commits || [];
    }

    var commits = [];
    var parentSha = null;

    for (var i = 0; i < messages.length; i++) {
        var msg = messages[i];
        msg.parentCommitSha = parentSha;

        // Get tree SHA for this manifest
        var treeSha;
        try {
            var treeData = await agentRequestAsync(
                '/api/git/tree?folder=' + encodeURIComponent(folderId) +
                '&manifest=' + encodeURIComponent(msg.manifestCid)
            );
            treeSha = treeData.treeSha;
        } catch (e) {
            treeSha = GitView.computeSha('tree', Buffer.alloc(0));
        }

        var commitContent = GitView.commitFromMessage(msg, treeSha);
        var sha = GitView.computeSha('commit', commitContent);

        commitCache[msg.ordinal] = { sha: sha, treeSha: treeSha, content: commitContent };
        parentSha = sha;
        commits.push({ sha: sha, ordinal: msg.ordinal });
    }

    return commits;
}

// ── Command handler ──────────────────────────────────────────────────────────

var rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false
});

var fetchBatch = [];

rl.on('line', function (line) {
    line = line.trim();

    if (line === 'capabilities') {
        process.stdout.write('fetch\n');
        process.stdout.write('\n');
        return;
    }

    if (line === 'list') {
        handleList();
        return;
    }

    if (line.indexOf('fetch ') === 0) {
        var parts = line.split(' ');
        fetchBatch.push({ sha: parts[1], ref: parts[2] });
        return;
    }

    if (line === '' && fetchBatch.length > 0) {
        handleFetch(fetchBatch).then(function () {
            fetchBatch = [];
            process.stdout.write('\n');
        }).catch(function (err) {
            process.stderr.write('error: ' + err.message + '\n');
            fetchBatch = [];
            process.stdout.write('\n');
        });
        return;
    }

    if (line === '') {
        // empty line — ignore
        return;
    }

    process.stderr.write('warning: unknown command: ' + line + '\n');
});

rl.on('close', function () {
    process.exit(0);
});

// ── List refs ────────────────────────────────────────────────────────────────

function handleList() {
    materializeCommits().then(function (commits) {
        if (commits.length === 0) {
            process.stdout.write('\n');
            return;
        }
        var head = commits[commits.length - 1];
        process.stdout.write(head.sha + ' HEAD\n');
        process.stdout.write(head.sha + ' refs/heads/main\n');
        process.stdout.write('\n');
    }).catch(function (err) {
        process.stderr.write('error listing refs: ' + err.message + '\n');
        process.stdout.write('\n');
    });
}

// ── Fetch objects ────────────────────────────────────────────────────────────

async function handleFetch(batch) {
    // Materialize all commits if not already done
    if (Object.keys(commitCache).length === 0) {
        await materializeCommits();
    }

    var objects = [];

    // Collect all requested commits and their trees/blobs
    for (var i = 0; i < batch.length; i++) {
        var requestedSha = batch[i].sha;

        // Find the commit
        var ordinals = Object.keys(commitCache);
        for (var j = 0; j < ordinals.length; j++) {
            var cached = commitCache[ordinals[j]];
            if (cached.sha === requestedSha) {
                objects.push({ type: 'commit', content: cached.content });

                // Fetch tree objects from agent
                try {
                    var treeObjects = await agentRequestAsync(
                        '/api/git/objects?folder=' + encodeURIComponent(folderId) +
                        '&commit=' + encodeURIComponent(requestedSha)
                    );
                    if (treeObjects && Array.isArray(treeObjects.objects)) {
                        for (var k = 0; k < treeObjects.objects.length; k++) {
                            var obj = treeObjects.objects[k];
                            objects.push({
                                type: obj.type,
                                content: Buffer.from(obj.content, 'base64')
                            });
                        }
                    }
                } catch (e) {
                    process.stderr.write('warning: could not fetch tree objects: ' + e.message + '\n');
                }
                break;
            }
        }
    }

    if (objects.length > 0) {
        // Write packfile to a temp location, then tell git where it is
        var packfile = GitView.writePackfile(objects);
        var packPath = path.join(cacheDir, 'tmp-pack-' + Date.now() + '.pack');
        fs.writeFileSync(packPath, packfile);

        // Write the pack index
        // For simplicity, pipe packfile data directly
        process.stdout.write('packfile\n');
        // In a real implementation, we'd pipe the packfile via sideband
        // For now, write loose objects to GIT_DIR
        var gitDir = process.env.GIT_DIR || '.git';
        var objectsDir = path.join(gitDir, 'objects');

        for (var m = 0; m < objects.length; m++) {
            var o = objects[m];
            var sha = GitView.computeSha(o.type, o.content);
            var loose = GitView.formatObject(o.type, o.content);
            var objDir = path.join(objectsDir, sha.slice(0, 2));
            var objPath = path.join(objDir, sha.slice(2));
            if (!fs.existsSync(objDir)) {
                fs.mkdirSync(objDir, { recursive: true });
            }
            if (!fs.existsSync(objPath)) {
                fs.writeFileSync(objPath, loose);
            }
        }

        // Clean up temp pack
        try { fs.unlinkSync(packPath); } catch (e) { /* ignore */ }
    }
}
