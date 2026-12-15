'use strict';
// Exercise the opt-in pre-5.0 author page on a disposable local Jet.
// This test never exports, imports or logs a private key.
const {resolve}=require('node:path');
const assert=require('node:assert/strict');
const playwright=require('playwright');
const {cluster,native}=require(resolve('tests/support/cluster.cjs'));
async function main(){
    const c=cluster('sc-local-panel-');
    const path='/Safecloud/author/panel';
    const names=process.argv.slice(2).filter(x=>x!=='--native');
    try {
        const jet=await c.create('test');
        await c.start(jet,{ui:{mode:'local'},rights:{enabled:true}});
        const url=jet.url+path;
        assert.equal((await fetch(url)).status,200);
        for(const engine of names.length?names:['webkit','firefox','chromium']){
            assert.ok(['webkit','firefox','chromium'].includes(engine));
            const browser=await playwright[engine].launch({headless:true});
            try {
                const errors=[];
                for(const width of [1280,390]) {
                    const page=await browser.newPage({viewport:{width,height:840}});
                    page.on('pageerror',err=>errors.push(err.name));
                    page.setDefaultTimeout(8000);
                    await page.goto(url);
                    await page.getByText('Legacy · 4.x',{exact:true}).waitFor();
                    assert.ok(await page.locator('header img').evaluate(img=>img.naturalWidth>0));
                    await page.click('#btn-gen');
                    await page.getByText('Keypair loaded',{exact:true}).waitFor();
                    const before=await page.locator('#pub-display').textContent();
                    assert.ok(/^[a-f0-9]{64}$/.test(before));
                    await page.reload();
                    assert.equal(await page.locator('#pub-display').textContent(),before);
                    for(const id of ['issue','certs','delegations','roots','keypair']){
                        await page.click('[data-tab='+id+']');
                        await page.locator('#tab-'+id).waitFor();
                    }
                    page.once('dialog',dialog=>dialog.accept());
                    await page.click('#btn-delete');
                    await page.getByText('No keypair loaded',{exact:true}).waitFor();
                    await page.reload();
                    assert.equal(await page.locator('#pub-display').textContent(),'—');
                    await page.context().close();
                }
                assert.deepEqual(errors,[]);
                console.log(JSON.stringify({engine,version:browser.version(),native,widths:[1280,390],
                    generated:true,reopened:true,deleted:true,tabs:5,passed:true}));
            } finally {await browser.close();}
        }
    } finally {await c.close();}
}
main().catch(err=>{console.error(err);process.exitCode=1;});
