'use strict';
const {until}=require('./cluster.cjs');
const fs=require('node:fs'),crypto=require('node:crypto');
const F=require('../../classes/Safecloud/Intercloud/finality-store');

async function voters(cluster,options={}) {
    const {Certificates:C,Commitments:K}=await require('../../classes/Safecloud/Intercloud').load();
    const authorSeed=crypto.randomBytes(32);
    const author=await K.createAuthor(authorSeed);
    const authority=await C.createSigner();
    const activity=K.newActivityId();
    const members=await Promise.all(Array.from({length:4},async(_,i)=>{
        const node=await cluster.create('voter'+i);
        const seed=crypto.randomBytes(32);
        const signer=await C.createSigner(seed);
        fs.writeFileSync(F.seedFile(node.cwd),seed,{mode:0o600});
        seed.fill(0);
        const {id,publicKey}=signer;
        signer.close();
        return {node,id,publicKey};
    }));
    const genesis=await C.issueRoster(authority,{activity,epoch:0,previousRoster:null,activationSlot:0,
        previousHead:null,members:members.map(m=>m.publicKey)});
    const anchor={activity,authorityKey:authority.publicKey,authorKey:author.publicKey,genesisHash:C.hash(genesis)};
    authority.close();
    const config={enabled:true,activities:[{anchor,genesis}]};
    const start=async (i,init=false)=>{
        const {node}=members[i];
        if (init) await F.initialize(node.cwd,config);
        await cluster.start(node,{...options,intercloud:{...options.intercloud,finality:config}});
        await until(async()=> (await (await fetch(node.url+'/intercloud/finality')).json()).state==='running');
    };
    await Promise.all(members.map((_,i)=>start(i,true)));
    const peers=members.map(({node,id})=>({id,url:node.url,tokenFile:F.tokenFile(node.cwd)}));
    return {C,K,author,authorSeed,activity,anchor,genesis,peers,nodes:members.map(n=>n.node),
        start:i=>start(i),stop:i=>cluster.stop(members[i].node.process,'SIGKILL'),close:()=>{authorSeed.fill(0);author.close();}};
}
module.exports={voters};
