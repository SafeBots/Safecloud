#!/usr/bin/env node
'use strict';
// Reconstructed source CLI from Turn 13/16's documented interface.
const fs=require('node:fs');const S=require('../classes/Safecloud/Intercloud/beacon-store');
function input(file){const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));try{const st=fs.fstatSync(fd);if(!st.isFile()||st.size>8*1024*1024||(process.platform!=='win32'&&(st.mode&63)))throw Error('Expected private input file');return JSON.parse(fs.readFileSync(fd,'utf8'))}finally{fs.closeSync(fd)}}
function bytes(s){if(typeof s!=='string'||s.length%2||!/^[a-f0-9]+$/.test(s))throw Error('Invalid key');return new Uint8Array(Buffer.from(s,'hex'))}
(async()=>{const [cmd,dir,file,...rest]=process.argv.slice(2);if(rest.length||!dir||!file||!['init','accept','vote','reveal'].includes(cmd))throw Error('Usage: beacon-custody init|accept|vote|reveal DIRECTORY PRIVATE_INPUT_JSON');const x=input(file);let out;if(cmd==='init'){const seed=bytes(x.seed),kem=bytes(x.kem);try{out=await S.initialize(dir,x.context,seed,kem,x.authorization)}finally{seed.fill(0);kem.fill(0)}}else{const s=await S.open(dir);try{if(cmd==='accept')out=await s.accept(x.deal,x.packet);if(cmd==='vote')out=await s.vote(x.entries);if(cmd==='reveal')out=await s.reveal(x.certificate,x.deal)}finally{s.close()}}console.log(JSON.stringify(out))})().catch(e=>{console.error(e.message);process.exitCode=1});
