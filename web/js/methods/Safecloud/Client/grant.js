/**
 * Q.Safecloud.Client.grant — produce a capability for one or more subtree nodes.
 *
 * LINK PATH MODEL:
 *   Grants are now link-path based, not {start,end} range based.
 *   A grant at path ["track","data","0","1"] covers all chunks in that subtree.
 *   Non-contiguous access = array of grants at different paths.
 *
 * Single-manifest form:
 *   grant(manifest, rootKey, { linkPaths, readLevel, exp }, callback)
 *
 * Multi-version form:
 *   grant(null, null, { videoManifest, videoKey, ... }, callback)
 *
 * Index-only form:
 *   grant(manifest, rootKey, { indexOnly: true }, callback)
 */

Q.exports(function (Q, _) {
    // Q.Crypto.sign()'s ES256 path returns proof.signature/proof.publicKey
    // as raw Uint8Array — fine as long as a grant only ever travels as a
    // live in-memory object (e.g. straight into Jets.get()), but a grant
    // that has to survive JSON.stringify() (this codebase's own
    // createShareLink.js teaser mode does exactly that, to post it to the
    // server for storage) silently mangles a Uint8Array into a plain
    // object with numeric-string keys ("0","1",...) — JSON has no typed-
    // array notation, so JSON.stringify just serializes it like any other
    // object. That object is byte-for-byte unrecoverable as-is server
    // side (confirmed live: "Q.Crypto: expected Buffer or Uint8Array, got
    // object"). Base64-encoding here — same treatment already given to
    // `secret` a few lines below — keeps every grant this module returns
    // safe to pass through JSON at any point in its life, not just the
    // ones a given caller happens to serialize today.
    function _proofForTransport(proof) {
        if (!proof) { return proof; }
        return Q.extend({}, proof, {
            signature: Q.Data.toBase64(proof.signature),
            publicKey: Q.Data.toBase64(proof.publicKey)
        });
    }

    function Q_Safecloud_Client_grant(manifest, rootKey, options, callback) {
        if (typeof options === 'function') { callback = options; options = {}; }
        options = options || {};

        if (!manifest && !rootKey && options.videoManifest) {
            return _grantMultiVersion(options, callback);
        }
        if (options.indexOnly) {
            return _grantIndex(manifest, rootKey, options, callback);
        }

        var rkBytes = (typeof rootKey === 'string')
            ? Q.Data.fromBase64(rootKey) : rootKey;

        // Default: grant the full data track root (covers all chunks)
        var linkPaths  = options.linkPaths  || [['track', 'data']];
        var readLevel  = options.readLevel  || 'content';
        var writeLevel = options.writeLevel || null;
        var adminLevel = options.adminLevel || null;
        var format     = options.format     || 'ES256';
        var exp        = options.exp        || null;

        var readLevelNum = _.levelFromLabel('read',  readLevel  || 'content');
        var writeLevelNum = writeLevel ? _.levelFromLabel('write', writeLevel) : 0;
        var adminLevelNum = adminLevel ? _.levelFromLabel('admin', adminLevel) : 0;

        var _promise = Promise.all([
            _.deriveEncryptionRoot(rkBytes),
            _.deriveAccessRootBytes(rkBytes)
        ]).then(function (roots) {
            var encRoot = roots[0].secret;
            var accRoot = roots[1].secret;

            var grantPromises = linkPaths.map(function (linkPath) {
                // Build the full context for the tip delegation
                var ctxObj = {
                    rootCid:    manifest.rootCid,
                    link:       linkPath,
                    readLevel:  readLevelNum,
                    writeLevel: writeLevelNum,
                    adminLevel: adminLevelNum
                };
                if (exp) { ctxObj.exp = exp; }
                var tipContext = JSON.stringify(ctxObj);

                // Derive encryption subtreeKey at this path (with full context at tip)
                // Encryption tree: always use '{}' context — rootCid is unknown
                // at encryption time and must not affect the derived key.
                var encKeyPromise = _.deriveByPath(encRoot, linkPath, '{}');

                // Access tree: full tipContext binds the grant to rootCid, level, expiry
                var accessProofPromise = _.deriveByAccessPath(accRoot, linkPath, tipContext);

                return Promise.all([encKeyPromise, accessProofPromise])
                    .then(function (results) {
                        var encDel    = results[0]; // encryption key at tip
                        var accessDel = results[1]; // access proof at tip

                        // Compute leaf range covered by this path (for consumer reference)
                        var range = _.leafRangeForPath(linkPath, manifest);

                        return {
                            link:         linkPath,
                            secret:       Q.Data.toBase64(encDel.secret),
                            publicKey:    encDel.publicKey ? Q.Data.toBase64(encDel.publicKey) : undefined,
                            statement:    accessDel.statement,
                            proof:        _proofForTransport(accessDel.proof),
                            // Convenience fields for consumers
                            start:        range.start,
                            end:          range.end
                        };
                    });
            });

            return Promise.all(grantPromises);
        }).then(function (grants) {
            var result = {
                rootCid:    manifest.rootCid,
                grants:     grants,
                manifest:   manifest,
                readLevel:  readLevel,
                writeLevel: writeLevel,
                adminLevel: adminLevel
            };
            if (callback) { callback(null, result); }
            return result;
        });

        if (!callback) { return _promise; }
        _promise.catch(function (err) { callback(err); });
    }

    // ── Index track grant ─────────────────────────────────────────────────────

    function _grantIndex(manifest, rootKey, options, callback) {
        var rkBytes = (typeof rootKey === 'string')
            ? Q.Data.fromBase64(rootKey) : rootKey;
        var exp         = options.exp || null;
        var readLevelNum = _.levelFromLabel('read', options.readLevel || 'content');

        var linkPath = ['track', 'index'];
        var ctxObj   = { rootCid: manifest.rootCid, link: linkPath, readLevel: readLevelNum };
        if (exp) { ctxObj.exp = exp; }
        var tipContext = JSON.stringify(ctxObj);

        var _p = Promise.all([
            _.deriveEncryptionRoot(rkBytes),
            _.deriveAccessRootBytes(rkBytes)
        ]).then(function (roots) {
            return Promise.all([
                _.deriveByPath(roots[0].secret, linkPath, '{}'),          // enc: no tipContext
                _.deriveByAccessPath(roots[1].secret, linkPath, tipContext)  // access: full context
            ]);
        }).then(function (results) {
            var encDel    = results[0];
            var accessDel = results[1];
            var result = {
                rootCid:    manifest.rootCid,
                indexGrant: {
                    link:      linkPath,
                    secret:    Q.Data.toBase64(encDel.secret),
                    publicKey: encDel.publicKey ? Q.Data.toBase64(encDel.publicKey) : undefined,
                    statement: accessDel.statement,
                    proof:     _proofForTransport(accessDel.proof)
                },
                manifest: manifest
            };
            if (callback) { callback(null, result); }
            return result;
        });

        if (!callback) { return _p; }
        _p.catch(function (err) { callback(err); });
    }

    // ── Multi-version grant ───────────────────────────────────────────────────

    function _grantMultiVersion(options, callback) {
        var vm        = options.videoManifest;
        var videoKey  = options.videoKey;
        var labels    = options.versions || (vm.versions || []).map(function (v) { return v.label; });
        var timeStart = options.timeStart || 0;
        var timeEnd   = options.timeEnd   || vm.duration;
        var cdur      = vm.chunkDuration;

        var vkBytes = (typeof videoKey === 'string')
            ? Q.Data.fromBase64(videoKey) : videoKey;

        // Convert time range → minimal set of link paths covering those chunks.
        // _pathsCoveringRange computes this precisely via subtree greedy selection.
        var chunkStart = Math.floor(timeStart / cdur);

        var vp = labels.map(function (label) {
            var vi = vm.versions.find(function (v) { return v.label === label; });
            if (!vi) { return Promise.resolve(null); }
            var vmanifest = vi.manifest;
            var chunkEnd  = Math.min(Math.ceil(timeEnd / cdur), vmanifest.chunkCount);

            // Find the smallest set of subtree paths covering [chunkStart, chunkEnd)
            var linkPaths = _pathsCoveringRange(chunkStart, chunkEnd, vmanifest);

            return _.deriveVersionKey(vkBytes, label).then(function (vDel) {
                return Q.Safecloud.Client.grant(vmanifest, vDel.secret, {
                    linkPaths:  linkPaths,
                    readLevel:  options.readLevel  || 'content',
                    writeLevel: options.writeLevel || null,
                    adminLevel: options.adminLevel || null,
                    format:     options.format     || 'ES256',
                    exp:        options.exp        || null
                });
            }).then(function (gr) {
                return { label: label, grants: gr.grants, manifest: vmanifest };
            });
        });

        var _p = Promise.all(vp).then(function (vgs) {
            var versionsMap = {};
            vgs.forEach(function (vg) {
                if (vg) { versionsMap[vg.label] = { grants: vg.grants, manifest: vg.manifest }; }
            });
            var result = {
                type:      'safecloud.videocapability',
                timeStart: timeStart,
                timeEnd:   timeEnd,
                versions:  versionsMap
            };
            if (callback) { callback(null, result); }
            return result;
        });

        if (!callback) { return _p; }
        _p.catch(function (err) { callback(err); });
    }

    // ── Time-range grant (Innovation 3 — Temporal Trees) ─────────────────────

    /**
     * grant.timeRange(chatRoot, options, callback)
     *
     * INNOVATION 3 — Temporal Trees:
     *   Produce one topic grant per time-path covering the given date range.
     *   The grant allows the holder to decrypt only messages from days within
     *   [startDate, endDate] (inclusive) at the chosen granularity.
     *
     * chatRoot   — Uint8Array — the chat-level encryption root (derived from
     *               the manifest root key).
     * options:
     *   startDate    {Date|string}  required
     *   endDate      {Date|string}  required
     *   granularity  {string}       'day'|'week'|'month'|'quarter'|'year'
     *                               default 'day'
     *   readLevel    {string}       default 'content'
     *   exp          {number}       optional expiry (unix seconds)
     *   format       {string}       default 'ES256'
     * callback(err, {
     *   startDate, endDate, granularity,
     *   timePaths: Array<string[]>,
     *   grants: Array<{ timePath, secret, statement, proof, readLevel }>
     * })
     */
    Q_Safecloud_Client_grant.timeRange = function (chatRoot, options, callback) {
        if (typeof options === 'function') { callback = options; options = {}; }
        options = options || {};

        var startDate   = options.startDate instanceof Date
            ? options.startDate : new Date(options.startDate);
        var endDate     = options.endDate instanceof Date
            ? options.endDate   : new Date(options.endDate);
        var granularity = options.granularity || 'day';
        var readLevel   = options.readLevel   || 'content';
        var exp         = options.exp         || null;

        if (isNaN(startDate)) { return callback(new Error('grant.timeRange: invalid startDate')); }
        if (isNaN(endDate))   { return callback(new Error('grant.timeRange: invalid endDate')); }
        if (endDate < startDate) {
            return callback(new Error('grant.timeRange: endDate must be >= startDate'));
        }

        var chatRootBytes = (typeof chatRoot === 'string')
            ? Q.Data.fromBase64(chatRoot) : chatRoot;

        var timePaths = _.timePathsForRange(startDate, endDate, granularity);

        if (timePaths.length === 0) {
            return callback(new Error('grant.timeRange: no time paths for given range'));
        }

        var readLevelNum = _.levelFromLabel('read', readLevel);

        var grantPromises = timePaths.map(function (timePath) {
            var ctxObj = { timePath: timePath, readLevel: readLevelNum };
            if (exp) { ctxObj.exp = exp; }
            var tipContext = JSON.stringify(ctxObj);

            return _.deriveByTimePath(chatRootBytes, timePath, tipContext)
                .then(function (del) {
                    var proof = del.proof;
                    if (proof && proof.signature && ArrayBuffer.isView(proof.signature)) {
                        proof = {
                            signature: Q.Data.toBase64(proof.signature),
                            publicKey: Q.Data.toBase64(proof.publicKey)
                        };
                    }
                    return {
                        timePath:  timePath,
                        secret:    Q.Data.toBase64(del.secret),
                        publicKey: del.publicKey ? Q.Data.toBase64(del.publicKey) : undefined,
                        statement: del.statement,
                        proof:     proof,
                        readLevel: readLevel
                    };
                });
        });

        Promise.all(grantPromises)
            .then(function (grants) {
                callback(null, {
                    startDate:   startDate,
                    endDate:     endDate,
                    granularity: granularity,
                    timePaths:   timePaths,
                    grants:      grants
                });
            })
            .catch(function (err) { callback(err); });
    };

    /**
     * Find the minimal set of link paths whose union covers [chunkStart, chunkEnd).
     * Uses a greedy approach: take the largest subtree that fits within the range.
     * Falls back to the root path if the range covers most of the tree.
     */
    function _pathsCoveringRange(chunkStart, chunkEnd, manifest) {
        if (chunkStart <= 0 && chunkEnd >= manifest.chunkCount) {
            return [['track', 'data']]; // whole tree
        }
        var treeN     = manifest.treeN     || 2;
        var treeDepth = manifest.treeDepth || 1;
        var paths     = [];

        function collect(path, nodeStart, nodeSize, depth) {
            var nodeEnd = nodeStart + nodeSize;
            // No overlap
            if (nodeEnd <= chunkStart || nodeStart >= chunkEnd) { return; }
            // Fully covered
            if (nodeStart >= chunkStart && nodeEnd <= chunkEnd) {
                paths.push(path.slice());
                return;
            }
            // Partial overlap — recurse into children
            if (depth >= treeDepth) {
                paths.push(path.slice()); // leaf
                return;
            }
            var childSize = nodeSize / treeN;
            for (var i = 0; i < treeN; i++) {
                path.push(String(i));
                collect(path, nodeStart + i * childSize, childSize, depth + 1);
                path.pop();
            }
        }

        var totalLeaves = Math.pow(treeN, treeDepth);
        collect(['track', 'data'], 0, totalLeaves, 0);
        return paths.length > 0 ? paths : [['track', 'data']];
    }

    return Q_Safecloud_Client_grant;
});
