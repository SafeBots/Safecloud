'use strict';

// A private UDP discovery node can run from the published Jet binary. It
// does not start the HTTP Jet, reserve a DNS name or contact default seeds.
const {endpoints}=require('./SwarmProfile');
function endpoint(s) {
    const m=typeof s==='string'&&s.match(/^(\d{1,3}(?:\.\d{1,3}){3}):([1-9][0-9]{0,4})$/);
    if(!m)throw Error('Use --swarm-bootstrap PRIVATE_IPV4:PORT [OTHER_PRIVATE_IPV4:PORT ...]');
    return endpoints([{host:m[1],port:Number(m[2])}],true)[0];
}
async function run(args) {
    if(!args.length||args.length>33||new Set(args).size!==args.length)throw Error('Specify the private bind address and up to 32 distinct private bootstrap peers.');
    const [local,...bootstrap]=args.map(endpoint);
    const DHT=require('hyperdht');
    const node=DHT.bootstrapper(local.port,local.host,{host:local.host,bootstrap});
    let done=false;
    const close=async()=>{
        if(done)return;
        done=true;
        await node.destroy();
    };
    for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>void close());
    try{
        await node.fullyBootstrapped();
        if(done)return;
        const actual=node.address();
        if(actual.host!==local.host||actual.port!==local.port)throw Error('The requested private bootstrap address is unavailable.');
        console.log('[Safecloud] Private discovery ready on '+actual.host+':'+actual.port+' (UDP)');
    }catch(e){await close();throw e;}
}
module.exports={endpoint,run};
