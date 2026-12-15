'use strict';

const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),net=require('node:net');
const MAIN='safecloud:jet:v1',PUBLIC='safecloud-public-v1';
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const keyPair=seed=>require('hypercore-crypto').keyPair(seed);
function identity(configPath,value,create=true) {
    if(value!=null){
        if(!hex(value))throw Error('Safecloud.swarm.seed must contain 64 lowercase hexadecimal characters.');
        return keyPair(Buffer.from(value,'hex'));
    }
    if(!configPath)throw Error('Supply a private configuration directory for Jet peering.');
    const dir=path.dirname(configPath),file=path.join(dir,'jet-swarm.seed');
    if(create){
        fs.mkdirSync(dir,{recursive:true,mode:0o700});
        try{fs.writeFileSync(file,crypto.randomBytes(32),{flag:'wx',mode:0o600});}
        catch(e){if(e.code!=='EEXIST')throw e;}
    }
    if(!fs.existsSync(file))throw Error('Run safecloud-jet --swarm-key for this private Jet first.');
    const s=fs.lstatSync(file);
    if(!s.isFile()||s.size!==32||process.platform!=='win32'&&(s.mode&0o077))
        throw Error('Expected a private 32-byte jet-swarm.seed file.');
    return keyPair(fs.readFileSync(file));
}
function internal(host) {
    if(typeof host!=='string'||net.isIP(host)!==4)return false;
    const [a,b]=host.split('.').map(Number);
    return a===127||a===10||a===192&&b===168||a===172&&b>=16&&b<=31||a===100&&b>=64&&b<=127;
}
function endpoints(nodes,restricted) {
    if(!restricted && nodes==null)return;
    if(!Array.isArray(nodes)||nodes.length<1||nodes.length>32)throw Error('Supply a nonempty list of swarm bootstrap servers.');
    return nodes.map(n=>{
        if(!n||typeof n.host!=='string'||n.host.length>253||!n.host.length||
           !Number.isInteger(n.port)||n.port<1||n.port>65535)throw Error('Invalid swarm bootstrap host or port.');
        if(restricted&&!internal(n.host))throw Error('Use a private IPv4 or loopback bootstrap address for the private mesh.');
        return {host:n.host,port:n.port};
    });
}
function resolve(config={},configPath) {
    const o=config.swarm||{},mode=config.network?.mode;
    if(o.privateMesh!==undefined&&typeof o.privateMesh!=='boolean')throw Error('Expected a boolean swarm.privateMesh.');
    if(o.privateMesh&&mode!=='private')throw Error('A private mesh requires Safecloud.network.mode private.');
    if(o.enabled!==true||config.ui?.mode==='local'||mode==='private'&&!o.privateMesh)return null;
    const restricted=mode==='private',networkId=o.networkId||MAIN;
    if(!restricted&&mode!==undefined&&!['public','hybrid'].includes(mode))throw Error('Choose public, hybrid or private network mode.');
    if(restricted){
        if(typeof networkId!=='string'||!/^private:[a-z0-9][a-z0-9._-]{2,79}$/.test(networkId))
            throw Error('Give the group a separate swarm.networkId starting with private:.');
        if(config.network?.networkId && config.network.networkId!==networkId)
            throw Error('Use the same private group name for network.networkId and swarm.networkId.');
        if(!Array.isArray(o.trustedPeers)||!o.trustedPeers.length||o.trustedPeers.length>64||
            new Set(o.trustedPeers).size!==o.trustedPeers.length||!o.trustedPeers.every(hex))
            throw Error('List 1–64 distinct approved Jet public keys in swarm.trustedPeers.');
    }else{
        if(networkId!==MAIN||config.network?.networkId&&config.network.networkId!==PUBLIC||o.trustedPeers?.length)
            throw Error('Use the shared public swarm or configure an isolated private mesh.');
    }
    if(o.secureIds)throw Error('Epoch proofs are not available for this storage transport. Choose explicit peer keys or disable peering.');
    if(o.shareCiphertext!==undefined&&typeof o.shareCiphertext!=='boolean')throw Error('Expected a boolean swarm.shareCiphertext.');
    if(o.shareCiphertext&&(config.requirePayment||config.requireGrants||config.safebux?.address||
        !['0',0,undefined,null].includes(config.safebux?.perChunkWei)))
        throw Error('Peer ciphertext transfers require an unpaid Jet without grant restrictions.');
    const bootstrap=endpoints(o.bootstrap,restricted);
    const pair=identity(configPath,o.seed,!restricted);
    if(restricted&&o.trustedPeers.includes(pair.publicKey.toString('hex')))
        throw Error('List other Jets only in swarm.trustedPeers.');
    return {keyPair:pair,networkId,bootstrap,privateMesh:restricted,trustedPeers:restricted?[...o.trustedPeers]:[],
        shareCiphertext:o.shareCiphertext===true};
}
module.exports={resolve,identity,endpoints,MAIN,PUBLIC};
