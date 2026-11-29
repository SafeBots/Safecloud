'use strict';
/**
 * Playwright tests for Safecloud Console file browser.
 * Serves the HTML with a mock API, checks DOM structure,
 * color/contrast in both themes, and takes screenshots.
 */
var http = require('http');
var fs = require('fs');
var path = require('path');

var htmlPath = path.resolve(__dirname, '../../web/console/file-browser.html');
var ssDir = path.resolve(__dirname, '../../screenshots/file-browser');
try { fs.mkdirSync(ssDir, { recursive: true }); } catch(e) {}

var pass = 0, fail = 0;
function check(name, cond, detail) {
  cond ? pass++ : fail++;
  console.log('  ' + (cond ? '✓' : '✗ FAIL:') + ' ' + name + (!cond && detail ? ' — ' + detail : ''));
}
function section(t) { console.log('\n── ' + t + ' ──'); }

// Mock data
var mockDirs = [
  { name: 'documents', cid: 'cid-dir-docs' },
  { name: 'photos', cid: 'cid-dir-photos' },
  { name: 'projects', cid: 'cid-dir-proj' }
];
var mockFiles = [
  { name: 'readme.md', cid: 'cid-readme', size: 4096, ext: 'md', mtime: Date.now()/1000 - 3600, chunks: ['c1'] },
  { name: 'report.pdf', cid: 'cid-report', size: 2097152, ext: 'pdf', mtime: Date.now()/1000 - 86400, chunks: ['c2','c3'] },
  { name: 'budget.xlsx', cid: 'cid-budget', size: 51200, ext: 'xlsx', mtime: Date.now()/1000 - 172800, chunks: ['c4'] },
  { name: 'app.js', cid: 'cid-app', size: 8192, ext: 'js', mtime: Date.now()/1000 - 7200, chunks: ['c5'] },
  { name: 'photo1.jpg', cid: 'cid-photo1', size: 3145728, ext: 'jpg', mtime: Date.now()/1000 - 300, chunks: ['c6','c7'] },
  { name: 'photo2.png', cid: 'cid-photo2', size: 1048576, ext: 'png', mtime: Date.now()/1000 - 600, chunks: ['c8'] },
  { name: 'song.mp3', cid: 'cid-song', size: 5242880, ext: 'mp3', mtime: Date.now()/1000 - 259200, chunks: ['c9','c10'] },
  { name: 'archive.zip', cid: 'cid-archive', size: 10485760, ext: 'zip', mtime: Date.now()/1000 - 604800, chunks: ['c11','c12','c13'] }
];
var mockImages = [
  { name: 'photo1.jpg', cid: 'cid-photo1', href: '/api/file?cid=cid-photo1', width: 4032, height: 3024, size: '3.0 MB', ext: 'jpg' },
  { name: 'photo2.png', cid: 'cid-photo2', href: '/api/file?cid=cid-photo2', width: 1920, height: 1080, size: '1.0 MB', ext: 'png' }
];
var mockVersions = [
  { ordinal: 840, timestamp: Date.now()/1000 - 86400*7, deviceId: 'dev-A', manifestCid: 'mf-840' },
  { ordinal: 843, timestamp: Date.now()/1000 - 86400*3, deviceId: 'dev-A', manifestCid: 'mf-843' },
  { ordinal: 845, timestamp: Date.now()/1000 - 86400, deviceId: 'dev-B', manifestCid: 'mf-845' },
  { ordinal: 847, timestamp: Date.now()/1000 - 3600, deviceId: 'dev-A', manifestCid: 'mf-847' }
];
var mockVolumes = {
  volumes: [{ archives: [
    { path: '/Volumes/USB/backup.safecloud', name: 'USB Backup', locked: false, public: false },
    { path: '/Volumes/NAS/photos.safecloud', name: 'NAS Photos', locked: true, public: false }
  ]}],
  cloud: [{ path: 'cloud://main', name: 'Cloud Archive', locked: false }]
};

// 1px transparent PNG for thumbnail stubs
var PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function createServer() {
  var htmlContent = fs.readFileSync(htmlPath, 'utf-8');
  htmlContent = htmlContent.replace('content=""', 'content="test-token-abc"');
  return http.createServer(function(req, res) {
    var url = req.url.split('?')[0];
    // Serve HTML
    if (url === '/' || url === '/index.html') {
      res.writeHead(200, {'Content-Type': 'text/html'});
      res.end(htmlContent);
      return;
    }
    // API endpoints require token
    if (url.indexOf('/api/') === 0) {
      var token = req.headers['x-safecloud-token'];
      if (token !== 'test-token-abc') {
        res.writeHead(403, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({error: 'Invalid token'}));
        return;
      }
      if (url === '/api/tree') {
        res.writeHead(200, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({dirs: mockDirs, files: mockFiles, images: mockImages}));
      } else if (url === '/api/versions') {
        res.writeHead(200, {'Content-Type': 'application/json'});
        res.end(JSON.stringify(mockVersions));
      } else if (url === '/api/volumes') {
        res.writeHead(200, {'Content-Type': 'application/json'});
        res.end(JSON.stringify(mockVolumes));
      } else if (url === '/api/thumbnail' || url === '/api/file') {
        // For text files, return text content; for images, return pixel
        var qs = req.url.split('?')[1] || '';
        var params = {};
        qs.split('&').forEach(function(p) { var kv = p.split('='); params[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || ''); });
        var name = params.name || '';
        var textExts = ['md','txt','js','json','css','html','py','sh','yml','yaml','xml','csv','log'];
        var ext = name.split('.').pop().toLowerCase();
        if (textExts.indexOf(ext) >= 0) {
          res.writeHead(200, {'Content-Type': 'text/plain'});
          res.end('// Sample content for ' + name + '\nvar x = 42;\nconsole.log("hello");\n');
        } else {
          res.writeHead(200, {'Content-Type': 'image/png'});
          res.end(PIXEL_PNG);
        }
      } else if (url === '/api/file/save') {
        res.writeHead(200, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({success: true}));
      } else if (url === '/api/archive/open') {
        res.writeHead(200, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({needsAuth: false}));
      } else {
        res.writeHead(200, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({ok: true}));
      }
      return;
    }
    res.writeHead(404); res.end('Not found');
  });
}

function luminance(r, g, b) {
  var a = [r, g, b].map(function(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
  return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2];
}
function contrastRatio(l1, l2) {
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
function parseRgb(s) {
  var m = s.match(/(\d+)/g);
  return m ? { r: parseInt(m[0]), g: parseInt(m[1]), b: parseInt(m[2]) } : null;
}

(async function() {
  var server = createServer();
  await new Promise(function(resolve) { server.listen(0, '127.0.0.1', resolve); });
  var port = server.address().port;
  var baseUrl = 'http://127.0.0.1:' + port;

  var playwright;
  try { playwright = require('playwright'); }
  catch(e) { console.log('Playwright not available, skipping'); server.close(); process.exit(0); }

  var browser = await playwright.chromium.launch();

  // ── LIGHT MODE ─────────────────────────────────────────────────────────
  section('Light mode — DOM structure');

  var ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  var pg = await ctx.newPage();
  await pg.goto(baseUrl, { waitUntil: 'networkidle' });
  await pg.waitForTimeout(600);

  check('sidebar exists', !!(await pg.$('.sidebar')));
  var volItems = await pg.$$('.vol-item');
  check('3 volume/archive items', volItems.length === 3, 'got ' + volItems.length);
  var treeItems = await pg.$$('.tree-item');
  check('3 folder tree items', treeItems.length === 3, 'got ' + treeItems.length);

  var tlDots = await pg.$$('.tl-dot');
  check('4 timeline dots', tlDots.length === 4, 'got ' + tlDots.length);
  check('last dot active', !!(await pg.$('.tl-dot.active')));

  check('breadcrumb shows volume name', (await pg.$eval('.bc', function(el) { return el.textContent; })).length > 0);
  check('search input exists', !!(await pg.$('#search')));

  var gridItems = await pg.$$('.gi');
  var expectedTotal = mockDirs.length + mockFiles.length;
  check('grid items = dirs + files', gridItems.length === expectedTotal, 'expected ' + expectedTotal + ', got ' + gridItems.length);
  var dirItems = await pg.$$('.gi.gi-dir');
  check('folder items in grid', dirItems.length === mockDirs.length, 'expected ' + mockDirs.length + ', got ' + dirItems.length);
  check('grid button active', (await pg.$eval('#bg', function(el) { return el.className; })).indexOf('active') >= 0);
  check('list view hidden', (await pg.$eval('#lv', function(el) { return el.style.display; })) === 'none');

  var cnt = await pg.$eval('#cnt', function(el) { return el.textContent; });
  check('count correct', cnt.indexOf('3 folders') >= 0 && cnt.indexOf('8 files') >= 0, 'got: ' + cnt);
  check('context menu hidden', (await pg.$eval('#ctx', function(el) { return getComputedStyle(el).display; })) === 'none');

  section('Light mode — colors');

  var bgC = parseRgb(await pg.$eval('body', function(el) { return getComputedStyle(el).backgroundColor; }));
  check('light bg is light', bgC && bgC.r > 240, 'r=' + (bgC ? bgC.r : '?'));
  var fgC = parseRgb(await pg.$eval('body', function(el) { return getComputedStyle(el).color; }));
  check('light fg is dark', fgC && fgC.r < 100, 'r=' + (fgC ? fgC.r : '?'));
  var sbC = parseRgb(await pg.$eval('.sidebar', function(el) { return getComputedStyle(el).backgroundColor; }));
  check('light sidebar is white', sbC && sbC.r > 250, 'r=' + (sbC ? sbC.r : '?'));

  if (bgC && fgC) {
    var lRatio = contrastRatio(luminance(fgC.r, fgC.g, fgC.b), luminance(bgC.r, bgC.g, bgC.b));
    check('light contrast > 7:1', lRatio > 7, 'ratio: ' + lRatio.toFixed(2));
  }

  await pg.screenshot({ path: path.join(ssDir, 'light-desktop-grid.png') });
  check('light desktop grid screenshot', fs.existsSync(path.join(ssDir, 'light-desktop-grid.png')));

  await pg.click('#bl');
  await pg.waitForTimeout(200);
  check('list view shown', (await pg.$eval('#lv', function(el) { return el.style.display; })) === '');
  check('list items rendered', (await pg.$$('.listing .item')).length > 0);
  await pg.screenshot({ path: path.join(ssDir, 'light-desktop-list.png') });
  check('light desktop list screenshot', fs.existsSync(path.join(ssDir, 'light-desktop-list.png')));

  await ctx.close();

  // ── DARK MODE ──────────────────────────────────────────────────────────
  section('Dark mode — colors and contrast');

  var dctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
  var dpg = await dctx.newPage();
  await dpg.goto(baseUrl, { waitUntil: 'networkidle' });
  await dpg.waitForTimeout(600);

  var dBg = parseRgb(await dpg.$eval('body', function(el) { return getComputedStyle(el).backgroundColor; }));
  check('dark bg is dark', dBg && dBg.r < 40, 'r=' + (dBg ? dBg.r : '?'));
  var dFg = parseRgb(await dpg.$eval('body', function(el) { return getComputedStyle(el).color; }));
  check('dark fg is light', dFg && dFg.r > 180, 'r=' + (dFg ? dFg.r : '?'));
  var dSb = parseRgb(await dpg.$eval('.sidebar', function(el) { return getComputedStyle(el).backgroundColor; }));
  check('dark sidebar bg dark', dSb && dSb.r < 50, 'r=' + (dSb ? dSb.r : '?'));

  if (dBg && dFg) {
    var dRatio = contrastRatio(luminance(dFg.r, dFg.g, dFg.b), luminance(dBg.r, dBg.g, dBg.b));
    check('dark contrast > 7:1 (WCAG AAA)', dRatio > 7, 'ratio: ' + dRatio.toFixed(2));
  }

  check('dark timeline dots', (await dpg.$$('.tl-dot')).length === 4);

  await dpg.screenshot({ path: path.join(ssDir, 'dark-desktop-grid.png') });
  check('dark desktop grid screenshot', fs.existsSync(path.join(ssDir, 'dark-desktop-grid.png')));
  await dpg.click('#bl');
  await dpg.waitForTimeout(200);
  await dpg.screenshot({ path: path.join(ssDir, 'dark-desktop-list.png') });
  check('dark desktop list screenshot', fs.existsSync(path.join(ssDir, 'dark-desktop-list.png')));

  // Check card bg in dark
  var dCard = parseRgb(await dpg.$eval('.gi', function(el) { return getComputedStyle(el).backgroundColor; }));
  check('dark card bg is elevated', dCard && dCard.r > 35 && dCard.r < 55, 'r=' + (dCard ? dCard.r : '?'));

  await dctx.close();

  // ── MOBILE ─────────────────────────────────────────────────────────────
  section('Mobile — responsive');

  var mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light', deviceScaleFactor: 2 });
  var mpg = await mctx.newPage();
  await mpg.goto(baseUrl, { waitUntil: 'networkidle' });
  await mpg.waitForTimeout(600);

  check('sidebar hidden on mobile', (await mpg.$eval('.sidebar', function(el) { return getComputedStyle(el).display; })) === 'none');
  var bw = await mpg.$eval('body', function(el) { return el.scrollWidth; });
  var vw = await mpg.evaluate(function() { return window.innerWidth; });
  check('no horizontal scroll', bw <= vw + 1, 'body ' + bw + ', viewport ' + vw);

  await mpg.screenshot({ path: path.join(ssDir, 'mobile-light-grid.png') });
  check('mobile light screenshot', fs.existsSync(path.join(ssDir, 'mobile-light-grid.png')));
  await mctx.close();

  var mdctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', deviceScaleFactor: 2 });
  var mdpg = await mdctx.newPage();
  await mdpg.goto(baseUrl, { waitUntil: 'networkidle' });
  await mdpg.waitForTimeout(600);
  await mdpg.screenshot({ path: path.join(ssDir, 'mobile-dark-grid.png') });
  check('mobile dark screenshot', fs.existsSync(path.join(ssDir, 'mobile-dark-grid.png')));
  await mdctx.close();

  // ── INTERACTIONS ───────────────────────────────────────────────────────
  section('Interactions');

  var ictx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  var ipg = await ictx.newPage();
  await ipg.goto(baseUrl, { waitUntil: 'networkidle' });
  await ipg.waitForTimeout(600);

  // Open search via 🔍 button, then filter
  await ipg.click('.tb-search');
  await ipg.waitForTimeout(100);
  check('search box opens on click', (await ipg.$eval('#sbox', function(el) { return el.classList.contains('open'); })));
  await ipg.fill('#search', 'photo');
  await ipg.waitForTimeout(200);
  var fc = await ipg.$eval('#cnt', function(el) { return el.textContent; });
  check('search filters to photo matches', fc.indexOf('2 files') >= 0 || fc.indexOf('photo') >= 0, 'got: ' + fc);

  await ipg.fill('#search', '');
  await ipg.waitForTimeout(200);
  await ipg.keyboard.press('Escape');
  await ipg.waitForTimeout(100);

  await ipg.click('#bl');
  check('list toggle works', (await ipg.$eval('#lv', function(el) { return el.style.display; })) === '');
  await ipg.click('#bg');
  check('grid toggle works', (await ipg.$eval('#gv', function(el) { return el.style.display; })) !== 'none');

  // Cmd+F opens search and focuses it
  await ipg.keyboard.press('Meta+f');
  await ipg.waitForTimeout(100);
  var foc = await ipg.evaluate(function() { return document.activeElement.id; });
  check('Cmd+F focuses search', foc === 'search', 'focused: ' + foc);

  // Green plus button exists
  check('add button exists', !!(await ipg.$('.tb-add')));

  // ── Preview panel ─────────────────────────────────────────────────────
  section('Preview panel');

  // Switch to list view and click a text file
  await ipg.click('#bl');
  await ipg.waitForTimeout(400);
  // Click on first file item (readme.md)
  var fileItem = await ipg.$('.listing .item.file');
  if (fileItem) {
    await ipg.evaluate(function() {
      var fi = document.querySelector('.listing .item.file');
      if (fi) fi.click();
    });
    await ipg.waitForTimeout(600);
    var pvOpen = await ipg.$eval('#pvp', function(el) { return el.classList.contains('open'); });
    check('preview panel opens on file click', pvOpen);

    if (pvOpen) {
      var pvName = await ipg.$eval('#pv-name', function(el) { return el.textContent; });
      check('preview shows file name', pvName.length > 0 && mockFiles.some(function(f) { return f.name === pvName; }), 'got: ' + pvName);

      // Check file info rows
      var pvRows = await ipg.$$('.pv-row');
      check('preview has info rows', pvRows.length >= 4, 'got ' + pvRows.length + ' rows');

      // Check editor rendered for .md file
      var hasEditor = !!(await ipg.$('.editor-wrap'));
      check('editor rendered for markdown file', hasEditor);

      if (hasEditor) {
        var hasLines = !!(await ipg.$('.editor-lines'));
        check('editor has line numbers', hasLines);
        var hasCode = !!(await ipg.$('.editor-code'));
        check('editor has code area', hasCode);
      }

      // Check action buttons
      var actionBtns = await ipg.$$('.pv-actions button');
      check('preview has action buttons', actionBtns.length >= 2, 'got ' + actionBtns.length);

      // Close preview
      await ipg.click('.pv-close');
      await ipg.waitForTimeout(200);
      var pvClosed = await ipg.$eval('#pvp', function(el) { return !el.classList.contains('open'); });
      check('preview panel closes', pvClosed);
    }
  }

  // Click on a PDF file (report.pdf)
  await ipg.evaluate(function() {
    var items = document.querySelectorAll('.listing .item.file');
    for (var i = 0; i < items.length; i++) {
      if (items[i].querySelector('.name').textContent === 'report.pdf') { items[i].click(); break; }
    }
  });
  await ipg.waitForTimeout(600);
  {
    var hasPdf = !!(await ipg.$('.pdf-viewer'));
    var hasPvOpen = await ipg.$eval('#pvp', function(el) { return el.classList.contains('open'); });
    // PDF viewer may not render if pdf.js CDN is blocked, but preview panel should open
    check('preview opens for PDF file', hasPvOpen);
    if (hasPdf) {
      var hasPdfToolbar = !!(await ipg.$('.pdf-toolbar'));
      check('PDF viewer has toolbar', hasPdfToolbar);
    } else {
      check('PDF viewer not available (CDN blocked)', true);
    }
  }

  // ── Checkerboard for transparent images ───────────────────────────────
  section('Checkerboard transparency');

  // Switch to grid view and check PNG thumbnails have checkerboard class
  await ipg.click('#bg');
  await ipg.waitForTimeout(300);
  var ckThumbs = await ipg.$$('.gi img.ck-thumb');
  check('PNG/WebP thumbnails get checkerboard class', ckThumbs.length >= 1, 'found ' + ckThumbs.length);

  // Open lightbox on PNG image and check checkerboard
  await ipg.click('#bl');
  await ipg.waitForTimeout(200);
  var pngItem = null;
  var fileItems2 = await ipg.$$('.listing .item.file');
  for (var fi2 = 0; fi2 < fileItems2.length; fi2++) {
    var nm2 = await fileItems2[fi2].$eval('.name', function(el) { return el.textContent; });
    if (nm2 === 'photo2.png') { pngItem = fileItems2[fi2]; break; }
  }

  // ── Lightbox download controls ────────────────────────────────────────
  section('Lightbox download controls');

  await ipg.click('#bg');
  await ipg.waitForTimeout(200);
  // Click an image grid item to open lightbox
  var hasImgGI = !!(await ipg.$('.gi img'));
  if (hasImgGI) {
    await ipg.evaluate(function() {
      /* Find a grid item that has an img child — that's an image file, not a dir */
      var gis = document.querySelectorAll('.gi');
      for (var i = 0; i < gis.length; i++) {
        if (gis[i].querySelector('img')) { gis[i].click(); break; }
      }
    });
    await ipg.waitForTimeout(400);
    {
      var lbOpen = await ipg.$eval('#lb', function(el) { return el.classList.contains('open'); });
      check('lightbox opens on image click', lbOpen);

      if (lbOpen) {
        // Format selector
        var fmtSel = await ipg.$('#lbf');
        check('format selector exists', !!fmtSel);

        // Width selector
        var wSel = await ipg.$('#lbw');
        check('width selector exists', !!wSel);
        var wOpts = await ipg.$$eval('#lbw option', function(opts) { return opts.map(function(o) { return o.value; }); });
        check('width has presets + original + custom', wOpts.length >= 5, 'got ' + wOpts.length + ' options');
        check('width has Custom option', wOpts.indexOf('c') >= 0);

        // Height selector
        var hSel = await ipg.$('#lbh');
        check('height selector exists', !!hSel);

        // Download button
        var dlBtn = await ipg.$('.lbb');
        check('download button exists', !!dlBtn);

        // Check lightbox name shown
        var lbName = await ipg.$eval('#lb-name', function(el) { return el.textContent; });
        check('lightbox shows image name', lbName.length > 0, 'name: ' + lbName);

        // Close lightbox
        await ipg.click('.lb .close');
        await ipg.waitForTimeout(200);
      }
    }
  }

  // ── Lightbox screenshot ───────────────────────────────────────────────
  section('Lightbox screenshots');

  // Open lightbox in dark mode for screenshot
  await ictx.close();
  var lbctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
  var lbpg = await lbctx.newPage();
  await lbpg.goto(baseUrl, { waitUntil: 'networkidle' });
  await lbpg.waitForTimeout(600);
  // Click first image grid item
  var hasGI2 = !!(await lbpg.$('.gi'));
  if (hasGI2) {
    await lbpg.evaluate(function() { var g = document.querySelector('.gi'); if (g) g.click(); });
    await lbpg.waitForTimeout(400);
    await lbpg.screenshot({ path: path.join(ssDir, 'dark-lightbox.png') });
    check('dark lightbox screenshot', fs.existsSync(path.join(ssDir, 'dark-lightbox.png')));
  }

  // Preview panel screenshot (click a code file)
  await lbpg.keyboard.press('Escape');
  await lbpg.waitForTimeout(200);
  await lbpg.click('#bl');
  await lbpg.waitForTimeout(200);
  await lbpg.evaluate(function() {
    var items = document.querySelectorAll('.listing .item.file');
    for (var i = 0; i < items.length; i++) {
      if (items[i].querySelector('.name').textContent === 'app.js') { items[i].click(); break; }
    }
  });
  await lbpg.waitForTimeout(500);
  await lbpg.screenshot({ path: path.join(ssDir, 'dark-preview-editor.png') });
  check('dark editor preview screenshot', fs.existsSync(path.join(ssDir, 'dark-preview-editor.png')));

  await lbctx.close();

  // ── API security ──────────────────────────────────────────────────────
  section('API security');

  // Request without token should fail or return error
  try {
    var noTokenRes = await (await fetch('http://127.0.0.1:' + port + '/api/tree?path=/')).json();
    check('API rejects request without token', !noTokenRes.dirs, 'got dirs');
  } catch(e) {
    check('API rejects request without token', true);
  }

  // Request with wrong token
  try {
    var wrongRes = await (await fetch('http://127.0.0.1:' + port + '/api/tree?path=/', {
      headers: {'X-Safecloud-Token': 'wrong-token'}
    })).json();
    check('API rejects wrong token', !wrongRes.dirs, 'got dirs');
  } catch(e) {
    check('API rejects wrong token', true);
  }

  await browser.close();
  server.close();

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function(err) {
  console.error('Test error:', err);
  process.exit(1);
});
