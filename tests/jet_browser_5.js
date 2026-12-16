'use strict';
// Real Chromium and real packaged Jet, no mock protocol or fake storage.
// Run from the SEA smoke harness while its isolated Jet is listening.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),cp=require('node:child_process'),path=require('node:path');
// WebAuthn RP IDs are domain names, not IP literals. localhost is a valid
// secure-context development origin for the same loopback Jet.
const base=(process.argv[2]||'').replace('://127.0.0.1:', '://localhost:');if(!base)throw Error('Expected isolated Jet URL');
(async()=>{const browser=await require('./browser-launcher.cjs').launch();try{
 const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(30000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const screenshot=async name=>{if(process.env.SAFECLOUD_SCREENSHOT_DIR){const fs=require('node:fs');fs.mkdirSync(process.env.SAFECLOUD_SCREENSHOT_DIR,{recursive:true});await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(150);await page.screenshot({path:path.join(process.env.SAFECLOUD_SCREENSHOT_DIR,name),fullPage:true,animations:'disabled'})}};
 if(process.env.SAFECLOUD_BROWSER_DEBUG==='1'){page.on('console',m=>console.log('BROWSER',m.type(),m.text()));page.on('requestfailed',r=>console.log('REQUEST FAILED',r.url(),r.failure()));}
 for(const width of [320,390,768,1440]){
  await page.setViewportSize({width,height:900});await page.goto(base+'/Safecloud/');
  await page.waitForFunction(()=>/v\d+\.\d+\.\d+/.test(document.querySelector('#health').textContent));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.match(await page.locator('#payments').innerText(),/Volunteer pilot/);
  assert.equal(await page.locator('a[href="/developers/payments.html"]').count(),1);
  await screenshot('jet-'+width+'.png');
  await page.getByRole('link',{name:'💧 Launch a browser Drop'}).click();
  // The click can resolve while Chromium is replacing the Jet document.
  // Require the actual Drop controls before measuring the new page.
  await page.waitForURL(base+'/Drop');
  await page.locator('#setup #launch').waitFor({state:'visible'});
  await page.evaluate(()=>document.fonts.ready);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await screenshot('drop-setup-'+width+'.png');
 }
 const cdp=await context.newCDPSession(page);await cdp.send('WebAuthn.enable');
 await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',ctap2Version:'ctap2_1',transport:'internal',hasResidentKey:true,hasUserVerification:true,hasPrf:true,isUserVerified:true,automaticPresenceSimulation:true}});
 await page.waitForFunction(()=>!document.querySelector('#launch').disabled,{},{timeout:30000});
 await page.locator('#launch').click();
 await page.waitForFunction(()=>!document.querySelector('#live').hidden||document.querySelector('#message').textContent.includes('Reload to try again.'),null,{timeout:100000});
 assert.equal(await page.locator('#live').isVisible(),true,await page.locator('#message').textContent());
 await page.waitForFunction(()=>document.querySelector('#connection').textContent.includes('Connected'));
 const status=await (await fetch(base+'/Safecloud/api/status')).json();assert.equal(status.drops,1);assert.ok(status.capacityBytes>0);
 await new Promise((resolve,reject)=>{const child=cp.spawn(process.execPath,[path.join(__dirname,'jet_transport_5.js'),base,'--browser-drop'],{stdio:'inherit'});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error('Browser Drop ciphertext transfer failed: '+code)))});
 await page.waitForFunction(()=>document.querySelector('#stored').textContent!=='0 B'&&document.querySelector('#chunks').textContent!=='0',{},{timeout:20000});
 const stats=await page.evaluate(()=>Q.Safecloud.Drops.getStats());assert.ok(stats.storedBytes>0);assert.ok(stats.evmAddress);
 await screenshot('drop-live-1440.png');await page.setViewportSize({width:390,height:844});await screenshot('drop-live-390.png');await page.setViewportSize({width:1440,height:900});
 await page.reload();await page.waitForFunction(()=>!document.querySelector('#launch').disabled,{},{timeout:30000});await page.locator('#launch').click();await page.locator('#live').waitFor({state:'visible',timeout:100000});
 const restored=await page.evaluate(()=>Q.Safecloud.Drops.getStats());assert.equal(restored.evmAddress,stats.evmAddress);assert.ok(restored.storedBytes>=stats.storedBytes);
 assert.deepEqual(errors,[]);console.log('Real browser PRF, IndexedDB ciphertext transfer, reload recovery and responsive layout passed');
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});
