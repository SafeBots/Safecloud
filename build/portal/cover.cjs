'use strict';
// Render the Open Graph card from the same typefaces and artwork as the guide.
const express=require('express'),path=require('node:path'),{once}=require('node:events');
const {launch}=require('../../tests/browser-launcher.cjs');
const dir=path.resolve(__dirname,'../../web/developers');
async function main() {
    const app=express();
    app.get('/cover',(_q,r)=>r.send(`<!doctype html><html lang="en">
<meta charset="utf-8"><title>Safecloud 5 · Developer guide</title>
<link rel="stylesheet" href="guide.css">
<style>body{display:flex;height:630px;padding:68px 40px 66px 78px;align-items:center;background:radial-gradient(ellipse 55% 65% at 73% 45%,#172b3d,#11151c)}
article{width:550px;flex-shrink:0}.brand{font-size:36px;gap:15px}h1{font-size:95px;margin:72px 0 38px;line-height:1.02}.kicker{font-size:20px}img.scene{width:540px}</style>
<article><span class="brand"><img src="mark.svg" width="55" height="55" alt="">Safecloud 5</span><h1>Build with<br>Safecloud</h1>
<span class="kicker">Developer guide</span></article><img class="scene" src="network.svg" alt=""></html>`));
    app.use(express.static(dir));
    const server=app.listen(0,'127.0.0.1');await once(server,'listening');
    let browser;
    try {
        browser=await launch();
        const page=await browser.newPage({viewport:{width:1200,height:630}});
        await page.goto('http://127.0.0.1:'+server.address().port+'/cover');
        await page.evaluate(()=>document.fonts.ready);
        await page.screenshot({path:path.join(dir,'social.png')});
    } finally {await browser?.close();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
