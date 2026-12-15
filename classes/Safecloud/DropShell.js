'use strict';
// Version the public Drop application independently of any visitor's storage.
// The cache includes only these assets and the two credential-free HTML views.
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const sea = require('node:sea');
const root = path.resolve(__dirname,'../../web');
const prefix = '/Safecloud/player/';
function bytes(file) {
    if (sea.isSea()) return Buffer.from(sea.getAsset('web/'+file));
    return fs.readFileSync(path.join(root,file));
}
function methods(folder) {
    const names = sea.isSea()
        ? sea.getAssetKeys().filter(key=>key.startsWith('web/'+folder+'/')).map(key=>key.slice(4))
        : fs.readdirSync(path.join(root,folder),{recursive:true}).map(key=>folder+'/'+key.split(path.sep).join('/'));
    return names.filter(name=>/\.js$/.test(name)).sort();
}
const assets = [
    'safecloud.svg','css/jet.css','css/drop-recovery.css','css/stars.svg','developers/fonts/inter.woff2',
    'q-runtime/js/jquery-3.7.1.min.js','q-runtime/js/handlebars-v4.0.10.min.js','q-runtime/js/Q.js',
    'socket.io.js','js/jet-drop-bootstrap.js','js/Safecloud.js','js/jet-chart.js','js/jet-drop.js',
    'js/ethers/ethers.umd.min.js','js/drop-inventory.js','js/drop-copy-client.js','js/drop-link.js','js/drop-widget.js',
    'js/drop-recovery.js','text/Q/content/en.json','text/Safecloud/content/en.json'
];
function widget() {
    return `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Saved Drop · Safecloud</title>
<link rel="icon" href="${prefix}safecloud.svg">
<link rel="stylesheet" href="${prefix}css/jet.css">
<link rel="stylesheet" href="${prefix}css/drop-recovery.css"></head>
<body class="recovery-widget"><main class="panel">
<div class="widget-head"><img width="33" height="33" src="${prefix}safecloud.svg" alt="Safecloud"><h1>Saved Drop</h1></div>
<p id="origin"></p><p id="readerStatus" role="status">Checking the recovery request…</p>
<p class="note" id="storageHelp" hidden>This browser may separate embedded storage. The permission can include cookies on some browsers. It may still leave the Drop’s database unavailable.</p>
<button id="allowAccess" hidden>Allow access to this Drop</button>
<div id="approval" hidden><p id="peer"></p><p>Allow this address to copy encrypted chunks while it is authorized by your Jet. Your keys, reservations and payment records stay here.</p>
<button id="allowTarget">Allow encrypted copies</button></div>
<button class="quiet" id="deny" hidden>Cancel</button>
</main>
<script src="${prefix}js/drop-inventory.js"></script>
<script src="${prefix}js/drop-link.js"></script>
<script src="${prefix}js/drop-widget.js"></script></body></html>`;
}
const sha = data=>crypto.createHash('sha256').update(data).digest('hex');
function worker(views) {
    const list = assets.concat(...['q-runtime/js/methods/Q/Crypto','q-runtime/js/methods/Q/Data',
        'js/methods/Safecloud/Drops','js/methods/Safecloud/Jets'].map(methods));
    const entries = Object.fromEntries(list.map(n=>[prefix+n,sha(bytes(n))]));
    for (const [url,html] of Object.entries(views)) entries[url]=sha(html);
    const script = bytes('js/drop-worker.js').toString();
    const version = sha(JSON.stringify(entries)+script);
    return "'use strict';\nconst CONTENT="+JSON.stringify(entries)+";\nconst VERSION="+JSON.stringify(version)+";\n"+script;
}
function register(app, noStore) {
    const views = {'/Drop/recover':require('./JetDropView')(true),'/Drop/widget':widget()};
    let body;
    app.get('/Drop/worker.js',noStore,(req,res)=>{
        body ||= worker(views);
        res.setHeader('Service-Worker-Allowed','/Drop');
        res.type('application/javascript').send(body);
    });
    app.get('/Drop/recover',noStore,(req,res)=>{
        res.setHeader('Content-Security-Policy',"base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; script-src 'self'; frame-src 'none'");
        res.type('html').send(views['/Drop/recover']);
    });
    app.get('/Drop/widget',noStore,(req,res)=>{
        // This surface has no page credentials or operator controls. A framed
        // read additionally requires a stored pin, prior approval and fresh proof.
        res.removeHeader('X-Frame-Options');
        res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; img-src 'self'; font-src 'self'; style-src 'self'; frame-ancestors https:; base-uri 'none'; form-action 'none'");
        res.type('html').send(views['/Drop/widget']);
    });
}
module.exports={register};
