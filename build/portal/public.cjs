'use strict';
// Shared, portable front page, catalog and illustrated protocol notes. Generate
// the sample's digest from the exact bytes mirrored by the registry example.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {icon,esc}=require('./components.cjs');
const rawCID=require('../../classes/Safecloud/RawCID');
const repo='https://github.com/SafeBots/Safecloud';
const guides='web/developers/';
const root=path.resolve(__dirname,'../..');
const sample='examples/activities/stations/samples.json';
const bytes=fs.readFileSync(path.join(root,sample));
const hash=crypto.createHash('sha256').update(bytes).digest();
const next=icon('arrow');
const link=(href,label)=>`<a class="textlink" href="${href}">${label}${next}</a>`;
function metrics(){
    const tiles={available:'Available storage',capacity:'Offered capacity',jets:'Reporting Jets',
        drops:'Connected Drops',clients:'Observed client accounts',average:'Available GB per observed account'};
    return `<section id="network-stats" hidden aria-labelledby="network-stats-title">
<p class="eyebrow">Participating Jets</p><h2 id="network-stats-title">The public Safecloud network</h2>
<p>Estimates from one fresh network view. Private networks and islands are excluded.</p>
<div class="network-metrics">${Object.entries(tiles).map(([key,label])=>
    '<div class="network-metric"><span>'+label+'</span><strong data-stat="'+key+'"></strong></div>').join('\n')}</div>
<p class="network-note" data-stat-source></p><div class="network-charts" data-stat-charts></div>
<p class="network-note">Drops report their own capacity. Each Jet counts distinct active accounts locally. Someone active at multiple Jets can appear more than once. <a href="datasets.html#methodology">How the estimates work</a></p>
</section>`;
}

const home=`<section class="hero">
<div class="intro">
<p class="eyebrow"><span class="signal"></span> Safecloud 5.0 · Developer beta</p>
<h1>Your files.<br>Your apps.<br><em>Your device.</em></h1>
<p class="lede">Back up files and run private apps from your own computer. Safecloud opens in your browser and lets you choose when to connect.</p>
<div class="actions"><a class="primary" href="#downloads">Get Safecloud ${next}</a>
<a href="web/developers/index.html">Developer guides</a></div>
</div>
<figure class="product">
<img width="438" height="310" style="display:block;width:100%;height:auto" alt="Encrypted data shared across the Safecloud network" src="web/developers/network.svg">
</figure>
</section>
<section class="features" aria-label="Getting started">
<article>${icon('lock',28)}<h2>Protect a folder</h2><p>Choose a folder in your browser. Save an encrypted archive to a drive or a Jet, then restore a file.</p>
${link(guides+'deploy.html#downloads','First launch')}</article>
<article>${icon('stack',28)}<h2>Try a private app</h2><p>Write a note in Pocket or change a counter in Tally. Inspect the app’s history and revoke its access.</p>
${link(guides+'examples.html','Run the examples')}</article>
<article>${icon('edit',28)}<h2>Encrypted collaboration</h2><p>Chat and edit documents with per-message keys from bidirectional hash chains. The Jet signs every message into a verifiable append-only history but never sees the plaintext.</p>
${link('/Safecloud/docs/collaborate.html','How encryption works')}</article>
<article>${icon('bolt',28)}<h2>Intercloud consensus</h2><p>Resolve ambiguity at the edges, not through a global ledger. RANDAO-selected anonymous witnesses provide chilling-effect deterrence and epoch-bound attestation roots for post-quantum durability.</p>
${link('/Safecloud/docs/intercloud.html','How Intercloud works')}</article>
<article>${icon('cloud',28)}<h2>Share storage</h2><p>Start a local Jet, then a Drop. Safecloud writes and retrieves an encrypted object to check the connection.</p>
${link('protocol.html','See how storage works')}</article>
</section>
<section class="split">
<div><p class="eyebrow">For authors</p><h2>Set the terms for a work</h2>
<p>License a work to a specific website. Choose its dates, playback minutes and daily Safebux allowance. An integrated publisher checks each permit with the issuing ledger.</p>
${link(guides+'authors.html','Issue a license')}</div>
<div class="routes">
${link(guides+'reservations.html','Reserve encrypted storage')}
${link(guides+'operators.html','Manage a Jet and its dashboard')}
${link(guides+'swarms.html','Connect private or public Jets')}
${link(guides+'domains.html','Approve an alternate domain')}
</div></section>
<section id="downloads" class="split">
<div><p class="eyebrow">Desktop downloads</p><h2>Choose your platform</h2>
<p>Open the GitHub prerelease for your version and look under <strong>Assets</strong>. Choose a file beginning with <strong>Safecloud</strong>. Downloads beginning with <code>safecloud-jet</code> are for server operators.</p>
<div class="actions"><a class="primary" href="${repo}/releases">GitHub releases ${icon('launch')}</a></div></div>
<div class="platforms">
<div><h3>macOS</h3><p>Apple Silicon or Intel · ZIP</p><p>Open the matching app from Applications. Beta builds are ad hoc signed and lack Apple notarization.</p></div>
<div><h3>Windows</h3><p>x64 · Setup or portable ZIP</p><p>Install for your account or extract the full ZIP. Start Safecloud.exe. Beta builds are unsigned.</p></div>
<div><h3>Linux</h3><p>x64 or ARM64 · tar.gz</p><p>Extract, run <code>./install.sh</code> and open Safecloud from your applications menu.</p></div>
</div></section>
<aside>${icon('key',23)}<div><strong>Keep an independent backup.</strong> Keep the link file for a Jet backup and store your unlock method separately. Free copies can be evicted. Check the <a href="${repo}/blob/main/docs/release-signing.md">release signatures and checksums</a> before installation.</div></aside>
<section class="split">
<div><p class="eyebrow">For developers</p><h2>Build on Safecloud</h2>
<p>Connect a PHP app to local SQL, publish a signed SafeScript package or try a collaborative editor in two browser profiles.</p>
${link(guides+'support.html','Check feature support')}</div>
<div class="routes">
${link(guides+'integrations.html','Integrate an existing application')}
${link(guides+'activities.html','Create an InterActivity')}
${link(guides+'streams.html','Build a signed chat')}
${link('datasets.html','Explore planned public datasets and content hashes')}
</div></section>
${metrics()}`;

const datasets=`<section class="article-head"><p class="eyebrow">Open data · Pilot catalog</p>
<h1>Public datasets</h1>
<p class="lede">Compare the bytes you receive with a published digest. A content identifier lets you verify what you fetched. Availability depends on who still holds a copy.</p></section>
<section class="sample"><p class="eyebrow">Runnable example</p><h2>Two weather stations</h2>
<p>Four synthetic observations from Alder and Birch, recorded 30 minutes apart. Temperatures are in hundredths of a degree Celsius. The example uses a CC0 dedication.</p>
<div class="observations"><table><caption>Example temperature readings in °C</caption><thead><tr><th>Minute</th><th>Alder</th><th>Birch</th></tr></thead>
<tbody>${[0,30].map(min=>'<tr><td>'+min+'</td>'+['alder','birch'].map(station=>{
    const x=JSON.parse(bytes).find(s=>s.station===station&&s.minute===min);
    return '<td>'+(x.temperatureCentiC/100).toFixed(2)+'</td>';
}).join('')+'</tr>').join('')}</tbody></table></div>
<dl><dt>SHA-256</dt><dd><code id="checksum">${hash.toString('hex')}</code></dd>
<dt>Raw CIDv1</dt><dd><code>${rawCID(hash)}</code></dd></dl>
<div class="actions"><a class="primary" href="${sample}" download="samples.json">Download JSON · ${bytes.length} bytes ${next}</a>
<a href="${repo}/blob/main/examples/registry/catalog.cjs">Read the example</a></div>
<p>From a prepared checkout, run <code>npm run test:catalog</code>. It starts two local Jets, publishes and mirrors a signed package, retrieves the sample from both and checks each copy. The test shuts down both Jets when it finishes.</p>
</section>
<section><h2>What we plan to preserve</h2><p>These collections still need a license review, immutable source records and independent retrieval checks. They are proposals for future publication.</p>
<div class="collections">
<article><h3>Open-weight AI models</h3><p>Pin the model revision, license, tokenizers and configuration alongside the digest of every weight shard.</p></article>
<article><h3>Public IPFS content</h3><p>Keep authorized public blocks with the root CID, verified links and a record of the latest successful read.</p>${link(guides+'ipfs.html','IPFS support')}</article>
<article><h3>Docker Hub and OCI images</h3><p>Preserve immutable manifest and layer digests for each platform. Tags alone can move.</p>${link(guides+'docker.html','OCI support')}</article>
<article><h3>Public Git repositories</h3><p>Record source, commit, object format, submodules and external large objects so a reader can reconstruct the tree.</p>${link(guides+'git.html','Git support')}</article>
</div></section>
${metrics()}
<section id="methodology"><p class="eyebrow">Methodology</p><h2>How network statistics are measured</h2>
<p>Opted-in public Jets exchange signed, bounded summaries. The dashboard uses one fresh bootstrap view and hides the charts when fresh data is unavailable. It never adds overlapping bootstrap responses. A signed report identifies the reporter. It cannot prove disk capacity or independent ownership.</p>
<p>Private islands stay outside the totals. Duplicate sessions for one account on the same Jet count once. A person can hold more than one account or use several Jets. Server counts and available space are estimates.</p>
${link(repo+'/blob/main/docs/public-network.md','Read about opt-in reporting')}</section>`;

const picture=(name,label)=>`<a class="picture" href="site/${name}.svg"><img alt="${label}" src="site/${name}.svg" loading="lazy"></a>`;
const protocol=`<section class="article-head"><p class="eyebrow">Illustrated guide</p><h1>How storage works</h1>
<p class="lede">Follow one file from the Client to a Drop and back. The diagrams show the distributed storage design, including the optional payment path. You can keep an encrypted archive on a local drive or send it to a Jet you choose.</p></section>
<section id="roles"><h2>Three roles, separate permissions</h2>
<p>The Client encrypts and verifies data. A Jet routes requests and reports activity. A storage Drop holds opaque bytes. One computer can run more than one role. Each service has its own authority and keys.</p>
${picture('roles','Client, Jet and Drop paths with optional OpenClaiming settlement')}
<p>Public participation and payments require their own configuration. A running Jet, a local Drop test or a watcher observation does not create a payout.</p>
${link(guides+'architecture.html','Compare execution and trust policies')}</section>
<section id="upload"><h2>Storing and retrieving a file</h2>
<p>In the distributed file path the Client splits a file into chunks and encrypts them. The Jet routes ciphertext to available Drops. For retrieval, an authorized Client asks for the chunks, checks their identifiers and decrypts them locally. A storage acknowledgment alone cannot guarantee later retrieval.</p>
${picture('flow','Local chunking and encryption, routing to Drops, optional settlement')}
<p>Streaming clients can request just the encrypted portions needed for playback. A player that receives decryption capability can read those portions. Keep links containing private access material confidential.</p>
${link(guides+'payments.html','How approved payments settle')}</section>
<section id="access"><h2>Access to part of a tree</h2>
<p>Domain-separated key derivation lets a Client hand out a key for a subtree. In this example, access to the right-hand node covers chunks 2 and 3. It does not grant the left-hand key. Revocation cannot recover data already disclosed.</p>
${picture('access','A key tree for the data and index tracks with access scoped to one branch')}
<p>SafeDB also uses stable identifiers and key epochs to separate shared views. A database grant authorizes a projection. The authorized Client performs the query.</p>
${link(guides+'mysql.html','Use private Client databases')}</section>
<aside>${icon('code',22)}<div>See the <a href="https://arxiv.org/pdf/2606.09870">Safecloud whitepaper</a> and <a href="https://openclaiming.org">OpenClaiming</a> for the protocol background. The <a href="web/developers/support.html">support matrix</a> tracks the tested beta.</div></aside>`;

module.exports=function writePublic(emit,base) {
    for(const [name,title,summary,body] of [
        ['index','Safecloud 5 · Private files and apps','Back up files, run local apps and explore distributed encrypted storage with Safecloud 5.',home],
        ['datasets','Public datasets · Safecloud','Download and verify a sample dataset, then run a two-Jet catalog demonstration.',datasets],
        ['protocol','How distributed storage works · Safecloud','An illustrated guide to Clients, Jets, Drops, encrypted chunks and key sharing.',protocol]
    ]) {
        const page=esc(new URL(name==='index'?'../':'../'+name+'.html',base));
        const image=esc(new URL('social.png',base));
        emit('../../'+name+'.html',`<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><meta name="description" content="${summary}">
<link rel="canonical" href="${page}"><meta property="og:url" content="${page}"><meta property="og:type" content="website">
<meta property="og:title" content="${title}"><meta property="og:description" content="${summary}"><meta property="og:image" content="${image}">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${title}"><meta name="twitter:description" content="${summary}"><meta name="twitter:image" content="${image}">
<link rel="icon" href="web/developers/mark.svg"><link rel="stylesheet" href="site/style.css">
${name==='protocol'?'':'<link rel="stylesheet" href="network-stats.css"><script src="network-stats.js" defer></script>'}
</head><body>
<a class="skip" href="#main">Skip to content</a>
<header><nav class="wrap"><a class="brand" href="index.html"><img src="web/developers/mark.svg" width="38" height="38" alt="">Safecloud</a>
<a href="datasets.html">Datasets</a><a href="${repo}">GitHub ${icon('launch',16)}</a>
<a href="https://safecloud.tech/drop.html">Launch a Drop</a><a href="https://safecloud.tech/safebux.html">Earn Safebux</a>
<a href="web/developers/index.html">${icon('gear',18)} Developers</a></nav></header>
<main class="wrap ${name==='index'?'':'article'}" id="main">
${body}
</main>
<footer><div class="wrap"><strong>Safecloud 5.0</strong><a href="index.html#downloads">Downloads</a>
<a href="protocol.html">Storage</a><a href="web/developers/support.html">Feature status</a>
<a href="${repo}/blob/main/VERIFICATION.md">Test results</a></div></footer>
</body></html>
`);
    }
};
