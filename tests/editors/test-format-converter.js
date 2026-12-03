'use strict';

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

var FormatConverter = require('../../classes/Safecloud/Editors/FormatConverter');

// ─── Tests ──────────────────────────────────────────────────────────────────

section('canConvert');
(function () {
    check('md → html', FormatConverter.canConvert('md', 'html'));
    check('md → docx', FormatConverter.canConvert('md', 'docx'));
    check('html → md', FormatConverter.canConvert('html', 'md'));
    check('html → docx', FormatConverter.canConvert('html', 'docx'));
    check('csv → xlsx', FormatConverter.canConvert('csv', 'xlsx'));
    check('xlsx → csv', FormatConverter.canConvert('xlsx', 'csv'));
    check('text → pdf', FormatConverter.canConvert('text', 'pdf'));
    check('text → html', FormatConverter.canConvert('text', 'html'));
    check('docx → html', FormatConverter.canConvert('docx', 'html'));
    check('docx → md', FormatConverter.canConvert('docx', 'md'));
    check('json → text', FormatConverter.canConvert('json', 'text'));
    check('md → pdf is false', !FormatConverter.canConvert('md', 'pdf'));
    check('csv → docx is false', !FormatConverter.canConvert('csv', 'docx'));
    check('xyz → abc is false', !FormatConverter.canConvert('xyz', 'abc'));
})();

section('getSupportedConversions');
(function () {
    var conv = FormatConverter.getSupportedConversions();
    check('has md', Array.isArray(conv.md));
    check('md includes html', conv.md.indexOf('html') >= 0);
    check('md includes docx', conv.md.indexOf('docx') >= 0);
    check('has html', Array.isArray(conv.html));
    check('has csv', Array.isArray(conv.csv));
    check('has xlsx', Array.isArray(conv.xlsx));
    check('has text', Array.isArray(conv.text));
    check('has docx', Array.isArray(conv.docx));
    check('has json', Array.isArray(conv.json));
    check('returns fresh copy', conv !== FormatConverter.getSupportedConversions());
})();

section('detectFormat');
(function () {
    check('file.md → md', FormatConverter.detectFormat('file.md') === 'md');
    check('file.markdown → md', FormatConverter.detectFormat('file.markdown') === 'md');
    check('file.html → html', FormatConverter.detectFormat('file.html') === 'html');
    check('file.htm → html', FormatConverter.detectFormat('file.htm') === 'html');
    check('file.csv → csv', FormatConverter.detectFormat('file.csv') === 'csv');
    check('file.xlsx → xlsx', FormatConverter.detectFormat('file.xlsx') === 'xlsx');
    check('file.xls → xlsx', FormatConverter.detectFormat('file.xls') === 'xlsx');
    check('file.docx → docx', FormatConverter.detectFormat('file.docx') === 'docx');
    check('file.doc → docx', FormatConverter.detectFormat('file.doc') === 'docx');
    check('file.json → json', FormatConverter.detectFormat('file.json') === 'json');
    check('file.txt → text', FormatConverter.detectFormat('file.txt') === 'text');
    check('file.js → text', FormatConverter.detectFormat('file.js') === 'text');
    check('file.py → text', FormatConverter.detectFormat('file.py') === 'text');
    check('file.pdf → pdf', FormatConverter.detectFormat('file.pdf') === 'pdf');
    check('/path/to/file.md → md', FormatConverter.detectFormat('/path/to/file.md') === 'md');
    check('unknown → text', FormatConverter.detectFormat('file.xyz') === 'text');
    check('empty → text', FormatConverter.detectFormat('') === 'text');
})();

section('getConvertibleFormats');
(function () {
    var mdFormats = FormatConverter.getConvertibleFormats('notes.md');
    check('md can convert to html', mdFormats.indexOf('html') >= 0);
    check('md can convert to docx', mdFormats.indexOf('docx') >= 0);

    var csvFormats = FormatConverter.getConvertibleFormats('data.csv');
    check('csv can convert to xlsx', csvFormats.indexOf('xlsx') >= 0);

    var unknownFormats = FormatConverter.getConvertibleFormats('file.xyz');
    check('unknown returns text formats', unknownFormats.indexOf('pdf') >= 0);

    var pdfFormats = FormatConverter.getConvertibleFormats('file.pdf');
    check('pdf has no conversions', pdfFormats.length === 0);
})();

section('md → html — headings');
(function () {
    var md = '# Heading 1\n## Heading 2\n### Heading 3';
    FormatConverter.convert(Buffer.from(md), 'md', 'html').then(function (result) {
        var html = result.toString('utf8');
        check('h1 generated', html.indexOf('<h1>Heading 1</h1>') >= 0);
        check('h2 generated', html.indexOf('<h2>Heading 2</h2>') >= 0);
        check('h3 generated', html.indexOf('<h3>Heading 3</h3>') >= 0);
    });
})();

section('md → html — inline formatting');
(function () {
    var md = 'This is **bold** and *italic* and `code`';
    FormatConverter.convert(Buffer.from(md), 'md', 'html').then(function (result) {
        var html = result.toString('utf8');
        check('bold → <strong>', html.indexOf('<strong>bold</strong>') >= 0);
        check('italic → <em>', html.indexOf('<em>italic</em>') >= 0);
        check('code → <code>', html.indexOf('<code>code</code>') >= 0);
    });
})();

section('md → html — links and images');
(function () {
    var md = 'Visit [Google](https://google.com) and ![logo](img.png)';
    FormatConverter.convert(Buffer.from(md), 'md', 'html').then(function (result) {
        var html = result.toString('utf8');
        check('link generated', html.indexOf('<a href="https://google.com">Google</a>') >= 0);
        check('image generated', html.indexOf('<img src="img.png" alt="logo">') >= 0);
    });
})();

section('md → html — code blocks');
(function () {
    var md = '```js\nvar x = 1;\n```';
    FormatConverter.convert(Buffer.from(md), 'md', 'html').then(function (result) {
        var html = result.toString('utf8');
        check('pre tag', html.indexOf('<pre>') >= 0);
        check('code tag with language', html.indexOf('class="language-js"') >= 0);
        check('code content', html.indexOf('var x = 1;') >= 0);
    });
})();

section('md → html — lists');
(function () {
    var md = '- item 1\n- item 2\n- item 3';
    FormatConverter.convert(Buffer.from(md), 'md', 'html').then(function (result) {
        var html = result.toString('utf8');
        check('ul tag', html.indexOf('<ul>') >= 0);
        check('li tags', html.indexOf('<li>item 1</li>') >= 0);
        check('all items', html.indexOf('<li>item 3</li>') >= 0);
    });
})();

section('md → html — blockquotes');
(function () {
    var md = '> This is a quote';
    FormatConverter.convert(Buffer.from(md), 'md', 'html').then(function (result) {
        var html = result.toString('utf8');
        check('blockquote tag', html.indexOf('<blockquote>') >= 0);
        check('quote content', html.indexOf('This is a quote') >= 0);
    });
})();

section('md → html — horizontal rule');
(function () {
    var md = 'above\n\n---\n\nbelow';
    FormatConverter.convert(Buffer.from(md), 'md', 'html').then(function (result) {
        var html = result.toString('utf8');
        check('hr tag', html.indexOf('<hr>') >= 0);
    });
})();

section('md → html — tables');
(function () {
    var md = '| Name | Age |\n| --- | --- |\n| Alice | 30 |\n| Bob | 25 |';
    FormatConverter.convert(Buffer.from(md), 'md', 'html').then(function (result) {
        var html = result.toString('utf8');
        check('table tag', html.indexOf('<table>') >= 0);
        check('th for headers', html.indexOf('<th>Name</th>') >= 0);
        check('td for data', html.indexOf('<td>Alice</td>') >= 0);
        check('second row', html.indexOf('<td>Bob</td>') >= 0);
    });
})();

section('html → md');
(function () {
    var html = '<h1>Title</h1><p>Text with <strong>bold</strong> and <em>italic</em></p>';
    FormatConverter.convert(Buffer.from(html), 'html', 'md').then(function (result) {
        var md = result.toString('utf8');
        check('heading converted', md.indexOf('# Title') >= 0);
        check('bold converted', md.indexOf('**bold**') >= 0);
        check('italic converted', md.indexOf('*italic*') >= 0);
    });
})();

section('html → md — links');
(function () {
    var html = '<a href="https://example.com">Link</a>';
    FormatConverter.convert(Buffer.from(html), 'html', 'md').then(function (result) {
        var md = result.toString('utf8');
        check('link converted', md.indexOf('[Link](https://example.com)') >= 0);
    });
})();

section('html → md — code blocks');
(function () {
    var html = '<pre><code class="language-js">var x = 1;</code></pre>';
    FormatConverter.convert(Buffer.from(html), 'html', 'md').then(function (result) {
        var md = result.toString('utf8');
        check('fenced code block', md.indexOf('```js') >= 0);
        check('code content', md.indexOf('var x = 1;') >= 0);
    });
})();

section('html → md — hr');
(function () {
    var html = '<hr>';
    FormatConverter.convert(Buffer.from(html), 'html', 'md').then(function (result) {
        var md = result.toString('utf8');
        check('hr → ---', md.indexOf('---') >= 0);
    });
})();

section('html → md — list items');
(function () {
    var html = '<ul><li>one</li><li>two</li></ul>';
    FormatConverter.convert(Buffer.from(html), 'html', 'md').then(function (result) {
        var md = result.toString('utf8');
        check('list items', md.indexOf('- one') >= 0);
        check('second item', md.indexOf('- two') >= 0);
    });
})();

section('md → html → md round-trip');
(function () {
    var original = '# Hello\n\nThis is **bold** and *italic*.\n\n- item 1\n- item 2\n\n> A quote\n\n---';
    FormatConverter.convert(Buffer.from(original), 'md', 'html').then(function (htmlBuf) {
        return FormatConverter.convert(htmlBuf, 'html', 'md');
    }).then(function (mdBuf) {
        var roundTripped = mdBuf.toString('utf8');
        check('heading preserved', roundTripped.indexOf('# Hello') >= 0);
        check('bold preserved', roundTripped.indexOf('**bold**') >= 0);
        check('italic preserved', roundTripped.indexOf('*italic*') >= 0);
        check('list preserved', roundTripped.indexOf('- item 1') >= 0);
        check('hr preserved', roundTripped.indexOf('---') >= 0);
    });
})();

section('csv → xlsx');
(function () {
    var csv = 'Name,Age,City\nAlice,30,NYC\nBob,25,LA';
    FormatConverter.convert(Buffer.from(csv), 'csv', 'xlsx').then(function (result) {
        check('returns Buffer', Buffer.isBuffer(result));
        var xml = result.toString('utf8');
        check('contains worksheet', xml.indexOf('<worksheet') >= 0);
        check('contains Alice', xml.indexOf('Alice') >= 0);
        check('contains numeric 30', xml.indexOf('<v>30</v>') >= 0);
        check('contains NYC as inline string', xml.indexOf('NYC') >= 0);
    });
})();

section('xlsx → csv');
(function () {
    var xml = '<?xml version="1.0"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<sheetData>' +
        '<row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c><c r="B1"><v>42</v></c></row>' +
        '<row r="2"><c r="A2" t="inlineStr"><is><t>Alice</t></is></c><c r="B2"><v>30</v></c></row>' +
        '</sheetData></worksheet>';

    FormatConverter.convert(Buffer.from(xml), 'xlsx', 'csv').then(function (result) {
        var csv = result.toString('utf8');
        check('returns csv string', csv.indexOf('Name') >= 0);
        check('contains Alice', csv.indexOf('Alice') >= 0);
        check('contains 42', csv.indexOf('42') >= 0);
        check('contains 30', csv.indexOf('30') >= 0);
        check('rows separated by newline', csv.split('\n').length >= 2);
    });
})();

section('csv → xlsx → csv round-trip');
(function () {
    var original = 'Name,Value\nFoo,100\nBar,200';
    FormatConverter.convert(Buffer.from(original), 'csv', 'xlsx').then(function (xlsxBuf) {
        return FormatConverter.convert(xlsxBuf, 'xlsx', 'csv');
    }).then(function (csvBuf) {
        var csv = csvBuf.toString('utf8');
        check('Name preserved', csv.indexOf('Name') >= 0);
        check('Foo preserved', csv.indexOf('Foo') >= 0);
        check('100 preserved', csv.indexOf('100') >= 0);
        check('Bar preserved', csv.indexOf('Bar') >= 0);
        check('200 preserved', csv.indexOf('200') >= 0);
    });
})();

section('text → pdf');
(function () {
    var text = 'Hello World\nLine 2\nLine 3';
    FormatConverter.convert(Buffer.from(text), 'text', 'pdf').then(function (result) {
        check('returns Buffer', Buffer.isBuffer(result));
        var pdf = result.toString('utf8');
        check('starts with %PDF', pdf.indexOf('%PDF-1.4') === 0);
        check('contains Hello World', pdf.indexOf('Hello World') >= 0);
        check('contains %%EOF', pdf.indexOf('%%EOF') >= 0);
        check('has font reference', pdf.indexOf('/Helvetica') >= 0);
    });
})();

section('text → html');
(function () {
    var text = 'Line one\nLine two';
    FormatConverter.convert(Buffer.from(text), 'text', 'html').then(function (result) {
        var html = result.toString('utf8');
        check('wrapped in pre', html.indexOf('<pre>') >= 0);
        check('content preserved', html.indexOf('Line one') >= 0);
    });
})();

section('md → docx');
(function () {
    var md = '# Title\n\nSome **bold** text';
    FormatConverter.convert(Buffer.from(md), 'md', 'docx').then(function (result) {
        check('returns Buffer', Buffer.isBuffer(result));
        var xml = result.toString('utf8');
        check('contains w:document', xml.indexOf('w:document') >= 0);
        check('contains w:body', xml.indexOf('w:body') >= 0);
        check('contains Title', xml.indexOf('Title') >= 0);
        check('contains text', xml.indexOf('bold') >= 0);
    });
})();

section('html → docx');
(function () {
    var html = '<h1>Title</h1><p>Paragraph text</p>';
    FormatConverter.convert(Buffer.from(html), 'html', 'docx').then(function (result) {
        var xml = result.toString('utf8');
        check('contains w:document', xml.indexOf('w:document') >= 0);
        check('contains Title', xml.indexOf('Title') >= 0);
        check('contains text', xml.indexOf('Paragraph text') >= 0);
    });
})();

section('docx → html');
(function () {
    var docx = '<?xml version="1.0"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        '<w:body><w:p><w:r><w:t>Hello from docx</w:t></w:r></w:p></w:body></w:document>';
    FormatConverter.convert(Buffer.from(docx), 'docx', 'html').then(function (result) {
        var html = result.toString('utf8');
        check('contains paragraph', html.indexOf('<p>') >= 0);
        check('contains text', html.indexOf('Hello from docx') >= 0);
    });
})();

section('docx → md');
(function () {
    var docx = '<?xml version="1.0"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        '<w:body><w:p><w:r><w:t>Hello from docx</w:t></w:r></w:p></w:body></w:document>';
    FormatConverter.convert(Buffer.from(docx), 'docx', 'md').then(function (result) {
        var md = result.toString('utf8');
        check('contains text', md.indexOf('Hello from docx') >= 0);
    });
})();

section('json → text');
(function () {
    var json = '{"name":"Alice","age":30}';
    FormatConverter.convert(Buffer.from(json), 'json', 'text').then(function (result) {
        var text = result.toString('utf8');
        check('pretty printed', text.indexOf('  "name"') >= 0);
        check('contains Alice', text.indexOf('Alice') >= 0);
    });
})();

section('unsupported conversion');
(function () {
    FormatConverter.convert(Buffer.from('data'), 'png', 'jpg').then(function () {
        check('should not succeed', false);
    }).catch(function (err) {
        check('rejects with error', err.message.indexOf('not supported') >= 0);
        check('error mentions formats', err.message.indexOf('png') >= 0);
    });
})();

section('md → html — HTML escaping');
(function () {
    var md = 'Use `<div>` tags and & symbols';
    FormatConverter.convert(Buffer.from(md), 'md', 'html').then(function (result) {
        var html = result.toString('utf8');
        check('angle brackets escaped in code', html.indexOf('&lt;div&gt;') >= 0);
    });
})();

section('csv with quoted fields');
(function () {
    var csv = 'Name,Note\n"Smith, John","He said ""hello"""\nBob,Simple';
    FormatConverter.convert(Buffer.from(csv), 'csv', 'xlsx').then(function (result) {
        var xml = result.toString('utf8');
        check('quoted comma handled', xml.indexOf('Smith, John') >= 0);
        check('escaped quotes handled', xml.indexOf('He said &quot;hello&quot;') >= 0);
    });
})();

// Wait for async tests
setTimeout(function () {
    process.stdout.write('\n══════════════════════════════════════════════════\n');
    process.stdout.write('FormatConverter: ' + _pass + ' passed, ' + _fail + ' failed\n');
    process.exit(_fail ? 1 : 0);
}, 500);
