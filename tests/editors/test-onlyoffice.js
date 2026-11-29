'use strict';

var path = require('path');
var fs   = require('fs');
var os   = require('os');

// ─── Test harness ───────────────────────────────────────────────────────────

var _pass = 0;
var _fail = 0;

function check(name, cond) {
    if (cond) { _pass++; process.stdout.write('  \x1b[32m✓\x1b[0m ' + name + '\n'); }
    else      { _fail++; process.stdout.write('  \x1b[31m✗\x1b[0m ' + name + '\n'); }
}

function section(name) {
    process.stdout.write('\n\x1b[1m── ' + name + ' ──\x1b[0m\n');
}

// ─── Load module ────────────────────────────────────────────────────────────

var OnlyOffice = require('../../desktop/onlyoffice');

// ─── Mock helpers ───────────────────────────────────────────────────────────

function mockExec(responses) {
    return function (cmd, cb) {
        var key = Object.keys(responses).find(function (k) {
            return cmd.indexOf(k) >= 0;
        });
        if (key) {
            var resp = responses[key];
            if (resp.err) { cb(new Error(resp.err)); }
            else { cb(null, resp.stdout || ''); }
        } else {
            cb(new Error('Unknown command: ' + cmd));
        }
    };
}

function mockHttpGet(responses) {
    return function (url, cb) {
        var resp = responses[url];
        if (resp) {
            cb(null, resp);
        } else {
            cb(new Error('Not found: ' + url));
        }
    };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

var tempDir = path.join(os.tmpdir(), 'safecloud-oo-test-' + Date.now());

section('getSupportedFormats');
(function () {
    var formats = OnlyOffice.getSupportedFormats();
    check('has document array', Array.isArray(formats.document));
    check('has spreadsheet array', Array.isArray(formats.spreadsheet));
    check('has presentation array', Array.isArray(formats.presentation));
    check('document includes docx', formats.document.indexOf('docx') >= 0);
    check('document includes doc', formats.document.indexOf('doc') >= 0);
    check('document includes odt', formats.document.indexOf('odt') >= 0);
    check('spreadsheet includes xlsx', formats.spreadsheet.indexOf('xlsx') >= 0);
    check('spreadsheet includes csv', formats.spreadsheet.indexOf('csv') >= 0);
    check('presentation includes pptx', formats.presentation.indexOf('pptx') >= 0);
    check('presentation includes odp', formats.presentation.indexOf('odp') >= 0);
})();

section('detectDocumentType');
(function () {
    check('docx → word', OnlyOffice.detectDocumentType('docx') === 'word');
    check('doc → word', OnlyOffice.detectDocumentType('doc') === 'word');
    check('odt → word', OnlyOffice.detectDocumentType('odt') === 'word');
    check('rtf → word', OnlyOffice.detectDocumentType('rtf') === 'word');
    check('txt → word', OnlyOffice.detectDocumentType('txt') === 'word');
    check('html → word', OnlyOffice.detectDocumentType('html') === 'word');
    check('xlsx → cell', OnlyOffice.detectDocumentType('xlsx') === 'cell');
    check('xls → cell', OnlyOffice.detectDocumentType('xls') === 'cell');
    check('ods → cell', OnlyOffice.detectDocumentType('ods') === 'cell');
    check('csv → cell', OnlyOffice.detectDocumentType('csv') === 'cell');
    check('pptx → slide', OnlyOffice.detectDocumentType('pptx') === 'slide');
    check('ppt → slide', OnlyOffice.detectDocumentType('ppt') === 'slide');
    check('odp → slide', OnlyOffice.detectDocumentType('odp') === 'slide');
    check('.xlsx (with dot) → cell', OnlyOffice.detectDocumentType('.xlsx') === 'cell');
    check('unknown → word (default)', OnlyOffice.detectDocumentType('xyz') === 'word');
    check('empty → word (default)', OnlyOffice.detectDocumentType('') === 'word');
})();

section('getFallbackEditor');
(function () {
    check('docx → tiptap', OnlyOffice.getFallbackEditor('docx') === 'tiptap');
    check('doc → tiptap', OnlyOffice.getFallbackEditor('doc') === 'tiptap');
    check('md → tiptap', OnlyOffice.getFallbackEditor('md') === 'tiptap');
    check('txt → tiptap', OnlyOffice.getFallbackEditor('txt') === 'tiptap');
    check('html → tiptap', OnlyOffice.getFallbackEditor('html') === 'tiptap');
    check('xlsx → univer', OnlyOffice.getFallbackEditor('xlsx') === 'univer');
    check('csv → univer', OnlyOffice.getFallbackEditor('csv') === 'univer');
    check('js → codemirror', OnlyOffice.getFallbackEditor('js') === 'codemirror');
    check('py → codemirror', OnlyOffice.getFallbackEditor('py') === 'codemirror');
    check('json → codemirror', OnlyOffice.getFallbackEditor('json') === 'codemirror');
    check('sql → codemirror', OnlyOffice.getFallbackEditor('sql') === 'codemirror');
    check('.js (with dot) → codemirror', OnlyOffice.getFallbackEditor('.js') === 'codemirror');
    check('unknown → null', OnlyOffice.getFallbackEditor('xyz') === null);
    check('empty → null', OnlyOffice.getFallbackEditor('') === null);
    check('pptx → null (no fallback)', OnlyOffice.getFallbackEditor('pptx') === null);
})();

section('isSupported');
(function () {
    check('docx is supported', OnlyOffice.isSupported('docx'));
    check('xlsx is supported', OnlyOffice.isSupported('xlsx'));
    check('pptx is supported', OnlyOffice.isSupported('pptx'));
    check('md is not supported', !OnlyOffice.isSupported('md'));
    check('js is not supported', !OnlyOffice.isSupported('js'));
})();

section('constructor');
(function () {
    var oo = new OnlyOffice({
        tempDir: tempDir,
        pageToken: 'tok123',
        binaryPort: 9876
    });
    check('tempDir set', oo.tempDir === tempDir);
    check('pageToken set', oo.pageToken === 'tok123');
    check('binaryPort set', oo.binaryPort === 9876);
    check('is EventEmitter', typeof oo.on === 'function');
    check('port starts at 0', oo._port === 0);
    check('url starts null', oo._url === null);
    check('containerId starts null', oo._containerId === null);
})();

section('constructor — defaults');
(function () {
    var oo = new OnlyOffice();
    check('default tempDir', oo.tempDir.indexOf('safecloud-oo') >= 0);
    check('default pageToken', oo.pageToken === '');
    check('default binaryPort', oo.binaryPort === 0);
})();

section('isAvailable — Docker found');
(function () {
    var oo = new OnlyOffice({
        tempDir: tempDir,
        pageToken: 'tok',
        binaryPort: 9000,
        _exec: mockExec({ 'docker --version': { stdout: 'Docker version 20.10.17' } })
    });

    oo.isAvailable().then(function (avail) {
        check('available when Docker found', avail === true);
        // cached
        return oo.isAvailable();
    }).then(function (avail) {
        check('cached result is true', avail === true);
    });
})();

section('isAvailable — Docker not found');
(function () {
    var oo = new OnlyOffice({
        tempDir: tempDir,
        pageToken: 'tok',
        binaryPort: 9000,
        _exec: mockExec({ 'docker --version': { err: 'command not found' } })
    });

    oo.isAvailable().then(function (avail) {
        check('not available when Docker missing', avail === false);
    });
})();

section('isRunning — no container');
(function () {
    var oo = new OnlyOffice({ tempDir: tempDir, pageToken: 'tok', binaryPort: 9000 });
    oo.isRunning().then(function (running) {
        check('not running when no containerId', running === false);
    });
})();

section('isRunning — container running');
(function () {
    var oo = new OnlyOffice({
        tempDir: tempDir,
        pageToken: 'tok',
        binaryPort: 9000,
        _exec: mockExec({ 'docker inspect': { stdout: 'true' } })
    });
    oo._containerId = 'abc123';
    oo.isRunning().then(function (running) {
        check('running when Docker says true', running === true);
    });
})();

section('isRunning — container stopped');
(function () {
    var oo = new OnlyOffice({
        tempDir: tempDir,
        pageToken: 'tok',
        binaryPort: 9000,
        _exec: mockExec({ 'docker inspect': { stdout: 'false' } })
    });
    oo._containerId = 'abc123';
    oo.isRunning().then(function (running) {
        check('not running when Docker says false', running === false);
    });
})();

section('getEditorConfig');
(function () {
    var oo = new OnlyOffice({
        tempDir: tempDir,
        pageToken: 'mytoken',
        binaryPort: 8080
    });

    var content = Buffer.from('Hello World');
    var config = oo.getEditorConfig('/docs/test.docx', content, {
        userId: 'user1',
        userName: 'Alice'
    });

    check('document.fileType is docx', config.document.fileType === 'docx');
    check('document.key is 20 chars', config.document.key.length === 20);
    check('document.title is test.docx', config.document.title === 'test.docx');
    check('document.url includes binaryPort', config.document.url.indexOf('8080') >= 0);
    check('document.url includes key', config.document.url.indexOf(config.document.key) >= 0);
    check('documentType is word', config.documentType === 'word');
    check('callbackUrl includes binaryPort', config.editorConfig.callbackUrl.indexOf('8080') >= 0);
    check('callbackUrl includes key', config.editorConfig.callbackUrl.indexOf(config.document.key) >= 0);
    check('user.id set', config.editorConfig.user.id === 'user1');
    check('user.name set', config.editorConfig.user.name === 'Alice');
    check('autosave enabled', config.editorConfig.customization.autosave === true);
    check('forcesave enabled', config.editorConfig.customization.forcesave === true);
    check('token is pageToken', config.token === 'mytoken');

    // Check temp file was written
    var tempPath = oo.getTempPath(config.document.key);
    check('temp file tracked', tempPath !== null);
    check('temp file exists', fs.existsSync(tempPath));
    check('temp file content matches', Buffer.compare(fs.readFileSync(tempPath), content) === 0);

    // Cleanup
    oo.cleanup(config.document.key);
    check('cleanup removes temp file', !fs.existsSync(tempPath));
    check('cleanup removes from tracking', oo.getTempPath(config.document.key) === null);
})();

section('getEditorConfig — xlsx');
(function () {
    var oo = new OnlyOffice({
        tempDir: tempDir,
        pageToken: 'tok',
        binaryPort: 8080
    });

    var config = oo.getEditorConfig('/data/sheet.xlsx', Buffer.from('data'));
    check('xlsx documentType is cell', config.documentType === 'cell');
    check('xlsx fileType is xlsx', config.document.fileType === 'xlsx');
    oo.cleanup(config.document.key);
})();

section('getEditorConfig — pptx');
(function () {
    var oo = new OnlyOffice({
        tempDir: tempDir,
        pageToken: 'tok',
        binaryPort: 8080
    });

    var config = oo.getEditorConfig('/deck/slides.pptx', Buffer.from('data'));
    check('pptx documentType is slide', config.documentType === 'slide');
    oo.cleanup(config.document.key);
})();

section('handleCallback — status 2 (save)');
(function () {
    var savedContent = Buffer.from('saved document content');
    var oo = new OnlyOffice({
        tempDir: tempDir,
        pageToken: 'tok',
        binaryPort: 8080,
        _httpGet: mockHttpGet({
            'http://onlyoffice:80/cached/file.docx': savedContent
        })
    });

    oo.handleCallback('key123', {
        status: 2,
        url: 'http://onlyoffice:80/cached/file.docx'
    }).then(function (result) {
        check('status 2 returns content', result.content !== null);
        check('status 2 content is Buffer', Buffer.isBuffer(result.content));
        check('status 2 content matches', Buffer.compare(result.content, savedContent) === 0);
        check('status 2 returns status', result.status === 2);
    });
})();

section('handleCallback — status 6 (force save)');
(function () {
    var savedContent = Buffer.from('force saved');
    var oo = new OnlyOffice({
        tempDir: tempDir,
        pageToken: 'tok',
        binaryPort: 8080,
        _httpGet: mockHttpGet({
            'http://onlyoffice:80/force.docx': savedContent
        })
    });

    oo.handleCallback('key456', {
        status: 6,
        url: 'http://onlyoffice:80/force.docx'
    }).then(function (result) {
        check('status 6 returns content', result.content !== null);
        check('status 6 returns status 6', result.status === 6);
    });
})();

section('handleCallback — status 1 (editing)');
(function () {
    var oo = new OnlyOffice({ tempDir: tempDir, pageToken: 'tok', binaryPort: 8080 });

    oo.handleCallback('key789', { status: 1 }).then(function (result) {
        check('status 1 content is null', result.content === null);
        check('status 1 returns status', result.status === 1);
    });
})();

section('handleCallback — status 4 (no changes)');
(function () {
    var oo = new OnlyOffice({ tempDir: tempDir, pageToken: 'tok', binaryPort: 8080 });

    oo.handleCallback('key000', { status: 4 }).then(function (result) {
        check('status 4 content is null', result.content === null);
        check('status 4 returns status', result.status === 4);
    });
})();

section('handleCallback — no body');
(function () {
    var oo = new OnlyOffice({ tempDir: tempDir, pageToken: 'tok', binaryPort: 8080 });

    oo.handleCallback('key000', null).then(function (result) {
        check('null body returns null content', result.content === null);
        check('null body returns status 0', result.status === 0);
    });
})();

section('handleCallback — status 2 no url');
(function () {
    var oo = new OnlyOffice({ tempDir: tempDir, pageToken: 'tok', binaryPort: 8080 });

    oo.handleCallback('key000', { status: 2 }).then(function (result) {
        check('status 2 without url returns null content', result.content === null);
    });
})();

section('start — Docker unavailable');
(function () {
    var oo = new OnlyOffice({
        tempDir: tempDir,
        pageToken: 'tok',
        binaryPort: 8080,
        _exec: mockExec({ 'docker --version': { err: 'not found' } })
    });

    oo.start().then(function () {
        check('should not reach here', false);
    }).catch(function (err) {
        check('start rejects when Docker unavailable', err.message.indexOf('not available') >= 0);
    });
})();

section('start — Docker available');
(function () {
    var started = false;
    var oo = new OnlyOffice({
        tempDir: tempDir,
        pageToken: 'tok',
        binaryPort: 8080,
        _exec: mockExec({
            'docker --version': { stdout: 'Docker version 20.10.17' },
            'docker run': { stdout: 'container123abc' },
            'docker rm': { stdout: '' }
        }),
        _httpGet: function (url, cb) {
            cb(null, 'true');
        }
    });

    oo.on('started', function () { started = true; });

    oo.start().then(function (result) {
        check('start returns port', typeof result.port === 'number');
        check('port in valid range', result.port >= 49152 && result.port <= 65535);
        check('start returns url', result.url.indexOf('localhost') >= 0);
        check('containerId set', oo._containerId === 'container123abc');
        check('started event emitted', started === true);

        return oo.stop();
    }).then(function () {
        check('stop clears containerId', oo._containerId === null);
        check('stop clears port', oo._port === 0);
        check('stop clears url', oo._url === null);
    });
})();

section('cleanupAll');
(function () {
    var oo = new OnlyOffice({
        tempDir: tempDir,
        pageToken: 'tok',
        binaryPort: 8080,
        _exec: mockExec({ 'docker rm': { stdout: '' } })
    });

    // Create some temp files
    try { fs.mkdirSync(tempDir, { recursive: true }); } catch (e) {}
    fs.writeFileSync(path.join(tempDir, 'a.docx'), 'a');
    fs.writeFileSync(path.join(tempDir, 'b.xlsx'), 'b');
    oo._tempFiles['a'] = path.join(tempDir, 'a.docx');
    oo._tempFiles['b'] = path.join(tempDir, 'b.xlsx');
    oo._containerId = 'ctr';

    oo.cleanupAll().then(function () {
        check('temp files cleaned', Object.keys(oo._tempFiles).length === 0);
        check('file a removed', !fs.existsSync(path.join(tempDir, 'a.docx')));
        check('file b removed', !fs.existsSync(path.join(tempDir, 'b.xlsx')));
        check('containerId cleared', oo._containerId === null);
    });
})();

// Wait for async tests to complete
setTimeout(function () {
    // Clean up temp dir
    try { fs.rmdirSync(tempDir, { recursive: true }); } catch (e) {}

    process.stdout.write('\n══════════════════════════════════════════════════\n');
    process.stdout.write('OnlyOffice: ' + _pass + ' passed, ' + _fail + ' failed\n');
    process.exit(_fail ? 1 : 0);
}, 500);
