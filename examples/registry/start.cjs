'use strict';
// Publish four local reference packages to a fresh, loopback-only Jet.
// All browser API calls use the standard signed package directory.
const path=require('node:path'),crypto=require('node:crypto');
const {Distribution,Package}=require('../../classes/Safecloud/Activities');
const S=require('../../classes/Safecloud/DB/Signed');
const {cluster,native}=require('../../tests/support/cluster.cjs');
async function start() {
    const c=cluster('safecloud-registry-');
    try {
        const jet=await c.start(await c.create('registry'),{packageStore:{enabled:true}});
        const publishers=['one','two'].map(()=>crypto.generateKeyPairSync('ed25519').privateKey);
        const packs=[];
        for(const source of ['counter','market','pocket','stations']) {
            const bundle=Package.loadDirectory(path.join(__dirname,'../activities',source));
            const key=publishers[Number(source==='market')];
            const announcement=Distribution.announce(key,bundle);
            await Distribution.publish(jet.url,announcement,bundle);
            packs.push({bundle,announcement,publisher:S.publicKey(key)});
        }
        return {origin:jet.url,url:jet.url+'/registry/index.html',close:c.close,packs};
    } catch(e) {await c.close();throw e;}
}
if(require.main===module)start().then(({url,close,packs})=>{
    console.log(JSON.stringify({url,native,publishers:[...new Set(packs.map(p=>p.publisher))]}));
    console.log('Stop with Ctrl+C to close this temporary registry.');
    let closing=false;
    function stop(){if(closing)return;closing=true;void close();}
    process.once('SIGINT',stop);process.once('SIGTERM',stop);
}).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={start};
