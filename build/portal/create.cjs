'use strict';
// Recreate the portable static site. Source checkout and SEA serve the same files.
const path=require('node:path'),fs=require('node:fs');
const {esc,icon,pill}=require('./components.cjs');
const groups=require('./pages.cjs');
const root=path.resolve(__dirname,'../../web/developers');
const base=new URL(process.env.SAFECLOUD_DOCS_URL||'https://safecloud.tech/developers/');
if(base.protocol!=='https:'||base.username||base.password||base.search||base.hash||!base.pathname.endsWith('/'))throw Error('Set an HTTPS base ending in slash');
const pages=Object.entries(groups).flatMap(([section,items])=>items.map(page=>({...page,section})));
const urls=new Set(pages.map(p=>p.slug));
if(urls.size!==pages.length||!urls.has('index'))throw Error('Duplicate or missing page');
function render(page,i) {
    const {slug,label,section,summary,content,title=label,status,tone}=page;
    const home=slug==='index',next=pages[i+1]||pages[0],url=esc(new URL(slug+'.html',base)),image=esc(new URL('social.png',base));
    const name=esc(title+' · Safecloud 5 Developers'),description=esc(summary);
    const nav=Object.entries(groups).map(([heading,items])=>'<section><h2>'+esc(heading)+'</h2>'+
        items.map(x=>'<a href="'+x.slug+'.html"'+(x.slug===slug?' aria-current="page"':'')+'>'+esc(x.label)+'</a>').join('')+'</section>').join('\n');
    const top=[['index','Guides'],['examples','Examples'],['support','Support matrix']].map(([id,item])=>
        '<a href="'+id+'.html"'+((id==='index'?!['examples','support'].includes(slug):slug===id)?' class="selected"':'')+'>'+item+'</a>').join('');
    const text=home?'<div class="hero"><div><span class="kicker">Developer guide</span><h1>Build with<br>Safecloud</h1><p>'+description+
        '</p><a href="#quickstart" class="primary">Get started '+icon('arrow',18)+'</a></div><img src="network.svg" width="438" height="310" alt=""></div>':
        '<div class="intro"><div class="trail"><a href="index.html">Guides</a><span>/</span>'+esc(section)+'</div><h1>'+
        esc(title)+'</h1>'+(status?pill(status,tone):'')+'<p>'+description+'</p></div>';
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="${description}">
<meta name="theme-color" content="#10141b">
<meta name="referrer" content="no-referrer">
<link rel="canonical" href="${url}">
<title>${name}</title>
<meta property="og:title" content="${name}">
<meta property="og:description" content="${description}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Safecloud">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${image}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta property="og:image:alt" content="The Safecloud developer guide and its protected storage illustration">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${name}">
<meta name="twitter:description" content="${description}">
<meta name="twitter:image" content="${image}">
<link rel="icon" type="image/svg+xml" href="mark.svg">
<link rel="stylesheet" href="guide.css">
<script defer src="topics.js"></script>
<script defer src="guide.js"></script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header><div class="bar">
<button id="menuButton" aria-label="Open navigation" aria-controls="navigation" aria-expanded="false">${icon('menu',22)}</button>
<a class="brand" href="index.html"><img src="mark.svg" width="35" height="35" alt="">Safecloud</a>
<span class="brandSection">Developers</span>
<nav class="top" aria-label="Top links">${top}</nav>
<button id="searchButton" aria-label="Search guides">${icon('search',18)}<span>Search guides</span><kbd>/</kbd></button>
<a class="source" href="https://github.com/SafeBots/Safecloud" target="_blank" rel="noreferrer">GitHub ${icon('launch',14)}</a>
</div></header>
<div id="shade" hidden></div>
<div class="layout">
<nav id="navigation" aria-label="Developer topics"><div class="edition">Safecloud 5.0 <span>Beta</span></div>
${nav}
</nav>
<main id="main" tabindex="-1">
${text}
${content}
<a class="next" href="${next.slug}.html"><span>Next guide</span><strong>${esc(next.label)} ${icon('arrow')}</strong></a>
<footer><a class="brand" href="index.html"><img src="mark.svg" width="25" height="25" alt="">Safecloud</a>
<a href="support.html">Feature status</a><a href="deploy.html#downloads">Desktop downloads</a><a href="#main">Back to top</a></footer>
</main></div>
<dialog id="search" aria-label="Find a guide"><div class="box">${icon('search',22)}
<input type="search" autocomplete="off" id="query" aria-label="Search by topic" placeholder="Find a guide">
<button aria-label="Close search" id="closeSearch">${icon('close',20)}</button></div>
<div id="matches"></div></dialog>
</body></html>
`;
}
function emit(file,text) {
    const name=path.join(root,file);
    if(process.argv.includes('--check')) {
        if(!fs.existsSync(name)||fs.readFileSync(name,'utf8')!==text)throw Error('Run npm run build:docs to update '+name);
    } else fs.writeFileSync(name,text);
}
emit('mark.svg',fs.readFileSync(path.resolve(root,'../safecloud.svg'),'utf8'));
for(const [index,page] of pages.entries())emit(page.slug+'.html',render(page,index));
emit('topics.js','window.SafecloudTopics = '+JSON.stringify(pages.map(({slug,section,label,title,summary,terms})=>({
    url:slug+'.html',section,label,search:[label,title,summary,terms].join(' ').toLowerCase()
})),null,2)+';\n');
console.log('Verified '+pages.length+' developer guides');
require('./public.cjs')(emit,base);
