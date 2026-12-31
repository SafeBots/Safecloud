/**
 * Q.Safecloud.Client.CollabTree — lazy-loading tree browser for collaboration groups.
 *
 * Wraps the archive tree descriptor with on-demand external node resolution.
 * When a user opens a subfolder in a shared group, the client fetches only
 * that subtree's CID, splices it into the tree, and renders the children.
 * Siblings remain unloaded until navigated to.
 *
 * Each document node's Yjs state is a separate CID. Opening a document
 * fetches its latest snapshot and starts the Yjs sync. Documents not opened
 * don't consume memory.
 *
 * LIFECYCLE:
 *   var tree = new Q.Safecloud.Client.CollabTree(manifest, capability);
 *   await tree.load();                    // fetch and parse root descriptor
 *   var children = await tree.open('/');   // list root children
 *   var sub = await tree.open('/docs');    // lazy-load docs subtree
 *   tree.destroy();
 *
 * @class Q.Safecloud.Client.CollabTree
 */
Q.exports(function (Q, _) {

    /**
     * @param {Object} manifest    Public manifest (rootCid, treeN, treeDepth, chunkCount)
     * @param {Object} capability  { rootKey } or { grants[] }
     * @param {Object} [options]
     * @param {Function} [options.onNodeResolved]  fn(path, node) — called when an external node is fetched
     */
    function CollabTree(manifest, capability, options) {
        options = options || {};
        this.manifest   = manifest;
        this.capability = capability;
        this._root      = null;
        this._loaded    = false;
        this._destroyed = false;
        this._onNodeResolved = options.onNodeResolved || function () {};

        // Cache of resolved paths → node references
        this._pathCache = {};

        // In-flight resolve deduplication
        this._resolving = {};
    }

    /**
     * Load the root tree descriptor from the manifest.
     * @return {Promise<Object>}  The root node
     */
    CollabTree.prototype.load = function () {
        var self = this;
        if (self._root) { return Promise.resolve(self._root); }

        // Fetch the tree descriptor (the last chunk region of the archive)
        return Q.Safecloud.Jets.get({
            rootCid: self.manifest.rootCid,
            link:    ['tree'],
            grants:  self.capability.grants || []
        }).then(function (result) {
            if (!result || !result.tree) {
                throw new Error('CollabTree: failed to load tree descriptor');
            }
            self._root = result.tree;
            self._loaded = true;
            self._pathCache['/'] = self._root;
            return self._root;
        });
    };

    /**
     * Open a path in the tree, resolving external nodes as needed.
     * Returns the children of the node at that path.
     *
     * @param {String} path  Slash-separated path, e.g. '/' or '/docs/notes'
     * @return {Promise<Array<Object>>}  Child nodes with { name, cid, size, type, hasChildren }
     */
    CollabTree.prototype.open = function (path) {
        var self = this;
        if (!self._loaded) {
            return self.load().then(function () { return self.open(path); });
        }

        var segments = path === '/' ? [] : path.replace(/^\//, '').split('/');
        return self._walkAndResolve(self._root, segments, '/');
    };

    /**
     * Walk the tree along a path, resolving external nodes as encountered.
     * @private
     */
    CollabTree.prototype._walkAndResolve = function (node, segments, currentPath) {
        var self = this;

        // Resolve external children if needed
        var resolvePromise;
        if (node.externalChildren && !node._externalResolved) {
            var cid = node.externalChildren;
            if (self._resolving[cid]) {
                resolvePromise = self._resolving[cid];
            } else {
                resolvePromise = self._fetchCid(cid).then(function (data) {
                    var str = (typeof data === 'string') ? data : new TextDecoder().decode(data);
                    var fragment = JSON.parse(str);
                    node.children = Array.isArray(fragment) ? fragment : (fragment.children || []);
                    node._externalResolved = true;
                    delete self._resolving[cid];
                    self._onNodeResolved(currentPath, node);
                    return node;
                });
                self._resolving[cid] = resolvePromise;
            }
        } else {
            resolvePromise = Promise.resolve(node);
        }

        return resolvePromise.then(function (resolved) {
            if (segments.length === 0) {
                // At the target — return children
                var children = (resolved.children || []).map(function (child) {
                    return {
                        name:        child.name,
                        cid:         child.cid || null,
                        size:        child.size || 0,
                        type:        child.children || child.externalChildren ? 'folder' : 'file',
                        hasChildren: !!(child.children || child.externalChildren),
                        chunkCount:  child.chunkCount || 0,
                        meta:        child.meta || null
                    };
                });
                self._pathCache[currentPath] = resolved;
                return children;
            }

            // Navigate deeper
            var target = segments[0];
            var rest   = segments.slice(1);
            if (!resolved.children) { return []; }

            var child = null;
            for (var i = 0; i < resolved.children.length; i++) {
                if (resolved.children[i].name === target) {
                    child = resolved.children[i];
                    break;
                }
            }
            if (!child) { return []; }

            var nextPath = currentPath === '/' ? '/' + target : currentPath + '/' + target;
            return self._walkAndResolve(child, rest, nextPath);
        });
    };

    /**
     * Fetch a CID through the Jet's chunk API.
     * @private
     */
    CollabTree.prototype._fetchCid = function (cid) {
        return Q.Safecloud.Jets.get({
            rootCid: cid,
            link:    [],
            grants:  this.capability.grants || []
        }).then(function (result) {
            var chunk = result && result.chunks && result.chunks[0];
            if (!chunk) { throw new Error('CollabTree: CID not found: ' + cid); }
            return chunk.ciphertext || chunk.data || chunk;
        });
    };

    /**
     * Get the Yjs document CID for a file node.
     * The file node's meta.yjsStateCid holds the latest Yjs snapshot CID.
     *
     * @param {String} path  Path to the document, e.g. '/docs/meeting-notes.md'
     * @return {Promise<String|null>}  The CID of the Yjs state, or null
     */
    CollabTree.prototype.getYjsStateCid = function (path) {
        var self = this;
        var segments = path.replace(/^\//, '').split('/');
        var fileName = segments.pop();
        var dirPath  = segments.length === 0 ? '/' : '/' + segments.join('/');

        return self.open(dirPath).then(function (children) {
            var file = children.filter(function (c) { return c.name === fileName; })[0];
            if (!file || !file.meta) { return null; }
            return file.meta.yjsStateCid || null;
        });
    };

    /**
     * Get edit history for a group by scanning the stream messages.
     * Returns edits in reverse chronological order.
     *
     * @param {Object} options
     * @param {String} options.publisherId
     * @param {String} options.streamName
     * @param {Number} [options.limit]  Max edits to return (default 50)
     * @return {Promise<Array<{ nickname, path, timestamp, type }>>}
     */
    CollabTree.prototype.getEditHistory = function (options) {
        options = options || {};
        var limit = options.limit || 50;

        // The edit history is assembled from Yjs updates and stream messages
        // Each update carries the participant's awareness state (nickname)
        // and the document path it modified
        return Q.Safecloud.Jets.get({
            rootCid: this.manifest.rootCid,
            link:    ['history'],
            grants:  this.capability.grants || []
        }).then(function (result) {
            if (!result || !result.history) { return []; }
            return result.history.slice(0, limit).map(function (entry) {
                return {
                    nickname:  entry.label || entry.userId || 'Unknown',
                    path:      entry.path || '/',
                    timestamp: entry.timestamp || entry.ordinal,
                    type:      entry.messageType === 'Safecloud/chat/message' ? 'message'
                             : entry.messageType === 'Safecloud/chat/invite' ? 'join'
                             : 'edit'
                };
            });
        }).catch(function () { return []; });
    };

    /**
     * Cleanup.
     */
    CollabTree.prototype.destroy = function () {
        this._destroyed = true;
        this._root      = null;
        this._pathCache = {};
        this._resolving = {};
    };

    return CollabTree;
});
