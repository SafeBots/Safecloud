'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {native}=require('../support/cluster.cjs'),{launch}=require('../browser-launcher.cjs');
const {start}=require('../../examples/registry/start.cjs');
const {Distribution}=require('../../classes/Safecloud/Activities');
async function main(){
    const {url,origin,packs,close}=await start();
    let browser;
    const shots=process.env.SAFECLOUD_SCREENSHOT_DIR;
    try {
        browser=await launch();
        const page=await browser.newPage({viewport:{width:1380,height:1050},acceptDownloads:true}),errors=[],downloads=[];
        const capture=async name=>{
            assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
            if(!shots)return;
            fs.mkdirSync(shots,{recursive:true});
            await page.screenshot({path:path.join(shots,'registry-'+name+'.png'),fullPage:true});
        };
        page.on('pageerror',e=>errors.push(e.message));page.on('download',d=>downloads.push(d));
        await page.goto(url);
        await page.getByText('4 packages').waitFor();await page.getByText('2 publishers · Signatures checked').waitFor();
        assert.equal(await page.locator('article').count(),4);
        await capture('desktop');
        await page.locator('summary').first().click();
        await page.getByText(packs[0].publisher,{exact:true}).first().waitFor();
        await page.setViewportSize({width:390,height:844});await capture('mobile');
        await page.fill('#search','marke');
        assert.equal(await page.locator('article').count(),1);
        const [d]=await Promise.all([page.waitForEvent('download'),page.getByText('Verify & download').click()]);
        const {pack,announcement}=JSON.parse(fs.readFileSync(await d.path()));
        assert.deepEqual(Distribution.validate(announcement,pack,packs[1].publisher),packs[1].bundle);
        assert.equal(await page.evaluate(async publisher=>(await SafecloudSDK.listPackages({publisher})).length,packs[0].publisher),3);
        const address=origin+Distribution.prefix+'/'+pack.cid.slice(7);
        await page.route(address,async route=>{
            const altered=structuredClone(pack);
            altered.objects[Object.keys(altered.objects)[0]]='altered';
            await route.fulfill({json:altered});
        });
        await page.getByText('Verify & download').click();
        await page.getByText('Could not verify this copy.',{exact:false}).waitFor();
        assert.equal(downloads.length,1);
        await page.route(origin+Distribution.prefix,async route=>{
            const items=packs.map(x=>structuredClone(x.announcement));
            items[1].stm.version++;
            await route.fulfill({json:items});
        });
        await page.click('#reload');await page.getByText('Registry unavailable').waitFor();
        assert.equal(await page.locator('article').count(),0);
        assert.deepEqual(errors,[]);
        console.log(JSON.stringify({native,packages:4,publishers:2,verifiedDownload:true,rejectedDamagedFile:true,rejectedInvalidClaim:true}));
    } finally {await browser?.close();await close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
