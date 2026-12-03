'use strict';
/**
 * Tests for Safecloud ContainerRegistry — OCI Distribution Spec v2.
 *
 * Uses mock CIDStore, CDC, SharedFolder, and a lightweight HTTP test
 * harness that calls handleRequest directly (no actual TCP server).
 */

var crypto = require('crypto');
var ContainerRegistry = require('../classes/Safecloud/ContainerRegistry');

// ─── Test harness ───────────────────────────────────────────────────────────

var _pass = 0;
var _fail = 0;

function check(name, cond) {
    if (cond) {
        _pass++;
        console.log('  ✓ ' + name);
    } else {
        _fail++;
        console.log('  ✗ ' + name);
    }
}

function section(name) {
    console.log('\n── ' + name + ' ──');
}

// ─── Mocks ──────────────────────────────────────────────────────────────────

function MockCIDStore() {
    this._store = {};
}
MockCIDStore.prototype.put = function (buf) {
    var cid = crypto.createHash('sha256').update(buf).digest('hex');
    this._store[cid] = Buffer.from(buf);
    return Promise.resolve(cid);
};
MockCIDStore.prototype.get = function (cid) {
    return Promise.resolve(this._store[cid] || null);
};
MockCIDStore.prototype.has = function (cid) {
    return Promise.resolve(!!this._store[cid]);
};

function MockCDC() {}
MockCDC.prototype.split = function (buf) {
    // Fixed 1KB chunks for testing
    var chunks = [];
    var chunkSize = 1024;
    for (var i = 0; i < buf.length; i += chunkSize) {
        var end = Math.min(i + chunkSize, buf.length);
        chunks.push({ data: buf.slice(i, end), size: end - i });
    }
    return chunks;
};

function MockSharedFolder() {
    this._xorKey = crypto.randomBytes(32);
}
MockSharedFolder.prototype.deriveKey = function (path) {
    return crypto.createHash('sha256').update(this._xorKey).update(path).digest();
};
MockSharedFolder.prototype.deriveChunkKey = function (fileKey, index) {
    var key = crypto.createHash('sha256').update(fileKey).update(String(index)).digest();
    var iv = crypto.createHash('md5').update(key).digest().slice(0, 12);
    return { key: key, iv: iv };
};
MockSharedFolder.prototype.encrypt = function (buf, key, iv) {
    var cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    var enc = Buffer.concat([cipher.update(buf), cipher.final()]);
    var tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, enc]);
};
MockSharedFolder.prototype.decrypt = function (buf, key, iv) {
    var storedIv = buf.slice(0, 12);
    var tag = buf.slice(12, 28);
    var enc = buf.slice(28);
    var decipher = crypto.createDecipheriv('aes-256-gcm', key, storedIv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]);
};

// ─── Mock HTTP request/response ─────────────────────────────────────────────

function MockResponse() {
    this.statusCode = 0;
    this.headers = {};
    this.body = '';
    this._ended = false;
}
MockResponse.prototype.writeHead = function (status, headers) {
    this.statusCode = status;
    if (headers) {
        var keys = Object.keys(headers);
        for (var i = 0; i < keys.length; i++) {
            this.headers[keys[i].toLowerCase()] = headers[keys[i]];
        }
    }
};
MockResponse.prototype.end = function (data) {
    if (data) { this.body = typeof data === 'string' ? data : data.toString(); }
    this._ended = true;
};
MockResponse.prototype.json = function () {
    try { return JSON.parse(this.body); } catch (e) { return null; }
};

function MockRequest(method, body) {
    this.method = method || 'GET';
    this.headers = {};
    this._body = body || null;
    this._listeners = {};
}
MockRequest.prototype.on = function (event, fn) {
    if (event === 'data' && this._body) {
        fn(this._body);
    }
    if (event === 'end') {
        fn();
    }
    return this;
};
MockRequest.prototype.destroy = function () {};

// ─── Helper to call handleRequest synchronously-ish ─────────────────────────

function callRegistry(registry, method, path, body, query) {
    return new Promise(function (resolve) {
        var buf = body ? (Buffer.isBuffer(body) ? body : Buffer.from(body)) : null;
        var req = new MockRequest(method, buf);
        var res = new MockResponse();

        // Small delay to let async handlers finish
        var handled = registry.handleRequest(req, res, path, query || {});

        if (!handled) {
            resolve({ handled: false, res: res });
            return;
        }

        // Wait for async completion
        function waitForEnd() {
            if (res._ended) {
                resolve({ handled: true, res: res });
            } else {
                setTimeout(waitForEnd, 5);
            }
        }
        setTimeout(waitForEnd, 10);
    });
}

// ─── Tests ──────────────────────────────────────────────────────────────────

function runTests() {
    var cidStore = new MockCIDStore();
    var cdc = new MockCDC();
    var sf = new MockSharedFolder();
    var authEnabled = true;

    var registry = new ContainerRegistry({
        cidStore: cidStore,
        cdc: cdc,
        sharedFolder: sf,
        auth: function () { return { authenticated: authEnabled, userId: 'tester' }; }
    });

    var testLayer = Buffer.alloc(4096);
    for (var i = 0; i < testLayer.length; i++) { testLayer[i] = i % 256; }
    var testDigest = 'sha256:' + crypto.createHash('sha256').update(testLayer).digest('hex');

    var testManifest = {
        schemaVersion: 2,
        mediaType: 'application/vnd.oci.image.manifest.v1+json',
        config: {
            mediaType: 'application/vnd.oci.image.config.v1+json',
            digest: 'sha256:' + crypto.randomBytes(32).toString('hex'),
            size: 100
        },
        layers: [{
            mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip',
            digest: testDigest,
            size: testLayer.length
        }]
    };

    // Keep track of upload UUID
    var uploadUuid = null;

    section('Constructor');
    check('creates instance', registry instanceof ContainerRegistry);
    check('throws without options', (function () {
        try { new ContainerRegistry(); return false; } catch (e) { return true; }
    })());
    check('throws without cidStore', (function () {
        try { new ContainerRegistry({}); return false; } catch (e) { return true; }
    })());

    section('API version — GET /v2/');
    callRegistry(registry, 'GET', '/v2/').then(function (r) {
        check('returns 200', r.res.statusCode === 200);
        check('returns empty JSON object', r.res.json() !== null && Object.keys(r.res.json()).length === 0);
        check('has Docker-Distribution-Api-Version header', !!r.res.headers['docker-distribution-api-version']);

        return callRegistry(registry, 'GET', '/v2');
    }).then(function (r) {
        check('/v2 without trailing slash also works', r.res.statusCode === 200);

        section('Catalog — GET /v2/_catalog');
        return callRegistry(registry, 'GET', '/v2/_catalog');
    }).then(function (r) {
        check('empty catalog returns 200', r.res.statusCode === 200);
        var body = r.res.json();
        check('repositories is empty array', body && Array.isArray(body.repositories) && body.repositories.length === 0);

        section('Upload start — POST /v2/<name>/blobs/uploads/');
        return callRegistry(registry, 'POST', '/v2/myapp/blobs/uploads/');
    }).then(function (r) {
        check('returns 202 Accepted', r.res.statusCode === 202);
        check('has Location header', !!r.res.headers['location']);
        check('has Docker-Upload-UUID header', !!r.res.headers['docker-upload-uuid']);
        uploadUuid = r.res.headers['docker-upload-uuid'];
        check('UUID is 32 hex chars', uploadUuid && /^[0-9a-f]{32}$/.test(uploadUuid));

        section('Upload patch — PATCH /v2/<name>/blobs/uploads/<uuid>');
        var half1 = testLayer.slice(0, 2048);
        return callRegistry(registry, 'PATCH', '/v2/myapp/blobs/uploads/' + uploadUuid, half1);
    }).then(function (r) {
        check('PATCH returns 202', r.res.statusCode === 202);
        check('Range header present', !!r.res.headers['range']);
        check('Range shows bytes received', r.res.headers['range'] === '0-2047');

        // Second PATCH
        var half2 = testLayer.slice(2048);
        return callRegistry(registry, 'PATCH', '/v2/myapp/blobs/uploads/' + uploadUuid, half2);
    }).then(function (r) {
        check('second PATCH returns 202', r.res.statusCode === 202);
        check('Range updated to full size', r.res.headers['range'] === '0-4095');

        section('Upload finalize — PUT /v2/<name>/blobs/uploads/<uuid>?digest=...');
        return callRegistry(registry, 'PUT', '/v2/myapp/blobs/uploads/' + uploadUuid, Buffer.alloc(0), { digest: testDigest });
    }).then(function (r) {
        check('finalize returns 201', r.res.statusCode === 201);
        check('Location header has blob path', r.res.headers['location'] && r.res.headers['location'].indexOf(testDigest) !== -1);
        check('Docker-Content-Digest matches', r.res.headers['docker-content-digest'] === testDigest);

        section('Finalize with wrong digest');
        // Start a new upload and try wrong digest
        return callRegistry(registry, 'POST', '/v2/myapp/blobs/uploads/');
    }).then(function (r) {
        var uuid2 = r.res.headers['docker-upload-uuid'];
        return callRegistry(registry, 'PATCH', '/v2/myapp/blobs/uploads/' + uuid2, testLayer).then(function () {
            return callRegistry(registry, 'PUT', '/v2/myapp/blobs/uploads/' + uuid2, Buffer.alloc(0), { digest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000' });
        });
    }).then(function (r) {
        check('wrong digest returns 400', r.res.statusCode === 400);
        var body = r.res.json();
        check('error code is DIGEST_INVALID', body && body.errors && body.errors[0] && body.errors[0].code === 'DIGEST_INVALID');

        section('Blob HEAD — HEAD /v2/<name>/blobs/<digest>');
        return callRegistry(registry, 'HEAD', '/v2/myapp/blobs/' + testDigest);
    }).then(function (r) {
        check('HEAD returns 200 for existing layer', r.res.statusCode === 200);
        check('Content-Length matches original size', parseInt(r.res.headers['content-length'], 10) === testLayer.length);
        check('Content-Type is octet-stream', r.res.headers['content-type'] === 'application/octet-stream');

        return callRegistry(registry, 'HEAD', '/v2/myapp/blobs/sha256:' + '0'.repeat(64));
    }).then(function (r) {
        check('HEAD returns 404 for missing layer', r.res.statusCode === 404);

        section('Blob GET — GET /v2/<name>/blobs/<digest>');
        return callRegistry(registry, 'GET', '/v2/myapp/blobs/' + testDigest);
    }).then(function (r) {
        check('GET returns 200', r.res.statusCode === 200);
        var bodyBuf = Buffer.from(r.res.body, 'utf8');
        // Compare bytes — the body is binary so we need to check carefully
        check('Content-Length header correct', parseInt(r.res.headers['content-length'], 10) === testLayer.length);
        check('Docker-Content-Digest matches', r.res.headers['docker-content-digest'] === testDigest);

        section('Round-trip verification');
        // Fetch the layer and verify SHA-256 matches
        return registry.fetchLayer(testDigest);
    }).then(function (data) {
        check('fetchLayer returns a buffer', Buffer.isBuffer(data));
        check('fetched size matches original', data.length === testLayer.length);
        var fetchedDigest = 'sha256:' + crypto.createHash('sha256').update(data).digest('hex');
        check('round-trip digest matches', fetchedDigest === testDigest);
        check('round-trip bytes match', data.equals(testLayer));

        section('Manifest PUT — PUT /v2/<name>/manifests/<ref>');
        var manifestBuf = Buffer.from(JSON.stringify(testManifest));
        return callRegistry(registry, 'PUT', '/v2/myapp/manifests/latest', manifestBuf);
    }).then(function (r) {
        check('manifest PUT returns 201', r.res.statusCode === 201);
        check('Location header present', !!r.res.headers['location']);
        check('Docker-Content-Digest present', !!r.res.headers['docker-content-digest']);

        section('Manifest GET — GET /v2/<name>/manifests/<ref>');
        return callRegistry(registry, 'GET', '/v2/myapp/manifests/latest');
    }).then(function (r) {
        check('manifest GET returns 200', r.res.statusCode === 200);
        var body = r.res.json();
        check('schemaVersion is 2', body && body.schemaVersion === 2);
        check('mediaType matches', body && body.mediaType === testManifest.mediaType);
        check('layers array present', body && Array.isArray(body.layers) && body.layers.length === 1);
        check('layer digest matches', body && body.layers[0].digest === testDigest);

        section('Manifest HEAD');
        return callRegistry(registry, 'HEAD', '/v2/myapp/manifests/latest');
    }).then(function (r) {
        check('manifest HEAD returns 200', r.res.statusCode === 200);
        check('Content-Type is OCI manifest', r.res.headers['content-type'] && r.res.headers['content-type'].indexOf('manifest') !== -1);

        return callRegistry(registry, 'HEAD', '/v2/myapp/manifests/nonexistent');
    }).then(function (r) {
        check('manifest HEAD 404 for missing', r.res.statusCode === 404);

        section('Tags list — GET /v2/<name>/tags/list');
        return callRegistry(registry, 'GET', '/v2/myapp/tags/list');
    }).then(function (r) {
        check('tags list returns 200', r.res.statusCode === 200);
        var body = r.res.json();
        check('name is myapp', body && body.name === 'myapp');
        check('tags contains latest', body && body.tags && body.tags.indexOf('latest') !== -1);

        return callRegistry(registry, 'GET', '/v2/unknownrepo/tags/list');
    }).then(function (r) {
        var body = r.res.json();
        check('unknown repo returns empty tags', body && Array.isArray(body.tags) && body.tags.length === 0);

        section('Multiple tags to same digest');
        var manifestBuf = Buffer.from(JSON.stringify(testManifest));
        return callRegistry(registry, 'PUT', '/v2/myapp/manifests/v1.0', manifestBuf);
    }).then(function () {
        return callRegistry(registry, 'GET', '/v2/myapp/tags/list');
    }).then(function (r) {
        var body = r.res.json();
        check('two tags exist', body && body.tags && body.tags.length === 2);
        check('latest in tags', body && body.tags.indexOf('latest') !== -1);
        check('v1.0 in tags', body && body.tags.indexOf('v1.0') !== -1);

        // Both resolve to same manifest
        return Promise.all([
            callRegistry(registry, 'GET', '/v2/myapp/manifests/latest'),
            callRegistry(registry, 'GET', '/v2/myapp/manifests/v1.0')
        ]);
    }).then(function (results) {
        check('both tags resolve to same manifest', results[0].res.body === results[1].res.body);

        section('Catalog after push');
        return callRegistry(registry, 'GET', '/v2/_catalog');
    }).then(function (r) {
        var body = r.res.json();
        check('catalog lists myapp', body && body.repositories.indexOf('myapp') !== -1);

        section('Deduplication — same layer pushed to second repo');
        var storeCountBefore = Object.keys(cidStore._store).length;

        // Push same layer to another repo
        return callRegistry(registry, 'POST', '/v2/team/otherapp/blobs/uploads/').then(function (r2) {
            var uuid = r2.res.headers['docker-upload-uuid'];
            return callRegistry(registry, 'PATCH', '/v2/team/otherapp/blobs/uploads/' + uuid, testLayer).then(function () {
                return callRegistry(registry, 'PUT', '/v2/team/otherapp/blobs/uploads/' + uuid, Buffer.alloc(0), { digest: testDigest });
            });
        }).then(function (r2) {
            check('second push returns 201', r2.res.statusCode === 201);
            var storeCountAfter = Object.keys(cidStore._store).length;
            check('no new chunks stored (deduplicated)', storeCountAfter === storeCountBefore);
        });
    }).then(function () {
        section('Stats (before deletes)');
        var stats = registry.getStats();
        check('repoCount >= 1', stats.repoCount >= 1);
        check('tagCount >= 1', stats.tagCount >= 1);
        check('totalLayers is a number', typeof stats.totalLayers === 'number');
        check('totalSize is a number', typeof stats.totalSize === 'number');

        section('Query methods');
        var repos = registry.listRepositories();
        check('listRepositories returns array', Array.isArray(repos));
        check('listRepositories includes myapp', repos.indexOf('myapp') !== -1);

        var tags = registry.listTags('myapp');
        check('listTags returns array', Array.isArray(tags));

        check('getManifest returns null for missing', registry.getManifest('nope', 'nope') === null);

        section('Manifest DELETE');
        return callRegistry(registry, 'DELETE', '/v2/myapp/manifests/v1.0');
    }).then(function (r) {
        check('delete returns 202', r.res.statusCode === 202);
        return callRegistry(registry, 'GET', '/v2/myapp/manifests/v1.0');
    }).then(function (r) {
        check('deleted manifest returns 404', r.res.statusCode === 404);
        return callRegistry(registry, 'GET', '/v2/myapp/tags/list');
    }).then(function (r) {
        var body = r.res.json();
        check('v1.0 tag removed', !body.tags || body.tags.indexOf('v1.0') === -1);

        section('Blob DELETE');
        return callRegistry(registry, 'DELETE', '/v2/myapp/blobs/' + testDigest);
    }).then(function (r) {
        check('blob delete returns 202', r.res.statusCode === 202);
        return callRegistry(registry, 'HEAD', '/v2/myapp/blobs/' + testDigest);
    }).then(function (r) {
        check('deleted blob HEAD returns 404', r.res.statusCode === 404);

        section('Access control');
        authEnabled = false;
        return callRegistry(registry, 'GET', '/v2/');
    }).then(function (r) {
        check('unauthenticated returns 401', r.res.statusCode === 401);
        check('WWW-Authenticate header present', !!r.res.headers['www-authenticate']);
        check('WWW-Authenticate is Bearer', r.res.headers['www-authenticate'] && r.res.headers['www-authenticate'].indexOf('Bearer') !== -1);

        return callRegistry(registry, 'GET', '/v2/_catalog');
    }).then(function (r) {
        check('catalog also 401 when unauth', r.res.statusCode === 401);

        authEnabled = true;
        return callRegistry(registry, 'GET', '/v2/');
    }).then(function (r) {
        check('re-enabled auth returns 200', r.res.statusCode === 200);

        section('Delete repository');
        var statsBefore = registry.getStats();
        check('deleteRepository returns true', registry.deleteRepository('myapp'));
        check('deleteRepository returns false for missing', !registry.deleteRepository('nope'));
        var statsAfter = registry.getStats();
        check('repoCount decreased after delete', statsAfter.repoCount < statsBefore.repoCount);

        section('Route parsing — non-/v2/ paths');
        return callRegistry(registry, 'GET', '/api/status');
    }).then(function (r) {
        check('non-/v2/ path returns handled=false', !r.handled);

        section('Upload to nonexistent UUID');
        return callRegistry(registry, 'PATCH', '/v2/myapp/blobs/uploads/' + '0'.repeat(32), Buffer.from('data'));
    }).then(function (r) {
        check('PATCH to unknown UUID returns 404', r.res.statusCode === 404);

        section('Large layer round-trip (1MB)');
        var bigLayer = Buffer.alloc(1048576); // 1MB
        for (var i = 0; i < bigLayer.length; i++) { bigLayer[i] = (i * 7 + 13) % 256; }
        var bigDigest = 'sha256:' + crypto.createHash('sha256').update(bigLayer).digest('hex');

        // Push in one shot (PATCH + finalize)
        return callRegistry(registry, 'POST', '/v2/bigapp/blobs/uploads/').then(function (r2) {
            var uuid = r2.res.headers['docker-upload-uuid'];
            return callRegistry(registry, 'PATCH', '/v2/bigapp/blobs/uploads/' + uuid, bigLayer).then(function () {
                return callRegistry(registry, 'PUT', '/v2/bigapp/blobs/uploads/' + uuid, Buffer.alloc(0), { digest: bigDigest });
            });
        }).then(function (r2) {
            check('1MB push returns 201', r2.res.statusCode === 201);
            return registry.fetchLayer(bigDigest);
        }).then(function (data) {
            check('1MB fetch returns buffer', Buffer.isBuffer(data));
            check('1MB size matches', data.length === 1048576);
            var fetchDigest = 'sha256:' + crypto.createHash('sha256').update(data).digest('hex');
            check('1MB digest matches after round-trip', fetchDigest === bigDigest);
        });
    }).then(function () {
        // ── Summary ─────────────────────────────────────────────────────
        console.log('\n══════════════════════════════════════════════════');
        console.log('Container registry: ' + _pass + ' passed, ' + _fail + ' failed');
        process.exit(_fail ? 1 : 0);
    }).catch(function (err) {
        console.error('Test error:', err);
        process.exit(1);
    });
}

runTests();
