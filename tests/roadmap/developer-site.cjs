'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {cluster,native}=require('../support/cluster.cjs'),{launch}=require('../browser-launcher.cjs');
const c=cluster('sc-site-'),groups=require('../../build/portal/pages.cjs');
async function main() {
    const jet=await c.start(await c.create('guides'));
    const browser=await launch();
    const shots=process.env.SAFECLOUD_SCREENSHOT_DIR;
    const guides=Object.values(groups).flat(),links=new Set(),errors=[],ids=new Map();
    const base=jet.url+'/developers/';
    try {
        const context=await browser.newContext({viewport:{width:1440,height:1000}});
        await context.grantPermissions(['clipboard-write','clipboard-read'],{origin:jet.url});
        const page=await context.newPage();page.setDefaultTimeout(10000);
        page.on('pageerror',err=>errors.push(err.message));
        page.on('response',r=>{if(!r.ok()&&r.status()>=400)errors.push(r.status()+' '+r.url());});
        page.on('requestfailed',r=>{if(r.failure()?.errorText!=='net::ERR_ABORTED')errors.push(r.url());});
        const home=await fetch(jet.url+'/Safecloud/');assert.ok((await home.text()).includes('href="/developers/index.html"'));
        for(const name of ['/developers','/developers/','/Safecloud/developers/'])assert.equal((await fetch(jet.url+name)).url,base+'index.html');
        const existing=fs.readdirSync(path.resolve('web/console/docs')).filter(name=>name.endsWith('.html'));
        for(const name of existing) {
            const r=await fetch(jet.url+'/Safecloud/docs/'+name);
            assert.equal(r.status,200,name);
            assert.match(await r.text(),/href="\/developers\/support.html"/);
        }
        const asset=await fetch(base+'social.png');
        const png=Buffer.from(await asset.arrayBuffer());assert.equal(png.readUInt32BE(16),1200);assert.equal(png.readUInt32BE(20),630);
        const titles=new Set(),commands=new Set();
        for(const {slug,label} of guides) {
            const url=base+slug+'.html';
            assert.ok((await page.goto(url)).ok());
            await page.evaluate(()=>document.fonts.ready);
            const doc=await page.evaluate(()=>{
                const content=key=>document.querySelector('meta[name="'+key+'"],meta[property="'+key+'"]')?.content;
                return {
                    title:document.title,og:content('og:title'),tw:content('twitter:title'),description:content('description'),
                    ogDesc:content('og:description'),twDesc:content('twitter:description'),card:content('twitter:card'),
                    canonical:document.querySelector('link[rel=canonical]').href,ogUrl:content('og:url'),
                    ogPic:content('og:image'),twPic:content('twitter:image'),h1:document.querySelectorAll('h1').length,
                    ids:Array.from(document.querySelectorAll('[id]'),x=>x.id),
                    active:document.querySelector('#navigation [aria-current]')?.textContent,
                    links:Array.from(document.querySelectorAll('a[href]'),x=>x.href),
                    assets:Array.from(document.images,x=>x.complete&&x.naturalWidth>0),
                    commands:Array.from(document.querySelectorAll('pre code'),x=>x.textContent),
                    loaded:Array.from(document.fonts,x=>x.status)
                };
            });
            assert.ok(doc.title&&doc.title===doc.og&&doc.tw===doc.title&&!titles.has(doc.title),slug);
            titles.add(doc.title);assert.equal(doc.active,label);assert.equal(doc.h1,1);
            assert.ok(doc.description&&doc.ogDesc===doc.description&&doc.twDesc===doc.description);
            assert.equal(doc.canonical,doc.ogUrl);assert.equal(new URL(doc.canonical).pathname.split('/').at(-1),slug+'.html');
            assert.equal(doc.card,'summary_large_image');assert.equal(doc.ogPic,doc.twPic);assert.ok(doc.ogPic.endsWith('/social.png'));
            assert.equal(new Set(doc.ids).size,doc.ids.length,slug);
            assert.ok(doc.assets.every(Boolean)&&doc.loaded.every(v=>v==='loaded'),slug);
            for(const l of doc.links)links.add(l);ids.set(url,doc.ids);
            for(const text of doc.commands)commands.add(text);
            for(const [width,height] of [[1440,1000],[390,844],[320,780],[768,980],[1024,950]]) {
                await page.setViewportSize({width,height});
                const overflow=await page.evaluate(()=>{
                    const items=[document.documentElement,...document.querySelectorAll('main, header, .bar, .hero, .card, .matrix, pre, .intro, .node')];
                    return items.filter(x=>x.tagName!=='PRE'&&x.scrollWidth>x.clientWidth+1).map(x=>[x.className,x.tagName,x.scrollWidth,x.clientWidth]);
                });
                assert.deepEqual(overflow,[],slug+' at '+width+'px · '+JSON.stringify(overflow));
                if(shots&&(width===1440||width===390)) {
                    fs.mkdirSync(shots,{recursive:true});
                    await page.screenshot({path:path.join(shots,'guide-'+slug+'-'+width+'.png'),fullPage:true});
                }
            }
        }
        for(const href of links) {
            const u=new URL(href);
            if(u.origin!==jet.url){assert.equal(u.protocol,'https:');continue;}
            const id=u.hash.slice(1);u.hash='';
            assert.ok(ids.has(u.href),'Unknown internal URL '+u.href);
            if(id)assert.ok(ids.get(u.href).includes(id),'Unresolved fragment '+href);
        }
        for(const text of commands)for(const m of text.matchAll(/npm run ([a-z0-9:-]+)/g))
            assert.ok(Object.hasOwn(require('../../package.json').scripts,m[1]),m[1]);
        await page.goto(base+'index.html');
        await page.keyboard.press('/');
        await page.fill('#query','yjs');
        await page.locator('#matches a[href="streams.html"]').click();
        await page.waitForURL(base+'streams.html');
        const first=page.locator('[data-copy]').first();await first.click();
        await first.getByText('Copied').waitFor();
        assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),await page.locator('pre code').first().textContent());
        await page.setViewportSize({width:390,height:844});
        await page.click('#menuButton');
        await page.locator('#navigation a[href="architecture.html"]').click();
        await page.waitForURL(base+'architecture.html');
        for(const value of ['public','remote','store','private']) {
            await page.selectOption('#scenario',value);
            assert.equal(await page.locator('[data-choice]:visible').count(),1);
            assert.equal(await page.locator('[data-choice]:visible').getAttribute('data-choice'),value);
        }
        assert.deepEqual(errors,[]);
        console.log(JSON.stringify({native,guides:guides.length,legacy:existing.length,uniqueLinks:links.size,examples:commands.size,
            widths:[1440,390,320,768,1024],metadata:true,search:true,clipboard:true,menu:true,scenarios:4}));
    } finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(c.close);
