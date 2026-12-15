'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),cp=require('node:child_process');
const {once}=require('node:events');
const mod=require.resolve('../../classes/Safecloud/DB/PortableLock');
const lock=require(mod);
test('empty OS lock excludes a second process, releases on process death and refuses a linked file',async()=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-writer-lock-'));
    const child=cp.spawn(process.execPath,['-e',`require(process.argv[1]).acquire(process.argv[2]);
        console.log('ready');process.stdin.resume()`,mod,dir],{stdio:['pipe','pipe','pipe']});
    try {
        const exited=once(child,'exit');
        await Promise.race([once(child.stdout,'data'),exited.then(()=>{throw Error('Writer failed');})]);
        assert.throws(()=>lock.acquire(dir),/writer unavailable/);
        child.kill('SIGKILL');await exited;
        const release=lock.acquire(dir);
        try {assert.throws(()=>lock.acquire(dir),/writer unavailable/);}
        finally {release();release();}
        const file=path.join(dir,'writer-mutex.sqlite');
        assert.equal(fs.statSync(file).size,0);
        fs.linkSync(file,path.join(dir,'copy'));
        assert.throws(()=>lock.acquire(dir),/Unsafe/);
    } finally {if(child.exitCode===null&&child.signalCode===null)child.kill();fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});}
});
