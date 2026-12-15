#!/usr/bin/env node
'use strict';
const fs=require('node:fs');
const {participation,observations}=require('../classes/Safecloud/Intercloud/Participation');
function read(name) {
    const s=fs.statSync(name);
    if(!s.isFile()||s.size>48*1024*1024)throw Error('Expected a bounded JSON file');
    return JSON.parse(fs.readFileSync(name,'utf8'));
}
async function run() {
    if(process.argv.length!==4)throw Error('Usage: node bin/watcher-report.js trusted-pins.json evidence.json');
    const {anchor,genesis,expected,pins}=read(process.argv[2]);
    const {certificates,windows}=read(process.argv[3]);
    const report=await participation({anchor,genesis,expected,certificates});
    if(windows)report.observations=await observations({pins,windows});
    console.log(JSON.stringify(report,null,2));
}
run().catch(e=>{console.error(e.message);process.exitCode=1;});
