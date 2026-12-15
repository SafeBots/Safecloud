'use strict';
/**
 * Safecloud ContainerRegistry — OCI Distribution Spec v2 HTTP handler.
 *
 * Stores Docker/OCI image layers as encrypted, content-defined chunks
 * on the Drop mesh via CIDStore, and image manifests in memory (or
 * Streams messages in production).
 *
 * The module does NOT create its own HTTP server.  It exposes a single
 * `handleRequest(req, res, pathname, query)` method that the binary's
 * server calls when the path starts with `/v2/`.
 *
 * Usage (in launcher.js / remote.js):
 *
 *   var registry = new ContainerRegistry({
 *     cidStore:     cidStoreInstance,
 *     cdc:          cdcInstance,
 *     sharedFolder: sharedFolderInstance,
 *     auth:         function (req) { return { authenticated: true, userId: 'owner' }; }
 *   });
 *
 *   // Inside the HTTP request handler:
 *   if (pathname.indexOf('/v2/') === 0 || pathname === '/v2') {
 *     registry.handleRequest(req, res, pathname, query);
 *     return;
 *   }
 *
 * @module Safecloud/ContainerRegistry
 */

var crypto = require('crypto');

// ─── Helpers ────────────────────────────────────────────────────────────────

function _uuid() {
    return crypto.randomBytes(16).toString('hex');
}

function _sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function _jsonResponse(res, status, body) {
    var json = JSON.stringify(body);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(json),
        'Docker-Distribution-Api-Version': 'registry/2.0'
    });
    res.end(json);
}

function _emptyResponse(res, status, headers) {
    headers = headers || {};
    headers['Docker-Distribution-Api-Version'] = 'registry/2.0';
    res.writeHead(status, headers);
    res.end();
}

function _collectBody(req, maxSize) {
    return new Promise(function (resolve, reject) {
        var chunks = [];
        var size = 0;
        req.on('data', function (chunk) {
            size += chunk.length;
            if (size > (maxSize || 536870912)) { // 512MB default
                req.destroy();
                reject(new Error('Request body too large'));
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', function () {
            resolve(Buffer.concat(chunks, size));
        });
        req.on('error', reject);
    });
}

// ─── ContainerRegistry ──────────────────────────────────────────────────────

/**
 * @class ContainerRegistry
 * @constructor
 * @param {Object} options
 * @param {Object} options.cidStore      CIDStore instance
 * @param {Object} options.cdc           CDC instance (split method)
 * @param {Object} options.sharedFolder  SharedFolder instance (deriveKey, encrypt, decrypt)
 * @param {Function} [options.auth]      function(req) → { authenticated, userId }
 */
function ContainerRegistry(options) {
    if (!options) { throw new Error('ContainerRegistry: options required'); }
    if (!options.cidStore) { throw new Error('ContainerRegistry: cidStore required'); }

    this.cidStore     = options.cidStore;
    this.cdc          = options.cdc || null;
    this.sharedFolder = options.sharedFolder || null;
    this.auth         = options.auth || function () { return { authenticated: true, userId: 'anon' }; };

    // Mirror mode (4.7): pull-through cache from an upstream OCI registry.
    // When a pull misses locally, the registry fetches from the upstream,
    // encrypts, stores on Drops, and serves the local copy.
    // Set upstream to null to disable (local-only mode).
    this.upstream     = options.upstream || null;  // e.g. "https://registry-1.docker.io"

    // Digest enforcement (4.7): when true, tag-only pulls are rejected.
    // Callers must specify @sha256:... to pull. Prevents mutable-tag attacks.
    this.requireDigest = options.requireDigest || false;

    // Governance verifier (4.7): function(name, digest) → bool.
    // If set, pulls are rejected unless the verifier confirms that the
    // org's governance approved this specific image digest.
    this.governanceVerifier = options.governanceVerifier || null;

    // Internal state
    this._repositories = Object.create(null);  // name → { tags: {tag→digest}, manifests: {digest→obj} }
    this._layers       = {};  // digest → { chunkCids: [], size, uploadedAt }
    this._uploads      = {};  // uuid → { name, chunks: [Buffer], startedAt }
    this._mirrorLocks  = {};  // digest → Promise (prevents duplicate upstream fetches)
}

// ─── Public API ─────────────────────────────────────────────────────────────

/**
 * Handle an HTTP request on the /v2/ path.
 *
 * @param {Object} req        Node http.IncomingMessage
 * @param {Object} res        Node http.ServerResponse
 * @param {String} pathname   e.g. '/v2/', '/v2/_catalog', '/v2/myapp/manifests/latest'
 * @param {Object} query      Parsed query string
 * @returns {Boolean}  true if handled, false if not a /v2/ route
 */
ContainerRegistry.prototype.handleRequest = function handleRequest(req, res, pathname, query) {
    var self = this;
    query = query || {};

    // Strip trailing slash for matching (but keep /v2/ exact)
    var p = pathname;

    // ── /v2/ — API version check ────────────────────────────────────────
    if (p === '/v2/' || p === '/v2') {
        if (!this._checkAuth(req, res)) { return true; }
        _jsonResponse(res, 200, {});
        return true;
    }

    // ── /v2/_catalog ────────────────────────────────────────────────────
    if (p === '/v2/_catalog') {
        if (!this._checkAuth(req, res)) { return true; }
        _jsonResponse(res, 200, { repositories: this.listRepositories() });
        return true;
    }

    // Parse: /v2/<name>/...
    // Name can contain slashes (e.g. team/myapp), so we match greedily
    var match;

    // ── /v2/<name>/tags/list ────────────────────────────────────────────
    match = p.match(/^\/v2\/(.+)\/tags\/list$/);
    if (match) {
        if (!this._checkAuth(req, res)) { return true; }
        var name = match[1];
        var tags = this.listTags(name);
        _jsonResponse(res, 200, { name: name, tags: tags });
        return true;
    }

    // ── /v2/<name>/manifests/<reference> ────────────────────────────────
    match = p.match(/^\/v2\/(.+)\/manifests\/([^\/]+)$/);
    if (match) {
        if (!this._checkAuth(req, res)) { return true; }
        var mName = match[1];
        var mRef  = match[2];

        if (req.method === 'GET') {
            // 4.7: digest enforcement — reject tag-only pulls when enabled
            if (self.requireDigest && mRef.indexOf('sha256:') !== 0) {
                _jsonResponse(res, 400, { errors: [{ code: 'TAG_INVALID',
                    message: 'This registry requires digest-pinned pulls. Use @sha256:... instead of :' + mRef }] });
                return true;
            }
            return this._handleManifestGet(res, mName, mRef);
        }
        if (req.method === 'HEAD') {
            return this._handleManifestHead(res, mName, mRef);
        }
        if (req.method === 'PUT') {
            _collectBody(req, 10485760).then(function (body) {
                self._handleManifestPut(res, mName, mRef, body);
            }).catch(function (err) {
                _jsonResponse(res, 400, { errors: [{ code: 'MANIFEST_INVALID', message: err.message }] });
            });
            return true;
        }
        if (req.method === 'DELETE') {
            return this._handleManifestDelete(res, mName, mRef);
        }

        _emptyResponse(res, 405);
        return true;
    }

    // ── /v2/<name>/blobs/uploads/<uuid> ─────────────────────────────────
    match = p.match(/^\/v2\/(.+)\/blobs\/uploads\/([0-9a-f]{32})$/);
    if (match) {
        if (!this._checkAuth(req, res)) { return true; }
        var uName = match[1];
        var uuid  = match[2];

        if (req.method === 'PATCH') {
            _collectBody(req).then(function (body) {
                self._handleUploadPatch(res, uName, uuid, body);
            }).catch(function (err) {
                _jsonResponse(res, 400, { errors: [{ code: 'BLOB_UPLOAD_INVALID', message: err.message }] });
            });
            return true;
        }

        if (req.method === 'PUT') {
            var digest = query.digest || '';
            _collectBody(req).then(function (body) {
                return self._handleUploadFinalize(res, uName, uuid, digest, body);
            }).catch(function (err) {
                _jsonResponse(res, 400, { errors: [{ code: 'BLOB_UPLOAD_INVALID', message: err.message }] });
            });
            return true;
        }

        _emptyResponse(res, 405);
        return true;
    }

    // ── /v2/<name>/blobs/uploads/ (start upload) ────────────────────────
    match = p.match(/^\/v2\/(.+)\/blobs\/uploads\/?$/);
    if (match && req.method === 'POST') {
        if (!this._checkAuth(req, res)) { return true; }
        this._handleUploadStart(res, match[1]);
        return true;
    }

    // ── /v2/<name>/blobs/<digest> ───────────────────────────────────────
    match = p.match(/^\/v2\/(.+)\/blobs\/(sha256:[0-9a-f]{64})$/);
    if (match) {
        if (!this._checkAuth(req, res)) { return true; }
        var bName   = match[1];
        var bDigest = match[2];

        if (req.method === 'GET') {
            return this._handleBlobGet(res, bName, bDigest);
        }
        if (req.method === 'HEAD') {
            return this._handleBlobHead(res, bName, bDigest);
        }
        if (req.method === 'DELETE') {
            return this._handleBlobDelete(res, bName, bDigest);
        }

        _emptyResponse(res, 405);
        return true;
    }

    // Not a recognized /v2/ route
    return false;
};

// ─── Auth ───────────────────────────────────────────────────────────────────

ContainerRegistry.prototype._checkAuth = function _checkAuth(req, res) {
    var result = this.auth(req);
    if (!result || !result.authenticated) {
        res.writeHead(401, {
            'WWW-Authenticate': 'Bearer realm="safecloud",service="safecloud-registry"',
            'Docker-Distribution-Api-Version': 'registry/2.0',
            'Content-Type': 'application/json; charset=utf-8'
        });
        res.end(JSON.stringify({
            errors: [{ code: 'UNAUTHORIZED', message: 'authentication required' }]
        }));
        return false;
    }
    return true;
};

// ─── Manifests ──────────────────────────────────────────────────────────────

ContainerRegistry.prototype._ensureRepo = function _ensureRepo(name) {
    if (!this._repositories[name]) {
        this._repositories[name] = { tags: Object.create(null), manifests: Object.create(null), bytes: Object.create(null) };
    }
    return this._repositories[name];
};

ContainerRegistry.prototype._handleManifestGet = function _handleManifestGet(res, name, ref) {
    var self = this;
    var manifest = this.getManifest(name, ref);
    if (!manifest) {
        // 4.7: mirror fallback — try upstream if configured
        if (self.upstream) {
            return self._mirrorFromUpstream(res, name, ref);
        }
        _jsonResponse(res, 404, { errors: [{ code: 'MANIFEST_UNKNOWN', message: 'manifest unknown' }] });
        return true;
    }

    // 4.7: governance check — verify org approved this digest
    // OCI digests cover the original bytes, including insignificant JSON whitespace.
    var repo = this._repositories[name];
    var body = repo.bytes[repo.tags[ref] || ref] || JSON.stringify(manifest);
    var digest = 'sha256:' + _sha256(Buffer.from(body));
    if (self.governanceVerifier) {
        var approved = self.governanceVerifier(name, digest);
        if (!approved) {
            _jsonResponse(res, 403, { errors: [{ code: 'GOVERNANCE_REQUIRED',
                message: 'Image ' + name + '@' + digest + ' requires M-of-N governance approval before pull' }] });
            return true;
        }
    }

    res.writeHead(200, {
        'Content-Type': manifest.mediaType || 'application/vnd.oci.image.manifest.v1+json',
        'Content-Length': Buffer.byteLength(body),
        'Docker-Content-Digest': digest,
        'Docker-Distribution-Api-Version': 'registry/2.0'
    });
    res.end(body);
    return true;
};

ContainerRegistry.prototype._handleManifestHead = function _handleManifestHead(res, name, ref) {
    var manifest = this.getManifest(name, ref);
    if (!manifest) {
        _emptyResponse(res, 404);
        return true;
    }
    // OCI digests cover the original bytes, including insignificant JSON whitespace.
    var repo = this._repositories[name];
    var body = repo.bytes[repo.tags[ref] || ref] || JSON.stringify(manifest);
    var digest = 'sha256:' + _sha256(Buffer.from(body));
    _emptyResponse(res, 200, {
        'Content-Type': manifest.mediaType || 'application/vnd.oci.image.manifest.v1+json',
        'Content-Length': Buffer.byteLength(body),
        'Docker-Content-Digest': digest
    });
    return true;
};

// ─── Mirror (4.7) ──────────────────────────────────────────────────────────
// Pull-through cache: fetch manifest + layers from upstream, encrypt, store.

ContainerRegistry.prototype._mirrorFromUpstream = function _mirrorFromUpstream(res, name, ref) {
    var self = this;
    if (!self.upstream) {
        _jsonResponse(res, 404, { errors: [{ code: 'MANIFEST_UNKNOWN', message: 'not found locally and no upstream configured' }] });
        return true;
    }

    var https = require('https');
    var http  = require('http');
    var mod   = self.upstream.indexOf('https') === 0 ? https : http;

    // For DockerHub: library images are under /v2/library/<name>/
    var upstreamName = name;
    if (self.upstream.indexOf('registry-1.docker.io') !== -1 && name.indexOf('/') === -1) {
        upstreamName = 'library/' + name;
    }

    // Step 1: get auth token (DockerHub requires this)
    var tokenUrl = null;
    if (self.upstream.indexOf('docker.io') !== -1 || self.upstream.indexOf('registry-1.docker.io') !== -1) {
        tokenUrl = 'https://auth.docker.io/token?service=registry.docker.io&scope=repository:' + upstreamName + ':pull';
    }

    function fetchManifest(token) {
        var manifestUrl = self.upstream + '/v2/' + upstreamName + '/manifests/' + ref;
        var headers = {
            'Accept': 'application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.docker.distribution.manifest.list.v2+json'
        };
        if (token) { headers['Authorization'] = 'Bearer ' + token; }

        var req2 = mod.get(manifestUrl, { headers: headers }, function (upRes) {
            var chunks = [];
            upRes.on('data', function (c) { chunks.push(c); });
            upRes.on('end', function () {
                var body = Buffer.concat(chunks);
                if (upRes.statusCode !== 200) {
                    _jsonResponse(res, 502, { errors: [{ code: 'UPSTREAM_ERROR',
                        message: 'upstream returned ' + upRes.statusCode }] });
                    return;
                }

                var manifest;
                try { manifest = JSON.parse(body.toString('utf8')); }
                catch (e) {
                    _jsonResponse(res, 502, { errors: [{ code: 'UPSTREAM_ERROR', message: 'invalid manifest JSON' }] });
                    return;
                }

                var digest = 'sha256:' + _sha256(body);
                if (ref.startsWith('sha256:') && ref !== digest) {
                    _jsonResponse(res, 502, { errors: [{code:'DIGEST_INVALID',message:'Incorrect upstream manifest digest'}] });
                    return;
                }
                var repo = self._ensureRepo(name);
                repo.bytes[digest] = Buffer.from(body);
                repo.manifests[digest] = manifest;
                if (ref.indexOf('sha256:') !== 0) {
                    repo.tags[ref] = digest;
                }

                // Return the manifest immediately — layers will be fetched
                // on first blob GET (lazy mirror). The layer metadata records
                // that this layer needs upstream fetch.
                if (manifest.layers) {
                    for (var i = 0; i < manifest.layers.length; i++) {
                        var ld = manifest.layers[i].digest;
                        if (!self._layers[ld]) {
                            self._layers[ld] = {
                                chunkCids: null,  // null = not yet mirrored
                                size: manifest.layers[i].size,
                                uploadedAt: null,
                                _upstreamName: upstreamName,
                                _upstreamToken: token
                            };
                        }
                    }
                }
                // Same for config blob
                if (manifest.config && manifest.config.digest) {
                    var cd = manifest.config.digest;
                    if (!self._layers[cd]) {
                        self._layers[cd] = {
                            chunkCids: null,
                            size: manifest.config.size,
                            uploadedAt: null,
                            _upstreamName: upstreamName,
                            _upstreamToken: token
                        };
                    }
                }

                res.writeHead(200, {
                    'Content-Type': upRes.headers['content-type'] || 'application/vnd.docker.distribution.manifest.v2+json',
                    'Content-Length': body.length,
                    'Docker-Content-Digest': digest,
                    'Docker-Distribution-Api-Version': 'registry/2.0',
                    'X-Safecloud-Mirror': 'upstream'
                });
                res.end(body);
            });
        });
        req2.on('error', function (err) {
            _jsonResponse(res, 502, { errors: [{ code: 'UPSTREAM_ERROR', message: err.message }] });
        });
    }

    if (tokenUrl) {
        var tokenReq = https.get(tokenUrl, function (tokenRes) {
            var chunks = [];
            tokenRes.on('data', function (c) { chunks.push(c); });
            tokenRes.on('end', function () {
                try {
                    var t = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                    fetchManifest(t.token || t.access_token);
                } catch (e) {
                    fetchManifest(null);
                }
            });
        });
        tokenReq.on('error', function () { fetchManifest(null); });
    } else {
        fetchManifest(null);
    }
    return true;
};

// Override blob GET to lazy-fetch from upstream when layer is not yet mirrored
ContainerRegistry.prototype._mirrorLayerFromUpstream = function _mirrorLayerFromUpstream(digest, layer) {
    var self = this;
    if (self._mirrorLocks[digest]) { return self._mirrorLocks[digest]; }

    var https = require('https');
    var http  = require('http');
    var mod   = self.upstream.indexOf('https') === 0 ? https : http;

    self._mirrorLocks[digest] = new Promise(function (resolve, reject) {
        var blobUrl = self.upstream + '/v2/' + layer._upstreamName + '/blobs/' + digest;
        var headers = {};
        if (layer._upstreamToken) { headers['Authorization'] = 'Bearer ' + layer._upstreamToken; }

        var req = mod.get(blobUrl, { headers: headers }, function (upRes) {
            // Follow redirects (DockerHub sends 307 to CDN)
            if (upRes.statusCode === 307 || upRes.statusCode === 302 || upRes.statusCode === 301) {
                var rMod = upRes.headers.location.indexOf('https') === 0 ? https : http;
                rMod.get(upRes.headers.location, function (rRes) {
                    var chunks = [];
                    rRes.on('data', function (c) { chunks.push(c); });
                    rRes.on('end', function () {
                        var data = Buffer.concat(chunks);
                        self._storeLayer(digest, data).then(function () {
                            delete self._mirrorLocks[digest];
                            resolve(data);
                        }).catch(reject);
                    });
                }).on('error', reject);
                return;
            }
            var chunks = [];
            upRes.on('data', function (c) { chunks.push(c); });
            upRes.on('end', function () {
                var data = Buffer.concat(chunks);
                self._storeLayer(digest, data).then(function () {
                    delete self._mirrorLocks[digest];
                    resolve(data);
                }).catch(reject);
            });
        });
        req.on('error', function (err) {
            delete self._mirrorLocks[digest];
            reject(err);
        });
    });
    return self._mirrorLocks[digest];
};

ContainerRegistry.prototype._handleManifestPut = function _handleManifestPut(res, name, ref, body) {
    var manifest;
    try {
        manifest = JSON.parse(body.toString('utf8'));
    } catch (e) {
        _jsonResponse(res, 400, { errors: [{ code: 'MANIFEST_INVALID', message: 'invalid JSON' }] });
        return;
    }

    var digest = 'sha256:' + _sha256(body);
    if (ref.startsWith('sha256:') && ref !== digest) {
        _jsonResponse(res, 400, { errors: [{code:'DIGEST_INVALID',message:'Incorrect manifest digest'}] });
        return;
    }
    var repo = this._ensureRepo(name);
    repo.bytes[digest] = Buffer.from(body);
    repo.manifests[digest] = manifest;

    // If ref is a tag (not a digest), store the tag→digest mapping
    if (ref.indexOf('sha256:') !== 0) {
        repo.tags[ref] = digest;
    }

    _emptyResponse(res, 201, {
        'Location': '/v2/' + name + '/manifests/' + digest,
        'Docker-Content-Digest': digest
    });
};

ContainerRegistry.prototype._handleManifestDelete = function _handleManifestDelete(res, name, ref) {
    var repo = this._repositories[name];
    if (!repo) {
        _jsonResponse(res, 404, { errors: [{ code: 'MANIFEST_UNKNOWN', message: 'repository not found' }] });
        return true;
    }

    // Resolve tag to digest
    var digest = ref;
    if (ref.indexOf('sha256:') !== 0 && repo.tags[ref]) {
        digest = repo.tags[ref];
        delete repo.tags[ref];
    }

    if (repo.manifests[digest]) {
        delete repo.manifests[digest];
        delete repo.bytes[digest];
        // Remove any tags pointing to this digest
        var tagKeys = Object.keys(repo.tags);
        for (var i = 0; i < tagKeys.length; i++) {
            if (repo.tags[tagKeys[i]] === digest) {
                delete repo.tags[tagKeys[i]];
            }
        }
        _emptyResponse(res, 202);
    } else {
        _jsonResponse(res, 404, { errors: [{ code: 'MANIFEST_UNKNOWN', message: 'manifest unknown' }] });
    }
    return true;
};

// ─── Uploads ────────────────────────────────────────────────────────────────

ContainerRegistry.prototype._handleUploadStart = function _handleUploadStart(res, name) {
    var uuid = _uuid();
    this._uploads[uuid] = {
        name: name,
        chunks: [],
        startedAt: Date.now()
    };
    _emptyResponse(res, 202, {
        'Location': '/v2/' + name + '/blobs/uploads/' + uuid,
        'Docker-Upload-UUID': uuid,
        'Range': '0-0'
    });
};

ContainerRegistry.prototype._handleUploadPatch = function _handleUploadPatch(res, name, uuid, body) {
    var upload = this._uploads[uuid];
    if (!upload) {
        _jsonResponse(res, 404, { errors: [{ code: 'BLOB_UPLOAD_UNKNOWN', message: 'upload not found' }] });
        return;
    }

    upload.chunks.push(body);

    var totalSize = 0;
    for (var i = 0; i < upload.chunks.length; i++) {
        totalSize += upload.chunks[i].length;
    }

    _emptyResponse(res, 202, {
        'Location': '/v2/' + name + '/blobs/uploads/' + uuid,
        'Docker-Upload-UUID': uuid,
        'Range': '0-' + (totalSize - 1)
    });
};

ContainerRegistry.prototype._handleUploadFinalize = function _handleUploadFinalize(res, name, uuid, digest, finalBody) {
    var self = this;
    var upload = this._uploads[uuid];
    if (!upload) {
        _jsonResponse(res, 404, { errors: [{ code: 'BLOB_UPLOAD_UNKNOWN', message: 'upload not found' }] });
        return Promise.resolve();
    }

    // Append any body from the PUT request itself
    if (finalBody && finalBody.length > 0) {
        upload.chunks.push(finalBody);
    }

    // Concatenate all chunks
    var totalSize = 0;
    for (var i = 0; i < upload.chunks.length; i++) {
        totalSize += upload.chunks[i].length;
    }
    var layerData = Buffer.concat(upload.chunks, totalSize);

    // Verify digest
    var computedDigest = 'sha256:' + _sha256(layerData);
    if (digest && computedDigest !== digest) {
        _jsonResponse(res, 400, {
            errors: [{
                code: 'DIGEST_INVALID',
                message: 'computed ' + computedDigest + ' does not match ' + digest
            }]
        });
        delete self._uploads[uuid];
        return Promise.resolve();
    }

    var finalDigest = digest || computedDigest;

    // Check if layer already exists (deduplication)
    if (self._layers[finalDigest]) {
        delete self._uploads[uuid];
        _emptyResponse(res, 201, {
            'Location': '/v2/' + name + '/blobs/' + finalDigest,
            'Docker-Content-Digest': finalDigest
        });
        return Promise.resolve();
    }

    // CDC split → encrypt → store
    return self._storeLayer(finalDigest, layerData).then(function () {
        delete self._uploads[uuid];
        self._ensureRepo(name);  // ensure repo exists even if no manifest yet
        _emptyResponse(res, 201, {
            'Location': '/v2/' + name + '/blobs/' + finalDigest,
            'Docker-Content-Digest': finalDigest
        });
    }).catch(function (err) {
        _jsonResponse(res, 500, { errors: [{ code: 'BLOB_UPLOAD_INVALID', message: err.message }] });
        delete self._uploads[uuid];
    });
};

// ─── Layer storage ──────────────────────────────────────────────────────────

ContainerRegistry.prototype._storeLayer = function _storeLayer(digest, data) {
    var self = this;

    // Split with CDC (or store as single chunk if no CDC)
    var rawChunks;
    if (self.cdc && typeof self.cdc.split === 'function') {
        rawChunks = self.cdc.split(data);
    } else {
        rawChunks = [{ data: data, size: data.length }];
    }

    var chunkCids = [];
    var storePromises = rawChunks.map(function (chunk, idx) {
        var chunkData = chunk.data || chunk;

        // Encrypt if sharedFolder is available
        if (self.sharedFolder && typeof self.sharedFolder.deriveKey === 'function') {
            var fileKey = self.sharedFolder.deriveKey('layer/' + digest);
            var ck = self.sharedFolder.deriveChunkKey
                ? self.sharedFolder.deriveChunkKey(fileKey, idx)
                : { key: fileKey, iv: crypto.randomBytes(12) };
            chunkData = self.sharedFolder.encrypt(chunkData, ck.key || ck, ck.iv);
        }

        return self.cidStore.put(chunkData).then(function (cid) {
            chunkCids[idx] = cid;
        });
    });

    return Promise.all(storePromises).then(function () {
        self._layers[digest] = {
            chunkCids:  chunkCids,
            size:       data.length,
            uploadedAt: Date.now()
        };
    });
};

ContainerRegistry.prototype._fetchLayer = function _fetchLayer(digest) {
    var self = this;
    var layer = self._layers[digest];
    if (!layer) { return Promise.resolve(null); }

    var chunkPromises = layer.chunkCids.map(function (cid, idx) {
        return self.cidStore.get(cid).then(function (encData) {
            if (!encData) { throw new Error('Chunk not found: ' + cid); }

            // Decrypt if sharedFolder is available
            if (self.sharedFolder && typeof self.sharedFolder.deriveKey === 'function') {
                var fileKey = self.sharedFolder.deriveKey('layer/' + digest);
                var ck = self.sharedFolder.deriveChunkKey
                    ? self.sharedFolder.deriveChunkKey(fileKey, idx)
                    : { key: fileKey, iv: crypto.randomBytes(12) };
                return self.sharedFolder.decrypt(encData, ck.key || ck, self.sharedFolder.packedIV ? undefined : ck.iv);
            }
            return encData;
        });
    });

    return Promise.all(chunkPromises).then(function (decryptedChunks) {
        var totalSize = 0;
        for (var i = 0; i < decryptedChunks.length; i++) {
            totalSize += decryptedChunks[i].length;
        }
        return Buffer.concat(decryptedChunks, totalSize);
    });
};

// ─── Blobs ──────────────────────────────────────────────────────────────────

ContainerRegistry.prototype._handleBlobHead = function _handleBlobHead(res, name, digest) {
    var layer = this._layers[digest];
    if (!layer) {
        _emptyResponse(res, 404);
        return true;
    }
    _emptyResponse(res, 200, {
        'Content-Length': layer.size,
        'Docker-Content-Digest': digest,
        'Content-Type': 'application/octet-stream'
    });
    return true;
};

ContainerRegistry.prototype._handleBlobGet = function _handleBlobGet(res, name, digest) {
    var self = this;
    var layer = this._layers[digest];
    if (!layer) {
        _jsonResponse(res, 404, { errors: [{ code: 'BLOB_UNKNOWN', message: 'blob unknown' }] });
        return true;
    }

    // 4.7: lazy mirror — if chunkCids is null, the layer was recorded from
    // an upstream manifest but not yet fetched. Pull it now, encrypt, store,
    // then serve.
    var fetchPromise;
    if (layer.chunkCids === null && self.upstream && layer._upstreamName) {
        fetchPromise = self._mirrorLayerFromUpstream(digest, layer);
    } else {
        fetchPromise = self._fetchLayer(digest);
    }

    fetchPromise.then(function (data) {
        if (!data) {
            _jsonResponse(res, 404, { errors: [{ code: 'BLOB_UNKNOWN', message: 'layer data missing' }] });
            return;
        }
        res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': data.length,
            'Docker-Content-Digest': digest,
            'Docker-Distribution-Api-Version': 'registry/2.0',
            'X-Safecloud-Mirror': layer.chunkCids ? 'local' : 'upstream'
        });
        res.end(data);
    }).catch(function (err) {
        _jsonResponse(res, 500, { errors: [{ code: 'BLOB_UNKNOWN', message: err.message }] });
    });
    return true;
};

ContainerRegistry.prototype._handleBlobDelete = function _handleBlobDelete(res, name, digest) {
    if (!this._layers[digest]) {
        _jsonResponse(res, 404, { errors: [{ code: 'BLOB_UNKNOWN', message: 'blob unknown' }] });
        return true;
    }
    // Remove layer metadata (chunks remain in CIDStore — GC is separate)
    delete this._layers[digest];
    _emptyResponse(res, 202);
    return true;
};

// ─── Query methods ──────────────────────────────────────────────────────────

/**
 * @returns {Array<String>} repository names
 */
ContainerRegistry.prototype.listRepositories = function listRepositories() {
    return Object.keys(this._repositories).sort();
};

/**
 * @param {String} name  Repository name
 * @returns {Array<String>} tags
 */
ContainerRegistry.prototype.listTags = function listTags(name) {
    var repo = this._repositories[name];
    if (!repo) { return []; }
    return Object.keys(repo.tags).sort();
};

/**
 * Resolve a manifest by tag or digest.
 * @param {String} name  Repository name
 * @param {String} ref   Tag name or sha256:... digest
 * @returns {Object|null}
 */
ContainerRegistry.prototype.getManifest = function getManifest(name, ref) {
    var repo = this._repositories[name];
    if (!repo) { return null; }

    // If ref is a tag, resolve to digest
    var digest = ref;
    if (ref.indexOf('sha256:') !== 0 && repo.tags[ref]) {
        digest = repo.tags[ref];
    }

    return repo.manifests[digest] || null;
};

/**
 * @param {String} digest  sha256:... layer digest
 * @returns {Object|null}  { chunkCids, size, uploadedAt }
 */
ContainerRegistry.prototype.getLayerInfo = function getLayerInfo(digest) {
    return this._layers[digest] || null;
};

/**
 * Delete an entire repository.
 * @param {String} name
 * @returns {Boolean}
 */
ContainerRegistry.prototype.deleteRepository = function deleteRepository(name) {
    if (!this._repositories[name]) { return false; }
    delete this._repositories[name];
    return true;
};

/**
 * @returns {Object} { repoCount, tagCount, totalLayers, totalSize }
 */
ContainerRegistry.prototype.getStats = function getStats() {
    var repoNames = Object.keys(this._repositories);
    var tagCount = 0;
    for (var i = 0; i < repoNames.length; i++) {
        tagCount += Object.keys(this._repositories[repoNames[i]].tags).length;
    }

    var layerDigests = Object.keys(this._layers);
    var totalSize = 0;
    for (var j = 0; j < layerDigests.length; j++) {
        totalSize += this._layers[layerDigests[j]].size;
    }

    return {
        repoCount:   repoNames.length,
        tagCount:    tagCount,
        totalLayers: layerDigests.length,
        totalSize:   totalSize
    };
};

/**
 * Store a layer directly (for programmatic use, not via HTTP).
 * @param {String} digest   sha256:... digest
 * @param {Buffer} data     Raw layer data
 * @returns {Promise}
 */
ContainerRegistry.prototype.storeLayer = function storeLayer(digest, data) {
    return this._storeLayer(digest, data);
};

/**
 * Fetch a layer directly (for programmatic use, not via HTTP).
 * @param {String} digest  sha256:... digest
 * @returns {Promise<Buffer|null>}
 */
ContainerRegistry.prototype.fetchLayer = function fetchLayer(digest) {
    return this._fetchLayer(digest);
};

module.exports = ContainerRegistry;
