'use strict';
/**
 * Safecloud Editors — Format Conversion Pipeline
 *
 * Bidirectional format conversion between common document, spreadsheet,
 * and text formats.  Conversions are implemented inline (no external
 * dependencies) for the common cases; complex conversions (e.g. full
 * docx layout) are placeholder stubs that produce valid but simple output.
 *
 * Usage:
 *   var FormatConverter = require('./FormatConverter');
 *   FormatConverter.convert(buf, 'md', 'html').then(function (html) { … });
 *
 * @module Safecloud/Editors/FormatConverter
 */

var path = require('path');

// ─── Conversion registry ────────────────────────────────────────────────────

var CONVERSIONS = {
    md:   ['html', 'docx'],
    html: ['md', 'docx'],
    csv:  ['xlsx'],
    xlsx: ['csv'],
    text: ['pdf', 'html'],
    docx: ['html', 'md'],
    json: ['text']
};

// ─── Format detection ───────────────────────────────────────────────────────

var EXT_TO_FORMAT = {
    md: 'md', markdown: 'md',
    html: 'html', htm: 'html',
    csv: 'csv', tsv: 'csv',
    xlsx: 'xlsx', xls: 'xlsx',
    docx: 'docx', doc: 'docx',
    json: 'json', jsonl: 'json',
    txt: 'text', text: 'text', log: 'text',
    pdf: 'pdf',
    // code files → text
    js: 'text', ts: 'text', jsx: 'text', tsx: 'text',
    py: 'text', rb: 'text', go: 'text', rs: 'text',
    java: 'text', c: 'text', cpp: 'text', h: 'text',
    css: 'text', scss: 'text', less: 'text',
    xml: 'text', svg: 'text', sql: 'text',
    sh: 'text', bash: 'text', php: 'text',
    swift: 'text', kt: 'text', toml: 'text',
    yaml: 'text', yml: 'text', ini: 'text', conf: 'text',
    rtf: 'text', odt: 'text'
};

// ─── Markdown → HTML ────────────────────────────────────────────────────────

function _escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
}

function _mdToHtml(md) {
    var lines = md.split('\n');
    var html  = [];
    var inCode   = false;
    var inList   = false;
    var inBq     = false;
    var codeLang = '';

    for (var i = 0; i < lines.length; i++) {
        var line = lines[i];

        // Fenced code blocks
        if (/^```/.test(line)) {
            if (!inCode) {
                codeLang = line.replace(/^```\s*/, '');
                html.push('<pre><code' + (codeLang ? ' class="language-' + _escapeHtml(codeLang) + '"' : '') + '>');
                inCode = true;
            } else {
                html.push('</code></pre>');
                inCode = false;
            }
            continue;
        }

        if (inCode) {
            html.push(_escapeHtml(line));
            continue;
        }

        // Close open list/blockquote if line doesn't continue them
        if (inList && !/^\s*[-*+]\s/.test(line) && line.trim() !== '') {
            html.push('</ul>');
            inList = false;
        }
        if (inBq && !/^>\s?/.test(line) && line.trim() !== '') {
            html.push('</blockquote>');
            inBq = false;
        }

        // Blank line
        if (line.trim() === '') {
            if (inList) { html.push('</ul>'); inList = false; }
            if (inBq) { html.push('</blockquote>'); inBq = false; }
            continue;
        }

        // Horizontal rule
        if (/^(---+|\*\*\*+|___+)\s*$/.test(line)) {
            html.push('<hr>');
            continue;
        }

        // Headings
        var hMatch = line.match(/^(#{1,6})\s+(.+)$/);
        if (hMatch) {
            var level = hMatch[1].length;
            html.push('<h' + level + '>' + _inlineFormat(hMatch[2]) + '</h' + level + '>');
            continue;
        }

        // Table detection (simple: | col | col |)
        if (/^\|.+\|$/.test(line.trim())) {
            var tableLines = [];
            var ti = i;
            while (ti < lines.length && /^\|.+\|$/.test(lines[ti].trim())) {
                tableLines.push(lines[ti]);
                ti++;
            }
            if (tableLines.length >= 2) {
                html.push(_parseTable(tableLines));
                i = ti - 1;
                continue;
            }
        }

        // Blockquote
        if (/^>\s?/.test(line)) {
            if (!inBq) { html.push('<blockquote>'); inBq = true; }
            html.push('<p>' + _inlineFormat(line.replace(/^>\s?/, '')) + '</p>');
            continue;
        }

        // Unordered list
        if (/^\s*[-*+]\s/.test(line)) {
            if (!inList) { html.push('<ul>'); inList = true; }
            html.push('<li>' + _inlineFormat(line.replace(/^\s*[-*+]\s+/, '')) + '</li>');
            continue;
        }

        // Regular paragraph
        html.push('<p>' + _inlineFormat(line) + '</p>');
    }

    if (inCode) { html.push('</code></pre>'); }
    if (inList) { html.push('</ul>'); }
    if (inBq)   { html.push('</blockquote>'); }

    return html.join('\n');
}

function _inlineFormat(text) {
    // Images: ![alt](url)
    text = text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1">');
    // Links: [text](url)
    text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
    // Bold + italic: ***text***
    text = text.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>');
    // Bold: **text** or __text__
    text = text.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/__(.+?)__/g, '<strong>$1</strong>');
    // Italic: *text* or _text_
    text = text.replace(/\*(.+?)\*/g, '<em>$1</em>');
    text = text.replace(/_(.+?)_/g, '<em>$1</em>');
    // Inline code: `code` (escape HTML inside code spans)
    text = text.replace(/`([^`]+)`/g, function (_, code) {
        return '<code>' + _escapeHtml(code) + '</code>';
    });
    return text;
}

function _parseTable(lines) {
    var html = ['<table>'];
    for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        // Skip separator line (| --- | --- |)
        if (/^\|[\s-:|]+\|$/.test(line)) { continue; }

        var cells = line.split('|').filter(function (c, idx, arr) {
            return idx > 0 && idx < arr.length - 1;
        });

        var tag = (i === 0) ? 'th' : 'td';
        html.push('<tr>');
        for (var c = 0; c < cells.length; c++) {
            html.push('<' + tag + '>' + _inlineFormat(cells[c].trim()) + '</' + tag + '>');
        }
        html.push('</tr>');
    }
    html.push('</table>');
    return html.join('');
}

// ─── HTML → Markdown ────────────────────────────────────────────────────────

function _htmlToMd(html) {
    var md = html;

    // Pre/code blocks → fenced code
    md = md.replace(/<pre><code(?:\s+class="language-([^"]*)")?>([\s\S]*?)<\/code><\/pre>/g,
        function (_, lang, code) {
            return '```' + (lang || '') + '\n' + _unescapeHtml(code) + '\n```';
        });

    // Headings
    md = md.replace(/<h([1-6])[^>]*>(.*?)<\/h[1-6]>/gi, function (_, level, content) {
        var prefix = '';
        for (var i = 0; i < parseInt(level, 10); i++) { prefix += '#'; }
        return prefix + ' ' + _stripTags(content);
    });

    // Bold
    md = md.replace(/<strong>(.*?)<\/strong>/gi, '**$1**');
    md = md.replace(/<b>(.*?)<\/b>/gi, '**$1**');

    // Italic
    md = md.replace(/<em>(.*?)<\/em>/gi, '*$1*');
    md = md.replace(/<i>(.*?)<\/i>/gi, '*$1*');

    // Inline code
    md = md.replace(/<code>(.*?)<\/code>/gi, '`$1`');

    // Links
    md = md.replace(/<a[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gi, '[$2]($1)');

    // Images
    md = md.replace(/<img[^>]*src="([^"]*)"[^>]*alt="([^"]*)"[^>]*\/?>/gi, '![$2]($1)');
    md = md.replace(/<img[^>]*src="([^"]*)"[^>]*\/?>/gi, '![]($1)');

    // List items
    md = md.replace(/<li>(.*?)<\/li>/gi, '- $1');

    // Blockquote
    md = md.replace(/<blockquote>([\s\S]*?)<\/blockquote>/gi, function (_, content) {
        var inner = _stripTags(content).trim();
        return inner.split('\n').map(function (l) { return '> ' + l.trim(); }).join('\n');
    });

    // Horizontal rule
    md = md.replace(/<hr\s*\/?>/gi, '---');

    // Table
    md = md.replace(/<table>([\s\S]*?)<\/table>/gi, function (_, tableContent) {
        return _tableToMd(tableContent);
    });

    // Paragraphs → newlines
    md = md.replace(/<p>(.*?)<\/p>/gi, '$1\n');
    md = md.replace(/<br\s*\/?>/gi, '\n');

    // Strip remaining tags
    md = _stripTags(md);

    // Unescape HTML entities
    md = _unescapeHtml(md);

    // Clean up excessive newlines
    md = md.replace(/\n{3,}/g, '\n\n').trim();

    return md;
}

function _stripTags(html) {
    return html.replace(/<\/?[^>]+>/g, '');
}

function _unescapeHtml(s) {
    return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

function _tableToMd(tableHtml) {
    var rows = [];
    var rowMatch;
    var rowRe = /<tr>([\s\S]*?)<\/tr>/gi;
    while ((rowMatch = rowRe.exec(tableHtml)) !== null) {
        var cells = [];
        var cellRe = /<t[hd]>([\s\S]*?)<\/t[hd]>/gi;
        var cellMatch;
        while ((cellMatch = cellRe.exec(rowMatch[1])) !== null) {
            cells.push(_stripTags(cellMatch[1]).trim());
        }
        rows.push(cells);
    }

    if (!rows.length) { return ''; }

    var lines = [];
    lines.push('| ' + rows[0].join(' | ') + ' |');
    lines.push('| ' + rows[0].map(function () { return '---'; }).join(' | ') + ' |');
    for (var r = 1; r < rows.length; r++) {
        lines.push('| ' + rows[r].join(' | ') + ' |');
    }
    return lines.join('\n');
}

// ─── CSV ↔ XLSX ─────────────────────────────────────────────────────────────

function _parseCsv(csvStr) {
    var rows = [];
    var lines = csvStr.split('\n');
    for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (!line) { continue; }
        // Simple CSV parse (doesn't handle all edge cases like quoted commas)
        var cells = [];
        var inQuote = false;
        var cell = '';
        for (var c = 0; c < line.length; c++) {
            var ch = line[c];
            if (ch === '"') {
                if (inQuote && c + 1 < line.length && line[c + 1] === '"') {
                    cell += '"';
                    c++;
                } else {
                    inQuote = !inQuote;
                }
            } else if (ch === ',' && !inQuote) {
                cells.push(cell);
                cell = '';
            } else {
                cell += ch;
            }
        }
        cells.push(cell);
        rows.push(cells);
    }
    return rows;
}

function _csvToXlsx(csvBuf) {
    var csvStr = csvBuf.toString('utf8');
    var rows = _parseCsv(csvStr);

    // Build a minimal XLSX as XML (Office Open XML SpreadsheetML)
    // This creates a valid but simple .xlsx-compatible XML
    var sheetData = '';
    for (var r = 0; r < rows.length; r++) {
        sheetData += '<row r="' + (r + 1) + '">';
        for (var c = 0; c < rows[r].length; c++) {
            var colLetter = String.fromCharCode(65 + (c % 26));
            var cellRef = colLetter + (r + 1);
            var val = rows[r][c];
            // Check if numeric
            if (/^-?\d+(\.\d+)?$/.test(val)) {
                sheetData += '<c r="' + cellRef + '"><v>' + val + '</v></c>';
            } else {
                sheetData += '<c r="' + cellRef + '" t="inlineStr"><is><t>' +
                             _escapeHtml(val) + '</t></is></c>';
            }
        }
        sheetData += '</row>';
    }

    var xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
              '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
              '<sheetData>' + sheetData + '</sheetData>' +
              '</worksheet>';

    return Buffer.from(xml, 'utf8');
}

function _xlsxToCsv(xlsxBuf) {
    var xml = xlsxBuf.toString('utf8');
    var rows = [];

    // Extract rows from SpreadsheetML
    var rowRe = /<row[^>]*>([\s\S]*?)<\/row>/g;
    var rowMatch;
    while ((rowMatch = rowRe.exec(xml)) !== null) {
        var cells = [];
        var cellRe = /<c[^>]*>[\s\S]*?(?:<v>([\s\S]*?)<\/v>|<is><t>([\s\S]*?)<\/t><\/is>)[\s\S]*?<\/c>/g;
        var cellMatch;
        while ((cellMatch = cellRe.exec(rowMatch[1])) !== null) {
            var val = cellMatch[1] || cellMatch[2] || '';
            val = _unescapeHtml(val);
            // Quote if contains comma or quote
            if (val.indexOf(',') >= 0 || val.indexOf('"') >= 0) {
                val = '"' + val.replace(/"/g, '""') + '"';
            }
            cells.push(val);
        }
        rows.push(cells.join(','));
    }

    return Buffer.from(rows.join('\n'), 'utf8');
}

// ─── HTML → DOCX ────────────────────────────────────────────────────────────

function _htmlToDocx(htmlContent) {
    // Minimal DOCX: a valid Word Open XML with the HTML content as paragraphs
    // This is a simplified placeholder — a real implementation would use
    // a full XML builder, but this produces a valid document.xml

    var text = _stripTags(htmlContent);
    var paragraphs = text.split('\n').filter(function (l) { return l.trim(); });

    var body = '';
    for (var i = 0; i < paragraphs.length; i++) {
        body += '<w:p><w:r><w:t>' + _escapeHtml(paragraphs[i].trim()) + '</w:t></w:r></w:p>';
    }

    var docXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        '<w:body>' + body + '</w:body>' +
        '</w:document>';

    return Buffer.from(docXml, 'utf8');
}

// ─── Text → PDF ─────────────────────────────────────────────────────────────

function _textToPdf(textBuf) {
    var text = textBuf.toString('utf8');
    var lines = text.split('\n');

    // Build a minimal valid PDF (PDF 1.4)
    var objects = [];
    var offsets = [];
    var pdf = '';

    pdf += '%PDF-1.4\n';

    // Object 1: Catalog
    offsets.push(pdf.length);
    pdf += '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';

    // Object 2: Pages
    offsets.push(pdf.length);
    pdf += '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n';

    // Object 3: Page
    offsets.push(pdf.length);
    pdf += '3 0 obj\n<< /Type /Page /Parent 2 0 R ' +
           '/MediaBox [0 0 612 792] ' +
           '/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n';

    // Object 4: Content stream
    var stream = 'BT\n/F1 10 Tf\n';
    var y = 750;
    for (var i = 0; i < lines.length && y > 50; i++) {
        var escaped = lines[i]
            .replace(/\\/g, '\\\\')
            .replace(/\(/g, '\\(')
            .replace(/\)/g, '\\)');
        stream += '50 ' + y + ' Td\n(' + escaped + ') Tj\n0 -14 Td\n';
        y -= 14;
    }
    stream += 'ET\n';

    offsets.push(pdf.length);
    pdf += '4 0 obj\n<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream\nendobj\n';

    // Object 5: Font
    offsets.push(pdf.length);
    pdf += '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n';

    // Cross-reference table
    var xrefOffset = pdf.length;
    pdf += 'xref\n0 ' + (offsets.length + 1) + '\n';
    pdf += '0000000000 65535 f \n';
    for (var j = 0; j < offsets.length; j++) {
        var off = offsets[j].toString();
        while (off.length < 10) { off = '0' + off; }
        pdf += off + ' 00000 n \n';
    }

    pdf += 'trailer\n<< /Size ' + (offsets.length + 1) + ' /Root 1 0 R >>\n';
    pdf += 'startxref\n' + xrefOffset + '\n%%EOF\n';

    return Buffer.from(pdf, 'utf8');
}

// ─── Text → HTML ────────────────────────────────────────────────────────────

function _textToHtml(textBuf) {
    var text = textBuf.toString('utf8');
    var lines = text.split('\n');
    var html = '<pre>' + _escapeHtml(lines.join('\n')) + '</pre>';
    return Buffer.from(html, 'utf8');
}

// ─── DOCX → HTML (simplified) ───────────────────────────────────────────────

function _docxToHtml(docxBuf) {
    var xml = docxBuf.toString('utf8');
    var html = '';

    // Extract paragraphs from Word Open XML
    var pRe = /<w:p[^>]*>([\s\S]*?)<\/w:p>/g;
    var pMatch;
    while ((pMatch = pRe.exec(xml)) !== null) {
        var pContent = pMatch[1];
        var text = '';
        var tRe = /<w:t[^>]*>([\s\S]*?)<\/w:t>/g;
        var tMatch;
        while ((tMatch = tRe.exec(pContent)) !== null) {
            text += tMatch[1];
        }
        if (text) {
            html += '<p>' + _unescapeHtml(text) + '</p>\n';
        }
    }

    return Buffer.from(html || '<p></p>', 'utf8');
}

// ─── JSON → Text ────────────────────────────────────────────────────────────

function _jsonToText(jsonBuf) {
    var str = jsonBuf.toString('utf8');
    try {
        var parsed = JSON.parse(str);
        return Buffer.from(JSON.stringify(parsed, null, 2), 'utf8');
    } catch (e) {
        return jsonBuf; // already text
    }
}

// ─── Conversion dispatch ────────────────────────────────────────────────────

var CONVERTERS = {
    'md:html':   function (buf) { return Buffer.from(_mdToHtml(buf.toString('utf8')), 'utf8'); },
    'md:docx':   function (buf) { return _htmlToDocx(_mdToHtml(buf.toString('utf8'))); },
    'html:md':   function (buf) { return Buffer.from(_htmlToMd(buf.toString('utf8')), 'utf8'); },
    'html:docx': function (buf) { return _htmlToDocx(buf.toString('utf8')); },
    'csv:xlsx':  function (buf) { return _csvToXlsx(buf); },
    'xlsx:csv':  function (buf) { return _xlsxToCsv(buf); },
    'text:pdf':  function (buf) { return _textToPdf(buf); },
    'text:html': function (buf) { return _textToHtml(buf); },
    'docx:html': function (buf) { return _docxToHtml(buf); },
    'docx:md':   function (buf) { return Buffer.from(_htmlToMd(_docxToHtml(buf).toString('utf8')), 'utf8'); },
    'json:text': function (buf) { return _jsonToText(buf); }
};

// ─── Public API ─────────────────────────────────────────────────────────────

var FormatConverter = {

    /**
     * Convert content from one format to another.
     *
     * @method convert
     * @param  {Buffer} content     Input content
     * @param  {String} fromFormat  Source format (e.g. 'md', 'csv')
     * @param  {String} toFormat    Target format (e.g. 'html', 'xlsx')
     * @param  {Object} [options]   Reserved for future use
     * @return {Promise<Buffer>}    Converted content
     */
    convert: function (content, fromFormat, toFormat, options) {
        var key = fromFormat + ':' + toFormat;
        var converter = CONVERTERS[key];

        if (!converter) {
            return Promise.reject(new Error('Conversion not supported: ' + fromFormat + ' → ' + toFormat));
        }

        try {
            var result = converter(content);
            return Promise.resolve(result);
        } catch (err) {
            return Promise.reject(err);
        }
    },

    /**
     * Get all supported conversions as a map.
     *
     * @method getSupportedConversions
     * @return {Object}  { fromFormat: [toFormat, ...] }
     */
    getSupportedConversions: function () {
        // Return a fresh copy
        var result = {};
        var keys = Object.keys(CONVERSIONS);
        for (var i = 0; i < keys.length; i++) {
            result[keys[i]] = CONVERSIONS[keys[i]].slice();
        }
        return result;
    },

    /**
     * Check if a conversion is supported.
     *
     * @method canConvert
     * @param  {String} from
     * @param  {String} to
     * @return {Boolean}
     */
    canConvert: function (from, to) {
        return !!CONVERTERS[from + ':' + to];
    },

    /**
     * Detect the converter-level format name from a file path.
     *
     * @method detectFormat
     * @param  {String} filePath
     * @return {String}  Format name (md, html, csv, xlsx, text, docx, json, etc.)
     */
    detectFormat: function (filePath) {
        var ext = path.extname(filePath || '').replace(/^\./, '').toLowerCase();
        return EXT_TO_FORMAT[ext] || 'text';
    },

    /**
     * Get the list of formats a file can be converted to.
     *
     * @method getConvertibleFormats
     * @param  {String} filePath
     * @return {Array<String>}
     */
    getConvertibleFormats: function (filePath) {
        var format = FormatConverter.detectFormat(filePath);
        return CONVERSIONS[format] ? CONVERSIONS[format].slice() : [];
    }
};

module.exports = FormatConverter;
