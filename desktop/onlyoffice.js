'use strict';
/**
 * Safecloud Desktop — OnlyOffice Document Server Manager
 *
 * Manages a local OnlyOffice Document Server instance for editing
 * Office formats (docx, xlsx, pptx) without cloud dependency.
 *
 * When Docker is available, runs the community image on a random
 * localhost port.  When Docker is absent, falls back to browser-based
 * editors (TipTap, Univer, CodeMirror) already bundled in Editors.
 *
 * Page-token security: OnlyOffice callbacks point to the binary's
 * localhost, authenticated with the same page token used elsewhere.
 *
 * @module desktop/onlyoffice
 */

var EventEmitter  = require('events');
var crypto        = require('crypto');
var path          = require('path');
var fs            = require('fs');
var os            = require('os');
var child_process = require('child_process');
var http          = require('http');

// ─── Constants ──────────────────────────────────────────────────────────────

var PORT_MIN = 49152;
var PORT_MAX = 65535;

var HEALTH_CHECK_INTERVAL = 1000;
var HEALTH_CHECK_TIMEOUT  = 60000;

var DOCUMENT_EXTENSIONS = {
    // word processor
    docx: 'word', doc: 'word', odt: 'word', rtf: 'word',
    txt: 'word', html: 'word', htm: 'word', epub: 'word',
    // spreadsheet
    xlsx: 'cell', xls: 'cell', ods: 'cell', csv: 'cell',
    // presentation
    pptx: 'slide', ppt: 'slide', odp: 'slide'
};

var FALLBACK_EDITORS = {
    // rich text → TipTap
    docx: 'tiptap', doc: 'tiptap', odt: 'tiptap', rtf: 'tiptap',
    txt: 'tiptap', html: 'tiptap', htm: 'tiptap', md: 'tiptap',
    // spreadsheet → Univer
    xlsx: 'univer', xls: 'univer', ods: 'univer', csv: 'univer',
    // code → CodeMirror
    js: 'codemirror', ts: 'codemirror', jsx: 'codemirror', tsx: 'codemirror',
    py: 'codemirror', rb: 'codemirror', go: 'codemirror', rs: 'codemirror',
    java: 'codemirror', c: 'codemirror', cpp: 'codemirror', h: 'codemirror',
    css: 'codemirror', scss: 'codemirror', less: 'codemirror',
    json: 'codemirror', yaml: 'codemirror', yml: 'codemirror',
    xml: 'codemirror', svg: 'codemirror', sql: 'codemirror',
    sh: 'codemirror', bash: 'codemirror', php: 'codemirror',
    swift: 'codemirror', kt: 'codemirror', toml: 'codemirror',
    ini: 'codemirror', conf: 'codemirror', log: 'codemirror'
};

// ─── OnlyOffice ─────────────────────────────────────────────────────────────

/**
 * @class OnlyOffice
 * @extends EventEmitter
 *
 * @param {Object} options
 * @param {String} [options.tempDir]      Directory for decrypted temp files
 * @param {String} options.pageToken      Binary's CSRF token for callback auth
 * @param {Number} options.binaryPort     Binary's localhost port for callbacks
 */
function OnlyOffice(options) {
    EventEmitter.call(this);

    options = options || {};

    this.tempDir    = options.tempDir || path.join(os.tmpdir(), 'safecloud-oo');
    this.pageToken  = options.pageToken || '';
    this.binaryPort = options.binaryPort || 0;

    this._port         = 0;
    this._url          = null;
    this._containerId  = null;
    this._available    = null;    // cached availability check
    this._tempFiles    = {};      // key → filePath
    this._exec         = options._exec || child_process.exec; // injectable for tests
    this._httpGet      = options._httpGet || null;             // injectable for tests
}

OnlyOffice.prototype = Object.create(EventEmitter.prototype);
OnlyOffice.prototype.constructor = OnlyOffice;

/**
 * Check if Docker (or standalone OnlyOffice) is available.
 * Caches the result after first call.
 *
 * @method isAvailable
 * @return {Promise<Boolean>}
 */
OnlyOffice.prototype.isAvailable = function isAvailable() {
    var self = this;

    if (self._available !== null) {
        return Promise.resolve(self._available);
    }

    return new Promise(function (resolve) {
        self._exec('docker --version', function (err) {
            self._available = !err;
            resolve(self._available);
        });
    });
};

/**
 * Check if the OnlyOffice container is currently running.
 *
 * @method isRunning
 * @return {Promise<Boolean>}
 */
OnlyOffice.prototype.isRunning = function isRunning() {
    var self = this;

    if (!self._containerId) {
        return Promise.resolve(false);
    }

    return new Promise(function (resolve) {
        self._exec('docker inspect -f "{{.State.Running}}" ' + self._containerId, function (err, stdout) {
            resolve(!err && (stdout || '').trim() === 'true');
        });
    });
};

/**
 * Start OnlyOffice Document Server on a random localhost port.
 *
 * @method start
 * @return {Promise<Object>}  { port, url }
 */
OnlyOffice.prototype.start = function start() {
    var self = this;

    return self.isAvailable().then(function (avail) {
        if (!avail) {
            throw new Error('OnlyOffice: Docker not available');
        }

        // Pick random port
        self._port = PORT_MIN + Math.floor(Math.random() * (PORT_MAX - PORT_MIN + 1));
        self._url  = 'http://localhost:' + self._port;

        // Ensure temp dir exists
        try { fs.mkdirSync(self.tempDir, { recursive: true }); } catch (e) { /* exists */ }

        var containerName = 'safecloud-oo-' + self._port;

        return new Promise(function (resolve, reject) {
            var cmd = 'docker run -d --name ' + containerName +
                      ' -p ' + self._port + ':80' +
                      ' onlyoffice/documentserver';

            self._exec(cmd, function (err, stdout) {
                if (err) {
                    return reject(new Error('OnlyOffice: failed to start container: ' + err.message));
                }
                self._containerId = (stdout || '').trim();
                resolve();
            });
        });
    }).then(function () {
        // Wait for health check
        return self._waitForHealth();
    }).then(function () {
        self.emit('started', { port: self._port, url: self._url });
        return { port: self._port, url: self._url };
    });
};

/**
 * Poll the health endpoint until it responds "true".
 * @private
 */
OnlyOffice.prototype._waitForHealth = function _waitForHealth() {
    var self = this;
    var elapsed = 0;

    return new Promise(function (resolve, reject) {
        function poll() {
            if (elapsed >= HEALTH_CHECK_TIMEOUT) {
                return reject(new Error('OnlyOffice: health check timed out after ' + HEALTH_CHECK_TIMEOUT + 'ms'));
            }

            var doGet = self._httpGet || function (url, cb) {
                http.get(url, function (res) {
                    var body = '';
                    res.on('data', function (d) { body += d; });
                    res.on('end', function () { cb(null, body); });
                }).on('error', function (e) { cb(e); });
            };

            doGet(self._url + '/healthcheck', function (err, body) {
                if (!err && (body || '').trim() === 'true') {
                    return resolve();
                }
                elapsed += HEALTH_CHECK_INTERVAL;
                setTimeout(poll, HEALTH_CHECK_INTERVAL);
            });
        }

        poll();
    });
};

/**
 * Stop the OnlyOffice container.
 *
 * @method stop
 * @return {Promise}
 */
OnlyOffice.prototype.stop = function stop() {
    var self = this;

    if (!self._containerId) {
        return Promise.resolve();
    }

    return new Promise(function (resolve) {
        self._exec('docker rm -f ' + self._containerId, function () {
            self._containerId = null;
            self._port = 0;
            self._url  = null;
            self.emit('stopped');
            resolve();
        });
    });
};

/**
 * Create the OnlyOffice editor configuration for a file.
 *
 * @method getEditorConfig
 * @param  {String} filePath  Original file path (for extension and title)
 * @param  {Buffer} content   Decrypted file content
 * @param  {Object} [options]
 * @param  {String} [options.userId]    Current user ID
 * @param  {String} [options.userName]  Current user display name
 * @return {Object}  OnlyOffice API config object
 */
OnlyOffice.prototype.getEditorConfig = function getEditorConfig(filePath, content, options) {
    options = options || {};

    var ext   = path.extname(filePath).replace('.', '').toLowerCase();
    var title = path.basename(filePath);
    var key   = crypto.createHash('sha256').update(content).digest('hex').slice(0, 20);

    // Write content to temp dir
    var tempPath = path.join(this.tempDir, key + '.' + ext);
    try { fs.mkdirSync(this.tempDir, { recursive: true }); } catch (e) { /* exists */ }
    fs.writeFileSync(tempPath, content);
    this._tempFiles[key] = tempPath;

    var documentType = OnlyOffice.detectDocumentType(ext);

    return {
        document: {
            fileType: ext,
            key:      key,
            title:    title,
            url:      'http://localhost:' + this.binaryPort + '/api/oo/file/' + key
        },
        documentType: documentType,
        editorConfig: {
            callbackUrl: 'http://localhost:' + this.binaryPort + '/api/oo/callback/' + key,
            user: {
                id:   options.userId   || 'local',
                name: options.userName || 'Local User'
            },
            customization: {
                autosave:  true,
                forcesave: true
            }
        },
        token: this.pageToken
    };
};

/**
 * Handle an OnlyOffice callback (document saved/force-saved).
 *
 * @method handleCallback
 * @param  {String} key   The document key
 * @param  {Object} body  The callback body from OnlyOffice
 * @return {Promise<Object>}  { content: Buffer|null, status: Number }
 */
OnlyOffice.prototype.handleCallback = function handleCallback(key, body) {
    var self = this;
    var status = body && body.status;

    // Status 2 = ready for saving (document edited and closed)
    // Status 6 = force save requested
    if (status === 2 || status === 6) {
        var downloadUrl = body.url;

        if (!downloadUrl) {
            return Promise.resolve({ content: null, status: status });
        }

        return new Promise(function (resolve, reject) {
            var doGet = self._httpGet || function (url, cb) {
                http.get(url, function (res) {
                    var chunks = [];
                    res.on('data', function (d) { chunks.push(d); });
                    res.on('end', function () { cb(null, Buffer.concat(chunks)); });
                }).on('error', function (e) { cb(e); });
            };

            doGet(downloadUrl, function (err, buf) {
                if (err) {
                    return reject(new Error('OnlyOffice: failed to download saved file: ' + err.message));
                }
                resolve({ content: buf, status: status });
            });
        });
    }

    // Other statuses: acknowledge without action
    return Promise.resolve({ content: null, status: status || 0 });
};

/**
 * Remove the temp file for a given document key.
 *
 * @method cleanup
 * @param  {String} key
 */
OnlyOffice.prototype.cleanup = function cleanup(key) {
    var tempPath = this._tempFiles[key];
    if (tempPath) {
        try { fs.unlinkSync(tempPath); } catch (e) { /* already gone */ }
        delete this._tempFiles[key];
    }
};

/**
 * Remove all temp files and stop the container.
 *
 * @method cleanupAll
 * @return {Promise}
 */
OnlyOffice.prototype.cleanupAll = function cleanupAll() {
    var self = this;
    var keys = Object.keys(self._tempFiles);
    for (var i = 0; i < keys.length; i++) {
        self.cleanup(keys[i]);
    }

    // Try to remove temp dir
    try { fs.rmdirSync(self.tempDir); } catch (e) { /* not empty or doesn't exist */ }

    return self.stop();
};

/**
 * Get the temp file path for a document key.
 *
 * @method getTempPath
 * @param  {String} key
 * @return {String|null}
 */
OnlyOffice.prototype.getTempPath = function getTempPath(key) {
    return this._tempFiles[key] || null;
};

// ─── Static methods ─────────────────────────────────────────────────────────

/**
 * Get supported file formats grouped by category.
 *
 * @method getSupportedFormats
 * @static
 * @return {Object}
 */
OnlyOffice.getSupportedFormats = function getSupportedFormats() {
    return {
        document:     ['docx', 'doc', 'odt', 'rtf', 'txt', 'html'],
        spreadsheet:  ['xlsx', 'xls', 'ods', 'csv'],
        presentation: ['pptx', 'ppt', 'odp']
    };
};

/**
 * Detect the OnlyOffice document type from a file extension.
 *
 * @method detectDocumentType
 * @static
 * @param  {String} ext  File extension (without dot)
 * @return {String}  'word', 'cell', 'slide', or 'word' as default
 */
OnlyOffice.detectDocumentType = function detectDocumentType(ext) {
    ext = (ext || '').toLowerCase().replace(/^\./, '');
    return DOCUMENT_EXTENSIONS[ext] || 'word';
};

/**
 * Get the browser-based fallback editor for a file extension.
 *
 * @method getFallbackEditor
 * @static
 * @param  {String} ext  File extension (without dot)
 * @return {String|null}  'tiptap', 'univer', 'codemirror', or null
 */
OnlyOffice.getFallbackEditor = function getFallbackEditor(ext) {
    ext = (ext || '').toLowerCase().replace(/^\./, '');
    return FALLBACK_EDITORS[ext] || null;
};

/**
 * Check if a file extension is supported by OnlyOffice.
 *
 * @method isSupported
 * @static
 * @param  {String} ext
 * @return {Boolean}
 */
OnlyOffice.isSupported = function isSupported(ext) {
    ext = (ext || '').toLowerCase().replace(/^\./, '');
    return !!DOCUMENT_EXTENSIONS[ext];
};

module.exports = OnlyOffice;
